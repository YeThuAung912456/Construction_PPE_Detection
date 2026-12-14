import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { accessApi, featureLabels, SessionExpired } from './api';
import type { Account, Feature } from './api';
import brandLogo from './agb-smart-monitoring.svg';

function errorText(error: unknown) {
  return error instanceof Error && error.message ? error.message : 'Could not complete the request.';
}

export function PlatformAccess({ children }: { children: (account: Account, expire: () => void) => ReactNode }) {
  const [account, setAccount] = useState<Account | null>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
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
  return <main className="access-screen">
    <div className="sign-in-shell">
      <div className="sign-in-brand">
        <img src={brandLogo} alt="AGB Smart Monitoring" width={492} height={261} />
      </div>
      <section className="sign-in-content" aria-labelledby="sign-in-title">
        <h1 id="sign-in-title">Sign in</h1>
        {account === undefined ? <p className="sign-in-status" role="status">Checking session…</p> :
          <form className="sign-in-form" onSubmit={signIn}>
            <label htmlFor="sign-in-username">Username</label>
            <input id="sign-in-username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required />
            <label htmlFor="sign-in-password">Password</label>
            <div className="sign-in-password">
              <input id="sign-in-password" type={showPassword ? 'text' : 'password'} name="password" autoComplete="current-password" required />
              <button className="icon-button" type="button" onClick={() => setShowPassword(current => !current)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            {error && <p className="sign-in-error" role="alert">{error}</p>}
            <button className="button sign-in-submit" disabled={busy} type="submit">
              {busy ? 'Signing in…' : 'Sign in'}<ArrowRight size={18} />
            </button>
          </form>}
      </section>
    </div>
  </main>;
}

export function AccountsPage({ owner }: { owner: boolean }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [status, setStatus] = useState<{message: string; error?: boolean}>();
  const [busy, setBusy] = useState(true);
  const [editing, setEditing] = useState<Account>();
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
      const role = owner && fields.get('role') === 'Admin' ? 'Admin' : 'User';
      const account = await accessApi.createAccount(String(fields.get('username')), String(fields.get('password')), role);
      setAccounts(current => [...current, account]);
      form.reset();
      setStatus({ message: `${role} account is ready to sign in.` });
    } catch (error) {
      setStatus({ message: errorText(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  async function saveFeatures(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const features = new FormData(event.currentTarget).getAll('feature') as Feature[];
    setBusy(true);
    setStatus(undefined);
    try {
      await accessApi.updateFeatures(editing.username, features);
      setAccounts(current => current.map(account => account.username === editing.username ? { ...account, features } : account));
      setEditing(undefined);
      setStatus({ message: 'Features saved.' });
    } catch (error) {
      setStatus({ message: errorText(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  return <div className="settings-grid account-layout">
    <section className="panel">
      <div className="panel-head"><h2>Create account</h2></div>
      <form className="form" onSubmit={create}>
        <label>Username<input name="username" pattern="[A-Za-z0-9_\-]+" maxLength={100} autoComplete="off" required /></label>
        <label>Password<input type="password" name="password" minLength={16} maxLength={72} autoComplete="new-password" required /></label>
        {owner && <label>Role<select name="role"><option>User</option><option>Admin</option></select></label>}
        <button className="button primary" disabled={busy}>Create account</button>
        {status && <p role={status.error ? 'alert' : 'status'}>{status.message}</p>}
      </form>
    </section>
    <section className="panel">
      <div className="panel-head"><h2>Accounts</h2></div>
      <div className="table-scroll"><table><thead><tr><th scope="col">Username</th><th scope="col">Role</th><th scope="col">Actions</th></tr></thead>
        <tbody>{accounts.map(account => <tr key={account.username}><td>{account.username}</td><td>{account.role}</td><td>
          {account.role === 'User' && <button className="button small" onClick={() => setEditing(account)} disabled={busy}>Features</button>}
        </td></tr>)}</tbody>
      </table></div>
      {editing && <form key={editing.username} className="form feature-form" onSubmit={saveFeatures}>
        <fieldset><legend>{editing.username}</legend>
          {(Object.keys(featureLabels) as Feature[]).map(feature => <label className="check" key={feature}>
            <input type="checkbox" name="feature" value={feature} defaultChecked={editing.features.includes(feature)} />
            {featureLabels[feature]}
          </label>)}
        </fieldset>
        <div className="feature-actions">
          <button className="button primary" disabled={busy}>Save</button>
          <button type="button" className="button" onClick={() => setEditing(undefined)} disabled={busy}>Cancel</button>
        </div>
      </form>}
    </section>
  </div>;
}

export function AccountSettings({ account, expire }: { account: Account; expire: () => void }) {
  const [error, setError] = useState<{ field: 'username' | 'password'; message: string }>();
  const [busy, setBusy] = useState<'username' | 'password'>();

  async function save(event: FormEvent<HTMLFormElement>, field: 'username' | 'password') {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (field === 'password' && fields.get('newPassword') !== fields.get('confirmPassword')) {
      setError({ field, message: 'The new passwords must match.' });
      return;
    }
    setError(undefined);
    setBusy(field);
    try {
      const currentPassword = String(fields.get('currentPassword'));
      if (field === 'username') await accessApi.changeUsername(currentPassword, String(fields.get('username')).trim());
      else await accessApi.changePassword(currentPassword, String(fields.get('newPassword')));
      expire();
    } catch (error) {
      if (error instanceof SessionExpired) expire();
      else setError({ field, message: errorText(error) });
    } finally {
      setBusy(undefined);
    }
  }

  return <div className="account-settings">
    <p className="settings-note">Changing your username or password signs you out on all devices.</p>
    <div className="settings-grid account-layout">
      <section className="panel">
        <div className="panel-head"><h2>Change username</h2></div>
        <form className="form" onSubmit={event => save(event, 'username')}>
          <label>Username<input name="username" autoComplete="username" defaultValue={account.username} pattern="[A-Za-z0-9_\-]+" maxLength={100} required /></label>
          <label>Current password<input type="password" name="currentPassword" autoComplete="current-password" required /></label>
          {error?.field === 'username' && <p role="alert">{error.message}</p>}
          <button className="button primary" type="submit" disabled={!!busy}>Change username</button>
        </form>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>Change password</h2></div>
        <form className="form" onSubmit={event => save(event, 'password')}>
          <label>Current password<input type="password" name="currentPassword" autoComplete="current-password" required /></label>
          <label>New password<input type="password" name="newPassword" autoComplete="new-password" minLength={16} maxLength={72} required /></label>
          <label>Confirm password<input type="password" name="confirmPassword" autoComplete="new-password" minLength={16} maxLength={72} required /></label>
          {error?.field === 'password' && <p role="alert">{error.message}</p>}
          <button className="button primary" type="submit" disabled={!!busy}>Change password</button>
        </form>
      </section>
    </div>
  </div>;
}
