'use client';

import { useEffect, useRef, useState } from 'react';
import { publisherUrl } from './publisher.mjs';
import ChannelRegistry from './channel-registry.jsx';

async function api(path, { method = 'GET', token, data, version = 'v1' } = {}) {
  const headers = { ...(token && { Authorization: 'Bearer ' + token }),
    ...(data && { 'Content-Type': 'application/json' }) };
  const response = await fetch('/api/' + version + '/' + path, { method, headers, body: data && JSON.stringify(data) });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const error = new Error(typeof body?.detail === 'string' ? body.detail : 'Request failed. Check the form and try again.');
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

export default function Home() {
  const [token, setToken] = useState('');
  const [devices, setDevices] = useState([]);
  const [credential, setCredential] = useState(null);
  const [rtmpOrigin, setRtmpOrigin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const setup = useRef(null);
  const cameraUrl = credential && publisherUrl(rtmpOrigin, credential.unit_id, credential.publisher_password);

  useEffect(() => {
    if (credential) setup.current?.scrollIntoView({ block: 'nearest' });
  }, [credential]);

  async function perform(operation) {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (failure) {
      if (failure.status === 401 && token) { setToken(''); setDevices([]); setCredential(null); }
      setError(failure.message);
    } finally { setBusy(false); }
  }

  return <main>
    <header><span>SiteGuard Enterprise</span>{token && <button className="secondary" disabled={busy} onClick={() => perform(async () => {
      await api('session', { method: 'DELETE', token });
      setToken(''); setDevices([]); setCredential(null);
    })}>Sign out</button>}</header>
    {!token ? <section>
      <h1>Sign in</h1>
      <form onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const password = new FormData(form).get('password');
        void perform(async () => {
          try {
            const session = await api('session', { method: 'POST', data: { password } });
            setDevices(await api('devices', { token: session.token }));
            setRtmpOrigin(session.rtmp_origin ?? '');
            setToken(session.token);
          } finally { form.reset(); }
        });
      }}>
        <label>Administrator password<input name="password" type="password" autoComplete="current-password" maxLength={256} required /></label>
        <button disabled={busy}>Sign in</button>
      </form>
    </section> : <>
      <h1>Device registry</h1>
      <ChannelRegistry request={(path, options) => api(path, { ...options, version: 'v2', token })} rtmpOrigin={rtmpOrigin} />
      <section>
        <h2>Legacy camera registration</h2>
        <form onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = Object.fromEntries(new FormData(form));
          void perform(async () => {
            const { publisher_password, ...device } = await api('devices', { method: 'POST', token, data });
            setDevices(rows => [...rows, device].sort((a, b) => a.unit_id.localeCompare(b.unit_id)));
            setCredential({ unit_id: device.unit_id, publisher_password });
            form.reset();
          });
        }}>
          <label>Unit ID<input name="unit_id" pattern="CCTV-[0-9]{6}" placeholder="CCTV-000001" required /></label>
          <label>Camera name<input name="name" maxLength={100} required /></label>
          <button disabled={busy}>Register</button>
        </form>
      </section>
      {credential && <section ref={setup} className="credential" aria-label="CCTV setup">
        <h2>CCTV setup · {credential.unit_id}</h2>
        <label>Publisher password<input value={credential.publisher_password} readOnly onFocus={event => event.target.select()} /></label>
        <label>RTMP server address<input value={rtmpOrigin} onChange={event => setRtmpOrigin(event.target.value)}
          placeholder="rtmp://camera-facing-host:1935" autoComplete="off" /></label>
        {rtmpOrigin && !cameraUrl && <p role="alert">Enter the RTMP or RTMPS server address with its port.</p>}
        {cameraUrl && <label>CCTV Custom Address<input value={cameraUrl} readOnly onFocus={event => event.target.select()} /></label>}
        <button className="secondary" onClick={() => setCredential(null)}>Hide</button>
      </section>}
      <section aria-label="Registered cameras">
        {devices.length ? <table><thead><tr><th>Unit ID</th><th>Camera</th><th>Registration</th><th>Publisher password</th></tr></thead>
          <tbody>{devices.map(device => <tr key={device.unit_id}><td>{device.unit_id}</td><td>{device.name}</td><td>{device.enabled ? 'Enabled' : 'Disabled'}</td>
            <td><button className="secondary" disabled={busy} onClick={() => {
              if (!window.confirm(`Generate a new password for ${device.unit_id}? The old password will stop working on the camera's next connection.`)) return;
              setCredential(null);
              void perform(async () => setCredential(await api(`devices/${device.unit_id}/publisher-password`, { method: 'POST', token })));
            }}>Generate new</button></td></tr>)}</tbody>
        </table> : <p>No registered cameras.</p>}
      </section>
    </>}
    {error && <p role="alert">{error}</p>}
  </main>;
}
