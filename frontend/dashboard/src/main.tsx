import { Bell, Camera as CameraIcon, CircleAlert, CircleHelp, FileBarChart2, Layers3, LayoutDashboard, LogOut, Menu, Radio, Settings as SettingsIcon, UserRound, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { accessApi, SessionExpired, siteApi } from './api';
import type { Account } from './api';
import { AccountSettings, PlatformAccess } from './access';
import { CameraFeed, Dialog, Notifications } from './components';
import { CameraControls, CameraPage, IncidentsPage, LiveControls, LivePage, ModelsPage, Overview, ReportsPage } from './pages';
import type { Camera, Period, SiteData } from './types';
import { RecorderSettings } from './recorder';
import { OverlayPage } from './overlay';
import './styles.css';

const navigation = {
  live: { label: 'Live view', title: 'Live view', icon: Radio },
  overlay: { label: 'Detection Overlay', title: 'Detection Overlay', icon: Layers3 },
  overview: { label: 'Overview', title: 'Overview', icon: LayoutDashboard },
  cameras: { label: 'Cameras', title: 'Cameras', icon: CameraIcon },
  incidents: { label: 'Incidents', title: 'Incidents', icon: CircleAlert },
  reports: { label: 'Reports', title: 'Reports', icon: FileBarChart2 },
  models: { label: 'AI models', title: 'AI models', icon: Layers3 },
  settings: { label: 'Settings', title: 'Settings', icon: SettingsIcon },
  profile: { label: 'Account settings', title: 'Account settings', icon: SettingsIcon },
  help: { label: 'Help', title: 'Help', icon: CircleHelp },
};

type Page = keyof typeof navigation;
const routes = Object.keys(navigation) as Page[];
function currentPage(): Page {
  const route = location.hash.slice(1);
  if (route === 'accounts' || route.startsWith('settings/')) return 'settings';
  return routes.find(page => page === route) ?? 'live';
}

function App({ account, expire }: { account: Account; expire: () => void }) {
  const [route, setPage] = useState(currentPage);
  const [activeAccount, setActiveAccount] = useState(account);
  const admin = activeAccount.role === 'Admin' || activeAccount.role === 'Owner';
  const can = (feature: Page) => feature === 'profile' || feature === 'help' || admin
    || activeAccount.features.includes(feature === 'overlay' ? 'live' : feature);
  const enabledRoutes = routes.filter(key => key !== 'profile' && key !== 'help' && can(key));
  const page = can(route) ? route : enabledRoutes[0];
  const title = page ? navigation[page].title : 'AGB Smart Monitoring';
  const [data, setData] = useState<SiteData>();
  const [cameraSite, setCameraSite] = useState('');
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [showCameraGrid, setShowCameraGrid] = useState(false);
  const [inventoryQuery, setInventoryQuery] = useState('');
  const [addingCamera, setAddingCamera] = useState(false);
  const [period, setPeriod] = useState<Period>(7);
  const [preview, setPreview] = useState<Camera>();
  const [showMenu, setShowMenu] = useState(false);
  const [notifications, setNotifications] = useState(false);
  const [notice, setNotice] = useState<{ message: string; error?: boolean }>();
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
    const onHashChange = () => { setPage(currentPage()); setShowMenu(false); requestAnimationFrame(() => heading.current?.focus()); window.scrollTo(0, 0); };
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
    document.title = page ? title + ' | AGB Smart Monitoring' : title;
    return () => { document.title = 'AGB Smart Monitoring'; };
  }, [page, title]);

  useEffect(() => {
    if (page === 'live') return;
    setCameraSite('');
    setSelectedCameraId('');
    setShowCameraGrid(false);
  }, [page]);

  useEffect(() => {
    if (page === 'cameras') return;
    setInventoryQuery('');
    setAddingCamera(false);
  }, [page]);

  const cameras = data?.cameras ?? [];
  const sites = [...new Set(cameras.map(camera => camera.zone))].sort((a, b) => a.localeCompare(b));
  const filteredCameras = cameraSite ? cameras.filter(camera => camera.zone === cameraSite) : cameras;
  function selectCamera(id: string) {
    setSelectedCameraId(id);
    setShowCameraGrid(false);
  }
  function resetCameraFilters() {
    setCameraSite('');
  }
  const alerts = can('incidents') ? data?.incidents.filter(incident => incident.status === 'Open') ?? [] : [];
  const offline = can('live') && data?.settings.offlineAlerts ? cameras.filter(camera => camera.status === 'Offline') : [];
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

  return <div className="app-shell">
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
    <aside id="workspace-nav" className={'sidebar ' + (showMenu ? 'sidebar-open' : '')}>
      <button ref={menuClose} className="icon-button mobile-close" aria-label="Close navigation" onClick={closeMenu}><X size={21} /></button>
      <nav aria-label="Main navigation">
        {enabledRoutes.map(key => {
          const { icon: Icon, label } = navigation[key];
          return <a key={key} href={'#' + key} aria-label={label} title={label}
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
      <header className={page === 'live' || page === 'cameras' ? 'topbar camera-topbar' : 'topbar'}><div className="breadcrumb">
        <button ref={menuToggle} className="icon-button menu" onClick={() => setShowMenu(true)} aria-label="Open navigation" aria-expanded={showMenu} aria-controls="workspace-nav"><Menu size={23} /></button>
      </div>
      {page === 'live' && <LiveControls cameras={filteredCameras} sites={sites} site={cameraSite}
        showGrid={showCameraGrid} onSite={setCameraSite}
        onSelect={selectCamera} onReset={resetCameraFilters}
        onToggleGrid={() => setShowCameraGrid(current => !current)} />}
      {page === 'cameras' && <CameraControls query={inventoryQuery} onQuery={setInventoryQuery}
        onAdd={() => setAddingCamera(true)} busy={busy || !data} />}
      <div className="header-actions">
        {(can('live') || can('incidents')) && <button className="icon-button notification-button" aria-label={'Notifications, ' + alertCount + ' alerts'} onClick={() => setNotifications(true)}><Bell size={20} />{alertCount > 0 && <i />}</button>}
      </div></header>
      <main id="main-content" tabIndex={-1}>
        <h1 ref={heading} tabIndex={-1} className={page === 'help' ? undefined : 'sr-only'}>{title}</h1>
        {loadError && <div className="panel load-state" role="alert"><p>{loadError}</p><button className="button" onClick={() => retry(value => value + 1)}>Retry connection</button></div>}
        {!data && !loadError && <div className="panel load-state" role="status">Loading site data…</div>}
        {notice && <div className={'notice ' + (notice.error ? 'error' : '')} role={notice.error ? 'alert' : 'status'}>{notice.message}<button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice(undefined)}><X size={17} /></button></div>}
        {page === 'profile' && <AccountSettings account={activeAccount} expire={expire} />}
        {data && <>
          {!page && <p className="empty">No features assigned.</p>}
          {page === 'overview' && <Overview data={data} period={period} setPeriod={setPeriod} showIncidents={can('incidents')} />}
          {page === 'live' && <LivePage cameras={filteredCameras} selectedId={selectedCameraId}
            showGrid={showCameraGrid} onOpen={setPreview} />}
          {page === 'overlay' && <OverlayPage cameras={data.cameras} username={activeAccount.username}
            timezone={data.settings.timezone} expire={expire} />}
          {page === 'cameras' && <CameraPage data={data} busy={busy}
            query={inventoryQuery} adding={addingCamera} closeAdd={() => setAddingCamera(false)}
            add={fields => mutate(() => siteApi.addCamera(fields), (site, camera) => ({ ...site, cameras: [...site.cameras, camera] }), 'Camera added.')}
            update={(id, fields) => void mutate(() => siteApi.updateCamera(id, fields), (site, camera) => ({ ...site, cameras: site.cameras.map(row => row.id === id ? camera : row) }), 'Camera updated.')} />}
          {page === 'incidents' && <IncidentsPage data={data} busy={busy} update={incident => void mutate(
            () => siteApi.updateIncident(incident.id, incident.status === 'Open' ? 'Resolved' : 'Open'),
            (site, saved) => ({ ...site, incidents: site.incidents.map(row => row.id === saved.id ? saved : row) }), 'Incident updated.')} />}
          {page === 'reports' && <ReportsPage data={data} period={period} setPeriod={setPeriod} />}
          {page === 'models' && <ModelsPage data={data} />}
          {page === 'settings' && <RecorderSettings data={data} account={activeAccount} busy={busy}
            assign={(id, username) => mutate(() => accessApi.assignCamera(id, username),
              (site, saved) => ({ ...site, cameras: site.cameras.map(c => c.id === id ? saved : c) }), 'Camera access saved.')}
            configure={(id, model, tools, sampleMs) => mutate(() => accessApi.configure(id, model, tools, sampleMs),
              (site, saved) => ({ ...site, cameras: site.cameras.map(c => c.id === id ? saved : c) }), 'Camera detection saved.')}
            save={settings => void mutate(() => siteApi.updateSettings(settings), (site, saved) => ({ ...site, settings: saved }), 'Preferences saved.')} />}
        </>}
      </main>
    </div>
    {preview && can('live') && <Dialog title={preview.name} close={() => setPreview(undefined)}><div className="preview-dialog"><CameraFeed camera={preview} /></div></Dialog>}
    {notifications && (can('live') || can('incidents')) && <Notifications incidents={visibleAlerts}
      cameras={offline} timezone={data?.settings.timezone ?? 'UTC'} close={() => setNotifications(false)} />}
  </div>;
}

createRoot(document.getElementById('root')!).render(
  <PlatformAccess>{(account, expire) => <App account={account} expire={expire} />}</PlatformAccess>,
);
