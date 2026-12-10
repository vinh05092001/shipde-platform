'use client';

import React from 'react';
import {
  Bar,
  BarChart as RechartsBarChart,
  type BarShapeProps,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCount } from './labels';
import type { ChartDay } from './todo';

/**
 * Local adaptation of the Tremor Raw BarChart v1.0 composition:
 * https://www.tremor.so/docs/visualizations/bar-chart (Apache-2.0).
 * One series: no legend, tooltip portal, or chart-specific injected stylesheet.
 */
function OrderBar({
  day,
  shape: { x, y, width, height },
}: {
  day: ChartDay;
  shape: BarShapeProps;
}) {
  const value = formatCount(day.count);
  const available = Math.max(width, 1);
  return (
    <g className="group" data-order-bar={day.date}>
      <title>{`${day.label} ${day.dayMonth}: ${value} đơn`}</title>
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={Math.min(4, height / 2)}
        fill={day.today ? 'var(--primary)' : 'var(--status-info-text)'}
        opacity={day.count === 0 ? 0.4 : 1}
      />
      <text
        x={x + width / 2}
        y={Math.max(y - 5, 12)}
        textAnchor="middle"
        textLength={value.length * 8 > available ? available : undefined}
        lengthAdjust="spacingAndGlyphs"
        fill={day.today ? 'var(--text-primary)' : 'var(--text-secondary)'}
        className={`pointer-events-none text-meta font-semibold tabular-nums ${day.today ? '' : 'opacity-0 group-hover:opacity-100'}`}
      >
        {value}
      </text>
    </g>
  );
}

export function OrdersTremorBarChart({ days }: { days: ChartDay[] }) {
  const max = Math.max(...days.map((day) => day.count), 1);
  return (
    <div aria-hidden="true" className="min-w-0 border-b border-(--border-strong)">
      <ResponsiveContainer width="100%" height={224} minWidth={0}>
        <RechartsBarChart
          accessibilityLayer={false}
          data={days}
          margin={{ top: 20, right: 0, bottom: 0, left: 0 }}
        >
          <XAxis dataKey="date" hide />
          <YAxis domain={[0, max]} hide />
          <Bar
            dataKey="count"
            isAnimationActive={false}
            minPointSize={2}
            maxBarSize={48}
            shape={(props: BarShapeProps) => {
              const day = days[props.index];
              return day ? <OrderBar day={day} shape={props} /> : <g />;
            }}
          />
        </RechartsBarChart>
      </ResponsiveContainer>
    </div>
  );
}
