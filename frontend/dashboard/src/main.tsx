import { Activity, Bell, CalendarDays, Camera as CameraIcon, ChevronDown, CircleAlert, FileBarChart2, HardHat, Layers3, LayoutDashboard, Menu, Radio, Settings as SettingsIcon, ShieldCheck, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { siteApi } from './api';
import { CameraFeed, dateLabel } from './components';
import { CameraPage, Dialog, IncidentsPage, LivePage, ModelsPage, Overview, ReportsPage, SettingsPage } from './pages';
import type { Camera, Period, SiteData } from './types';
import './styles.css';

const navigation = {
  overview: { label: 'Overview', title: 'Safety overview', description: 'Monitor PPE compliance, camera health, and safety incidents across your site.', icon: LayoutDashboard },
  live: { label: 'Live Monitoring', title: 'Live CCTV monitoring', description: 'Monitor connected cameras and review site snapshots.', icon: Radio },
  cameras: { label: 'Camera Management', title: 'Camera management', description: 'Manage camera inventory, model assignments, and availability.', icon: CameraIcon },
  incidents: { label: 'PPE Incidents', title: 'PPE incidents', description: 'Review detections and track incident resolutions.', icon: CircleAlert },
  reports: { label: 'Reports', title: 'Safety reports', description: 'Review daily compliance and export safety metrics.', icon: FileBarChart2 },
  models: { label: 'Model Management', title: 'Model management', description: 'Review model versions, detection classes, and camera assignments.', icon: Layers3 },
  settings: { label: 'Settings', title: 'Settings', description: 'Configure the site and alert preferences.', icon: SettingsIcon },
};

type Page = keyof typeof navigation;
const routes = Object.keys(navigation) as Page[];
function currentPage(): Page {
  const route = location.hash.slice(1);
  return routes.find(page => page === route) ?? 'overview';
}

function App() {
  const [page, setPage] = useState(currentPage);
  const [data, setData] = useState<SiteData>();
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
        const site = await siteApi.load(request.signal);
        if (!request.signal.aborted && !pending.current && revision === dataRevision.current) {
          setData(site);
          setLoadError('');
        }
      } catch (error) {
        if (!request.signal.aborted && revision === dataRevision.current) {
          setLoadError(error instanceof Error ? error.message : 'Could not load site data.');
        }
      } finally {
        if (!siteApi.isDemo && !request.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    }
    void refresh();
    return () => { request.abort(); clearTimeout(timer); };
  }, [attempt]);

  useEffect(() => {
    document.title = navigation[page].title + ' | SiteGuard';
  }, [page]);

  const navigate = (next: Page) => { setShowMenu(false); location.hash = next; };
  const alerts = data?.incidents.filter(incident => incident.status === 'Open') ?? [];
  const offline = data?.cameras.filter(camera => camera.status === 'Offline').length ?? 0;
  const alertCount = (data?.settings.emailAlerts ? alerts.length : 0) + (data?.settings.offlineAlerts ? offline : 0);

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
      setNotice({ error: true, message: error instanceof Error ? error.message : 'Could not save your changes.' });
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div className="app-shell">
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to content</a>
    <aside id="workspace-nav" className={'sidebar ' + (showMenu ? 'sidebar-open' : '')}>
      <div className="brand-row"><a href="#overview" onClick={() => { if (page === 'overview' && showMenu) closeMenu(); }} className="brand"><span className="brand-icon"><HardHat size={24} /></span><span><strong>SiteGuard<span>.</span></strong><small>SAFETY OPERATIONS</small></span></a><button ref={menuClose} className="icon-button mobile-close" aria-label="Close navigation" onClick={closeMenu}><X size={21} /></button></div>
      <div className="site-summary"><span className="site-icon"><Activity size={17} /></span><span><strong>{data?.settings.siteName ?? 'Construction site'}</strong><small>{siteApi.isDemo ? 'Demo workspace' : 'Monitoring workspace'}</small></span></div>
      <nav aria-label="Main navigation">
        <div className="nav-label">WORKSPACE</div>
        {routes.map(key => {
          const { icon: Icon, label } = navigation[key];
          return <a key={key} href={'#' + key} onClick={() => { if (page === key && showMenu) closeMenu(); }} aria-current={page === key ? 'page' : undefined}><Icon size={19} />{label}</a>;
        })}
      </nav>
      <div className="sidebar-footer"><ShieldCheck size={17} /> PPE Safety Platform</div>
    </aside>
    {showMenu && <button className="scrim" aria-label="Dismiss navigation" tabIndex={-1} onClick={closeMenu} />}
    <div className="workspace" inert={showMenu}>
      <header className="topbar"><div className="breadcrumb">
        <button ref={menuToggle} className="icon-button menu" onClick={() => setShowMenu(true)} aria-label="Open navigation" aria-expanded={showMenu} aria-controls="workspace-nav"><Menu size={23} /></button>
        <span>Workspace</span><span className="crumb-divider">/</span><strong>{navigation[page].label}</strong>
      </div>
      <div className="header-actions">
        {siteApi.isDemo && <span className="demo-tag"><i /> Demo mode</span>}
        <button className="icon-button notification-button" aria-label={'Notifications, ' + alertCount + ' alerts'} onClick={() => setNotifications(true)}><Bell size={20} />{alertCount > 0 && <i />}</button>
        <button className="profile-button" onClick={() => navigate('settings')} aria-label="Site settings"><span className="avatar"><SettingsIcon size={17} /></span><span className="profile-text">Site settings</span><ChevronDown size={15} /></button>
      </div></header>
      <main id="main-content" tabIndex={-1}>
        <div className="page-head"><div><h1 ref={heading} tabIndex={-1}>{navigation[page].title}</h1><p>{navigation[page].description}</p></div>
          {data && <span className="date-chip"><CalendarDays size={17} /> {dateLabel(data.observedAt, data.settings.timezone)}, {new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: data.settings.timezone }).format(new Date(data.observedAt))}</span>}
        </div>
        {loadError && <div className="panel load-state" role="alert"><p>{loadError}</p><button className="button" onClick={() => retry(value => value + 1)}>Retry connection</button></div>}
        {!data && !loadError && <div className="panel load-state" role="status">Loading site data…</div>}
        {notice && <div className={'notice ' + (notice.error ? 'error' : '')} role={notice.error ? 'alert' : 'status'}>{notice.message}<button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice(undefined)}><X size={17} /></button></div>}
        {data && <>
          {page === 'overview' && <Overview data={data} navigate={navigate} onOpen={setPreview} period={period} setPeriod={setPeriod} />}
          {page === 'live' && <LivePage cameras={data.cameras} onOpen={setPreview} />}
          {page === 'cameras' && <CameraPage data={data} busy={busy}
            add={fields => mutate(() => siteApi.addCamera(fields), (site, camera) => ({ ...site, cameras: [...site.cameras, camera] }), 'Camera added.')}
            update={(id, fields) => void mutate(() => siteApi.updateCamera(id, fields), (site, camera) => ({ ...site, cameras: site.cameras.map(row => row.id === id ? camera : row) }), 'Camera updated.')} />}
          {page === 'incidents' && <IncidentsPage data={data} busy={busy} update={incident => void mutate(
            () => siteApi.updateIncident(incident.id, incident.status === 'Open' ? 'Resolved' : 'Open'),
            (site, saved) => ({ ...site, incidents: site.incidents.map(row => row.id === saved.id ? saved : row) }), 'Incident updated.')} />}
          {page === 'reports' && <ReportsPage data={data} period={period} setPeriod={setPeriod} />}
          {page === 'models' && <ModelsPage data={data} />}
          {page === 'settings' && <SettingsPage settings={data.settings} busy={busy} save={settings => void mutate(
            () => siteApi.updateSettings(settings), (site, saved) => ({ ...site, settings: saved }), 'Preferences saved.')} />}
        </>}
      </main>
    </div>
    {preview && <Dialog title={preview.name} close={() => setPreview(undefined)}><div className="preview-dialog"><CameraFeed camera={preview} /></div></Dialog>}
    {notifications && <Dialog title="Notifications" close={() => setNotifications(false)}><div className="notification-list">
      {!alertCount && <p>No active notifications.</p>}
      {data?.settings.emailAlerts && alerts.map(alert => <p key={alert.id}><CircleAlert size={18} /> <span><strong>{alert.violation}</strong><small>{alert.id} · {alert.severity} severity</small></span></p>)}
      {data?.settings.offlineAlerts && data.cameras.filter(camera => camera.status === 'Offline').map(camera => <p key={camera.id}><CameraIcon size={18} /> <span><strong>{camera.name} is offline</strong><small>{camera.id}</small></span></p>)}
    </div></Dialog>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
