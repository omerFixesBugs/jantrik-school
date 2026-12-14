/*
 * The owner's and admin's overview, past its first screen's frame (the hero and the KPI tiles in
 * the page): today's line, the KPI tiles' mini charts, the panels under the figures. One chunk,
 * which the dashboard page asks for as the overview's first requests go out (next/dynamic), so
 * the other roles' dashboards carry none of it and the overview gets it in one piece.
 */
export { AttendanceTrend, TodayAbsentees, TodayBoard } from './attendance-overview';
export { InsightText } from './insight';
export { AttentionCard, StudentsByClass, TermTimeline } from './principal';
export { HalfGauge, HatchedColumns } from '@/components/story-charts';
