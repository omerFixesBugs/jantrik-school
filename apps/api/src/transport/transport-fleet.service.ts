import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@jantrik/db';
import {
  TRANSPORT_LIMITS,
  overCapacity,
  seatsBelowRiders,
  stopOrderProblem,
  vehicleRegistrationKey,
  type CreateTransportRoute,
  type CreateTransportStop,
  type CreateTransportVehicle,
  type TransportRouteListItem,
  type TransportStopView,
  type TransportVehicleView,
  type UpdateTransportRoute,
  type UpdateTransportStop,
  type UpdateTransportVehicle,
} from '@jantrik/shared';
import { AuditService } from '../audit/audit.module.js';
import { apiError } from '../common/api-error.js';
import { Db } from '../tenancy/db.service.js';
import { TransportAccessService } from './transport-access.service.js';

/** A vehicle as routes, rosters and guardians show it. */
export const VEHICLE_REF_SELECT = {
  id: true,
  registrationNo: true,
  kind: true,
  seats: true,
  driverName: true,
  driverPhone: true,
  helperName: true,
  helperPhone: true,
  isActive: true,
} satisfies Prisma.TransportVehicleSelect;

export const STOP_SELECT = {
  id: true,
  name: true,
  landmark: true,
  pickupTime: true,
  dropTime: true,
  sortOrder: true,
  isActive: true,
} satisfies Prisma.TransportStopSelect;

/** Stops in order: the active ones first, then those turned off. */
export const STOP_ORDER: Prisma.TransportStopOrderByWithRelationInput[] = [
  { isActive: 'desc' },
  { sortOrder: 'asc' },
  { id: 'asc' },
];

const ROUTE_SELECT = {
  id: true,
  name: true,
  code: true,
  note: true,
  isActive: true,
  vehicle: { select: VEHICLE_REF_SELECT },
  stops: { orderBy: STOP_ORDER, select: STOP_SELECT },
} satisfies Prisma.TransportRouteSelect;

type RouteRow = Prisma.TransportRouteGetPayload<{ select: typeof ROUTE_SELECT }>;

/** Riders now (open assignments) per route and per stop. */
export interface RiderCounts {
  byRoute: Map<string, number>;
  byStop: Map<string, number>;
}

interface LockedRoute {
  id: string;
  name: string;
  isActive: boolean;
  vehicleId: string | null;
}

/**
 * Transport's vehicles, routes and stops (phase 2 item 5, P2-5.3, P2-5.4, P2-5.6). Every staff
 * role reads them; OWNER/ADMIN write (the routes' roles). Nothing is deleted: a vehicle, a route
 * or a stop is turned off, and only when nothing depends on it. Every write is audited.
 */
@Injectable()
export class TransportFleetService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly access: TransportAccessService,
  ) {}

  // ─────────────────────────── Counts ───────────────────────────

  async riderCounts(): Promise<RiderCounts> {
    const groups = await this.db.tx.transportAssignment.groupBy({
      by: ['routeId', 'stopId'],
      where: { endedAt: null },
      _count: { _all: true },
    });
    const byRoute = new Map<string, number>();
    const byStop = new Map<string, number>();
    for (const g of groups) {
      byRoute.set(g.routeId, (byRoute.get(g.routeId) ?? 0) + g._count._all);
      byStop.set(g.stopId, (byStop.get(g.stopId) ?? 0) + g._count._all);
    }
    return { byRoute, byStop };
  }

  /** Open assignments on a vehicle's active routes (P2-5.6). */
  vehicleRiders(vehicleId: string): Promise<number> {
    return this.db.tx.transportAssignment.count({
      where: { endedAt: null, route: { vehicleId, isActive: true } },
    });
  }

  // ─────────────────────────── Vehicles ───────────────────────────

  /** GET /transport/vehicles: active first, by number, with their active routes and riders. */
  async vehicles(where: Prisma.TransportVehicleWhereInput = {}): Promise<TransportVehicleView[]> {
    // One query after another: the request's transaction is one connection (review round 1 N5).
    const rows = await this.db.tx.transportVehicle.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { registrationNo: 'asc' }, { id: 'asc' }],
      select: {
        ...VEHICLE_REF_SELECT,
        note: true,
        routes: {
          where: { isActive: true },
          orderBy: [{ name: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, code: true },
        },
      },
    });
    const counts = await this.riderCounts();
    return rows.map((v) => ({
      ...v,
      riders: v.routes.reduce((sum, r) => sum + (counts.byRoute.get(r.id) ?? 0), 0),
    }));
  }

  private async vehicle(id: string): Promise<TransportVehicleView> {
    const [v] = await this.vehicles({ id });
    if (!v) throw new NotFoundException('Vehicle not found');
    return v;
  }

  /** POST /transport/vehicles (P2-5.3): its number not taken here (409 `VEHICLE_DUPLICATE`). */
  async createVehicle(input: CreateTransportVehicle): Promise<TransportVehicleView> {
    const registrationKey = vehicleRegistrationKey(input.registrationNo);
    await this.access.lock('vehicle-numbers');
    await this.requireFreeNumber(registrationKey, null);
    const row = await this.db.tx.transportVehicle.create({
      data: {
        tenantId: this.access.tenantId,
        ...input,
        registrationKey,
        createdById: this.access.userId,
      },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'transport_vehicle',
      entityId: row.id,
      action: 'CREATE',
      newValues: { ...input },
    });
    return this.vehicle(row.id);
  }

  /**
   * PATCH /transport/vehicles/:id (P2-5.3, P2-5.6): details, turned off (409 `VEHICLE_IN_USE`
   * while an active route has it) or on; fewer seats than its riders is 409 `VEHICLE_FULL` unless
   * confirmed, audited.
   */
  async updateVehicle(id: string, input: UpdateTransportVehicle): Promise<TransportVehicleView> {
    const { confirmOverCapacity, ...changes } = input;
    const tx = this.db.tx;
    const registrationKey =
      changes.registrationNo !== undefined
        ? vehicleRegistrationKey(changes.registrationNo)
        : undefined;
    if (registrationKey !== undefined) await this.access.lock('vehicle-numbers');
    await this.access.lock(`vehicle:${id}`);
    const was = await tx.transportVehicle.findUnique({
      where: { id },
      select: { ...VEHICLE_REF_SELECT, note: true, registrationKey: true },
    });
    if (!was) throw new NotFoundException('Vehicle not found');
    if (registrationKey !== undefined && registrationKey !== was.registrationKey) {
      await this.requireFreeNumber(registrationKey, id);
    }
    if (changes.isActive === false && was.isActive) {
      const routes = await tx.transportRoute.count({ where: { vehicleId: id, isActive: true } });
      if (routes > 0) {
        throw apiError(409, 'VEHICLE_IN_USE', 'An active route uses this vehicle', { routes });
      }
    }
    let over: { seats: number; riders: number } | null = null;
    if (changes.seats !== undefined && changes.seats < was.seats) {
      const riders = await this.vehicleRiders(id);
      if (seatsBelowRiders(changes.seats, riders)) {
        if (!confirmOverCapacity) throw vehicleFull(changes.seats, riders, 0);
        over = { seats: changes.seats, riders };
      }
    }
    const changed = Object.fromEntries(
      Object.entries(changes).filter(([k, v]) => (was as Record<string, unknown>)[k] !== v),
    );
    if (Object.keys(changed).length === 0) return this.vehicle(id);
    await tx.transportVehicle.update({
      where: { id },
      data: { ...changed, ...(changed['registrationNo'] !== undefined ? { registrationKey } : {}) },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'transport_vehicle',
      entityId: id,
      action: 'UPDATE',
      oldValues: Object.fromEntries(
        Object.keys(changed).map((k) => [k, (was as Record<string, unknown>)[k] ?? null]),
      ) as Prisma.InputJsonObject,
      newValues: { ...changed, ...(over ? { overCapacity: over } : {}) } as Prisma.InputJsonObject,
    });
    return this.vehicle(id);
  }

  private async requireFreeNumber(registrationKey: string, except: string | null): Promise<void> {
    const taken = await this.db.tx.transportVehicle.findFirst({
      where: { registrationKey, ...(except ? { id: { not: except } } : {}) },
      select: { id: true, registrationNo: true },
    });
    if (taken) {
      throw apiError(409, 'VEHICLE_DUPLICATE', 'A vehicle with this number is here already', {
        field: 'registrationNo',
        vehicleId: taken.id,
        registrationNo: taken.registrationNo,
      });
    }
  }

  // ─────────────────────────── Routes ───────────────────────────

  /** GET /transport/routes: active first, by name, with vehicle, stops and counts. */
  async routes(where: Prisma.TransportRouteWhereInput = {}): Promise<TransportRouteListItem[]> {
    const rows = await this.db.tx.transportRoute.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      select: ROUTE_SELECT,
    });
    const counts = await this.riderCounts();
    const vehicleIds = [...new Set(rows.flatMap((r) => (r.vehicle ? [r.vehicle.id] : [])))];
    const onVehicle = await this.ridersByVehicle(vehicleIds, counts);
    return rows.map((r) => this.routeItem(r, counts, onVehicle));
  }

  /** Riders per vehicle across its active routes. */
  async ridersByVehicle(vehicleIds: string[], counts: RiderCounts): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (vehicleIds.length === 0) return out;
    const routes = await this.db.tx.transportRoute.findMany({
      where: { vehicleId: { in: vehicleIds }, isActive: true },
      select: { id: true, vehicleId: true },
    });
    for (const id of vehicleIds) out.set(id, 0);
    for (const r of routes) {
      out.set(r.vehicleId!, (out.get(r.vehicleId!) ?? 0) + (counts.byRoute.get(r.id) ?? 0));
    }
    return out;
  }

  routeItem(
    r: RouteRow,
    counts: RiderCounts,
    onVehicle: Map<string, number>,
  ): TransportRouteListItem {
    return {
      id: r.id,
      name: r.name,
      code: r.code,
      note: r.note,
      isActive: r.isActive,
      vehicle: r.vehicle,
      vehicleRiders: r.vehicle ? (onVehicle.get(r.vehicle.id) ?? 0) : null,
      riders: counts.byRoute.get(r.id) ?? 0,
      stops: r.stops.map((s) => stopView(s, counts)),
    };
  }

  async route(id: string): Promise<TransportRouteListItem> {
    const [r] = await this.routes({ id });
    if (!r) throw new NotFoundException('Route not found');
    return r;
  }

  /** POST /transport/routes (P2-5.4): a name free among active routes, an active vehicle. */
  async createRoute(input: CreateTransportRoute): Promise<TransportRouteListItem> {
    await this.access.lock('route-names');
    await this.requireFreeName(input.name, null);
    if (input.vehicleId) {
      await this.access.lock(`vehicle:${input.vehicleId}`);
      await this.requireActiveVehicle(input.vehicleId);
    }
    const row = await this.db.tx.transportRoute.create({
      data: { tenantId: this.access.tenantId, ...input, createdById: this.access.userId },
      select: { id: true },
    });
    await this.audit.record({
      entity: 'transport_route',
      entityId: row.id,
      action: 'CREATE',
      newValues: { ...input },
    });
    return this.route(row.id);
  }

  /**
   * PATCH /transport/routes/:id (P2-5.4, P2-5.6): details; turned off only with nobody on it (409
   * `ROUTE_IN_USE`); a vehicle (only an active one) that would carry more than its seats is 409
   * `VEHICLE_FULL` unless confirmed, audited.
   */
  async updateRoute(id: string, input: UpdateTransportRoute): Promise<TransportRouteListItem> {
    const { confirmOverCapacity, ...changes } = input;
    const tx = this.db.tx;
    const willName = changes.name !== undefined;
    const reopening = changes.isActive === true;
    if (willName || reopening) await this.access.lock('route-names');
    const was = await this.lockRoute(id);
    const active = changes.isActive ?? was.isActive;
    const name = changes.name ?? was.name;
    if (active && (name !== was.name || !was.isActive)) await this.requireFreeName(name, id);
    if (changes.isActive === false && was.isActive) {
      const count = await tx.transportAssignment.count({ where: { routeId: id, endedAt: null } });
      if (count > 0) {
        throw apiError(409, 'ROUTE_IN_USE', 'Students ride this route: move them first', { count });
      }
    }
    const vehicleId = changes.vehicleId !== undefined ? changes.vehicleId : was.vehicleId;
    let over: { vehicleId: string; seats: number; riders: number; adding: number } | null = null;
    if (active && vehicleId && (vehicleId !== was.vehicleId || !was.isActive)) {
      await this.access.lock(`vehicle:${vehicleId}`);
      const vehicle = await this.requireActiveVehicle(vehicleId);
      if (vehicleId !== was.vehicleId) {
        const adding = await tx.transportAssignment.count({
          where: { routeId: id, endedAt: null },
        });
        const riders = await this.vehicleRiders(vehicleId);
        if (overCapacity(vehicle.seats, riders, adding)) {
          if (!confirmOverCapacity) throw vehicleFull(vehicle.seats, riders, adding);
          over = { vehicleId, seats: vehicle.seats, riders, adding };
        }
      }
    } else if (vehicleId && vehicleId !== was.vehicleId) {
      // An inactive route may keep a vehicle that is not running; it is checked when reopened.
      const exists = await tx.transportVehicle.findUnique({
        where: { id: vehicleId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Vehicle not found');
    }
    const current = await tx.transportRoute.findUniqueOrThrow({
      where: { id },
      select: { name: true, code: true, vehicleId: true, note: true, isActive: true },
    });
    const changed = Object.fromEntries(
      Object.entries(changes).filter(([k, v]) => (current as Record<string, unknown>)[k] !== v),
    );
    if (Object.keys(changed).length === 0) return this.route(id);
    await tx.transportRoute.update({ where: { id }, data: changed, select: { id: true } });
    await this.audit.record({
      entity: 'transport_route',
      entityId: id,
      action: 'UPDATE',
      oldValues: Object.fromEntries(
        Object.keys(changed).map((k) => [k, (current as Record<string, unknown>)[k] ?? null]),
      ) as Prisma.InputJsonObject,
      newValues: { ...changed, ...(over ? { overCapacity: over } : {}) } as Prisma.InputJsonObject,
    });
    return this.route(id);
  }

  /** One active route of a name, case aside (409 `ROUTE_DUPLICATE`); under `route-names`. */
  private async requireFreeName(name: string, except: string | null): Promise<void> {
    const taken = await this.db.tx.transportRoute.findFirst({
      where: {
        isActive: true,
        name: { equals: name, mode: 'insensitive' },
        ...(except ? { id: { not: except } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw apiError(409, 'ROUTE_DUPLICATE', 'An active route has this name', {
        field: 'name',
        routeId: taken.id,
      });
    }
  }

  /** A vehicle that is running (404, or 422 `VEHICLE_INACTIVE`), after its lock. */
  private async requireActiveVehicle(id: string): Promise<{ seats: number }> {
    const v = await this.db.tx.transportVehicle.findUnique({
      where: { id },
      select: { seats: true, isActive: true },
    });
    if (!v) throw new NotFoundException('Vehicle not found');
    if (!v.isActive) {
      throw apiError(422, 'VEHICLE_INACTIVE', 'This vehicle is turned off', {
        field: 'vehicleId',
      });
    }
    return v;
  }

  /** A route's row, locked for a change (404). */
  async lockRoute(id: string): Promise<LockedRoute> {
    const rows = await this.db.tx.$queryRaw<
      { id: string; name: string; is_active: boolean; vehicle_id: string | null }[]
    >`SELECT id, name, is_active, vehicle_id FROM public.transport_routes
        WHERE id = ${id}::uuid FOR UPDATE`;
    const r = rows[0];
    if (!r) throw new NotFoundException('Route not found');
    return { id: r.id, name: r.name, isActive: r.is_active, vehicleId: r.vehicle_id };
  }

  // ─────────────────────────── Stops ───────────────────────────

  /** POST /transport/routes/:id/stops (P2-5.4): at the end of the route. */
  async addStop(routeId: string, input: CreateTransportStop): Promise<TransportStopView> {
    const tx = this.db.tx;
    await this.lockRoute(routeId);
    const stops = await tx.transportStop.findMany({
      where: { routeId },
      select: { sortOrder: true },
    });
    if (stops.length >= TRANSPORT_LIMITS.stops) {
      throw apiError(409, 'TOO_MANY_STOPS', 'A route has at most this many stops', {
        limit: TRANSPORT_LIMITS.stops,
      });
    }
    const sortOrder = stops.reduce((max, s) => Math.max(max, s.sortOrder + 1), 0);
    const stop = await tx.transportStop.create({
      data: { tenantId: this.access.tenantId, routeId, ...input, sortOrder },
      select: STOP_SELECT,
    });
    await this.audit.record({
      entity: 'transport_stop',
      entityId: stop.id,
      action: 'CREATE',
      newValues: { routeId, ...input, sortOrder },
    });
    return { ...stop, riders: 0 };
  }

  /**
   * PATCH /transport/stops/:id (P2-5.4): details; turned off only with nobody on it (409
   * `STOP_IN_USE` with the count); turned on again at the end of the route.
   */
  async updateStop(id: string, input: UpdateTransportStop): Promise<TransportStopView> {
    const tx = this.db.tx;
    const head = await tx.transportStop.findUnique({ where: { id }, select: { routeId: true } });
    if (!head) throw new NotFoundException('Stop not found');
    // The route's row first, then the stop's (as every write here and an assignment take them).
    await this.lockRoute(head.routeId);
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public.transport_stops WHERE id = ${id}::uuid FOR UPDATE`;
    if (!rows[0]) throw new NotFoundException('Stop not found');
    const was = await tx.transportStop.findUniqueOrThrow({ where: { id }, select: STOP_SELECT });
    const data: Prisma.TransportStopUpdateInput = {};
    for (const [k, v] of Object.entries(input)) {
      if ((was as Record<string, unknown>)[k] !== v) (data as Record<string, unknown>)[k] = v;
    }
    if (input.isActive === false && was.isActive) {
      const count = await tx.transportAssignment.count({ where: { stopId: id, endedAt: null } });
      if (count > 0) {
        throw apiError(409, 'STOP_IN_USE', 'Students ride from this stop: move them first', {
          count,
        });
      }
    }
    if (input.isActive === true && !was.isActive) {
      const last = await tx.transportStop.aggregate({
        where: { routeId: head.routeId, isActive: true },
        _max: { sortOrder: true },
      });
      data.sortOrder = (last._max.sortOrder ?? -1) + 1;
    }
    if (Object.keys(data).length > 0) {
      await tx.transportStop.update({ where: { id }, data, select: { id: true } });
      await this.audit.record({
        entity: 'transport_stop',
        entityId: id,
        action: 'UPDATE',
        oldValues: Object.fromEntries(
          Object.keys(data).map((k) => [k, (was as Record<string, unknown>)[k] ?? null]),
        ) as Prisma.InputJsonObject,
        newValues: data as Prisma.InputJsonObject,
      });
    }
    const stop = await tx.transportStop.findUniqueOrThrow({ where: { id }, select: STOP_SELECT });
    const riders = await tx.transportAssignment.count({ where: { stopId: id, endedAt: null } });
    return { ...stop, riders };
  }

  /**
   * PUT /transport/routes/:id/stops/order (P2-5.4): the route's active stops in their new order,
   * each once (422 `STOP_ORDER`); those turned off follow them.
   */
  async orderStops(routeId: string, ids: string[]): Promise<TransportRouteListItem> {
    const tx = this.db.tx;
    await this.lockRoute(routeId);
    const stops = await tx.transportStop.findMany({
      where: { routeId },
      orderBy: STOP_ORDER,
      select: { id: true, isActive: true, sortOrder: true },
    });
    const active = stops.filter((s) => s.isActive);
    const problem = stopOrderProblem(
      ids,
      active.map((s) => s.id),
    );
    if (problem) {
      throw apiError(422, 'STOP_ORDER', 'Name every active stop of the route once', {
        field: 'ids',
      });
    }
    const order = [...ids, ...stops.filter((s) => !s.isActive).map((s) => s.id)];
    const was = new Map(stops.map((s) => [s.id, s.sortOrder]));
    for (const [i, id] of order.entries()) {
      if (was.get(id) !== i) {
        await tx.transportStop.update({
          where: { id },
          data: { sortOrder: i },
          select: { id: true },
        });
      }
    }
    await this.audit.record({
      entity: 'transport_route',
      entityId: routeId,
      action: 'UPDATE',
      oldValues: { stopOrder: active.map((s) => s.id) },
      newValues: { stopOrder: ids },
    });
    return this.route(routeId);
  }
}

export function stopView(
  s: Prisma.TransportStopGetPayload<{ select: typeof STOP_SELECT }>,
  counts: RiderCounts,
): TransportStopView {
  return { ...s, riders: counts.byStop.get(s.id) ?? 0 };
}

/** 409 `VEHICLE_FULL` with the counts (P2-5.6). */
export function vehicleFull(seats: number, riders: number, adding: number) {
  return apiError(409, 'VEHICLE_FULL', 'More riders than the vehicle has seats', {
    seats,
    riders,
    adding,
  });
}
