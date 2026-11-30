'use client';

import { useState } from 'react';

async function api(path, { method = 'GET', token, data } = {}) {
  const headers = { ...(token && { Authorization: 'Bearer ' + token }),
    ...(data && { 'Content-Type': 'application/json' }) };
  const response = await fetch('/api/v1/' + path, { method, headers, body: data && JSON.stringify(data) });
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
  const [credential, setCredential] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function perform(operation) {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (failure) {
      if (failure.status === 401 && token) { setToken(''); setDevices([]); setCredential(''); }
      setError(failure.message);
    } finally { setBusy(false); }
  }

  return <main>
    <header><span>SiteGuard Enterprise</span>{token && <button className="secondary" disabled={busy} onClick={() => perform(async () => {
      await api('session', { method: 'DELETE', token });
      setToken(''); setDevices([]); setCredential('');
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
            setToken(session.token);
          } finally { form.reset(); }
        });
      }}>
        <label>Administrator password<input name="password" type="password" autoComplete="current-password" maxLength={256} required /></label>
        <button disabled={busy}>Sign in</button>
      </form>
    </section> : <>
      <h1>Device registry</h1>
      <section>
        <h2>Register camera</h2>
        <form onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = Object.fromEntries(new FormData(form));
          void perform(async () => {
            const { publisher_password, ...device } = await api('devices', { method: 'POST', token, data });
            setDevices(rows => [...rows, device].sort((a, b) => a.unit_id.localeCompare(b.unit_id)));
            setCredential(publisher_password);
            form.reset();
          });
        }}>
          <label>Unit ID<input name="unit_id" pattern="CCTV-[0-9]{6}" placeholder="CCTV-000001" required /></label>
          <label>Camera name<input name="name" maxLength={100} required /></label>
          <button disabled={busy}>Register</button>
        </form>
        {credential && <div className="credential">
          <label>Publisher password<input value={credential} readOnly onFocus={event => event.target.select()} /></label>
          <button className="secondary" onClick={() => setCredential('')}>Hide</button>
        </div>}
      </section>
      <section aria-label="Registered cameras">
        {devices.length ? <table><thead><tr><th>Unit ID</th><th>Camera</th><th>Registration</th></tr></thead>
          <tbody>{devices.map(device => <tr key={device.unit_id}><td>{device.unit_id}</td><td>{device.name}</td><td>{device.enabled ? 'Enabled' : 'Disabled'}</td></tr>)}</tbody>
        </table> : <p>No registered cameras.</p>}
      </section>
    </>}
    {error && <p role="alert">{error}</p>}
  </main>;
}
