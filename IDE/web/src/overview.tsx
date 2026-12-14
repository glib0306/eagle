// Shared pieces of the Business Project and Business Package overview pages: colored action cards,
// module tiles with counts, a timeline (Gantt) drawn from real timestamps and progress bars.
import { Icon } from '@shared/icons';
import { fmtTime } from './ui';

export interface ActionCard { icon: string; color: string; title: string; sub: string; run(): void; disabled?: boolean; hint?: string }
export function ActionCards({ cards }: { cards: ActionCard[] }) {
  return (
    <div className="action-cards">
      {cards.map((c) => (
        <button key={c.title} className={'action-card ' + c.color} disabled={c.disabled} title={c.disabled ? c.hint || 'Not allowed' : c.sub} onClick={c.run}>
          <span className="ac-icon"><Icon name={c.icon} size={24} /></span><span><b>{c.title}</b><small>{c.sub}</small></span>
        </button>
      ))}
    </div>
  );
}

export interface ModuleTile { icon: string; color: string; label: string; count: number; sub?: string; run?(): void }
export function ModuleTiles({ tiles }: { tiles: ModuleTile[] }) {
  return (
    <div className="module-tiles">
      {tiles.map((t) => (
        <button key={t.label} className={'module-tile ' + t.color + (t.count ? '' : ' empty')} onClick={t.run} disabled={!t.run}>
          <span className="mt-head"><Icon name={t.icon} size={20} /><b>{t.label}</b></span>
          <span className="mt-foot"><small>{t.sub || (t.count ? t.count + ' item' + (t.count === 1 ? '' : 's') : 'none yet')}</small>{t.count ? <Icon name="checkCircle" size={15} className="c-green" /> : null}</span>
        </button>
      ))}
    </div>
  );
}

// One bar per row from `start` to `end`; rows without dates are listed but not drawn.
export interface TimelineRow { label: string; start: string | null; end: string | null; color: string; detail?: string }
export function Timeline({ rows }: { rows: TimelineRow[] }) {
  const ms = (s: string | null) => (s ? new Date(s).getTime() : NaN);
  const dated = rows.filter((r) => !isNaN(ms(r.start)));
  if (!dated.length) return <div className="dim pad">Nothing to show yet: the timeline is drawn from when designs were created and last changed.</div>;
  const t0 = Math.min(...dated.map((r) => ms(r.start)));
  let t1 = Math.max(...dated.map((r) => Math.max(ms(r.start), isNaN(ms(r.end)) ? ms(r.start) : ms(r.end))));
  const DAY = 86400000;
  if (t1 - t0 < DAY) t1 = t0 + DAY;
  // Up to 8 equal columns labelled by date.
  const cols = 8; const step = (t1 - t0) / cols;
  const W = 100; const pct = (t: number) => ((t - t0) / (t1 - t0)) * W;
  const day = (t: number) => { const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate(); };
  return (
    <div className="timeline">
      <div className="tl-row tl-head"><span /><div className="tl-track">{Array.from({ length: cols }, (_, i) => <i key={i} style={{ left: (i / cols) * 100 + '%', width: 100 / cols + '%' }}>{day(t0 + step * i + step / 2)}</i>)}</div></div>
      {rows.map((r) => {
        const a = ms(r.start); const b = isNaN(ms(r.end)) ? a : ms(r.end);
        return (
          <div key={r.label} className="tl-row">
            <span>{r.label}</span>
            <div className="tl-track">
              {Array.from({ length: cols - 1 }, (_, i) => <em key={i} style={{ left: ((i + 1) / cols) * 100 + '%' }} />)}
              {!isNaN(a) ? <b style={{ left: pct(a) + '%', width: Math.max(1.5, pct(b) - pct(a)) + '%', background: r.color }} title={r.label + ': ' + fmtTime(r.start) + (r.end && r.end !== r.start ? ' → ' + fmtTime(r.end) : '') + (r.detail ? ' · ' + r.detail : '')} /> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ProgressRows({ rows }: { rows: { label: string; value: number; color: string; text?: string }[] }) {
  return (
    <div className="progress-rows">
      {rows.map((r) => (
        <div key={r.label} className="meter"><span>{r.label}</span><div className="track"><i style={{ width: Math.max(0, Math.min(100, r.value)) + '%', background: r.color }} /></div><b>{r.text || Math.round(r.value) + '%'}</b></div>
      ))}
    </div>
  );
}

export function QuickActions({ actions }: { actions: { icon: string; label: string; run(): void; disabled?: boolean; title?: string }[] }) {
  return (
    <div className="quick-actions">
      {actions.map((a) => <button key={a.label} disabled={a.disabled} title={a.title || a.label} onClick={a.run}><Icon name={a.icon} size={22} /><span>{a.label}</span></button>)}
    </div>
  );
}

// Earliest and latest of a list of timestamps.
export function span(dates: (string | null | undefined)[]): { start: string | null; end: string | null } {
  const v = dates.filter(Boolean).map((d) => new Date(d as string).getTime()).filter((n) => !isNaN(n));
  if (!v.length) return { start: null, end: null };
  return { start: new Date(Math.min(...v)).toISOString(), end: new Date(Math.max(...v)).toISOString() };
}

