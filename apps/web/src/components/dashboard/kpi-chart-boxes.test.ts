import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HalfGauge, HatchedColumns } from '@/components/story-charts';
import {
  KPI_COLUMNS_CLASS,
  KPI_COLUMNS_HEIGHT,
  KPI_GAUGE_SIZE,
  KpiColumnsBox,
  KpiGaugeBox,
} from './kpi-chart-boxes';

// The KPI tiles' mini charts load after the page; the box holding their place until then must
// be their size, or the tile moves when they come (the dashboard's no-layout-jump rule).

const html = (type: () => unknown, props: object = {}) =>
  renderToStaticMarkup(createElement(type as never, props));
/** The first element's width and height in px, from its inline style. */
function size(markup: string): { width?: number; height?: number } {
  const style = /style="([^"]*)"/.exec(markup)?.[1] ?? '';
  const px = (name: string) => {
    const m = new RegExp(`(?:^|;)${name}:(\\d+(?:\\.\\d+)?)px`).exec(style);
    return m ? Number(m[1]) : undefined;
  };
  return { width: px('width'), height: px('height') };
}

describe('the KPI tiles’ chart boxes', () => {
  it('the gauge box is the half gauge’s size', () => {
    const gauge = html(HalfGauge as never, {
      value: 3,
      max: 4,
      display: '75%',
      label: 'registers',
      size: KPI_GAUGE_SIZE,
    });
    expect(size(gauge)).toEqual({ width: KPI_GAUGE_SIZE, height: expect.any(Number) });
    expect(size(html(KpiGaugeBox))).toEqual(size(gauge));
    expect(html(KpiGaugeBox)).toContain('shrink-0');
  });

  it('the columns box is as tall and as wide as the decorative columns', () => {
    const columns = html(HatchedColumns as never, {
      decorative: true,
      height: KPI_COLUMNS_HEIGHT,
      title: 'present',
      className: KPI_COLUMNS_CLASS,
      items: [
        { key: 'a', label: 'a', value: 90, display: '90%' },
        { key: 'b', label: 'b', value: null, display: '' },
      ],
    });
    // Decorative: no value or label text, so the list is its columns' height.
    expect(columns).not.toMatch(/<span[^>]*>[^<]+</);
    expect(columns).toContain(`style="height:${KPI_COLUMNS_HEIGHT}px"`);
    expect(columns).toMatch(new RegExp(`<ul[^>]*class="[^"]*${KPI_COLUMNS_CLASS}"`));
    const box = html(KpiColumnsBox);
    expect(size(box)).toEqual({ height: KPI_COLUMNS_HEIGHT });
    expect(box).toContain(`class="${KPI_COLUMNS_CLASS}"`);
  });
});
