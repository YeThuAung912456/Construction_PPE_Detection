'use client';

import { useState } from 'react';
import { publisherUrl } from './publisher.mjs';

const empty = { sites: [], devices: [], channels: [] };

export default function ChannelRegistry({ request, rtmpOrigin }) {
  const [customers, setCustomers] = useState(null);
  const [customer, setCustomer] = useState('');
  const [inventory, setInventory] = useState(empty);
  const [setup, setSetup] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const scope = 'customers/' + customer;
  const url = setup?.protocol === 'rtmp' && publisherUrl(rtmpOrigin, setup.stream_id, setup.publisher_password);

  async function run(operation) {
    setBusy(true);
    setError('');
    try { await operation(); } catch (failure) { setError(failure.message); } finally { setBusy(false); }
  }

  async function choose(id) {
    setSetup(null);
    setCopied(false);
    const next = id ? await request(`customers/${id}/inventory`) : empty;
    setCustomer(id);
    setInventory(next);
  }

  function submit(path, convert = data => data, reveal = false) {
    return event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = convert(Object.fromEntries(new FormData(form)));
      void run(async () => {
        const result = await request(typeof path === 'function' ? path(data) : path, { method: 'POST', data });
        if (reveal) { setSetup(result); setCopied(false); }
        if (path === 'customers') {
          setCustomers(await request('customers'));
          await choose(result.id);
        } else {
          setInventory(await request(scope + '/inventory'));
        }
        form.reset();
      });
    };
  }

  return <section aria-label="CCTV and NVR provisioning">
    <h2>CCTV and NVR provisioning</h2>
    {customers === null ? <button disabled={busy} onClick={() => void run(async () => setCustomers(await request('customers')))}>
      Open customer registry
    </button> : <>
      <label>Customer<select value={customer} disabled={busy} onChange={event => {
        const id = event.target.value;
        void run(() => choose(id));
      }}>
        <option value="">Select customer</option>
        {customers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <details><summary>Add customer</summary>
        <form onSubmit={submit('customers')}><label>Name<input name="name" maxLength={100} required /></label>
          <button disabled={busy}>Save customer</button></form>
      </details>
      {customer && <>
        <details><summary>Add site</summary>
          <form onSubmit={submit(scope + '/sites')}><label>Name<input name="name" maxLength={100} required /></label>
            <button disabled={busy}>Save site</button></form>
        </details>
        {inventory.sites.length > 0 && <details><summary>Add device</summary>
          <form onSubmit={submit(scope + '/devices')}>
            <label>Site<select name="site_id" required>{inventory.sites.map(site => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
            <label>Type<select name="kind"><option>CCTV</option><option>NVR</option></select></label>
            <label>Device name<input name="name" maxLength={100} required /></label>
            <label>Device Unit ID<input name="unit_id" maxLength={64} required /></label>
            <label>Manufacturer<input name="manufacturer" maxLength={100} required /></label>
            <label>Model<input name="model" maxLength={100} required /></label>
            <label>Firmware<input name="firmware" maxLength={100} required /></label>
            <button disabled={busy}>Save device</button>
          </form>
        </details>}
        {inventory.devices.length > 0 && <details><summary>Add channel</summary>
          <form onSubmit={submit(data => `${scope}/devices/${data.device_id}/channels`, data => ({
            ...data, number: Number(data.number), unit_id: data.unit_id || null,
          }), true)}>
            <label>Device<select name="device_id" required>{inventory.devices.map(device => <option key={device.id} value={device.id}>{device.name} · {device.unit_id}</option>)}</select></label>
            <label>Channel name<input name="name" maxLength={100} required /></label>
            <label>Channel number<input name="number" type="number" min={1} max={256} defaultValue={1} required /></label>
            <label>Channel Unit ID<input name="unit_id" maxLength={64} placeholder="Auto-generated if empty" /></label>
            <label>Publish protocol<select name="protocol"><option value="rtmp">RTMP / RTMPS</option><option value="rtsp">RTSP / RTSPS</option><option value="srt">SRT</option></select></label>
            <button disabled={busy}>Provision channel</button>
          </form>
        </details>}
        {setup && <div className="credential">
          <h2>Channel setup · {setup.unit_id}</h2>
          <label>Stream path and publisher username<input value={setup.stream_id} readOnly onFocus={event => event.target.select()} /></label>
          <label>Publisher password<input value={setup.publisher_password} readOnly onFocus={event => event.target.select()} /></label>
          {url && <>
            <label>CCTV Custom Address<input value={url} readOnly onFocus={event => event.target.select()} /></label>
            <button className="secondary" disabled={busy} onClick={() => void run(async () => {
              await navigator.clipboard.writeText(url);
              setCopied(true);
            })}>{copied ? 'Copied' : 'Copy configuration'}</button>
          </>}
          <button className="secondary" onClick={() => setSetup(null)}>Hide credentials</button>
        </div>}
        {inventory.channels.map(channel => <details key={channel.id}>
          <summary>{channel.name} · {channel.unit_id} · {channel.has_credential ? 'Provisioned' : 'Credential revoked'}</summary>
          <p>Channel {channel.number} · {channel.protocol.toUpperCase()} · <code>{channel.stream_id}</code></p>
          <p>Live ingest {channel.ingest_enabled ? 'enabled' : 'disabled'}</p>
          <button className="secondary" disabled={busy || !channel.has_credential} onClick={() => void run(async () => {
            await request(`${scope}/channels/${channel.id}/ingest`, {
              method: 'PUT', data: { enabled: !channel.ingest_enabled },
            });
            setInventory(await request(scope + '/inventory'));
          })}>{channel.ingest_enabled ? 'Disable live ingest' : 'Enable live ingest'}</button>
          <form onSubmit={event => {
            event.preventDefault();
            const unitId = new FormData(event.currentTarget).get('unit_id');
            void run(async () => {
              const updated = await request(`${scope}/channels/${channel.id}`, { method: 'PATCH', data: { unit_id: unitId } });
              if (setup?.id === channel.id) setSetup({ ...setup, unit_id: updated.unit_id });
              setInventory(await request(scope + '/inventory'));
            });
          }}><label>Unit ID<input name="unit_id" maxLength={64} defaultValue={channel.unit_id} required /></label>
            <button className="secondary" disabled={busy}>Save Unit ID</button></form>
          <button className="secondary" disabled={busy} onClick={() => {
            if (channel.has_credential && !window.confirm('Replace this channel’s publisher password?')) return;
            setSetup(null);
            setCopied(false);
            void run(async () => {
              setSetup(await request(`${scope}/channels/${channel.id}/credential`, { method: 'POST' }));
              setInventory(await request(scope + '/inventory'));
            });
          }}>Generate new credentials</button>{' '}
          {channel.has_credential && <button className="secondary" disabled={busy} onClick={() => {
            if (!window.confirm('Revoke this channel’s publisher password?')) return;
            void run(async () => {
              await request(`${scope}/channels/${channel.id}/credential`, { method: 'DELETE' });
              if (setup?.id === channel.id) setSetup(null);
              setInventory(await request(scope + '/inventory'));
            });
          }}>Revoke</button>}
        </details>)}
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
