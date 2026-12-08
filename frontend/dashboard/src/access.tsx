import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { accessApi, SessionExpired } from './api';
import type { Account } from './api';

function errorText(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'Could not complete the request.';
}

export function PlatformAccess({ children }: { children: (account: Account, expire: () => void) => ReactNode }) {
  const [account, setAccount] = useState<Account | null>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const expire = useCallback(() => setAccount(null), []);
  useEffect(() => {
    accessApi.session().then(setAccount).catch(error => {
      if (!(error instanceof SessionExpired)) setError(errorText(error));
      setAccount(null);
    });
  }, []);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      setAccount(await accessApi.login(String(fields.get('username')), String(fields.get('password'))));
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  if (account) return children(account, expire);
  return <main className="access-screen"><section className="panel settings-panel">
    <div className="panel-head"><h1>Sign in to SiteGuard</h1></div>
    {account === undefined ? <p className="empty" role="status">Checking session…</p> :
      <form className="form" onSubmit={signIn}>
        <label>Username<input name="username" autoComplete="username" required /></label>
        <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>
        {error && <p role="alert">{error}</p>}
        <button className="button primary" disabled={busy}>Sign in</button>
      </form>}
  </section></main>;
}

export function AccountsPage() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [status, setStatus] = useState<{message: string; error?: boolean}>();
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    accessApi.accounts().then(setAccounts)
      .catch(error => setStatus({ message: errorText(error), error: true }))
      .finally(() => setBusy(false));
  }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    setStatus(undefined);
    try {
      const account = await accessApi.createAccount(String(fields.get('username')), String(fields.get('password')));
      setAccounts(current => [...current, account]);
      form.reset();
      setStatus({ message: 'User account is ready to sign in.' });
    } catch (error) {
      setStatus({ message: errorText(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  return <section className="panel settings-panel">
    <div className="panel-head"><h2>Create a User account</h2></div>
    <form className="form" onSubmit={create}>
      <label>Username<input name="username" pattern="[A-Za-z0-9_\-]+" maxLength={100} autoComplete="off" required /></label>
      <label>Password<input type="password" name="password" minLength={16} maxLength={72} autoComplete="new-password" required /></label>
      <button className="button primary" disabled={busy}>Create account</button>
      {status && <p role={status.error ? 'alert' : 'status'}>{status.message}</p>}
    </form>
    <table><thead><tr><th scope="col">Username</th><th scope="col">Role</th></tr></thead>
      <tbody>{accounts.map(account => <tr key={account.username}><td>{account.username}</td><td>{account.role}</td></tr>)}</tbody>
    </table>
  </section>;
}
