// Local visual diagnostics only. Block successful form writes and external trackers.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const WebSocket = require('next/dist/compiled/ws');
const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const base = option('--url', 'http://localhost:3000');
const label = option('--label', 'current');
const reduced = args.includes('--reduced');
const out = path.resolve('node_modules/.cache/owners-visual');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { base, label, reduced, errors: [], failedScripts: [], cases: [] };
let chrome, socket;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    '--disable-background-networking', '--remote-debugging-port=9338',
    '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'owners-visual-')), 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  let targets;
  for (let i = 0; i < 100; i++) {
    try { targets = await fetch('http://127.0.0.1:9338/json/list').then(r => r.json()); if (targets.length) break; } catch {}
    await pause(100);
  }
  if (!targets?.length) throw new Error('Chrome did not start');
  socket = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  let sequence = 0;
  const pending = new Map();
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
  });
  socket.on('message', async raw => {
    const m = JSON.parse(raw);
    if (m.id) {
      const task = pending.get(m.id);
      if (task) { pending.delete(m.id); m.error ? task.reject(new Error(JSON.stringify(m.error))) : task.resolve(m.result); }
    }
    if (m.method === 'Runtime.exceptionThrown') report.errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') report.errors.push(m.params.args.map(a => a.value || a.description).join(' '));
    if (m.method === 'Network.responseReceived' && m.params.type === 'Script' && m.params.response.status >= 400) report.failedScripts.push({ url: m.params.response.url, status: m.params.response.status });
    if (m.method === 'Fetch.requestPaused') await cdp('Fetch.fulfillRequest', {
      requestId: m.params.requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }], body: '',
    });
  });
  const evaluate = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const poll = async expression => {
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await pause(100); }
    throw new Error('Page readiness timeout');
  };
  const screenshot = async (name, full = false) => {
    const r = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full });
    const filename = `${label}-${name}.png`;
    fs.writeFileSync(path.join(out, filename), Buffer.from(r.data, 'base64'));
    return filename;
  };
  const inspect = () => evaluate(`(() => {
    const headings = [...document.querySelectorAll('h1,h2')].map(el => {
      const rect = el.getBoundingClientRect(); let hidden = [], parent = el;
      while (parent && parent !== document.body) {
        const css = getComputedStyle(parent);
        if (+css.opacity < .99 || css.visibility === 'hidden' || css.display === 'none') hidden.push({ tag: parent.tagName, className: parent.className, opacity: css.opacity, visibility: css.visibility, display: css.display, style: parent.getAttribute('style') });
        parent = parent.parentElement;
      }
      return { id: el.id, text: el.textContent, top: rect.top, height: rect.height, hidden };
    });
    return { scrollY, viewport: innerHeight, height: document.documentElement.scrollHeight, hydrated: !!window.__karamaxOwnersConversions, io: typeof IntersectionObserver, notice: !!document.querySelector('aside[aria-label="Вибір аналітики"]'), headings,
      sections: [...document.querySelectorAll('#main-content > section')].map(el => ({ id: el.id, top: el.getBoundingClientRect().top + scrollY, height: el.getBoundingClientRect().height, display: getComputedStyle(el).display, visibility: getComputedStyle(el).visibility })) };
  })()`);
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
  await cdp('Fetch.enable', { patterns: ['*googletagmanager.com/*', '*googleadservices.com/*', '*doubleclick.net/*', '*api/public/owner-requests'].map(urlPattern => ({ urlPattern })) });
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.removeItem('karamax_owners_privacy_v1'); } catch {}` });
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] });
  for (const [device, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: device === 'mobile' });
    await cdp('Page.navigate', { url: base + '/owners' });
    await poll('document.readyState === "complete" && !!document.getElementById("owners-title")');
    await pause(1800);
    await evaluate('document.documentElement.style.scrollBehavior="auto";scrollTo(0,0)');
    const result = { device, initial: await inspect(), screenshots: [], sections: [] };
    result.screenshots.push(await screenshot(`${device}-hero`));
    await evaluate('scrollTo(0,document.getElementById("analysis").offsetTop-160)');
    await pause(1200);
    result.beforeChoice = await inspect();
    result.screenshots.push(await screenshot(`${device}-before-choice`));
    await evaluate('[...document.querySelectorAll("aside button")].find(el=>el.textContent.includes("Лише необхідне"))?.click()');
    await pause(1000);
    result.afterChoice = await inspect();
    result.screenshots.push(await screenshot(`${device}-after-choice`));
    for (const id of ['analysis-title', 'trust-title', 'strategy-title', 'process-title', 'request-title', 'faq-title']) {
      await evaluate(`document.getElementById(${JSON.stringify(id)}).scrollIntoView({block:'center',behavior:'instant'})`);
      await pause(1000);
      const state = await inspect();
      result.sections.push(state.headings.find(h => h.id === id));
    }
    result.screenshots.push(await screenshot(`${device}-full`, true));
    report.cases.push(result);
    console.log(JSON.stringify({ device, hydrated: result.initial.hydrated, noticeRemoved: !result.afterChoice.notice, sections: result.sections.map(h => ({ id: h.id, hidden: h.hidden })), errors: report.errors.length, failedScripts: report.failedScripts.length }));
  }
  fs.writeFileSync(path.join(out, `${label}.json`), JSON.stringify(report, null, 2));
  console.log('Report: ' + path.join(out, `${label}.json`));
  if (args.includes('--assert') && (report.errors.length || report.failedScripts.length || report.cases.some(result =>
    !result.initial.hydrated || !result.beforeChoice.notice || result.afterChoice.notice || result.sections.some(heading => heading.hidden.length)
  ))) throw new Error('Visual regression: hydration, consent handling or visible section check failed');
  await cdp('Browser.close');
})().catch(error => { console.error(error); console.error(report.errors.slice(0, 5)); process.exitCode = 1; }).finally(() => { socket?.close(); chrome?.kill(); });
