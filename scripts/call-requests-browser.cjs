const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process'), { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict'), bcrypt = require('bcryptjs');
const WebSocket = require('next/dist/compiled/ws'), { ObjectId } = require('mongodb');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = async ({ db, employees, dbName }) => {
   let app, server, browser, socket;
   const base = 'http://127.0.0.1:3018', port = 9356, password = randomUUID();
   const output = path.resolve('node_modules/.cache/call-requests-qa'); fs.mkdirSync(output, { recursive: true });
   try {
      const passwordHash = await bcrypt.hash(password, 4);
      for (const key of ['owner', 'trainee', 'agent']) await db.collection('employees').updateOne({ _id: employees[key]._id }, { $set: { login: 'qa-request-' + key, passwordHash } });
      const targetId = new ObjectId(), hiddenId = new ObjectId();
      await db.collection('leadproperties').insertMany([
         { _id: targetId, title: 'QA browser request', location_text: 'Львів, вул. Тестова, 25', sourceId: randomUUID(), source: 'manual', stage: 'raw', phone: '0970000111', type_estate: 'flat', rooms: 2, floor: 4, floors: 9, square_tot: 60, cost: 70000, currency: 'USD', importedAt: new Date(), callRequests: [], createdAt: new Date(), updatedAt: new Date() },
         { _id: hiddenId, title: 'QA forbidden browser listing', location_text: 'QA hidden street', sourceId: randomUUID(), source: 'secret-source', stage: 'raw', importedAt: new Date(), createdAt: new Date(), updatedAt: new Date() },
      ]);
      process.env.DEBUG = ''; process.env.NEXTAUTH_URL = base; process.env.NEXT_TELEMETRY_DISABLED = '1';
      process.env.NEXTAUTH_SECRET = randomUUID();
      require('@next/env').updateInitialEnv({ MONGODB_URI: process.env.MONGODB_URI, NEXTAUTH_URL: base, NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET, DEBUG: '', NEXT_TELEMETRY_DISABLED: '1' });
      const configPath = require.resolve('next/dist/server/config');
      const config = await require(configPath).default(require('next/constants').PHASE_DEVELOPMENT_SERVER, process.cwd());
      config.distDir = '.next/call-requests-qa-' + dbName.slice(-16);
      require.cache[configPath].exports = { __esModule: true, ...require(configPath), default: async () => config };
      app = require('next')({ dev: true, hostname: '127.0.0.1', port: 3018, conf: config });
      await app.prepare(); server = require('node:http').createServer(app.getRequestHandler());
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(3018, '127.0.0.1', resolve); });
      function client() {
         const jar = new Map();
         const request = async (route, options = {}) => {
            const response = await fetch(base + route, { ...options, headers: { ...options.headers, Cookie: [...jar].map(([key, value]) => key + '=' + value).join('; ') }, redirect: 'manual', signal: AbortSignal.timeout(90000) });
            for (const line of response.headers.getSetCookie()) { const pair = line.split(';')[0], index = pair.indexOf('='); jar.set(pair.slice(0, index), pair.slice(index + 1)); }
            const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = {}; }
            return { status: response.status, data, location: response.headers.get('location') };
         };
         return { jar, request, login: async login => {
            const csrf = await request('/api/auth/csrf');
            await request('/api/auth/callback/credentials', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken: csrf.data.csrfToken, email: login, password, callbackUrl: base + '/crm/call-center', json: 'true' }) });
            assert.ok((await request('/api/auth/session')).data.user?.employeeId);
         } };
      }
      const owner = client(), trainee = client(), agent = client(); await owner.login('qa-request-owner'); await trainee.login('qa-request-trainee'); await agent.login('qa-request-agent');
      for (const route of ['/api/crm/employees', '/api/crm/properties', '/api/crm/operations', `/api/crm/parsing/${targetId}/object`, '/api/crm/call-center/assignees']) assert.equal((await trainee.request(route)).status, 403, route);
      for (const route of ['/crm', '/crm/base', '/crm/parsing', '/crm/objects3', '/crm/advertising']) {
         const response = await trainee.request(route); assert.equal(response.status, 307, route); assert.ok(response.location.endsWith('/crm/call-center'));
      }
      assert.equal((await trainee.request(`/api/crm/parsing/${hiddenId}`)).status, 404);
      console.log('PASS HTTP middleware: real trainee session cannot open other CRM sections/APIs or unassigned listing');

      browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'karamax-requests-'))}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
      let targets; for (let index = 0; index < 80; index++) { try { targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()); if (targets.length) break; } catch {} await wait(250); }
      assert.ok(targets?.length, 'Chrome is available');
      socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      let seq = 0; const pending = new Map(), errors = [];
      const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
      socket.on('message', raw => {
         const message = JSON.parse(raw);
         if (message.id) { const task = pending.get(message.id); if (task) { pending.delete(message.id); message.error ? task.reject(Error(JSON.stringify(message.error))) : task.resolve(message.result); } }
         if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      });
      const evaluate = async expression => { const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
      const poll = async (expression, label) => { for (let index = 0; index < 240; index++) { if (await evaluate(expression)) return; await wait(250); } throw Error('Timed out: ' + label + ' ' + await evaluate('[...document.querySelectorAll("[role=alert]")].map(el=>el.textContent).join(" | ")')); };
      const click = (text, selector = '[role=dialog] button') => evaluate(`(()=>{const button=[...document.querySelectorAll(${JSON.stringify(selector)})].find(el=>el.textContent.trim()===${JSON.stringify(text)});if(!button)throw Error('Button missing: '+${JSON.stringify(text)});button.click();})()`);
      const input = (label, value) => evaluate(`(()=>{const label=[...document.querySelectorAll('[role=dialog] label')].find(el=>el.textContent.replace('*','').trim()===${JSON.stringify(label)});if(!label)throw Error('Input missing');const el=document.getElementById(label.htmlFor);Object.getOwnPropertyDescriptor(el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      const screenshot = async name => { const shot = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(output, name), Buffer.from(shot.data, 'base64')); };
      const cookies = async jar => { await cdp('Network.clearBrowserCookies'); await cdp('Network.setCookies', { cookies: [...jar].map(([name, value]) => ({ name, value, url: base, path: '/', httpOnly: true, sameSite: 'Lax' })) }); };
      await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
      await cookies(owner.jar);
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: base + '/crm/call-center' });
      const rowSelector = `[data-parsing-id="${targetId}"]`;
      await poll(`!!document.querySelector(${JSON.stringify(rowSelector)}) && !![...document.querySelectorAll(${JSON.stringify(rowSelector + ' button')})].find(el=>el.textContent.trim()==='Запит')`, 'owner request button');
      await click('Запит', rowSelector + ' button');
      await poll('!!document.querySelector("[role=dialog]") && !document.body.textContent.includes("Завантаження працівників…")', 'assignment form');
      await evaluate('document.querySelector("[role=dialog] [role=combobox]").dispatchEvent(new MouseEvent("mousedown",{bubbles:true,button:0}))');
      await poll('[...document.querySelectorAll("[role=option]")].some(el=>el.textContent==="QA agent")', 'employee choices');
      await click('QA agent', '[role=option]');
      await input('Що потрібно уточнити', 'Уточнити ціну та адресу для клієнта');
      await screenshot('assignment.png'); await click('Зберегти');
      await poll('!document.querySelector("[role=dialog]")', 'request saved');
      let target = await db.collection('leadproperties').findOne({ _id: targetId });
      const originalRequestId = String(target.callRequests[0]._id);
      assert.equal(target.callRequests[0].assignedToKey, String(employees.agent._id));
      assert.equal(target.callRequests[0].assignedToName, 'QA agent');
      await cookies(agent.jar); await cdp('Page.navigate', { url: base + '/crm/call-center' });
      await poll(`!!document.querySelector(${JSON.stringify(rowSelector)}) && [...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='Запити мені · 1')`, 'realtor assigned request counter');
      await click('Запити мені · 1', 'button');
      await poll(`!!document.querySelector(${JSON.stringify(rowSelector)}) && document.querySelectorAll('[data-parsing-id]').length===1`, 'realtor inbox filter');
      await evaluate(`document.querySelector(${JSON.stringify(rowSelector)}).querySelector('[data-testid="KeyboardArrowDownRoundedIcon"]').closest('button').click()`);
      await poll('document.body.textContent.includes("Виконавець: QA agent")', 'chosen realtor shown on expanded request');
      await screenshot('realtor-inbox.png');
      console.log('PASS browser realtor regression: selected employee persists, appears by name on the request, and receives the request in their inbox');

      // Also exercise editing an existing request and changing its recipient.
      await cookies(owner.jar); await cdp('Page.navigate', { url: base + '/crm/call-center' });
      await poll(`!!document.querySelector(${JSON.stringify(rowSelector)}) && !![...document.querySelectorAll(${JSON.stringify(rowSelector + ' button')})].find(el=>el.textContent.trim()==='Запит')`, 'owner existing request');
      await click('Запит', rowSelector + ' button');
      await poll('!!document.querySelector("[role=dialog]") && !document.body.textContent.includes("Завантаження працівників…")', 'edit recipient form');
      await evaluate('document.querySelector("[role=dialog] [role=combobox]").dispatchEvent(new MouseEvent("mousedown",{bubbles:true,button:0}))');
      await poll('[...document.querySelectorAll("[role=option]")].some(el=>el.textContent==="QA trainee")', 'trainee recipient option');
      await click('QA trainee', '[role=option]');
      await click('Зберегти');
      await poll('!document.querySelector("[role=dialog]")', 'reassigned request saved');
      target = await db.collection('leadproperties').findOne({ _id: targetId });
      assert.equal(String(target.callRequests[0]._id), originalRequestId);
      assert.equal(target.callRequests[0].assignedToKey, String(employees.trainee._id));

      await cookies(trainee.jar); await cdp('Page.navigate', { url: base + '/crm/call-center' });
      await poll(`document.body.textContent.includes('Призначені мені запити') && !!document.querySelector(${JSON.stringify(rowSelector)})`, 'trainee own requests');
      assert.equal(await evaluate(`!!document.querySelector('[data-parsing-id="${hiddenId}"]')`), false);
      assert.equal(await evaluate(`!!document.querySelector('a[href="/crm/parsing"]')`), false);
      await screenshot('trainee-desktop.png');
      await evaluate(`(()=>{const row=document.querySelector(${JSON.stringify(rowSelector)});const button=[...row.querySelectorAll('button')].find(el=>el.textContent.trim()==='Нові');if(!button)throw Error('Status missing');button.click()})()`);
      await poll('!!document.querySelector("[role=dialog]") && document.body.textContent.includes("Результат для запиту")', 'call result with request completion');
      assert.equal(await evaluate('[...document.querySelectorAll("[role=dialog] button")].some(el=>el.textContent.trim()==="Дубль" || el.textContent.trim()==="Відповісти")'), false);
      await input('Опис', 'Зателефонував власнику. Адресу та ціну підтверджено.');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await wait(350);
      assert.ok(await evaluate('[...document.querySelectorAll(".MuiDialog-paper")].every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})'));
      await screenshot('trainee-call-mobile.png');
      await click('Зберегти'); await poll('!document.querySelector("[role=dialog]")', 'one-step communication and request completion');
      target = await db.collection('leadproperties').findOne({ _id: targetId });
      assert.ok(target.callRequests[0].resolvedAt); assert.ok(target.callRequests[0].responseCommunication); assert.equal(target.stage, 'qualified');
      assert.equal(await db.collection('communications').countDocuments({ entityType: 'leadProperty', entityId: targetId }), 1);
      await evaluate('[...document.querySelectorAll("button")].find(el=>el.textContent.trim().startsWith("Виконані ·")).click()');
      await poll(`!!document.querySelector(${JSON.stringify(rowSelector)})`, 'completed request history');
      await evaluate(`document.querySelector(${JSON.stringify(rowSelector)}).querySelector('[data-testid="KeyboardArrowDownRoundedIcon"]').closest('button').click()`);
      await poll('document.body.textContent.includes("Зателефонував власнику. Адресу та ціну підтверджено.")', 'linked communication shown in request');
      await screenshot('completed-mobile.png');
      assert.deepEqual(errors, []);
      console.log('PASS browser: assignee picker, trainee-only workspace, mobile call form, one communication completes request, linked response shown without a separate answer action');
   } finally {
      if (socket?.readyState === WebSocket.OPEN) socket.close(); browser?.kill();
      server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
      if (app) await app.close();
   }
};
