import { Camera as CameraIcon, ChevronDown, Download, Grid2x2, Plus, RotateCcw, Search, SlidersHorizontal } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent, FormEvent, KeyboardEvent, ReactNode } from 'react';
import { Badge, CameraFeed, ComplianceChart, dateLabel, Dialog, IncidentTable, MetricCards } from './components';
import { DeviceCreateDialog, DeviceSetupDialog } from './device-setup';
import type { Camera, CameraChange, CameraDetails, DeviceDetails, DeviceSetup, Period, Settings, SiteData } from './types';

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
      <div className="panel-head"><h2>Recent detections</h2><a className="button" href="#review">Review events</a></div>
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
  const colors = ['#65d2bd', '#8dbbf1', '#c3a5ed', '#f0b97c'];
  let offset = 0;
  const stops = breakdown.map(([, count], index) => {
    const start = offset;
    offset += count / total * 100;
    return colors[index % colors.length] + ' ' + start + '% ' + offset + '%';
  });
  return <>
    <div className="donut" style={{ background: total ? 'conic-gradient(' + stops.join(',') + ')' : 'var(--control)' }}><div><strong>{total}</strong><small>Events logged</small></div></div>
    <div className="breakdown-list">{breakdown.map(([label, count], index) => <div key={label}><i style={{ background: colors[index % colors.length] }} /><span>{label}</span><b>{count}</b></div>)}
      {!total && <p className="empty">No incidents in this period.</p>}
    </div>
  </>;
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

function CameraSearch({ cameras, onSelect }: { cameras: Camera[]; onSelect: (id: string) => void }) {
  const inputId = useId();
  const listId = inputId + '-results';
  const input = useRef<HTMLInputElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState('');
  const term = query.trim().toLowerCase();
  const results = cameras.filter(camera => camera.name.toLowerCase().includes(term));
  const activeIndex = results.findIndex(camera => camera.id === activeId);

  useEffect(() => {
    if (open) activeOption.current?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  function close() {
    setOpen(false);
    setActiveId('');
  }

  function select(camera: Camera) {
    onSelect(camera.id);
    close();
    setQuery('');
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter' && open && activeIndex >= 0) {
      event.preventDefault();
      select(results[activeIndex]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (!results.length) return;
      const index = event.key === 'ArrowDown' ? Math.min(activeIndex + 1, results.length - 1)
        : activeIndex < 0 ? results.length - 1 : Math.max(activeIndex - 1, 0);
      setActiveId(results[index].id);
    }
  }

  return <div className="cctv-picker" data-filled={query !== ''} data-open={open}
    onBlur={event => {
      if (event.currentTarget.contains(event.relatedTarget)) return;
      close();
      setQuery('');
    }}>
    <label htmlFor={inputId}>CCTV ({cameras.length})</label>
    <div className="cctv-search-field">
      <input ref={input} id={inputId} type="text" role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={listId} aria-activedescendant={open && activeIndex >= 0 ? listId + '-' + activeIndex : undefined}
        autoComplete="off" value={query} onKeyDown={navigate}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onChange={event => { setQuery(event.target.value); setActiveId(''); setOpen(true); }} />
      <button type="button" className="cctv-search-toggle" aria-label={open ? 'Hide CCTV list' : 'Show CCTV list'}
        aria-expanded={open} aria-controls={listId} onMouseDown={event => event.preventDefault()}
        onClick={() => {
          if (open) close();
          else {
            input.current?.focus();
            setOpen(true);
          }
        }}><ChevronDown size={18} aria-hidden="true" /></button>
    </div>
    <div className="cctv-options" hidden={!open}>
      <ul id={listId} role="listbox" aria-label="Matching CCTV cameras">
        {results.map((camera, index) => <li key={camera.id} id={listId + '-' + index}
          role="option" aria-selected={index === activeIndex} ref={index === activeIndex ? activeOption : undefined}
          onMouseDown={event => event.preventDefault()} onClick={() => select(camera)}>
          <span className="cctv-result-icon"><CameraIcon size={17} aria-hidden="true" /></span>
          <span className="cctv-result-text"><strong>{camera.name}</strong><small data-status={camera.status}>{camera.status}</small></span>
        </li>)}
      </ul>
      {!results.length && <p className="empty" role="status">No matching cameras.</p>}
    </div>
  </div>;
}

export function LiveControls({ cameras, customers, customer, groups, group, showGrid, onCustomer, onGroup, onSelect, onReset, onToggleGrid }: {
  cameras: Camera[]; customers: string[]; customer: string; groups: string[]; group: string; showGrid: boolean;
  onCustomer: (value: string) => void; onGroup: (value: string) => void;
  onSelect: (id: string) => void; onReset: () => void; onToggleGrid: () => void;
}) {
  return <div className="live-controls" role="group" aria-label="Live camera controls">
    <CameraSearch cameras={cameras} onSelect={onSelect} />
    <details className="live-site-filter" onBlur={leaveLiveDropdown} onKeyDown={escapeLiveDropdown}>
      <summary className="button live-filter-button" aria-label="Filter by Customer and Group" title="Filter by Customer and Group"><SlidersHorizontal size={16} aria-hidden="true" /> Filter</summary>
      <div className="live-site-options" role="group" aria-label="Camera filters">
        <label>Customer<select value={customer} onChange={event => onCustomer(event.target.value)}>
          <option value="">All customers</option>
          {customers.map(value => <option key={value}>{value}</option>)}
        </select></label>
        <label>Group<select value={group} disabled={!customer} onChange={event => onGroup(event.target.value)}>
          <option value="">All groups</option>
          {groups.map(value => <option key={value}>{value}</option>)}
        </select></label>
      </div>
    </details>
    <button type="button" className="button live-reset-button" aria-label="Reset filters" title="Reset filters"
      disabled={!customer && !group} onClick={onReset}><RotateCcw size={16} aria-hidden="true" /></button>
    <button type="button" className="button" aria-label="Camera grid" title="Camera grid"
      aria-pressed={showGrid} onClick={onToggleGrid}><Grid2x2 size={16} /></button>
  </div>;
}

export function LivePage({ cameras, selectedId, showGrid, onSelect }: {
  cameras: Camera[]; selectedId: string; showGrid: boolean;
  onSelect: (id: string) => void;
}) {
  const selected = cameras.find(camera => camera.id === selectedId)
    ?? cameras.find(camera => camera.status === 'Online') ?? cameras[0];

  if (!selected) return <p className="panel empty" role="status">No cameras available.</p>;
  return <section className="live-feed" aria-label={showGrid ? 'Camera grid' : selected.name}>
    {showGrid ? <div className="feed-grid">{cameras.map(camera =>
      <CameraFeed key={camera.id} camera={camera} onOneView={() => onSelect(camera.id)} />)}</div>
      : <CameraFeed key={selected.id} camera={selected} />}
  </section>;
}

export function CameraControls({ query, onQuery, onAdd, busy, provisionable }: {
  query: string; onQuery: (value: string) => void; onAdd: () => void; busy: boolean; provisionable: boolean;
}) {
  return <div className="camera-controls">
    <label className="search"><Search size={17} aria-hidden="true" />
      <input type="search" aria-label="Search cameras" placeholder="Search cameras" value={query}
        onChange={event => onQuery(event.target.value)} />
    </label>
    <button type="button" className="button primary" disabled={busy} onClick={onAdd}><Plus size={17} aria-hidden="true" /> {provisionable ? 'Add CCTV or NVR' : 'Add camera'}</button>
  </div>;
}

export function CameraPage({ data, query, adding, closeAdd, add, provision, rotate, update, busy, notice }: {
  query: string; adding: boolean; closeAdd: () => void;
  data: SiteData; add: (camera: CameraDetails) => Promise<boolean>;
  provision: (device: DeviceDetails) => Promise<DeviceSetup | undefined>;
  rotate: (id: string) => Promise<DeviceSetup | undefined>;
  update: (id: string, change: CameraChange) => Promise<boolean>; busy: boolean; notice?: ReactNode;
}) {
  const [editingId, setEditingId] = useState('');
  const [setup, setSetup] = useState<DeviceSetup>();
  const editing = data.cameras.find(camera => camera.id === editingId);
  const search = query.trim().toLowerCase();
  const rows = data.cameras.filter(camera => [camera.name, camera.id, camera.customer, camera.group, camera.unitId ?? '']
    .some(value => value.toLowerCase().includes(search)));
  return <section className="panel">
    <div className="table-scroll" tabIndex={0} role="region" aria-label="Camera inventory"><table>
      <thead><tr>{['CCTV name', 'Unit ID', 'Customer', 'Group', 'Status', 'Assigned model', 'Availability', 'Actions'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(camera => <tr key={camera.id}><td><strong>{camera.name}</strong></td>
        <td>{camera.unitId ? <code>{camera.unitId}</code> : 'Unassigned'}</td>
        <td>{camera.customer}</td><td>{camera.group || '—'}</td><td><Badge value={camera.status} /></td>
        <td>{data.models.find(m => m.id === camera.modelId)?.name ?? (camera.modelId ? 'Assigned' : 'Off')}</td>
        <td><select disabled={busy} aria-label={'Availability for ' + camera.name} value={camera.status} onChange={event => update(camera.id, { status: event.target.value as Camera['status'] })}>
          <option>Online</option><option>Offline</option><option>Maintenance</option>
        </select></td><td><button type="button" className="button small" aria-label={'Edit ' + camera.name}
          disabled={busy} onClick={() => setEditingId(camera.id)}>Edit</button></td></tr>)}</tbody>
    </table>{!rows.length && <p className="empty">No matching cameras.</p>}</div>
    {adding && (data.deviceProtocols
      ? <DeviceCreateDialog protocols={data.deviceProtocols} close={closeAdd} busy={busy} notice={notice} save={async fields => {
        const result = await provision(fields);
        if (result) { closeAdd(); setSetup(result); }
      }} />
      : <CameraDetailsDialog cameras={data.cameras} close={closeAdd} save={add} busy={busy} notice={notice} />)}
    {editing && !adding && !setup && <CameraDetailsDialog key={editing.id} cameras={data.cameras} camera={editing}
      close={() => setEditingId('')} save={fields => update(editing.id, fields)} busy={busy} notice={notice}
      regenerate={data.deviceProtocols && editing.unitId && /^CH-[0-9a-f]{32}$/.test(editing.id) ? async () => {
        if (!window.confirm('Generate a new publisher password for this channel? Update the CCTV or NVR before reconnecting.')) return;
        const result = await rotate(editing.id);
        if (result) { setEditingId(''); setSetup(result); }
      } : undefined} />}
    {setup && !adding && <DeviceSetupDialog setup={setup} close={() => setSetup(undefined)} />}
    {!adding && !editing && !setup && notice}
  </section>;
}

function CameraDetailsDialog({ cameras, camera, close, save, busy, notice, regenerate }: {
  cameras: Camera[]; camera?: Camera; close: () => void; save: (fields: CameraDetails) => Promise<boolean>; busy: boolean; notice?: ReactNode;
  regenerate?: () => Promise<void>;
}) {
  const customerList = useId();
  const groupList = useId();
  const [customer, setCustomer] = useState(camera?.customer ?? '');
  const [group, setGroup] = useState(camera?.group ?? '');
  const customers = [...new Set(cameras.map(entry => entry.customer))];
  const groups = [...new Set(cameras.filter(entry => entry.customer === customer.trim()).map(entry => entry.group).filter(Boolean))];
  const title = camera ? 'Edit camera' : 'Add camera';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    if (await save({ name, customer: customer.trim(), group: group.trim() })) close();
  }

  return <Dialog title={title} close={close}><form className="form" onSubmit={submit}>
    <label>CCTV name<input name="name" defaultValue={camera?.name} required maxLength={80} pattern=".*\S.*" placeholder="CAM-01" /></label>
    {camera && <label>Unit ID<input readOnly value={camera.unitId ?? 'Unassigned'} /></label>}
    <label>Customer<input name="customer" value={customer} onChange={event => { setCustomer(event.target.value); setGroup(''); }}
      list={customerList} required maxLength={80} pattern=".*\S.*" placeholder="Company or organization" /></label>
    <datalist id={customerList}>{customers.map(value => <option key={value} value={value} />)}</datalist>
    <label>Group<input name="group" value={group} onChange={event => setGroup(event.target.value)}
      list={groupList} maxLength={80} placeholder="Main Gate" /></label>
    <datalist id={groupList}>{groups.map(value => <option key={value} value={value} />)}</datalist>
    <button type="submit" className="button primary" disabled={busy}>{camera ? 'Save changes' : 'Add camera'}</button>
    {regenerate && <button type="button" className="button" disabled={busy} onClick={() => void regenerate()}>Generate new setup</button>}
  </form>{notice}</Dialog>;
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
