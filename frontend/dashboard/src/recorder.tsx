import { useEffect, useState } from 'react';
import { AccountsPage } from './access';
import { accessApi } from './api';
import type { Account } from './api';
import { SettingsPage } from './pages';
import type { Camera, Model, Settings, SiteData } from './types';

type Assign = (id: string, username: string) => Promise<boolean>;
type Configure = (id: string, model: string, tools: string[], sampleMs: number | null) => Promise<boolean>;

export function RecorderSettings({ data, account, busy, configure, assign, save }: {
  data: SiteData; account: Account; busy: boolean; configure: Configure; assign: Assign; save: (settings: Settings) => void;
}) {
  const manager = account.role !== 'User';
  const tabs = ['General', 'Camera detection', ...(manager ? ['Accounts'] : []), ...(account.role === 'Owner' ? ['Model permissions'] : [])];
  const [tab, setTab] = useState(location.hash === '#accounts' && manager ? 'Accounts' : 'Camera detection');
  const active = tabs.includes(tab) ? tab : 'Camera detection';
  return <>
    <nav className="recorder-tabs" aria-label="Settings sections">
      {tabs.map(name => <button key={name} className="button" aria-current={active === name ? 'page' : undefined}
        onClick={() => setTab(name)}>{name}</button>)}
    </nav>
    {active === 'General' && <SettingsPage settings={data.settings} save={save} busy={busy} links={[
      ...(manager || account.features.includes('cameras') ? [['cameras','Camera inventory'] as const] : []),
      ...(manager || account.features.includes('live') ? [['overlay','Detection overlay'] as const] : []),
    ]} />}
    {active === 'Camera detection' && <CameraSettings data={data} assign={account.role === 'Owner' ? assign : undefined} configure={configure} busy={busy} />}
    {active === 'Accounts' && manager && <AccountsPage owner={account.role === 'Owner'} />}
    {active === 'Model permissions' && account.role === 'Owner' && <Permissions models={data.models} />}
  </>;
}

function CameraSettings({ data, configure, busy, assign }: { data: SiteData; configure: Configure; busy: boolean; assign?: Assign }) {
  const [selected, setSelected] = useState('');
  const camera = data.cameras.find(c => c.id === selected) ?? data.cameras[0];
  return <section className="panel recorder-panel"><div className="panel-head"><h2>Camera detection</h2></div>
    {camera ? <div className="form">
      <label>Camera<select value={camera.id} onChange={e => setSelected(e.target.value)}>
        {data.cameras.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}
      </select></label>
      {assign && <CameraAssignment key={camera.id + ':' + camera.assignedTo} camera={camera} assign={assign} busy={busy} />}
      <DetectionForm key={JSON.stringify([camera.id, camera.modelId, camera.tools, camera.sampleMs, data.models.map(m => m.id)])}
        camera={camera} models={data.models} configure={configure} busy={busy} />
    </div> : <p className="empty">No cameras available.</p>}
  </section>;
}

function CameraAssignment({camera, assign, busy}: {camera: Camera; assign: Assign; busy: boolean}) {
  const [accounts,setAccounts] = useState<Account[]>([]);
  const [error,setError] = useState('');
  const [selected,setSelected] = useState(camera.assignedTo ?? '');
  useEffect(() => { accessApi.accounts().then(setAccounts).catch(e => setError(e.message)); }, []);
  return <form className="form" onSubmit={e => {e.preventDefault(); void assign(camera.id,selected);}}>
    <label>Camera access<select value={selected} onChange={e => setSelected(e.target.value)}>
      <option value="">Owner only</option>
      {accounts.filter(a => a.role !== 'Owner' || a.username === camera.assignedTo).map(a => <option key={a.username} value={a.username}>{a.username}</option>)}
    </select></label>
    {selected !== (camera.assignedTo ?? '') && <button className="button" disabled={busy}>Save camera access</button>}
    {error && <p role="alert">{error}</p>}
  </form>;
}

function DetectionForm({ camera, models, configure, busy }: { camera: Camera; models: Model[]; configure: Configure; busy: boolean }) {
  const original = camera.modelId ?? '';
  const assigned = models.find(m => m.id === original);
  const [id, setId] = useState(original);
  const [tools, setTools] = useState(camera.tools ?? assigned?.classes ?? []);
  const [interval, setInterval] = useState(camera.sampleMs?.toString() ?? '');
  const model = models.find(m => m.id === id);
  return <form className="form detection-config" onSubmit={e => {e.preventDefault(); void configure(camera.id,id,tools, interval ? Number(interval) : null);}}>
    <label>Model<select value={id} onChange={e => {setId(e.target.value); setTools([]);}}>
      <option value="">Detection off</option>
      {original && !assigned && <option value={original} disabled>Restricted model</option>}
      {models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
    </select></label>
    {model && <fieldset><legend>Detection tools</legend>{model.classes.map(tool => <label key={tool} className="check">
      <input type="checkbox" checked={tools.includes(tool)} onChange={e => setTools(e.target.checked ? [...tools,tool] : tools.filter(t => t !== tool))} />
      {tool}
    </label>)}</fieldset>}
    {model && <label>Sample interval (ms)<input type="number" min="100" max="5000" step="1" placeholder="Default"
      value={interval} onChange={e => setInterval(e.target.value)} /></label>}
    {id === 'online' && <p>Enabled tools send sampled camera frames to the configured API.</p>}
    <button className="button primary" disabled={busy || (!!id && !model)}>Save detection</button>
  </form>;
}

function Permissions({ models }: { models: Model[] }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { accessApi.accounts().then(rows => setAccounts(rows.filter(a => a.role !== 'Owner')))
    .catch(e => setError(e.message)); }, []);
  const target = selected || accounts[0]?.username;
  return <section className="panel recorder-panel"><div className="panel-head"><h2>Model permissions</h2></div>
    <div className="form">{error && <p role="alert">{error}</p>}
      {target ? <><label>Account<select value={target} onChange={e => setSelected(e.target.value)}>
        {accounts.map(a => <option key={a.username} value={a.username}>{a.username} ({a.role})</option>)}
      </select></label><GrantForm key={target} username={target} models={models} /></> : <p>No managed accounts available.</p>}
    </div></section>;
}

function GrantForm({ username, models }: { username: string; models: Model[] }) {
  const [ids, setIds] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => { accessApi.grants(username).then(setIds).catch(e => setMessage(e.message)); }, [username]);
  return <form className="form" onSubmit={async e => {
    e.preventDefault();
    if (!ids) return;
    setBusy(true);
    try {await accessApi.saveGrants(username,ids); setMessage('Model permissions saved.');}
    catch (e) {setMessage(e instanceof Error ? e.message : 'Could not save model permissions.');}
    finally {setBusy(false);}
  }}>
    <fieldset disabled={!ids || busy}><legend>Allowed models</legend>{models.map(m => <label className="check" key={m.id}>
      <input type="checkbox" checked={ids?.includes(m.id) ?? false} onChange={e => setIds(e.target.checked ? [...ids!,m.id] : ids!.filter(id => id !== m.id))} />{m.name}
    </label>)}</fieldset>
    <button className="button primary" disabled={!ids || busy}>Save permissions</button>
    {message && <p role="status">{message}</p>}
  </form>;
}
