// Run through platform/backend/check_camera_ai.py with a disposable scoped account.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const base = new URL(process.argv[2]);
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
  await until(() => evaluate("location.origin === " + JSON.stringify(base.origin) + " && document.readyState === 'complete' && !!document.querySelector('#sign-in-title')"), 'sign-in document');
  const user = {username:process.env.SITEGUARD_TEST_USER,password:process.env.SITEGUARD_TEST_PASSWORD};
  if (await evaluate("fetch('/api/v1/login',{method:'POST',headers:{'Content-Type':'application/json'},body:" +
    JSON.stringify(JSON.stringify(user)) + "}).then(r=>r.status)") !== 200) throw Error('browser login failed');
  await rpc('Page.navigate',{url:base.origin+'/?settings-check#settings'});
  await until(() => evaluate("!!document.querySelector('.detection-config select')"),'camera settings');
  const ok = await evaluate(`(() => {
    const select = document.querySelector('.detection-config select');
    if (Array.from(select.options).some(o => o.value && o.value !== 'motion' && !o.disabled)) return false;
    if (Array.from(document.querySelectorAll('.recorder-tabs button')).some(b => b.textContent === 'Accounts')) return false;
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
} finally {
  ws?.close();
  browser.kill();
  await exited;
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});
}
