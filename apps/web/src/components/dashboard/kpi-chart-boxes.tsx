/*
 * The overview's KPI tiles carry mini charts (story-charts.tsx) beside their figures. The charts
 * load on their own, beside the figures' data; until they are in, an empty box of their size holds
 * their place, so nothing in the tile moves when they come (kpi-chart-boxes.test.ts).
 */

/** The last 7 days' columns beside "present today": their height and width. */
export const KPI_COLUMNS_HEIGHT = 40;
// 80 px fits beside a two-digit figure in a five-tile row at 1280.
export const KPI_COLUMNS_CLASS = 'w-20 2xl:w-24';

/** The half gauges beside the registers and SMS figures: their size. */
export const KPI_GAUGE_SIZE = 72;

/** HatchedColumns (decorative, KPI_COLUMNS_HEIGHT) until its code is in. */
export function KpiColumnsBox() {
  return <div aria-hidden className={KPI_COLUMNS_CLASS} style={{ height: KPI_COLUMNS_HEIGHT }} />;
}

/** HalfGauge (KPI_GAUGE_SIZE) until its code is in: as wide, and half as tall plus its caps. */
export function KpiGaugeBox() {
  return (
    <div
      aria-hidden
      className="shrink-0"
      style={{ width: KPI_GAUGE_SIZE, height: KPI_GAUGE_SIZE / 2 + 6 }}
    />
  );
}
