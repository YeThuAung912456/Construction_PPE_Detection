import { Camera as CameraIcon, Download, Grid2x2, Layers3, Plus, Search, Video } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { Badge, CameraFeed, ComplianceChart, dateLabel, Dialog, IncidentTable, MetricCards } from './components';
import type { Camera, Incident, Period, Settings, SiteData } from './types';

export function Overview({ data, navigate, onOpen, period, setPeriod }: {
  data: SiteData; navigate: (page: 'live' | 'incidents') => void; onOpen: (camera: Camera) => void;
  period: Period; setPeriod: (period: Period) => void;
}) {
  return <>
    <MetricCards data={data} />
    <div className="analytics">
      <ComplianceChart history={data.history} period={period} onChange={setPeriod} />
      <section className="panel distribution">
        <div className="panel-head"><h2>Violation breakdown</h2></div>
        <Breakdown data={data} period={period} />
      </section>
    </div>
    <section className="panel feed-panel">
      <div className="panel-head"><h2>Camera overview</h2><button className="button" onClick={() => navigate('live')}><Video size={16} /> View cameras</button></div>
      {data.cameras.length ? <div className="feed-grid">{data.cameras.slice(0, 3).map(camera => <CameraFeed key={camera.id} camera={camera} onOpen={() => onOpen(camera)} />)}</div> : <p className="empty">No cameras have been added.</p>}
    </section>
    <section className="panel">
      <div className="panel-head"><h2>Recent PPE incidents</h2><button className="button" onClick={() => navigate('incidents')}>View incidents</button></div>
      <IncidentTable rows={data.incidents.slice(0, 4)} data={data} />
    </section>
  </>;
}

function Breakdown({ data, period }: { data: SiteData; period: Period }) {
  const days = data.history.slice(-period);
  const first = days[0]?.date;
  const last = days.at(-1)?.date;
  const dateFormatter = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: data.settings.timezone });
  const counts = new Map<string, number>();
  if (first && last) for (const incident of data.incidents) {
    const parts = dateFormatter.formatToParts(new Date(incident.occurredAt));
    const day = ['year', 'month', 'day'].map(part => parts.find(value => value.type === part)?.value).join('-');
    if (day >= first && day <= last) counts.set(incident.violation, (counts.get(incident.violation) ?? 0) + 1);
  }
  const breakdown = [...counts].sort((a, b) => b[1] - a[1]);
  const total = breakdown.reduce((sum, [, count]) => sum + count, 0);
  const colors = ['#ec772d', '#f2a15c', '#f6c499', '#c79b74'];
  let offset = 0;
  const stops = breakdown.map(([, count], index) => {
    const start = offset;
    offset += count / total * 100;
    return colors[index % colors.length] + ' ' + start + '% ' + offset + '%';
  });
  return <>
    <div className="donut" style={{ background: total ? 'conic-gradient(' + stops.join(',') + ')' : '#edf0f4' }}><div><strong>{total}</strong><small>Incidents logged</small></div></div>
    <div className="breakdown-list">{breakdown.map(([label, count], index) => <div key={label}><i style={{ background: colors[index % colors.length] }} /><span>{label}</span><b>{count}</b></div>)}
      {!total && <p className="empty">No incidents in this period.</p>}
    </div>
  </>;
}

function StatusFilter({ value, change, options }: { value: string; change: (value: string) => void; options: string[] }) {
  return <select aria-label="Filter by status" value={value} onChange={event => change(event.target.value)}>
    <option value="">All statuses</option>{options.map(option => <option key={option}>{option}</option>)}
  </select>;
}

export function LivePage({ cameras, onOpen }: { cameras: Camera[]; onOpen: (camera: Camera) => void }) {
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [showGrid, setShowGrid] = useState(false);
  const search = query.trim().toLowerCase();
  const rows = cameras.filter(camera => (!status || camera.status === status)
    && [camera.name, camera.id, camera.zone].some(value => value.toLowerCase().includes(search)));
  const selected = rows.find(camera => camera.id === selectedId)
    ?? rows.find(camera => camera.status === 'Online') ?? rows[0];

  return <div className="live-layout">
    <section className="panel live-list" aria-label="Cameras">
      <div className="live-filters">
        <label className="search"><Search size={16} /><input aria-label="Search cameras" placeholder="Search cameras" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <div className="live-filter-row">
          <StatusFilter value={status} change={setStatus} options={['Online', 'Offline', 'Maintenance']} />
          <button type="button" className="button" aria-label="Camera grid" title="Camera grid"
            aria-pressed={showGrid} onClick={() => setShowGrid(open => !open)}><Grid2x2 size={16} /></button>
        </div>
      </div>
      {rows.length ? <ul className="camera-list">{rows.map(camera => <li key={camera.id}>
        <button type="button" aria-pressed={!showGrid && selected?.id === camera.id} onClick={() => { setSelectedId(camera.id); setShowGrid(false); }}>
          <span><strong>{camera.name}</strong><small>{camera.id}</small></span>
          <Badge value={camera.status} />
        </button>
      </li>)}</ul> : <p className="empty">No matching cameras.</p>}
    </section>
    {selected && <section className="live-feed" aria-label={showGrid ? 'Camera grid' : selected.name}>
      {showGrid ? <div className="feed-grid">{rows.map(camera =>
        <CameraFeed key={camera.id} camera={camera} onOpen={() => onOpen(camera)} />)}</div>
        : <CameraFeed key={selected.id} camera={selected} onOpen={() => onOpen(selected)} />}
    </section>}
  </div>;
}

export function CameraPage({ data, add, update, busy, admin }: {
  data: SiteData; add: (camera: Pick<Camera, 'name' | 'zone'> & Partial<Pick<Camera, 'modelId'>>) => Promise<boolean>;
  update: (id: string, change: Partial<Pick<Camera, 'status' | 'modelId'>>) => void; busy: boolean; admin: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState('');
  const rows = data.cameras.filter(camera => !status || status === camera.status);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name')).trim();
    const zone = String(fields.get('zone')).trim();
    if (!name || !zone) return;
    if (await add({ name, zone, ...(admin && { modelId: String(fields.get('modelId')) || null }) })) setAdding(false);
  }
  return <section className="panel">
    <div className="panel-head"><div className="actions">
      <StatusFilter value={status} change={setStatus} options={['Online', 'Offline', 'Maintenance']} />
      <button className="button primary" onClick={() => setAdding(true)}><Plus size={17} /> Add camera</button>
    </div></div>
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Camera inventory"><table>
      <thead><tr>{['Camera', 'Zone', 'Status', 'Assigned model', 'Availability'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(camera => <tr key={camera.id}><td><strong>{camera.name}</strong><small>{camera.id}</small></td><td>{camera.zone}</td><td><Badge value={camera.status} /></td>
        <td>{camera.streamUrl || !admin ? (data.models.find(model => model.id === camera.modelId)?.name ?? 'Unassigned') :
          <select disabled={busy} aria-label={'Assigned model for ' + camera.name} value={camera.modelId ?? ''} onChange={event => update(camera.id, { modelId: event.target.value || null })}>
          <option value="">Unassigned</option>{data.models.map(model => <option key={model.id} value={model.id}>{model.name} {model.version}</option>)}
        </select>}</td>
        <td><select disabled={busy} aria-label={'Availability for ' + camera.name} value={camera.status} onChange={event => update(camera.id, { status: event.target.value as Camera['status'] })}>
          <option>Online</option><option>Offline</option><option>Maintenance</option>
        </select></td></tr>)}</tbody>
    </table>{!rows.length && <p className="empty">No matching cameras.</p>}</div>
    {adding && <Dialog title="Add camera" close={() => setAdding(false)}><form className="form" onSubmit={submit}>
      <p>Register the camera in the inventory. Live streams are configured in the deployment.</p>
      <label>Camera name<input name="name" required maxLength={80} pattern=".*\S.*" placeholder="e.g. North Gate" /></label>
      <label>Zone<input name="zone" required maxLength={80} pattern=".*\S.*" placeholder="e.g. Site Entrance" /></label>
      {admin && <label>Detection model<select name="modelId"><option value="">Unassigned</option>{data.models.map(model => <option key={model.id} value={model.id}>{model.name} {model.version}</option>)}</select></label>}
      <button type="submit" className="button primary" disabled={busy}><CameraIcon size={17} /> Add camera</button>
    </form></Dialog>}
  </section>;
}

export function IncidentsPage({ data, update, busy }: { data: SiteData; update: (incident: Incident) => void; busy: boolean }) {
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const rows = data.incidents.filter(row => (!status || row.status === status) && [row.id, row.violation, data.cameras.find(camera => camera.id === row.cameraId)?.name].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="panel">
    <div className="panel-head">
      <div className="actions"><label className="search"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search incidents" aria-label="Search incidents" /></label>
      <StatusFilter value={status} change={setStatus} options={['Open', 'Resolved']} /></div>
    </div><IncidentTable data={data} rows={rows} onAction={update} busy={busy} />
  </section>;
}

export function ReportsPage({ data, period, setPeriod }: { data: SiteData; period: Period; setPeriod: (period: Period) => void }) {
  const rows = data.history.slice(-period);
  function download() {
    const csv = ['Date,PPE compliance (%),Violations,Worker observations', ...rows.map(row => [row.date, row.compliance, row.violations, row.workers].join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'ppe-safety-report-' + period + '-days.csv'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <><ComplianceChart history={data.history} period={period} onChange={setPeriod} />
    <section className="panel"><div className="panel-head"><button className="button primary" onClick={download} disabled={!rows.length}><Download size={17} /> Export CSV</button></div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Daily safety report"><table>
        <thead><tr>{['Date', 'PPE compliance', 'Violations', 'Worker observations'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{[...rows].reverse().map(row => <tr key={row.date}><td>{dateLabel(row.date)}</td><td>{row.compliance == null ? '—' : row.compliance + '%'}</td><td>{row.violations}</td><td>{row.workers}</td></tr>)}</tbody>
      </table>{!rows.length && <p className="empty">No reports for this period.</p>}</div>
    </section></>;
}

export function ModelsPage({ data, select, busy }: { data: SiteData; select?: (modelId: string) => void; busy: boolean }) {
  return <div className="model-grid">{data.models.map(model => <article className="panel model" key={model.id}>
    <div className="model-head"><span className="metric-icon purple"><Layers3 size={21} /></span><Badge value={model.status === 'Production' ? 'Selected' : model.status} /></div>
    <h2>{model.name}</h2><p>Version {model.version}</p>
    <div className="model-stats"><div><strong>{model.precision == null ? '—' : model.precision + '%'}</strong><small>Validation precision</small></div><div><strong>{data.cameras.filter(camera => camera.modelId === model.id).length}</strong><small>Assigned cameras</small></div></div>
    <div className="tags">{model.classes.map(label => <span key={label}>{label}</span>)}</div>
    {select && model.status !== 'Production' && <button className="button" disabled={busy} onClick={() => select(model.id)}>Select model</button>}
  </article>)}{!data.models.length && <p className="empty">No detection models available.</p>}</div>;
}

export function SettingsPage({ settings, save, busy }: { settings: Settings; save: (settings: Settings) => void; busy: boolean }) {
  const [draft, setDraft] = useState(settings);
  return <section className="panel settings-panel">
    <form className="form" onSubmit={event => { event.preventDefault(); save({ ...draft, siteName: draft.siteName.trim() }); }}>
      <label>Site name<input required pattern=".*\S.*" value={draft.siteName} onChange={event => setDraft({ ...draft, siteName: event.target.value })} /></label>
      <label>Display time zone<select value={draft.timezone} onChange={event => setDraft({ ...draft, timezone: event.target.value })}>
        {[...new Set([settings.timezone, 'Asia/Yangon', 'Asia/Bangkok', 'Asia/Singapore', 'Europe/London', 'America/New_York', 'UTC'])].map(zone => <option key={zone}>{zone}</option>)}
      </select></label>
      <label className="check"><input type="checkbox" checked={draft.emailAlerts} onChange={event => setDraft({ ...draft, emailAlerts: event.target.checked })} /> In-app PPE incident alerts</label>
      <label className="check"><input type="checkbox" checked={draft.offlineAlerts} onChange={event => setDraft({ ...draft, offlineAlerts: event.target.checked })} /> Camera offline alerts</label>
      <button className="button primary" type="submit" disabled={busy}>Save preferences</button>
    </form>
  </section>;
}
