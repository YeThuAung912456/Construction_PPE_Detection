import { Camera as CameraIcon, ChevronDown, Download, Grid2x2, Plus, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import type { FocusEvent, FormEvent, KeyboardEvent } from 'react';
import { Badge, CameraFeed, ComplianceChart, dateLabel, Dialog, IncidentTable, MetricCards } from './components';
import type { Camera, Incident, Period, Settings, SiteData } from './types';

export function Overview({ data, period, setPeriod, showIncidents }: {
  data: SiteData;
  period: Period; setPeriod: (period: Period) => void;
  showIncidents: boolean;
}) {
  return <>
    <MetricCards data={data} />
    <div className="analytics">
      <ComplianceChart history={data.history} period={period} onChange={setPeriod} />
      {showIncidents && <section className="panel distribution">
        <div className="panel-head"><h2>Violation breakdown</h2></div>
        <Breakdown data={data} period={period} />
      </section>}
    </div>
    {showIncidents && <section className="panel">
      <div className="panel-head"><h2>Recent detections</h2><a className="button" href="#incidents">View incidents</a></div>
      <IncidentTable rows={data.incidents.slice(0, 4)} data={data} />
    </section>}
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

function closeLiveDropdown(control: HTMLElement) {
  const dropdown = control.closest('details');
  if (!dropdown) return;
  dropdown.open = false;
  dropdown.querySelector('summary')?.focus();
}

function leaveLiveDropdown(event: FocusEvent<HTMLDetailsElement>) {
  if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
}

function escapeLiveDropdown(event: KeyboardEvent<HTMLDetailsElement>) {
  if (event.key === 'Escape' && event.currentTarget.open) closeLiveDropdown(event.currentTarget);
}

export function LiveControls({ cameras, sites, site, showGrid, onSite, onSelect, onReset, onToggleGrid }: {
  cameras: Camera[]; sites: string[]; site: string; showGrid: boolean;
  onSite: (value: string) => void;
  onSelect: (id: string) => void; onReset: () => void; onToggleGrid: () => void;
}) {
  return <div className="live-controls" role="group" aria-label="Live camera controls">
    <details className="cctv-picker" onBlur={leaveLiveDropdown} onKeyDown={escapeLiveDropdown}>
      <summary title="CCTV" aria-label={`CCTV (${cameras.length})`}>
        <span>CCTV ({cameras.length})</span><ChevronDown size={16} aria-hidden="true" />
      </summary>
      <div className="cctv-options" role="region" aria-label="CCTV list" tabIndex={0}>
        {cameras.length ? <ul>{cameras.map(camera => <li key={camera.id}>
          <button type="button" title={camera.name} onClick={event => {
            closeLiveDropdown(event.currentTarget);
            onSelect(camera.id);
          }}>{camera.name}</button>
        </li>)}</ul> : <p className="empty">No matching cameras.</p>}
      </div>
    </details>
    <details className="live-site-filter" onBlur={leaveLiveDropdown} onKeyDown={escapeLiveDropdown}>
      <summary className="button live-filter-button" aria-label="Filter by Customer" title="Filter by Customer"><SlidersHorizontal size={16} aria-hidden="true" /> Filter</summary>
      <div className="live-site-options" role="group" aria-label="Customer">
        {['', ...sites].map(option => <button key={option} type="button" aria-pressed={site === option}
          onClick={event => { closeLiveDropdown(event.currentTarget); onSite(option); }}>
          {option || 'All customers'}
        </button>)}
      </div>
    </details>
    <button type="button" className="button live-reset-button" aria-label="Reset filters" title="Reset filters"
      disabled={!site} onClick={onReset}><RotateCcw size={16} aria-hidden="true" /></button>
    <button type="button" className="button" aria-label="Camera grid" title="Camera grid"
      aria-pressed={showGrid} onClick={onToggleGrid}><Grid2x2 size={16} /></button>
  </div>;
}

export function LivePage({ cameras, selectedId, showGrid, onOpen }: {
  cameras: Camera[]; selectedId: string; showGrid: boolean;
  onOpen: (camera: Camera) => void;
}) {
  const selected = cameras.find(camera => camera.id === selectedId)
    ?? cameras.find(camera => camera.status === 'Online') ?? cameras[0];

  if (!selected) return null;
  return <section className="live-feed" aria-label={showGrid ? 'Camera grid' : selected.name}>
    {showGrid ? <div className="feed-grid">{cameras.map(camera =>
      <CameraFeed key={camera.id} camera={camera} onOpen={() => onOpen(camera)} />)}</div>
      : <CameraFeed key={selected.id} camera={selected} onOpen={() => onOpen(selected)} />}
  </section>;
}

export function CameraControls({ query, onQuery, onAdd, busy }: {
  query: string; onQuery: (value: string) => void; onAdd: () => void; busy: boolean;
}) {
  return <div className="camera-controls">
    <label className="search"><Search size={17} aria-hidden="true" />
      <input type="search" aria-label="Search cameras" placeholder="Search cameras" value={query}
        onChange={event => onQuery(event.target.value)} />
    </label>
    <button type="button" className="button primary" disabled={busy} onClick={onAdd}><Plus size={17} aria-hidden="true" /> Add camera</button>
  </div>;
}

export function CameraPage({ data, query, adding, closeAdd, add, update, busy }: {
  query: string; adding: boolean; closeAdd: () => void;
  data: SiteData; add: (camera: Pick<Camera, 'name' | 'zone'> & Partial<Pick<Camera, 'modelId'>>) => Promise<boolean>;
  update: (id: string, change: Partial<Pick<Camera, 'status' | 'modelId'>>) => void; busy: boolean;
}) {
  const search = query.trim().toLowerCase();
  const rows = data.cameras.filter(camera => [camera.name, camera.id, camera.zone]
    .some(value => value.toLowerCase().includes(search)));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name')).trim();
    const zone = String(fields.get('zone')).trim();
    if (!name || !zone) return;
    if (await add({ name, zone })) closeAdd();
  }
  return <section className="panel">
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Camera inventory"><table>
      <thead><tr>{['Camera', 'Customer', 'Status', 'Assigned model', 'Availability'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(camera => <tr key={camera.id}><td><strong>{camera.name}</strong><small>{camera.id}</small></td><td>{camera.zone}</td><td><Badge value={camera.status} /></td>
        <td>{data.models.find(m => m.id === camera.modelId)?.name ?? (camera.modelId ? 'Assigned' : 'Off')}</td>
        <td><select disabled={busy} aria-label={'Availability for ' + camera.name} value={camera.status} onChange={event => update(camera.id, { status: event.target.value as Camera['status'] })}>
          <option>Online</option><option>Offline</option><option>Maintenance</option>
        </select></td></tr>)}</tbody>
    </table>{!rows.length && <p className="empty">No matching cameras.</p>}</div>
    {adding && <Dialog title="Add camera" close={closeAdd}><form className="form" onSubmit={submit}>
      <p>Register the camera in the inventory. Live streams are configured in the deployment.</p>
      <label>Camera name<input name="name" required maxLength={80} pattern=".*\S.*" placeholder="e.g. North Gate" /></label>
      <label>Customer<input name="zone" required maxLength={80} pattern=".*\S.*" /></label>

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
    const csv = ['Date,PPE compliance (%),Detection events,PPE worker observations', ...rows.map(row => [row.date, row.compliance, row.violations, row.workers].join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url; link.download = 'camera-detection-report-' + period + '-days.csv'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return <><ComplianceChart history={data.history} period={period} onChange={setPeriod} />
    <section className="panel"><div className="panel-head"><button className="button primary" onClick={download} disabled={!rows.length}><Download size={17} /> Export CSV</button></div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Daily safety report"><table>
        <thead><tr>{['Date', 'PPE compliance', 'Detection events', 'PPE worker observations'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{[...rows].reverse().map(row => <tr key={row.date}><td>{dateLabel(row.date)}</td><td>{row.compliance == null ? 'â€”' : row.compliance + '%'}</td><td>{row.violations}</td><td>{row.workers}</td></tr>)}</tbody>
      </table>{!rows.length && <p className="empty">No reports for this period.</p>}</div>
    </section></>;
}

export function ModelsPage({ data }: { data: SiteData }) {
  return <div className="model-grid">{data.models.map(model => <article className="panel model" key={model.id}>
    <div className="model-head">
      <h2>{model.name}</h2>
    </div>
    <p>Version {model.version}</p>
    <div className="tags">{model.classes.map(label => <span key={label}>{label}</span>)}</div>

  </article>)}{!data.models.length && <p className="empty">No detection models available.</p>}</div>;
}

export function SettingsPage({ settings, save, busy, links }: {
  settings: Settings; save: (settings: Settings) => void; busy: boolean;
  links: ReadonlyArray<readonly [string, string]>;
}) {
  const [draft, setDraft] = useState(settings);
  const timezones = [...new Set([settings.timezone, 'Asia/Yangon', 'UTC',
    ...(Intl.supportedValuesOf?.('timeZone') ?? ['Asia/Bangkok', 'Asia/Singapore', 'Europe/London', 'America/New_York'])])];
  const changed = draft.siteName.trim() !== settings.siteName || draft.timezone !== settings.timezone
    || draft.emailAlerts !== settings.emailAlerts || draft.offlineAlerts !== settings.offlineAlerts;

  return <div className="platform-settings">
    <form onSubmit={event => {
      event.preventDefault();
      const normalized = { ...draft, siteName: draft.siteName.trim() };
      setDraft(normalized);
      save(normalized);
    }}>
      <div className="settings-grid">
        <section className="panel">
          <div className="panel-head"><h2>Site</h2></div>
          <div className="form">
            <label>Site name<input required pattern=".*\S.*" maxLength={80} value={draft.siteName} onChange={event => setDraft({ ...draft, siteName: event.target.value })} /></label>
            <label>Display time zone<select value={draft.timezone} onChange={event => setDraft({ ...draft, timezone: event.target.value })}>
              {timezones.map(zone => <option key={zone}>{zone}</option>)}
            </select></label>
          </div>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>Notifications</h2></div>
          <div className="form">
            <label className="check"><input type="checkbox" checked={draft.emailAlerts} onChange={event => setDraft({ ...draft, emailAlerts: event.target.checked })} /> Detection alerts</label>
            <label className="check"><input type="checkbox" checked={draft.offlineAlerts} onChange={event => setDraft({ ...draft, offlineAlerts: event.target.checked })} /> Camera offline alerts</label>
          </div>
        </section>
      </div>
      <div className="settings-actions">
        <button className="button primary" type="submit" disabled={busy || !changed}>Save changes</button>
        <button className="button" type="button" disabled={busy || !changed} onClick={() => setDraft(settings)}>Discard</button>
      </div>
    </form>
    {!!links.length && <section className="panel">
      <div className="panel-head"><h2>Management</h2></div>
      <nav className="settings-links" aria-label="Management">{links.map(([key, label]) =>
        <a className="button" href={'#' + key} key={key}>{label}</a>)}</nav>
    </section>}
  </div>;
}
