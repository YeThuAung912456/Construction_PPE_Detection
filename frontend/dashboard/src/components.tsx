import { Activity, ArrowDownRight, ArrowUpRight, Camera as CameraIcon, CircleAlert, HardHat, ShieldCheck, VideoOff, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Camera, Incident, Period, SiteData } from './types';

export const dateLabel = (value: string, timezone = 'UTC') =>
  new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: timezone }).format(new Date(value));
export const timeLabel = (value: string, timezone: string) =>
  new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(value));

export function Dialog({ title, close, children, closeOnBackdrop = false, className }: {
  title: string; close: () => void; children: ReactNode; closeOnBackdrop?: boolean; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog className={className} ref={ref} onCancel={event => { event.preventDefault(); close(); }} aria-label={title}
    onClick={closeOnBackdrop ? event => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) close();
    } : undefined}>
    <div className="dialog-head"><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={close}><X size={21} /></button></div>
    {children}
  </dialog>;
}

export function Notifications({ incidents, cameras, timezone, close }: {
  incidents: Incident[]; cameras: Camera[]; timezone: string; close: () => void;
}) {
  const format = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: timezone });
  return <Dialog title="Notifications" close={close} closeOnBackdrop className="notification-drawer">
    <div className="notification-list">
      {!incidents.length && !cameras.length && <p>No active notifications.</p>}
      {incidents.map(incident => <p key={incident.id}><CircleAlert size={18} />
        <span><strong>{incident.violation}</strong><small>
          <time dateTime={incident.occurredAt}>{format.format(new Date(incident.occurredAt))}</time> Â· {incident.severity} severity
        </small></span>
      </p>)}
      {cameras.map(camera => <p key={camera.id}><CameraIcon size={18} />
        <span><strong>{camera.name} is offline</strong><small>{camera.lastSeenAt
          ? <>Last seen <time dateTime={camera.lastSeenAt}>{format.format(new Date(camera.lastSeenAt))}</time></>
          : 'Last seen unavailable'}</small></span>
      </p>)}
    </div>
  </Dialog>;
}

export function Badge({ value }: { value: string }) {
  return <span className={'badge badge-' + value.toLowerCase()}><i />{value}</span>;
}

export function CameraFeed({ camera, onOneView }: { camera: Camera; onOneView?: () => void }) {
  const stream = camera.status === 'Maintenance' ? null : camera.streamUrl;
  const [failedPoster, setFailedPoster] = useState<string>();
  const poster = camera.status === 'Online' && camera.posterUrl !== failedPoster ? camera.posterUrl : null;
  return <article className="feed" aria-label={camera.name}
    tabIndex={onOneView ? 0 : undefined}
    aria-description={onOneView ? 'Double-click or press Enter for One View' : undefined}
    onDoubleClick={onOneView && (event => {
      if (event.target instanceof Element && event.target.closest('button')) return;
      event.preventDefault();
      onOneView();
    })}
    onKeyDown={onOneView && (event => {
      if (event.target !== event.currentTarget || event.key !== 'Enter') return;
      event.preventDefault();
      onOneView();
    })}>
    <div className="feed-image">
      {poster && !stream && <img src={poster} onError={() => setFailedPoster(poster)} alt={camera.name + ' camera preview'} />}
      {stream && <StreamVideo key={stream} url={stream} poster={camera.posterUrl} name={camera.name} />}
      {!poster && !stream && <div className="feed-placeholder"><VideoOff size={23} />Feed unavailable</div>}
      <span className="feed-status" data-status={camera.status} role="img" aria-label={camera.status} title={camera.status} />
    </div>
    <div className="feed-caption"><strong title={camera.name}>{camera.name}</strong></div>
  </article>;
}

function StreamVideo({ url, poster, name }: { url: string; poster: Camera['posterUrl']; name: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (!url.split('?')[0].endsWith('.m3u8') || element.canPlayType('application/vnd.apple.mpegurl')) {
      element.src = url;
      return () => { element.removeAttribute('src'); element.load(); };
    }
    let disposed = false;
    let dispose: (() => void) | undefined;
    void import('hls.js/light').then(({ default: Hls }) => {
      if (disposed) return;
      if (!Hls.isSupported()) { setFailed(true); return; }
      const hls = new Hls();
      dispose = () => hls.destroy();
      hls.on(Hls.Events.ERROR, (_event, error) => { if (error.fatal) setFailed(true); });
      hls.loadSource(url);
      hls.attachMedia(element);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; dispose?.(); };
  }, [url, attempt, failed]);

  if (failed) return <div className="feed-placeholder"><VideoOff size={22} />Stream unavailable
    <button className="button small" onClick={() => { setFailed(false); retry(value => value + 1); }}>Retry stream</button>
  </div>;
  return <video ref={video} poster={poster || undefined} aria-label={name + ' live stream'} onError={() => setFailed(true)} controls muted playsInline />;
}

export function PeriodSelect({ period, onChange }: { period: Period; onChange: (period: Period) => void }) {
  return <select aria-label="Reporting period" value={period} onChange={event => onChange(Number(event.target.value) as Period)}>
    <option value={7}>Last 7 days</option><option value={14}>Last 14 days</option><option value={30}>Last 30 days</option>
  </select>;
}

export function MetricCards({ data }: { data: SiteData }) {
  const current = data.history.at(-1);
  const previous = data.history.at(-2);
  const online = data.cameras.filter(camera => camera.status === 'Online').length;
  const difference = (value?: number, prior?: number, suffix = '') => {
    if (value === undefined || prior === undefined) return null;
    const delta = Number((value - prior).toFixed(1));
    const Icon = delta >= 0 ? ArrowUpRight : ArrowDownRight;
    return <><b className={delta >= 0 ? 'trend-up' : 'trend-down'}><Icon size={14} />{delta > 0 ? '+' : ''}{delta}{suffix}</b> vs. previous day</>;
  };
  const metrics = [
    { label: 'PPE compliance', value: current?.compliance == null ? 'â€”' : current.compliance + '%', icon: ShieldCheck, color: 'green', note: difference(current?.compliance ?? undefined, previous?.compliance ?? undefined, ' pp') },
    { label: 'Detection events today', value: current?.violations ?? 'â€”', icon: CircleAlert, color: 'orange', note: <><b className="trend-down">{data.incidents.filter(row => row.status === 'Open').length} open</b> incidents in queue</> },
    { label: 'Active cameras', value: online, total: '/ ' + data.cameras.length, icon: CameraIcon, color: 'blue', note: <><i className="dot" />{data.cameras.length - online} unavailable</> },
    { label: 'Worker observations', value: current?.workers ?? 'â€”', icon: HardHat, color: 'purple', note: difference(current?.workers, previous?.workers) },
  ];
  return <div className="metrics">{metrics.map(({ label, value, total, icon: Icon, color, note }) =>
    <article className="metric" key={label}><span className={'metric-icon ' + color}><Icon size={20} /></span><div className="metric-label">{label}</div>
      <div className="metric-value">{value} <span>{total}</span></div><div className="metric-note">{note}</div></article>)}</div>;
}

export function ComplianceChart({ history, period, onChange }: { history: SiteData['history']; period: Period; onChange: (value: Period) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const days = useMemo(() => history.slice(-period).flatMap(day => day.compliance == null ? [] : [{ ...day, compliance: day.compliance }]), [history, period]);
  const values = useMemo(() => days.map(day => day.compliance), [days]);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    function draw() {
      if (!element || !context) return;
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      element.width = width * ratio;
      element.height = height * ratio;
      context.scale(ratio, ratio);
      const chart = { left: 42, right: width - 16, top: 13, bottom: height - 28 };
      const minimum = Math.min(80, Math.floor(Math.min(...values) / 5) * 5);
      const y = (value: number) => chart.bottom - (value - minimum) / (100 - minimum) * (chart.bottom - chart.top);
      const x = (index: number) => chart.left + ((chart.right - chart.left) * index / Math.max(1, days.length - 1));
      context.font = '12px system-ui';
      context.fillStyle = '#a9b5bd';
      context.textBaseline = 'middle';
      for (let index = 0; index <= 4; index++) {
        const tick = 100 - (100 - minimum) * index / 4;
        const position = y(tick);
        context.fillText(Math.round(tick) + '%', 0, position);
        context.strokeStyle = '#333c43';
        context.beginPath(); context.moveTo(chart.left, position); context.lineTo(chart.right, position); context.stroke();
      }
      if (!days.length) return;
      const ticks = Math.min(width < 430 ? 4 : 7, days.length);
      context.textAlign = 'center';
      for (let index = 0; index < ticks; index++) {
        const day = Math.round(index * (days.length - 1) / Math.max(1, ticks - 1));
        context.fillText(dateLabel(days[day].date), Math.min(width - 22, x(day)), height - 8);
      }
      const gradient = context.createLinearGradient(0, chart.top, 0, chart.bottom);
      gradient.addColorStop(0, '#6bd8c154'); gradient.addColorStop(1, '#6bd8c100');
      context.beginPath();
      values.forEach((value, index) => index ? context.lineTo(x(index), y(value)) : context.moveTo(x(index), y(value)));
      context.lineTo(x(days.length - 1), chart.bottom); context.lineTo(x(0), chart.bottom); context.closePath();
      context.fillStyle = gradient; context.fill();
      context.beginPath();
      values.forEach((value, index) => index ? context.lineTo(x(index), y(value)) : context.moveTo(x(index), y(value)));
      context.strokeStyle = '#6bd8c1'; context.lineWidth = 2.5; context.lineJoin = 'round'; context.stroke();
      if (period === 7 || values.length === 1) values.forEach((value, index) => {
        context.beginPath(); context.arc(x(index), y(value), 3.5, 0, Math.PI * 2);
        context.fillStyle = '#1e252a'; context.fill(); context.stroke();
      });
    }
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    draw();
    return () => observer.disconnect();
  }, [days, values, period]);

  return <section className="panel chart">
    <div className="panel-head"><div><h2>PPE compliance trend</h2><p>Share of worker observations with required PPE</p></div><PeriodSelect period={period} onChange={onChange} /></div>
    {days.length ? <canvas ref={canvas} role="img" aria-label={'Daily PPE compliance. ' + days.map(day => dateLabel(day.date) + ' ' + day.compliance + '%').join(', ')} /> :
      <div className="empty">No compliance data for this period.</div>}
    <div className="chart-legend"><Activity size={15} /> PPE compliance</div>
  </section>;
}

export function IncidentTable({ rows, data, onAction, busy }: { rows: Incident[]; data: SiteData; onAction?: (incident: Incident) => void; busy?: boolean }) {
  const [selected, setSelected] = useState<Incident>();
  const [failed, setFailed] = useState(false);
  return <><div className="table-scroll" tabIndex={0} role="region" aria-label="Detection event records"><table>
    <thead><tr><th scope="col">Incident</th><th scope="col">Camera</th><th scope="col">Detected</th><th scope="col">Severity</th><th scope="col">Status</th>{onAction && <th scope="col">Action</th>}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.id}>
      <td><strong>{row.violation}</strong><small>{row.imageUrl ? <button type="button" className="evidence-link" onClick={() => { setFailed(false); setSelected(row); }}>View snapshot<span className="sr-only">{' for incident ' + row.id}</span></button> : row.id}</small></td>
      <td>{data.cameras.find(camera => camera.id === row.cameraId)?.name ?? 'Camera unavailable'}</td>
      <td>{dateLabel(row.occurredAt, data.settings.timezone)} Â· {timeLabel(row.occurredAt, data.settings.timezone)}</td>
      <td><Badge value={row.severity} /></td><td><Badge value={row.status} /></td>
      {onAction && <td><button className="button small" disabled={busy} onClick={() => onAction(row)}>{row.status === 'Open' ? 'Resolve' : 'Reopen'}<span className="sr-only">{' ' + row.id}</span></button></td>}
    </tr>)}</tbody>
  </table>{!rows.length && <p className="empty">No matching incidents.</p>}</div>
    {selected?.imageUrl && <Dialog title={selected.violation} close={() => setSelected(undefined)}>
      <div className="evidence-preview">
        {failed ? <p className="empty" role="status">Snapshot unavailable.</p> :
          <img src={selected.imageUrl} alt={selected.violation + ' incident snapshot'} onError={() => setFailed(true)} />}
        <div className="evidence-meta">
          <span>{data.cameras.find(camera => camera.id === selected.cameraId)?.name ?? 'Camera unavailable'}</span>
          <time dateTime={selected.occurredAt}>{dateLabel(selected.occurredAt, data.settings.timezone)} Â· {timeLabel(selected.occurredAt, data.settings.timezone)}</time>
          <Badge value={selected.severity} />
        </div>
      </div>
    </Dialog>}
  </>;
}
