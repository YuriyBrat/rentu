const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const assert = require('node:assert/strict');
const WebSocket = require('next/dist/compiled/ws');
const bcrypt = require('bcryptjs');
const { ObjectId } = require('mongodb');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

module.exports = async ({ db, own, other, dbName }) => {
   let app, server, browser, socket;
   const base = 'http://127.0.0.1:3017', password = randomUUID(), port = 9352;
   const output = path.resolve('node_modules/.cache/owners-qa'); fs.mkdirSync(output, { recursive: true });
   try {
      const passwordHash = await bcrypt.hash(password, 4);
      await db.collection('employees').updateOne({ _id: own }, { $set: { login: 'qa-ui-owner', role: 'owner', passwordHash } });
      await db.collection('employees').updateOne({ _id: other }, { $set: { login: 'qa-ui-viewer', role: 'viewer', passwordHash } });
      const intakeLead = new ObjectId(), declinedLead = new ObjectId(), linkLead = new ObjectId(), manualProperty = new ObjectId(), baseLead = new ObjectId(), baseProperty = new ObjectId(), confirmedLead = new ObjectId();
      await db.collection('leadproperties').insertMany([
         { _id: intakeLead, title: 'QA UI intake', inspectionReservation: { reservedByEmployee: own, reservedByName: 'QA Realtor', expiresAt: new Date(Date.now() + 3600000) } },
         { _id: declinedLead, title: 'QA UI declined' }, { _id: linkLead, title: 'QA UI new source' },
         { _id: baseLead, title: 'QA UI base source', stage: 'moved', propertyId: baseProperty },
         { _id: confirmedLead, title: 'QA UI confirmed base', images: [{ url: '/krm/logo-krm.png' }] },
      ].map(item => ({ stage: 'raw', source: 'manual', sourceId: randomUUID(), importedAt: new Date(), type_estate: 'flat', type_deal: 'продаж',
         location_text: 'QA UI street', phone: '0970000111', leadname: 'QA owner', rooms: 2, square_tot: 50, floor: 2, floors: 5, cost: 75000, currency: 'USD',
         images: [{ url: 'https://example.test/old-source-photo.jpg' }], ...item })));
      await db.collection('properties').insertOne({ _id: manualProperty, title: 'QA UI manual', type_deal: 'продаж', crmStage: 'rs', actualityGroup: 'active', assignee: own, rooms: 3, square_tot: 72, floor: 4, floors: 9, cost: 90000, currency: 'USD', owners: [{ name: 'QA manual owner', phones: ['0980000222'] }], description: 'QA object description', images: [{ url: '/krm/logo-krm.png', stage: 'processed' }], createdAt: new Date(), updatedAt: new Date() });
      await db.collection('properties').insertOne({ _id: baseProperty, title: 'QA UI base draft', sourceLeadId: baseLead, crmStage: 'base', actualityGroup: 'active', createdByEmployee: own, createdAt: new Date(), updatedAt: new Date() });
      process.env.DEBUG = ''; process.env.NEXTAUTH_URL = base; process.env.NEXT_TELEMETRY_DISABLED = '1';
      require('@next/env').updateInitialEnv({ MONGODB_URI: process.env.MONGODB_URI, NEXTAUTH_URL: base, DEBUG: '', NEXT_TELEMETRY_DISABLED: '1' });
      const configPath = require.resolve('next/dist/server/config');
      const config = await require(configPath).default(require('next/constants').PHASE_DEVELOPMENT_SERVER, process.cwd());
      config.distDir = '.next/parsing-object-qa-' + dbName.slice(-16);
      require.cache[configPath].exports = { __esModule: true, ...require(configPath), default: async () => config };
      app = require('next')({ dev: true, hostname: '127.0.0.1', port: 3017, conf: config });
      await app.prepare(); server = require('node:http').createServer(app.getRequestHandler());
      await new Promise(resolve => server.listen(3017, '127.0.0.1', resolve));
      function client() {
         const jar = new Map();
         const request = async (route, options = {}) => {
            const response = await fetch(base + route, { ...options, headers: { ...options.headers, Cookie: [...jar].map(([key, value]) => key + '=' + value).join('; ') }, redirect: 'manual', signal: AbortSignal.timeout(90000) });
            for (const line of response.headers.getSetCookie()) { const pair = line.split(';')[0], i = pair.indexOf('='); jar.set(pair.slice(0, i), pair.slice(i + 1)); }
            let data; try { data = await response.json(); } catch { data = {}; }
            return { status: response.status, data };
         };
         return { jar, request, login: async login => {
            const csrf = await request('/api/auth/csrf');
            await request('/api/auth/callback/credentials', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ csrfToken: csrf.data.csrfToken, email: login, password, callbackUrl: base + '/crm/parsing', json: 'true' }) });
            assert.ok((await request('/api/auth/session')).data.user?.employeeId);
         } };
      }
      const owner = client(), viewer = client(); await owner.login('qa-ui-owner'); await viewer.login('qa-ui-viewer');
      const confirmed = await owner.request(`/api/crm/parsing/${confirmedLead}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'markBase', actualityGroup: 'active' }) });
      assert.equal(confirmed.status, 200); assert.equal(await db.collection('properties').countDocuments({ sourceLeadId: confirmedLead }), 0);
      const history = await owner.request('/api/crm/communications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entityType: 'leadProperty', entityId: String(confirmedLead), type: 'note', text: 'QA Base source history' }) });
      assert.equal(history.status, 201);
      const historyDuplicate = new ObjectId(), historyProperty = new ObjectId(), adminEmployee = new ObjectId();
      await db.collection('employees').insertOne({ _id: adminEmployee, name: 'QA Admin', login: 'qa-ui-admin', role: 'admin', isActive: true, passwordHash });
      const adminClient = client(); await adminClient.login('qa-ui-admin');
      await db.collection('leadproperties').insertOne({ _id: historyDuplicate, title: 'QA history duplicate', stage: 'duplicate', duplicateOf: confirmedLead, source: 'manual', sourceId: randomUUID() });
      await db.collection('properties').insertOne({ _id: historyProperty, title: 'QA history old Property', crmStage: 'base', sourceLeadId: confirmedLead, createdByEmployee: own });
      for (const [entityType, entityId, text] of [['leadProperty', historyDuplicate, 'QA duplicate history'], ['property', historyProperty, 'QA old Property history']]) {
         assert.equal((await owner.request('/api/crm/communications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ entityType, entityId: String(entityId), type: 'note', text }) })).status, 201);
      }
      assert.equal((await viewer.request(`/api/crm/parsing/${confirmedLead}/object`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ action: 'remove-base' }) })).status, 403);
      const baseResult = await owner.request('/api/crm/parsing?catalog=base&stage=all');
      assert.ok(baseResult.data.items.some(item => String(item._id) === String(confirmedLead) && item.images.length === 1));
      assert.equal((await client().request(`/api/crm/parsing/${intakeLead}/object`)).status, 401);
      assert.equal((await viewer.request(`/api/crm/parsing/${intakeLead}/object`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ action: 'review' }) })).status, 403);
      assert.equal((await owner.request(`/api/crm/parsing/${intakeLead}/object`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://invalid.example' }, body: '{}' })).status, 403);
      const check = await owner.request(`/api/crm/parsing/${intakeLead}/object`); assert.equal(check.status, 200); assert.equal(String(check.data.canonical._id), String(intakeLead));
      console.log('PASS HTTP: anonymous/viewer writes/cross-origin denied; authenticated endpoint uses isolated fixtures');
      browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--disable-background-networking', `--remote-debugging-port=${port}`, `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), 'karamax-object-'))}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
      let targets; for (let i = 0; i < 80; i++) { try { targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json()); if (targets.length) break; } catch {} await wait(250); }
      assert.ok(targets?.length);
      socket = new WebSocket(targets.find(target => target.type === 'page').webSocketDebuggerUrl);
      await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      let seq = 0; const pending = new Map(), errors = [], communicationRequests = [];
      const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
      socket.on('message', raw => { const message = JSON.parse(raw); if (message.id) { const task = pending.get(message.id); if (task) { pending.delete(message.id); message.error ? task.reject(Error(JSON.stringify(message.error))) : task.resolve(message.result); } } if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text); if (message.method === 'Network.requestWillBeSent' && message.params.request.url.includes('/api/crm/communications?')) communicationRequests.push(message.params.request.url); });
      const evaluate = async expression => { const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; };
      const poll = async (expression, label) => { for (let i = 0; i < 240; i++) { if (await evaluate(expression)) return; await wait(250); } const alert = await evaluate('Array.from(document.querySelectorAll("[role=alert]")).map(el=>el.textContent).join(" | ")'); throw Error('Timed out: ' + label + ' ' + alert); };
      const click = text => evaluate(`(()=>{const button=[...document.querySelectorAll('[role=dialog] button')].find(el=>el.textContent.trim()===${JSON.stringify(text)});if(!button)throw Error('Button missing');button.click();})()`);
      const input = (label, value) => evaluate(`(()=>{const formLabel=[...document.querySelectorAll('[role=dialog] label')].find(el=>el.textContent.replace('*','').trim()===${JSON.stringify(label)});if(!formLabel)throw Error('Input label missing');const el=document.getElementById(formLabel.htmlFor);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(value)});el.dispatchEvent(new Event('input',{bubbles:true}));})()`);
      const save = async name => { const shot = await cdp('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(output, name), Buffer.from(shot.data, 'base64')); };
      await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable');
      await cdp('Network.setCookies', { cookies: [...owner.jar].map(([name, value]) => ({ name, value, url: base, path: '/', httpOnly: true, sameSite: 'Lax' })) });
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: base + '/crm/parsing' });
      const openReview = async id => {
         await poll(`!!document.querySelector('[data-parsing-id="${id}"]')`, 'parsing fixture');
         await evaluate(`(()=>{const row=document.querySelector('[data-parsing-id="${id}"]');const button=[...row.querySelectorAll('button')].find(el=>['Нові','Їде на огляд','БАЗА'].some(text=>el.textContent.includes(text)));if(!button)throw Error('Status button missing');button.click();})()`);
         await poll('!!document.querySelector("[data-testid=parsing-contact-actions]")', 'review entry');
         assert.ok(await evaluate('(()=>{const b=[...document.querySelectorAll("[data-testid=parsing-contact-actions] button")].map(el=>el.getBoundingClientRect());return b.every(r=>Math.abs(r.top-b[0].top)<2)&&b.every((r,i)=>!i||r.left>b[i-1].left)})()'));
         await save('parsing-contact-actions.png');
         await click('Взяти в роботу');
         await poll('!!document.querySelector("[role=dialog]") && document.body.textContent.includes("Огляд і картка об’єкта") && document.body.textContent.includes("Еталон ·")', 'object overview');
      };
      await openReview(intakeLead);
      await click('Прев’ю оголошення');
      await poll(`document.body.textContent.includes("Перегляд оголошення") && !document.querySelector('[aria-label="Завантаження прев’ю"]')`, 'source preview');
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog]")).at(-1).textContent.includes("50 м²")'));
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog]")).at(-1).textContent.includes("0970000111")'));
      await click('Повернутися до прив’язки');
      assert.equal(await evaluate('document.querySelectorAll("[role=dialog]").length'), 1);
      await click('Взяти в роботу');
      await poll('!!document.querySelector("[role=dialog] form")', 'prefilled property form'); await wait(500);
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog] input")).some(el=>el.value==="QA UI street")'));
      assert.ok(!await evaluate('document.querySelector("[role=dialog]").innerHTML.includes("old-source-photo.jpg")'));
      await save('parsing-object-form.png'); await click('Зберегти та взяти в роботу');
      await poll('!document.querySelector("[role=dialog]")', 'take complete');
      const after = await db.collection('properties').find({ sourceLeadId: intakeLead }).toArray(); assert.equal(after.length, 1); assert.equal(after[0].crmStage, 'rs'); assert.equal(String(after[0].assignee), String(own));
      console.log('PASS browser take: prefilled fields, source photos excluded, reserved review completes into one RS object');
      await openReview(declinedLead); await click('Оглянув — не взяв');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await wait(300);
      assert.ok(await evaluate('(()=>{const r=document.querySelector(".MuiDialog-paper").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})()'));
      await save('parsing-object-mobile.png'); await click('Зберегти результат'); await poll('!document.querySelector("[role=dialog]")', 'declined complete');
      const declined = await db.collection('leadproperties').findOne({ _id: declinedLead }); assert.equal(declined.stage, 'qualified'); assert.equal(declined.inspectionReview.result, 'not_taken');
      assert.equal(await db.collection('properties').countDocuments({ sourceLeadId: declinedLead }), 0);
      const filterResult = await owner.request('/api/crm/parsing?stage=inspected'); assert.equal(filterResult.status, 200); assert.ok(filterResult.data.items.some(item => String(item._id) === String(declinedLead)));
      console.log('PASS browser declined: mobile dialog fits, inspected/free result appears in the inspected filter');
      const operationResult = await owner.request('/api/crm/operations?type=review');
      assert.equal(operationResult.status, 200);
      assert.ok(operationResult.data.items.some(item => String(item.review?.sourceLeadId?._id) === String(declinedLead) && !item.property));
      communicationRequests.length = 0;
      await cdp('Page.navigate', { url: base + '/crm/base' });
      await poll(`!!document.querySelector('[data-base-id="${confirmedLead}"]')`, 'Base reads source model');
      assert.ok(!await evaluate(`!!document.querySelector('[data-base-id="${intakeLead}"]')`));
      assert.equal(communicationRequests.length, 0, 'Collapsed Base list must not request communication histories');
      await evaluate(`document.querySelector('[data-base-id="${confirmedLead}"] [aria-label="Переглянути оголошення та комунікації"]').click()`);
      await poll('document.querySelector("[role=dialog]")?.textContent.includes("QA Base source history") && document.querySelector("[role=dialog]")?.textContent.includes("QA duplicate history") && document.querySelector("[role=dialog]")?.textContent.includes("QA old Property history")', 'lazy combined history in eye preview');
      assert.equal(new Set(communicationRequests).size, 1, 'Only the opened object history is requested');
      assert.ok(communicationRequests.length <= 2, 'React development StrictMode may abort and repeat the first effect');
      await click('Закрити');
      await evaluate(`document.querySelector('[data-base-id="${confirmedLead}"] [aria-label="Розгорнути оголошення"]').click()`);
      await poll('document.body.textContent.includes("QA Base source history")', 'Base source communications');
      assert.ok(await evaluate(`document.querySelector('[data-base-id="${confirmedLead}"] img').getAttribute('src')==='/krm/logo-krm.png'`));
      await save('base-source-mobile.png');
      await evaluate(`Array.from(document.querySelector('[data-base-id="${confirmedLead}"]').querySelectorAll('button')).find(el=>el.textContent.includes('Прибрати з Бази')).click()`);
      await poll('!!document.querySelector("[role=dialog]") && document.querySelector("[role=dialog]").textContent.includes("Запис залишиться в парсингу")', 'Base removal confirmation');
      await click('Прибрати з Бази');
      await poll(`!document.querySelector('[data-base-id="${confirmedLead}"]') && !document.querySelector('[role=dialog]')`, 'Base removal complete');
      assert.ok((await db.collection('leadproperties').findOne({ _id: confirmedLead })).baseRemovedAt);
      assert.equal(await db.collection('communications').countDocuments({ $or: [{ entityType: 'leadProperty', entityId: { $in: [confirmedLead, historyDuplicate] } }, { entityType: 'property', entityId: historyProperty }] }), 3);
      assert.ok((await owner.request('/api/crm/parsing?stage=all&q=' + confirmedLead)).data.items.some(item => String(item._id) === String(confirmedLead)));
      assert.equal((await owner.request(`/api/crm/parsing/${confirmedLead}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'markBase', actualityGroup: 'active' }) })).status, 200);
      assert.ok((await owner.request('/api/crm/parsing?catalog=base&stage=all')).data.items.some(item => String(item._id) === String(confirmedLead)));
      assert.equal((await adminClient.request(`/api/crm/parsing/${confirmedLead}/object`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ action: 'remove-base' }) })).status, 200);
      console.log('PASS Base page: no history preload, eye loads source/duplicate/old Property history; owner UI and admin HTTP removal preserve parsing/history/links; marking Base restores visibility');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
      await cdp('Page.navigate', { url: base + '/crm/objects3?property=' + manualProperty });
      await poll('Array.from(document.querySelectorAll("button")).some(el=>el.getAttribute("aria-label")==="Прив’язка до парсингу")', 'manual object link action');
      await evaluate('Array.from(document.querySelectorAll("button")).find(el=>el.getAttribute("aria-label")==="Прив’язка до парсингу").click()');
      await poll('document.body.textContent.includes("Показати також нові оголошення")', 'canonical selector');
      await input('Пошук за адресою, телефоном або ID', 'QA UI new source'); await wait(700);
      assert.ok(!await evaluate(`!!document.querySelector('[data-candidate-id="${linkLead}"]')`));
      await evaluate('document.querySelector("[role=dialog] input[type=checkbox]").click()');
      await poll(`!!document.querySelector('[data-candidate-id="${linkLead}"]')`, 'new listing candidate');
      await click('Вибрати');
      await click('Переглянути картку');
      await poll('document.body.textContent.includes("Перегляд оголошення")', 'candidate preview');
      await click('Повернутися до прив’язки');
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog] button")).some(el=>el.textContent.trim()==="Обрано")'));
      await save('parsing-object-link.png'); await click('Підтвердити прив’язку'); await poll('!document.querySelector("[role=dialog]")', 'link complete');
      const linked = await db.collection('properties').findOne({ _id: manualProperty }); assert.equal(String(linked.sourceLeadId), String(linkLead)); assert.equal(linked.images.length, 1);
      await cdp('Page.navigate', { url: base + '/crm/parsing' });
      await openReview(baseLead);
      assert.ok(await evaluate('document.querySelector("[role=dialog]").textContent.includes("Нові записи Бази залишаються в парсингу")'));
      assert.ok(!await evaluate('Array.from(document.querySelectorAll("[role=dialog] a")).some(el=>el.href.includes("/crm/objects3"))'));
      await click('Обрати вже внесений об’єкт замість початкової картки');
      await input('Пошук за адресою, телефоном або ID', 'QA UI manual');
      await poll(`!!document.querySelector('[data-candidate-id="${manualProperty}"]')`, 'existing object identity');
      assert.ok(await evaluate('document.querySelector("[role=dialog]").textContent.includes("72 м²") && document.querySelector("[role=dialog]").textContent.includes("0980000222")'));
      await click('Вибрати');
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog] button")).find(el=>el.textContent.trim()==="Підтвердити прив’язку").disabled'));
      await click('Переглянути картку');
      await poll('document.body.textContent.includes("QA object description")', 'full object preview');
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog]")).at(-1).querySelectorAll("img").length===1'));
      await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }); await wait(300);
      assert.ok(await evaluate('Array.from(document.querySelectorAll(".MuiDialog-paper")).every(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth})'));
      await save('parsing-preview-mobile.png');
      await click('Повернутися до прив’язки');
      assert.ok(await evaluate('Array.from(document.querySelectorAll("[role=dialog] button")).some(el=>el.textContent.trim()==="Обрано")'));
      await click('Закрити');
      await cdp('Page.navigate', { url: base + '/crm/objects3?property=' + manualProperty });
      await poll('Array.from(document.querySelectorAll("button")).some(el=>el.getAttribute("aria-label")==="Прив’язка до парсингу")', 'linked object');
      await evaluate('Array.from(document.querySelectorAll("button")).find(el=>el.getAttribute("aria-label")==="Прив’язка до парсингу").click()');
      await poll('document.body.textContent.includes("Тут можна додати інше оголошення")', 'existing link explanation');
      assert.deepEqual(errors, []);
      console.log('PASS browser identity/link: ordered actions, source/object preview, details/phones, nested mobile dialogs retain selection; draft merge needs confirmation; existing links explained');
   } finally {
      if (socket?.readyState === WebSocket.OPEN) socket.close(); browser?.kill();
      server?.closeAllConnections(); if (server) await new Promise(resolve => server.close(resolve));
      if (app) await app.close();
   }
};
