import { Bell, Camera as CameraIcon, CircleHelp, FileBarChart2, Layers3, LayoutDashboard, ListVideo, LogOut, Menu, Radio, ScanLine, Settings as SettingsIcon, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { accessApi, SessionExpired, siteApi } from './api';
import type { Account } from './api';
import { AccountSettings, PlatformAccess } from './access';
import { Notifications } from './components';
import { CameraControls, CameraPage, LiveControls, LivePage, ModelsPage, Overview, ReportsPage } from './pages';
import { ReviewControls, ReviewPage } from './review';
import type { DeviceSetup, Period, SiteData, UpdateNotice } from './types';
import { RecorderSettings, SettingsNav, settingsSectionFor } from './recorder';
import { OverlayPage } from './overlay';
import brandLogo from './brand-cyclops-blue.svg';
import './styles.css';

const navigation = {
  live: { label: 'Live view', title: 'Live view', icon: Radio },
  incidents: { label: 'Review', title: 'Review', icon: ListVideo },
  overlay: { label: 'Detection Overlay', title: 'Detection Overlay', icon: ScanLine },
  cameras: { label: 'Cameras', title: 'Cameras', icon: CameraIcon },
  overview: { label: 'Overview', title: 'Overview', icon: LayoutDashboard },
  reports: { label: 'Reports', title: 'Reports', icon: FileBarChart2 },
  models: { label: 'AI models', title: 'AI models', icon: Layers3 },
  settings: { label: 'Settings', title: 'Settings', icon: SettingsIcon },
  profile: { label: 'Account settings', title: 'Account settings', icon: SettingsIcon },
  help: { label: 'Help', title: 'Help', icon: CircleHelp },
};

type Page = keyof typeof navigation;
const routes = Object.keys(navigation) as Page[];
function currentPage(route: string): Page {
  if (route === 'accounts' || route.startsWith('settings/')) return 'settings';
  if (route === 'review') return 'incidents';
  return routes.find(page => page === route) ?? 'live';
}

function App({ account, expire }: { account: Account; expire: () => void }) {
  const [hash, setHash] = useState(() => location.hash.slice(1));
  const [activeAccount, setActiveAccount] = useState(account);
  const page = currentPage(hash);
  const enabledRoutes = routes.filter(key => key !== 'profile' && key !== 'help');
  const settingsSection = settingsSectionFor(hash, activeAccount.role);
  const title = navigation[page].title;
  const [data, setData] = useState<SiteData>();
  const [cameraCustomer, setCameraCustomer] = useState('');
  const [cameraGroup, setCameraGroup] = useState('');
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [showCameraGrid, setShowCameraGrid] = useState(true);
  const [inventoryQuery, setInventoryQuery] = useState('');
  const [reviewQuery, setReviewQuery] = useState('');
  const [reviewStatus, setReviewStatus] = useState('');
  const [addingCamera, setAddingCamera] = useState(false);
  const [period, setPeriod] = useState<Period>(7);
  const [showMenu, setShowMenu] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const [notice, setNotice] = useState<UpdateNotice>();
  const [loadError, setLoadError] = useState('');
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dataRevision = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const menuToggle = useRef<HTMLButtonElement>(null);
  const menuClose = useRef<HTMLButtonElement>(null);

  function closeMenu() {
    setShowMenu(false);
    requestAnimationFrame(() => menuToggle.current?.focus());
  }

  useEffect(() => {
    if (!showMenu) return;
    menuClose.current?.focus();
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') closeMenu(); };
    const desktop = window.matchMedia('(min-width: 961px)');
    const resize = () => { if (desktop.matches) setShowMenu(false); };
    document.addEventListener('keydown', escape);
    desktop.addEventListener('change', resize);
    return () => {
      document.removeEventListener('keydown', escape);
      desktop.removeEventListener('change', resize);
    };
  }, [showMenu]);

  useEffect(() => {
    const onHashChange = () => { setHash(location.hash.slice(1)); setShowMenu(false); requestAnimationFrame(() => heading.current?.focus()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    const request = new AbortController();
    setLoadError('');
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const revision = dataRevision.current;
      try {
        if (pending.current) return;
        const [site, session] = await Promise.all([siteApi.load(request.signal), accessApi.session()]);
        if (!request.signal.aborted && !pending.current && revision === dataRevision.current) {
          setData(site);
          setActiveAccount(session);
          setLoadError('');
        }
      } catch (error) {
        if (!request.signal.aborted && revision === dataRevision.current) {
          if (error instanceof SessionExpired) expire();
          else setLoadError(error instanceof Error ? error.message : 'Could not load site data.');
        }
      } finally {
        if (!request.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { request.abort(); clearTimeout(timer); };
  }, [attempt, expire]);

  useEffect(() => {
    document.title = title + ' | AGB Smart Monitoring';
    return () => { document.title = 'AGB Smart Monitoring'; };
  }, [page, title]);

  useEffect(() => {
    if (page === 'live') return;
    setCameraCustomer('');
    setCameraGroup('');
    setSelectedCameraId('');
    setShowCameraGrid(true);
  }, [page]);

  useEffect(() => {
    if (page === 'cameras') return;
    setInventoryQuery('');
    setAddingCamera(false);
  }, [page]);

  useEffect(() => {
    if (page === 'incidents') return;
    setReviewQuery('');
    setReviewStatus('');
  }, [page]);

  const cameras = data?.cameras ?? [];
  const customers = [...new Set(cameras.map(camera => camera.customer))].sort((a, b) => a.localeCompare(b));
  const customerCameras = cameraCustomer ? cameras.filter(camera => camera.customer === cameraCustomer) : cameras;
  const groups = cameraCustomer
    ? [...new Set(customerCameras.map(camera => camera.group).filter(Boolean))].sort((a, b) => a.localeCompare(b)) : [];
  const filteredCameras = cameraGroup ? customerCameras.filter(camera => camera.group === cameraGroup) : customerCameras;
  function selectCamera(id: string) {
    setSelectedCameraId(id);
    setShowCameraGrid(false);
  }
  function filterByCustomer(customer: string) {
    setCameraCustomer(customer);
    setCameraGroup('');
  }
  const alerts = data?.incidents.filter(incident => incident.status === 'Open') ?? [];
  const offline = data?.settings.offlineAlerts ? cameras.filter(camera => camera.status === 'Offline') : [];
  const visibleAlerts = data?.settings.emailAlerts ? alerts : [];
  const alertCount = visibleAlerts.length + offline.length;

  async function mutate<T>(operation: () => Promise<T>, apply: (site: SiteData, value: T) => SiteData, message: string) {
    if (pending.current) return false;
    pending.current = true;
    dataRevision.current++;
    setBusy(true);
    setNotice(undefined);
    try {
      const value = await operation();
      setData(site => site && apply(site, value));
      setNotice({ message });
      return true;
    } catch (error) {
      if (error instanceof SessionExpired) expire();
      else setNotice({ error: true, message: error instanceof Error ? error.message : 'Could not save your changes.' });
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const updateNotice = notice && <div className={'notice' + (notice.error ? ' error' : '')}
    role={notice.error ? 'alert' : 'status'}>
    <span>{notice.message}</span>
    <button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice(undefined)}><X size={17} /></button>
  </div>;

  async function runDeviceSetup(operation: () => Promise<DeviceSetup>, message: string) {
    let setup: DeviceSetup | undefined;
    await mutate(async () => { setup = await operation(); }, site => site, message);
    return setup;
  }

  return <div className="app-shell">
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
    <aside id="workspace-nav" className={'sidebar ' + (showMenu ? 'sidebar-open' : '')}>
      <a href="#live" className="nav-brand" onClick={() => { if (showMenu) closeMenu(); }}>
        <img src={brandLogo} alt="AGB Smart Monitoring home" width={800} height={800} />
      </a>
      <button ref={menuClose} className="icon-button mobile-close" aria-label="Close navigation" onClick={closeMenu}><X size={21} /></button>
      <nav aria-label="Main navigation">
        {enabledRoutes.map(key => {
          const { icon: Icon, label } = navigation[key];
          return <a key={key} href={key === 'incidents' ? '#review' : '#' + key} aria-label={label} title={label}
            onClick={() => { if (page === key && showMenu) closeMenu(); }} aria-current={page === key ? 'page' : undefined}>
            <Icon size={20} aria-hidden="true" /><span className="sidebar-tooltip" aria-hidden="true">{label}</span>
          </a>;
        })}
      </nav>
      <details className="account-menu">
        <summary aria-label="Account menu">
          <span className="account-avatar"><UserRound size={18} aria-hidden="true" /></span>
          <span className="sidebar-tooltip" aria-hidden="true">Account</span>
        </summary>
        <div className="account-actions">
          <div className="account-identity"><strong>{activeAccount.username}</strong><small>{activeAccount.role}</small></div>
          <a href="#profile" aria-current={page === 'profile' ? 'page' : undefined} onClick={event => {
            event.currentTarget.closest('details')!.open = false;
            if (page === 'profile' && showMenu) closeMenu();
          }}><SettingsIcon size={17} /> Account settings</a>
          <a href="#help" aria-current={page === 'help' ? 'page' : undefined} onClick={event => {
            event.currentTarget.closest('details')!.open = false;
            if (page === 'help' && showMenu) closeMenu();
          }}><CircleHelp size={17} /> Help</a>
          <button type="button" disabled={busy} onClick={() => void mutate(async () => { await accessApi.logout(); expire(); }, site => site, 'Signed out.')}><LogOut size={17} /> Sign out</button>
        </div>
      </details>
    </aside>
    {showMenu && <button className="scrim" aria-label="Dismiss navigation" tabIndex={-1} onClick={closeMenu} />}
    <div className="workspace" inert={showMenu}>
      <header className={page === 'live' || page === 'cameras' || page === 'incidents' || page === 'settings' ? 'topbar camera-topbar' : 'topbar'}><div className="breadcrumb">
        <button ref={menuToggle} className="icon-button menu" onClick={() => setShowMenu(true)} aria-label="Open navigation" aria-expanded={showMenu} aria-controls="workspace-nav"><Menu size={23} /></button>
      </div>
      {page === 'live' && <LiveControls cameras={filteredCameras} customers={customers} customer={cameraCustomer}
        groups={groups} group={cameraGroup} showGrid={showCameraGrid} onCustomer={filterByCustomer} onGroup={setCameraGroup}
        onSelect={selectCamera} onReset={() => filterByCustomer('')}
        onToggleGrid={() => setShowCameraGrid(current => !current)} />}
      {page === 'cameras' && <CameraControls query={inventoryQuery} onQuery={setInventoryQuery}
        onAdd={() => setAddingCamera(true)} busy={busy || !data} provisionable={Boolean(data?.deviceProtocols)} />}
      {page === 'incidents' && <ReviewControls query={reviewQuery} status={reviewStatus}
        onQuery={setReviewQuery} onStatus={setReviewStatus} />}
      {page === 'settings' && <SettingsNav role={activeAccount.role} active={settingsSection} />}
      <div className="header-actions">
        <button className="icon-button notification-button" aria-label={'Notifications, ' + alertCount + ' alerts'} onClick={() => setNotifications(true)}><Bell size={20} />{alertCount > 0 && <i />}</button>
      </div></header>
      <main id="main-content" tabIndex={-1}>
        <h1 ref={heading} tabIndex={-1} className={page === 'help' ? undefined : 'sr-only'}>{title}</h1>
        {loadError && <div className="panel load-state" role="alert"><p>{loadError}</p><button className="button" onClick={() => retry(value => value + 1)}>Retry connection</button></div>}
        {!data && !loadError && <div className="panel load-state" role="status">Loading site data…</div>}
        {page === 'profile' && <AccountSettings account={activeAccount} expire={expire} />}
        {data && <>
          {page === 'overview' && <Overview data={data} period={period} setPeriod={setPeriod} showIncidents={true} />}
          {page === 'live' && <LivePage cameras={filteredCameras} selectedId={selectedCameraId}
            showGrid={showCameraGrid} onSelect={selectCamera} />}
          {page === 'overlay' && <OverlayPage cameras={data.cameras} username={activeAccount.username}
            timezone={data.settings.timezone} expire={expire} />}
          {page === 'cameras' && <CameraPage data={data} busy={busy} notice={updateNotice}
            query={inventoryQuery} adding={addingCamera} closeAdd={() => setAddingCamera(false)}
            add={fields => mutate(() => siteApi.addCamera(fields), (site, camera) => ({ ...site, cameras: [...site.cameras, camera] }), 'Camera added.')}
            provision={fields => runDeviceSetup(() => siteApi.provisionDevice(fields), 'Device created.')}
            rotate={id => runDeviceSetup(() => siteApi.rotatePublisher(id), 'Publisher password updated.')}
            update={(id, fields) => mutate(() => siteApi.updateCamera(id, fields), (site, camera) => ({ ...site, cameras: site.cameras.map(row => row.id === id ? camera : row) }), 'Camera updated.')} />}
          {page === 'incidents' && <ReviewPage data={data} query={reviewQuery} status={reviewStatus} busy={busy} notice={updateNotice} update={incident => void mutate(
            () => siteApi.updateIncident(incident.id, incident.status === 'Open' ? 'Resolved' : 'Open'),
            (site, saved) => ({ ...site, incidents: site.incidents.map(row => row.id === saved.id ? saved : row) }), 'Review status saved.')} />}
          {page === 'reports' && <ReportsPage data={data} period={period} setPeriod={setPeriod} />}
          {page === 'models' && <ModelsPage data={data} />}
          {page === 'settings' && <RecorderSettings data={data} account={activeAccount} active={settingsSection} busy={busy} notify={setNotice}
            assign={(id, username) => mutate(() => accessApi.assignCamera(id, username),
              (site, saved) => ({ ...site, cameras: site.cameras.map(c => c.id === id ? saved : c) }), 'Camera access saved.')}
            configure={(id, model, tools, sampleMs) => mutate(() => accessApi.configure(id, model, tools, sampleMs),
              (site, saved) => ({ ...site, cameras: site.cameras.map(c => c.id === id ? saved : c) }), 'Camera detection saved.')}
            save={settings => void mutate(() => siteApi.updateSettings(settings), (site, saved) => ({ ...site, settings: saved }), 'Preferences saved.')} />}
        </>}
      </main>
    </div>
    {page !== 'incidents' && page !== 'cameras' && updateNotice}
    {notifications && <Notifications incidents={visibleAlerts}
      cameras={offline} timezone={data?.settings.timezone ?? 'UTC'} close={() => setNotifications(false)} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(
  <PlatformAccess>{(account, expire) => <App account={account} expire={expire} />}</PlatformAccess>,
);
