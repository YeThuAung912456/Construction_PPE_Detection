// Run through platform/backend/check_camera_ai.py with a disposable scoped account.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const reviewCheck = process.argv[2] === '--review';
let fixtureServer;
if (reviewCheck) {
  const jpeg = await readFile(new URL('./public/feed/north-gate.jpg', import.meta.url));
  const cameras = [
    { id: 'CCTV-000001', unitId: 'CCTV-000001', name: 'CAM-01', customer: 'Warehouse', group: 'Main Gate', status: 'Online', posterUrl: '/fixture/image' },
    { id: 'CAM-02', unitId: null, name: 'CCTV-000002', customer: 'Depot', group: 'Main Hall', status: 'Offline' },
    { id: 'CAM-03', unitId: null, name: 'CCTV-000003', customer: 'Warehouse', group: 'Main Hall', status: 'Offline' },
  ];
  const account = { username: 'test', role: 'User',
    features: [] };
  const occurredAt = '2026-12-14T03:20:00Z';
  const incidents = [
    { id: 'alert', violation: 'Missing hard hat', severity: 'High' },
    { id: 'detection', violation: 'Car detected', severity: 'Low' },
    { id: 'motion', violation: 'Motion detected', severity: 'Low' },
  ].map(event => ({ ...event, cameraId: 'CCTV-000001', status: 'Open', occurredAt,
    imageUrl: '/api/v1/incidents/' + event.id + '/image' }));
  fixtureServer = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path.startsWith('/api/v1/')) res.setHeader('Content-Type', 'application/json');
    if (path === '/api/v1/session') {
      if (req.headers.referer?.includes('sign-in-check')) {
        res.writeHead(401);
        return res.end();
      }
      const role = ['Owner', 'Admin'].find(value => req.headers.referer?.includes('settings-role=' + value)) ?? account.role;
      return res.end(JSON.stringify({ ...account, role }));
    }
    if (path === '/api/v1/accounts') return res.end('[]');
    if (path === '/api/v1/dashboard') {
      return res.end(JSON.stringify({ incidents, models: [], history: [], cameras,
        settings: { timezone: 'Asia/Yangon', siteName: 'Warehouse', emailAlerts: true, offlineAlerts: true } }));
    }
    if (path.endsWith('/detections')) {
      return res.end(JSON.stringify({ capturedAt: occurredAt, jpeg: jpeg.toString('base64'), width: 960, height: 540,
        people: [], objects: [{ label: 'Person', track_id: 42, x: 100, y: 100, width: 80, height: 160 }] }));
    }
    if (req.method === 'PATCH' && path === '/api/v1/cameras/CCTV-000001') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      Object.assign(cameras[0], JSON.parse(Buffer.concat(chunks)));
      return res.end(JSON.stringify(cameras[0]));
    }
    if (path.endsWith('/image')) {
      res.setHeader('Content-Type', 'image/jpeg');
      return res.end(jpeg);
    }
    if (req.method === 'PATCH' && path === '/api/v1/incidents/motion') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const event = incidents.find(row => row.id === 'motion');
      const { status } = JSON.parse(Buffer.concat(chunks));
      if (status === 'Open') { res.writeHead(409); return res.end('{}'); }
      event.status = status;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify(event));
    }
    const asset = path === '/' ? 'index.html' : path.slice(1);
    if (!/^(index\.html|assets\/[\w.-]+)$/.test(asset)) { res.writeHead(404); return res.end(); }
    const mime = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png' };
    try {
      const file = await readFile(new URL('./dist/' + asset, import.meta.url));
      res.setHeader('Content-Type', mime[asset.split('.').at(-1)] ?? 'application/octet-stream');
      res.end(file);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
}
const base = new URL(reviewCheck ? 'http://127.0.0.1:' + fixtureServer.address().port + '/#review' : process.argv[2]);
if (base.hostname !== '127.0.0.1') throw Error('The settings check requires the loopback test stack.');
const profile = await mkdtemp(join(tmpdir(), 'siteguard-browser-'));
const browser = spawn(process.env.SITEGUARD_TEST_BROWSER, [
  '--headless', '--disable-gpu', '--no-first-run', '--disable-extensions',
  '--remote-debugging-port=0', '--user-data-dir=' + profile, base.href,
], { windowsHide: true, stdio: 'ignore' });
const exited = new Promise(resolve => browser.once('exit', resolve));
async function until(fn, label) {
  const limit = Date.now() + 30000;
  while (Date.now() < limit) {
    let value;
    try { value = await fn(); }
    catch (error) {
      if (!/context|navigat/i.test(error.message)) throw error;
    }
    if (value) return value;
    await delay(200);
  }
  throw Error('settings browser check failed at ' + label);
}
let ws;
try {
  const port = await until(async () => {
    try { return (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]; }
    catch { return null; }
  },'launch');
  const target = await until(async () => (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json())
    .find(p => p.type === 'page' && p.url.startsWith(base.origin)), 'dashboard');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject) => {ws.onopen = resolve; ws.onerror = reject;});
  let seq = 0;
  const pending = new Map();
  ws.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (pending.has(msg.id)) {pending.get(msg.id)(msg); pending.delete(msg.id);}
  };
  function rpc(method, params = {}) {
    const id = ++seq;
    return new Promise(resolve => {pending.set(id,resolve); ws.send(JSON.stringify({id,method,params}));});
  }
  async function evaluate(expression) {
    const response = await rpc('Runtime.evaluate',{expression, awaitPromise:true, returnByValue:true});
    if (response.error || response.result.exceptionDetails) throw Error('settings browser evaluation failed: ' + (response.error?.message ?? response.result.exceptionDetails.text));
    return response.result.result.value;
  }
  if (reviewCheck) {
    const noticeAtCorner = `(() => {
      const notice = document.querySelector('.notice');
      if (!notice) return false;
      const { right, bottom, left, top } = notice.getBoundingClientRect();
      return left >= 0 && innerWidth - right === 12 && innerHeight - bottom === 12
        && notice.contains(document.elementFromPoint(left + 10, top + 10));
    })()`;
    await until(() => evaluate("document.querySelectorAll('.review-card').length === 3 && document.querySelectorAll('.review-day h2').length === 1"), 'dated gallery');
    await until(() => evaluate(`(() => {
      const logo = document.querySelector('.nav-brand img');
      const nav = document.querySelector('.sidebar nav');
      return logo?.naturalWidth > 0 && logo.currentSrc === document.querySelector('link[rel=icon]').href
        && logo.getBoundingClientRect().bottom < nav.getBoundingClientRect().top;
    })()`), 'sidebar brand above navigation');
    await until(() => evaluate(`!document.querySelector('.review-categories') &&
      !!document.querySelector('header .review-controls input') && !!document.querySelector('header .review-controls select')`), 'Review header filters');
    async function reviewStatus(status) {
      await evaluate(`(() => {
        const select = document.querySelector('header .review-controls select');
        select.value = ${JSON.stringify(status)};
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
    }
    await reviewStatus('Resolved');
    await until(() => evaluate("document.querySelector('main .empty')?.textContent === 'No matching events.'"), 'no resolved events');
    await reviewStatus('Open');
    await until(() => evaluate("document.querySelectorAll('.review-card').length === 3"), 'open events');
    await evaluate("document.querySelector('header .review-controls input').focus()");
    await rpc('Input.insertText', { text: 'motion' });
    await until(() => evaluate(`document.querySelectorAll('.review-card').length === 1 &&
      document.querySelector('.review-card strong').textContent === 'Motion detected'`), 'Review header search');
    await evaluate("document.querySelector('.review-card').click()");
    await until(() => evaluate(`(() => {
      const image = document.querySelector('.review-evidence img');
      const info = document.querySelector('.review-detail-info');
      return image?.naturalWidth > 0 && image.getBoundingClientRect().right < info.getBoundingClientRect().left
        && info.textContent.includes('Warehouse') && info.textContent.includes('09:50')
        && !info.textContent.includes('CCTV-000001') && !info.textContent.includes('Unit ID')
        && !!info.querySelector('.review-summary .badge-open')
        && !!info.querySelector('.review-metadata time');
    })()`), 'snapshot and metadata');
    await evaluate("document.querySelector('.review-detail-info button').click()");
    await until(() => evaluate("document.querySelector('.review-detail-info button').textContent.trim() === 'Reopen'"), 'resolve');
    await until(() => evaluate(`(${noticeAtCorner}) && document.querySelector('.notice').textContent.includes('Review status saved.')`), 'Review success at bottom right');
    await evaluate("document.querySelector('.review-detail-info button').click()");
    await until(() => evaluate(`(${noticeAtCorner}) && document.querySelector('.notice').getAttribute('role') === 'alert'`), 'Review error at bottom right');
    await rpc('Emulation.setDeviceMetricsOverride', { width: 480, height: 800, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate(`document.querySelector('.review-evidence').getBoundingClientRect().bottom <
      document.querySelector('.review-detail-info').getBoundingClientRect().top`), 'narrow snapshot layout');
    await until(() => evaluate(noticeAtCorner), 'mobile notice at bottom right');
    await evaluate("document.querySelector('.notice button').click()");
    await until(() => evaluate("!document.querySelector('.notice')"), 'dismiss update notice');
    await evaluate("document.querySelector('dialog .icon-button').click()");
    await until(() => evaluate("!document.querySelector('.review-dialog')"), 'close snapshot');
    await reviewStatus('Resolved');
    await until(() => evaluate(`document.querySelector('.review-card strong')?.textContent === 'Motion detected'
      && document.querySelector('header .review-controls').getBoundingClientRect().right <= innerWidth`), 'mobile review filter and resolved event');
    await evaluate("location.hash = 'incidents'");
    await until(() => evaluate("!!document.querySelector('a[aria-label=Review][aria-current=page]')"), 'previous route');
    console.log('Review header search and status, snapshot layout and update notices passed in headless browser.');

    await rpc('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate("location.hash = 'live'");
    await until(() => evaluate("document.querySelectorAll('.feed-grid .feed').length === 3 && document.querySelector('.feed-image img')?.naturalWidth > 0"), 'live camera grid');
    await until(() => evaluate(`(() => {
      const online = document.querySelector('.feed-status[data-status=Online]');
      const offline = document.querySelector('.feed-status[data-status=Offline]');
      if (!online || !offline) return false;
      const dot = online.getBoundingClientRect();
      const image = online.parentElement.getBoundingClientRect();
      return document.querySelectorAll('.feed-status').length === 3
        && getComputedStyle(online).backgroundColor === 'rgb(52, 211, 153)'
        && getComputedStyle(offline).backgroundColor === 'rgb(248, 113, 113)'
        && dot.width === dot.height && image.right - dot.right === 9 && dot.top - image.top === 9
        && Array.from(document.querySelectorAll('.feed-caption')).every(caption =>
          caption.textContent === caption.closest('.feed').getAttribute('aria-label')
          && getComputedStyle(caption.querySelector('strong')).whiteSpace === 'nowrap');
    })()`), 'CCTV status dots and single-line captions');
    await until(() => evaluate("!document.querySelector('.live-feed').textContent.includes('CCTV-000001')"), 'Unit ID hidden in Live View');
    const feedPoint = await evaluate(`(() => {
      const tile = document.querySelector('.feed[aria-label=CCTV-000002] .feed-image').getBoundingClientRect();
      return {x: tile.left + tile.width / 2, y: tile.top + tile.height / 2};
    })()`);
    await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...feedPoint });
    await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...feedPoint });
    if (!await evaluate("document.querySelectorAll('.feed-grid .feed').length === 3 && !document.querySelector('dialog[open]')")) {
      throw Error('A single click changed Camera grid or opened a dialog');
    }
    await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 2, ...feedPoint });
    await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 2, ...feedPoint });
    await until(() => evaluate(`!document.querySelector('.feed-grid') && !document.querySelector('dialog[open]')
      && document.querySelector('.feed-caption strong')?.textContent === 'CCTV-000002'`), 'double-click switches to One View');
    await evaluate(`document.querySelector('button[aria-label="Camera grid"]').click()`);
    await until(() => evaluate("document.querySelectorAll('.feed-grid .feed').length === 3"), 'return to Camera grid');
    await evaluate(`document.querySelector('.live-site-filter summary').click();
      const customer = document.querySelector('.live-site-options select');
      customer.value = 'Warehouse'; customer.dispatchEvent(new Event('change', {bubbles:true}))`);
    await until(() => evaluate("document.querySelector('.cctv-picker label').textContent === 'CCTV (2)'"), 'customer camera count');
    await evaluate(`(() => {
      const group = document.querySelectorAll('.live-site-options select')[1];
      group.value = 'Main Hall'; group.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await until(() => evaluate(`document.querySelector('.cctv-picker label').textContent === 'CCTV (1)'
      && document.querySelector('.feed-caption strong').textContent === 'CCTV-000003'`), 'group scoped to customer');
    await until(() => evaluate(`(() => {
      const label = document.querySelector('.cctv-picker label').getBoundingClientRect();
      const field = document.querySelector('.cctv-search-field').getBoundingClientRect();
      return label.top > field.top && label.bottom < field.bottom;
    })()`), 'resting CCTV label');
    await evaluate("document.querySelector('.live-reset-button').click(); document.querySelector('.cctv-picker input').focus()");
    await until(() => evaluate(`(() => {
      const label = document.querySelector('.cctv-picker label');
      const field = document.querySelector('.cctv-search-field').getBoundingClientRect();
      const panel = document.querySelector('.cctv-options').getBoundingClientRect();
      return label.textContent === 'CCTV (3)' && label.getBoundingClientRect().top < field.top
        && panel.width === field.width && panel.top === field.bottom;
    })()`), 'floating CCTV label and aligned results');
    await rpc('Input.insertText', { text: 'missing' });
    await until(() => evaluate("document.querySelector('.cctv-options [role=status]')?.textContent === 'No matching cameras.'"), 'empty CCTV search');
    await evaluate(`(() => {
      const input = document.querySelector('.cctv-picker input');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      input.click();
      input.select();
    })()`);
    await rpc('Input.insertText', { text: '000002' });
    await until(() => evaluate(`document.querySelector('.cctv-picker label').textContent === 'CCTV (3)'
      && document.querySelectorAll('.cctv-options li').length === 1
      && document.querySelector('.cctv-options li').textContent.includes('CCTV-000002Offline')`), 'CCTV name search, total count and status');
    await evaluate("document.querySelector('.cctv-search-toggle').click()");
    await until(() => evaluate("document.querySelector('.cctv-options').hidden"), 'CCTV arrow closes the results');
    await evaluate("document.querySelector('.cctv-search-toggle').click()");
    await until(() => evaluate("!document.querySelector('.cctv-options').hidden && document.querySelector('.cctv-picker input').value === '000002'"), 'CCTV arrow reopens the search');
    await evaluate("document.querySelector('.cctv-picker input').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))");
    await until(() => evaluate("!!document.querySelector('.cctv-options [aria-selected=true]')"), 'keyboard CCTV highlight');
    await evaluate("document.querySelector('.cctv-picker input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))");
    await until(() => evaluate(`!document.querySelector('.feed-grid')
      && document.querySelector('.feed-caption strong').textContent === 'CCTV-000002'
      && document.querySelector('.cctv-picker input').getAttribute('aria-expanded') === 'false'`), 'single camera from search');
    await evaluate("document.querySelector('.cctv-picker input').click()");
    const firstResult = await until(() => evaluate(`(() => {
      const row = document.querySelector('.cctv-options li').getBoundingClientRect();
      return row.height ? { x: row.left + 20, y: row.top + row.height / 2 } : null;
    })()`), 'CCTV pointer target');
    await rpc('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...firstResult });
    await rpc('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...firstResult });
    await until(() => evaluate("document.querySelector('.feed-caption strong').textContent === 'CAM-01'"), 'CCTV pointer selection');
    await evaluate("location.hash = 'cameras'");
    await until(() => evaluate(`!!document.querySelector('button[aria-label="Edit CAM-01"]')`), 'camera inventory edit');
    await until(() => evaluate(`Array.from(document.querySelectorAll('tbody tr')).some(row =>
      row.cells[0].textContent === 'CAM-01' && row.cells[1].textContent === 'CCTV-000001')
      && Array.from(document.querySelectorAll('tbody tr')).some(row =>
        row.cells[0].textContent === 'CCTV-000002' && row.cells[1].textContent === 'Unassigned')`), 'linked and unassigned Unit IDs');
    await evaluate(`document.querySelector('button[aria-label="Edit CAM-01"]').click()`);
    await until(() => evaluate(`document.querySelector('dialog input[name=customer]')?.value === 'Warehouse'
      && document.querySelector('dialog input[name=group]')?.value === 'Main Gate'
      && document.querySelector('dialog input[readonly]')?.value === 'CCTV-000001'`), 'customer, group and Unit ID loaded in editor');
    await evaluate("document.querySelector('dialog input[name=group]').focus(); document.querySelector('dialog input[name=group]').select()");
    await rpc('Input.insertText', { text: 'Main Hall' });
    await evaluate("document.querySelector('dialog button[type=submit]').click()");
    await until(() => evaluate(`!document.querySelector('dialog[open]') &&
      Array.from(document.querySelectorAll('tbody tr')).some(row =>
        row.cells[0].textContent === 'CAM-01' && row.cells[3].textContent === 'Main Hall')`), 'save camera group');
    await until(() => evaluate(`(${noticeAtCorner}) && document.querySelector('.notice').textContent.includes('Camera updated.')`), 'camera update at bottom right');
    for (const [route, selector] of [
      ['cameras', 'table'], ['overlay', '.detection-layout'], ['overview', '.metrics'],
      ['reports', '.chart'], ['models', '.model-grid'], ['settings', '.recorder-content'],
      ['profile', '.account-settings'], ['help', 'h1:not(.sr-only)'],
    ]) {
      await evaluate(`location.hash = ${JSON.stringify(route)}`);
      await until(() => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), route);
      if (route === 'overlay') {
        await until(() => evaluate("document.querySelector('.detection-box')?.textContent === 'Person #42'"), 'ByteTrack overlay label');
      }
    }
    await rpc('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.querySelector('.menu').click()");
    await until(() => evaluate("getComputedStyle(document.querySelector('.sidebar')).visibility === 'visible'"), 'mobile navigation');
    await evaluate("document.querySelector('.nav-brand').click()");
    await until(() => evaluate("!!document.querySelector('.live-feed') && !document.querySelector('.sidebar-open')"), 'mobile brand opens Live and closes navigation');
    await evaluate("document.querySelector('.menu').click()");
    await evaluate("document.querySelector('a[aria-label=Settings]').click()");
    await until(() => evaluate(`!!document.querySelector('.recorder-content') && !document.querySelector('.sidebar-open')
      && document.documentElement.scrollWidth === innerWidth`), 'mobile settings layout');
    const settingsNavigation = (count, section) => `(() => {
      const links = document.querySelectorAll('header .recorder-tabs a');
      const current = document.querySelector('header .recorder-tabs [aria-current=page]');
      return links.length === ${count} && current?.textContent === ${JSON.stringify(section)}
        && !document.querySelector('main .recorder-tabs') && document.documentElement.scrollWidth === innerWidth;
    })()`;
    await until(() => evaluate(settingsNavigation(2, 'Camera detection')), 'User settings links in mobile header');
    await evaluate(`document.querySelector('header .recorder-tabs a[href="#settings/general"]').click()`);
    await until(() => evaluate(`(${settingsNavigation(2, 'General')}) && !!document.querySelector('.platform-settings')`), 'General opens from header');
    await evaluate("location.hash = 'settings/model-permissions'");
    await until(() => evaluate(settingsNavigation(2, 'Camera detection')), 'restricted settings bookmark');
    await rpc('Page.navigate', { url: base.origin + '/?settings-role=Admin#accounts' });
    await until(() => evaluate(`(${settingsNavigation(3, 'Accounts')}) && !!document.querySelector('.account-layout')`), 'legacy Admin Accounts bookmark');
    await rpc('Page.navigate', { url: base.origin + '/?settings-role=Owner#settings/model-permissions' });
    await until(() => evaluate(`(${settingsNavigation(4, 'Model permissions')}) && !!document.querySelector('.recorder-panel')`), 'Owner settings links in mobile header');
    await rpc('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate(settingsNavigation(4, 'Model permissions')), 'Owner settings links in desktop header');
    await rpc('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: false });
    await rpc('Page.navigate', { url: base.origin + '/?sign-in-check' });
    await until(() => evaluate("!!document.querySelector('.sign-in-form input[name=password]')"), 'sign in');
    await until(() => evaluate(`(() => {
      const logo = document.querySelector('.sign-in-brand img');
      const icon = document.querySelector('link[rel=icon]');
      if (logo?.naturalWidth !== 800 || logo.naturalHeight !== 800 || icon.href !== logo.currentSrc || icon.type !== 'image/svg+xml') return false;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 40;
      const context = canvas.getContext('2d');
      context.drawImage(logo, 0, 0, 40, 40);
      const pixels = context.getImageData(0, 0, 40, 40).data;
      let bluePixels = 0;
      let transparentPixels = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 66 && pixels[i + 1] === 149 && pixels[i + 2] === 245 && pixels[i + 3] === 255) bluePixels++;
        if (pixels[i + 3] === 0) transparentPixels++;
      }
      return bluePixels > 100 && transparentPixels > 100;
    })()`), 'blue Cyclops logo and tab icon');
    const signInBrandLayout = `(() => {
      const brand = document.querySelector('.sign-in-brand p');
      const logo = document.querySelector('.sign-in-brand img');
      const credit = document.querySelector('.sign-in-credit');
      const panel = document.querySelector('.sign-in-panel');
      if (!brand || !credit || !panel) return false;
      const panelBounds = panel.getBoundingClientRect();
      const creditBounds = credit.getBoundingClientRect();
      return brand.textContent === 'AGB Smart Monitoring'
        && brand.getBoundingClientRect().top >= logo.getBoundingClientRect().bottom
        && credit.textContent === 'Powered by AGB Communicaton Co., Ltd.'
        && panel.contains(credit) && getComputedStyle(credit).textAlign === 'right'
        && Math.abs(creditBounds.right - panelBounds.right) < 1
        && Math.abs(creditBounds.bottom - panelBounds.bottom) < 1
        && creditBounds.top >= document.querySelector('.sign-in-content').getBoundingClientRect().bottom;
    })()`;
    await until(() => evaluate(signInBrandLayout), 'mobile sign-in brand and footer');
    await rpc('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await until(() => evaluate(signInBrandLayout), 'desktop sign-in brand and footer');
    console.log('Camera grid, remaining dashboard pages, mobile navigation and sign-in layout verified.');
  } else {
    await until(() => evaluate("location.origin === " + JSON.stringify(base.origin) + " && document.readyState === 'complete' && !!document.querySelector('#sign-in-title')"), 'sign-in document');
    const user = {username:process.env.SITEGUARD_TEST_USER,password:process.env.SITEGUARD_TEST_PASSWORD};
    if (await evaluate("fetch('/api/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:" +
      JSON.stringify(JSON.stringify(user)) + "}).then(r=>r.status)") !== 200) throw Error('browser login failed');
    await rpc('Page.navigate',{url:base.origin+'/?settings-check#settings'});
    await until(() => evaluate("!!document.querySelector('.detection-config select')"),'camera settings');
    const ok = await evaluate(`(() => {
      const select = document.querySelector('.detection-config select');
      if (Array.from(select.options).some(o => o.value && o.value !== 'motion' && !o.disabled)) return false;
      if (Array.from(document.querySelectorAll('header .recorder-tabs a')).some(link => link.textContent === 'Accounts')) return false;
      select.value = 'motion'; select.dispatchEvent(new Event('change',{bubbles:true})); return true;
    })()`);
    if (!ok) throw Error('scoped settings exposed unexpected choices');
    await until(() => evaluate("!!document.querySelector('.detection-config input[type=checkbox]')"),'motion tools');
    await evaluate(`(() => {
      const form=document.querySelector('.detection-config');
      form.querySelector('input[type=checkbox]').click();
      const input=form.querySelector('input[type=number]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'500');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await evaluate("document.querySelector('.detection-config button').click()");
    await until(() => evaluate("document.querySelector('.notice')?.textContent.includes('Camera detection saved.')"),'save from browser');
    console.log('Scoped camera settings passed in headless browser.');
  }
} finally {
  fixtureServer?.close();
  ws?.close();
  browser.kill();
  await exited;
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
}
