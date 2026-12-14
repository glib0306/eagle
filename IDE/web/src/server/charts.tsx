// SVG charts: ring gauge, donut, line chart. No external chart library.
import React from 'react';

const COLORS: Record<string, string> = { blue: '#2f8cff', green: '#22d36b', purple: '#a065ff', yellow: '#f5c518', red: '#ff4d5e', cyan: '#2ad4e6', gray: '#5d7290', orange: '#ff8a2b' };
export const color = (c: string) => COLORS[c] || c;

// CPU / Memory / Disk ring gauges of a resources sample (values in %; a missing value shows as no data).
export function ResourceGauges(props: { res: { cpu?: number | null; memory?: number | null; disk?: number | null }; size: number }) {
  const v = (x: number | null | undefined) => (x === undefined ? null : x);
  return (
    <div className="gauges">
      <Ring value={v(props.res.cpu)} label="CPU" tone="blue" size={props.size} />
      <Ring value={v(props.res.memory)} label="Memory" tone="green" size={props.size} />
      <Ring value={v(props.res.disk)} label="Disk" tone="purple" size={props.size} />
    </div>
  );
}

export function Ring(props: { value: number | null; label: string; tone: string; size?: number; display?: React.ReactNode; max?: number }) {
  const size = props.size || 120;
  const r = size / 2 - 9;
  const c = 2 * Math.PI * r;
  const v = props.value === null ? 0 : Math.max(0, Math.min(1, props.value / (props.max || 100)));
  return (
    <div className="ring" style={{ width: size, height: size }}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="#132a4d" strokeWidth={9} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke={color(props.tone)} strokeWidth={9} fill="none" strokeLinecap="round"
          strokeDasharray={c * v + ' ' + c} transform={'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')'} style={{ filter: 'drop-shadow(0 0 6px ' + color(props.tone) + ')', transition: 'stroke-dasharray .6s' }} />
      </svg>
      <div className="ring-text">
        <div className="ring-value">{props.display !== undefined ? props.display : props.value === null ? '—' : Math.round(props.value) + '%'}</div>
        <div className="ring-label">{props.label}</div>
      </div>
    </div>
  );
}

export function Donut(props: { segments: Array<{ value: number; tone: string; label: string }>; center: React.ReactNode; sub: string; size?: number }) {
  const size = props.size || 170;
  const r = size / 2 - 14;
  const c = 2 * Math.PI * r;
  const total = props.segments.reduce((a, s) => a + s.value, 0);
  let acc = 0;
  return (
    <div className="donut-wrap">
      <div className="ring" style={{ width: size, height: size }}>
        <svg width={size} height={size}>
          <circle cx={size / 2} cy={size / 2} r={r} stroke="#132a4d" strokeWidth={18} fill="none" />
          {total > 0 && props.segments.filter((s) => s.value > 0).map((s, i) => {
            const len = (s.value / total) * c;
            const el = <circle key={i} cx={size / 2} cy={size / 2} r={r} stroke={color(s.tone)} strokeWidth={18} fill="none"
              strokeDasharray={Math.max(0, len - 2) + ' ' + c} strokeDashoffset={-acc} transform={'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')'} />;
            acc += len;
            return el;
          })}
        </svg>
        <div className="ring-text"><div className="ring-value big">{props.center}</div><div className="ring-label">{props.sub}</div></div>
      </div>
      <div className="legend">
        {props.segments.map((s) => (
          <div key={s.label} className="legend-row"><span className="legend-dot" style={{ background: color(s.tone) }} /><span>{s.label}</span><strong>{s.value.toLocaleString()}</strong></div>
        ))}
      </div>
    </div>
  );
}

export interface Series { name: string; tone: string; points: Array<{ x: number; y: number | null }> }

export function LineChart(props: { series: Series[]; height?: number; yMax?: number; yLabel?: (v: number) => string; xLabel?: (v: number) => string; area?: boolean }) {
  const W = 760; const H = props.height || 230; const L = 46; const R = 14; const T = 14; const B = 28;
  const all = props.series.reduce((a, s) => a.concat(s.points), [] as Array<{ x: number; y: number | null }>);
  const ys = all.map((p) => p.y).filter((v): v is number => v !== null);
  const xs = all.map((p) => p.x);
  if (!xs.length) return <div className="empty" style={{ height: H }}>No data yet</div>;
  const xMin = Math.min.apply(null, xs); const xMax = Math.max.apply(null, xs);
  const yMax = props.yMax !== undefined ? props.yMax : Math.max(1, Math.ceil((Math.max.apply(null, ys.length ? ys : [1]) * 1.15)));
  const sx = (x: number) => L + (xMax === xMin ? 0.5 : (x - xMin) / (xMax - xMin)) * (W - L - R);
  const sy = (y: number) => T + (1 - y / yMax) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * yMax);
  const xt = [0, 0.25, 0.5, 0.75, 1].map((f) => xMin + f * (xMax - xMin));
  return (
    <svg className="linechart" viewBox={'0 0 ' + W + ' ' + H} preserveAspectRatio="none" style={{ height: H }}>
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} stroke="#17345e" strokeDasharray="3 4" />
          <text x={L - 8} y={sy(t) + 4} textAnchor="end">{props.yLabel ? props.yLabel(t) : Math.round(t)}</text>
        </g>
      ))}
      {xt.map((x, i) => <text key={i} x={sx(x)} y={H - 8} textAnchor="middle">{props.xLabel ? props.xLabel(x) : Math.round(x)}</text>)}
      {props.series.map((s) => {
        const pts = s.points.filter((p) => p.y !== null) as Array<{ x: number; y: number }>;
        if (!pts.length) return null;
        const d = pts.map((p, i) => (i ? 'L' : 'M') + sx(p.x).toFixed(1) + ' ' + sy(p.y).toFixed(1)).join(' ');
        const area = d + ' L' + sx(pts[pts.length - 1].x).toFixed(1) + ' ' + sy(0) + ' L' + sx(pts[0].x).toFixed(1) + ' ' + sy(0) + ' Z';
        return (
          <g key={s.name}>
            {props.area && <path d={area} fill={color(s.tone)} opacity={0.12} />}
            <path d={d} fill="none" stroke={color(s.tone)} strokeWidth={2.2} style={{ filter: 'drop-shadow(0 0 4px ' + color(s.tone) + ')' }} />
            {pts.length < 40 && pts.map((p, i) => <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={3} fill={color(s.tone)} />)}
          </g>
        );
      })}
    </svg>
  );
}

export function ChartLegend({ items }: { items: Array<{ label: string; tone: string }> }) {
  return <div className="chart-legend">{items.map((i) => <span key={i.label}><i style={{ background: color(i.tone) }} />{i.label}</span>)}</div>;
}
