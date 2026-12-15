import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { accessApi, SessionExpired } from './api';
import type { Account } from './api';
import type { UpdateNotice } from './types';
import brandLogo from './brand-cyclops-blue.svg';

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
        <img src={brandLogo} alt="" width={800} height={800} />
        <p>AGB Smart Monitoring</p>
      </div>
      <div className="sign-in-panel">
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
        <footer className="sign-in-credit">Powered by AGB Communicaton Co., Ltd.</footer>
      </div>
    </div>
  </main>;
}

export function AccountsPage({ owner, notify }: { owner: boolean; notify: (notice: UpdateNotice) => void }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    accessApi.accounts().then(setAccounts)
      .catch(error => setLoadError(errorText(error)))
      .finally(() => setBusy(false));
  }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setBusy(true);
    try {
      const role = owner && fields.get('role') === 'Admin' ? 'Admin' : 'User';
      const account = await accessApi.createAccount(String(fields.get('username')), String(fields.get('password')), role);
      setAccounts(current => [...current, account]);
      form.reset();
      notify({ message: `${role} account is ready to sign in.` });
    } catch (error) {
      notify({ message: errorText(error), error: true });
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
        {loadError && <p role="alert">{loadError}</p>}
      </form>
    </section>
    <section className="panel">
      <div className="panel-head"><h2>Accounts</h2></div>
      <div className="table-scroll"><table><thead><tr><th scope="col">Username</th><th scope="col">Role</th></tr></thead>
        <tbody>{accounts.map(account => <tr key={account.username}><td>{account.username}</td><td>{account.role}</td></tr>)}</tbody>
      </table></div>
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
