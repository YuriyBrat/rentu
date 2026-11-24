// Real route/model integration in a disposable database. No production data is read.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto');
const mongoose = require('mongoose'), swc = require('next/dist/build/swc');
const vm = require('node:vm');
require('@next/env').loadEnvConfig(process.cwd());
const root = process.cwd(), dbName = 'krm_requestqa_' + randomUUID().replaceAll('-', '').slice(0, 16);
const compiled = new Map();
let currentSession, connected = false;
const stubs = new Map([
   [path.resolve('utils/getSessionUser.js'), { getSessionUser: async () => currentSession }],
   [path.resolve('config/database.js'), { __esModule: true, default: async () => { assert.equal(mongoose.connection.name, dbName); } }],
]);
const resolve = (specifier, from) => {
   const base = specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) : path.resolve(path.dirname(from), specifier);
   return fs.existsSync(base) && fs.statSync(base).isFile() ? base : base + '.js';
};
async function preload(file) {
   file = path.resolve(file);
   if (compiled.has(file) || stubs.has(file)) return;
   compiled.set(file, null);
   const source = fs.readFileSync(file, 'utf8');
   const result = await swc.transform(source, { filename: file, jsc: { parser: { syntax: 'ecmascript' }, target: 'es2022' }, module: { type: 'commonjs' } });
   const mod = new Module(file, module); mod.filename = file; mod.paths = Module._nodeModulePaths(path.dirname(file));
   compiled.set(file, { mod, code: result.code, loaded: false });
   for (const [, specifier] of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) if (specifier.startsWith('@/') || specifier.startsWith('.')) await preload(resolve(specifier, file));
}
function load(file) {
   file = path.resolve(file);
   if (stubs.has(file)) return stubs.get(file);
   const entry = compiled.get(file);
   if (!entry) throw new Error('Not compiled: ' + file);
   if (!entry.loaded) {
      entry.loaded = true;
      const native = entry.mod.require.bind(entry.mod);
      entry.mod.require = name => name.startsWith('@/') || name.startsWith('.') ? load(resolve(name, file)) : native(name);
      entry.mod._compile(entry.code, file);
   }
   return entry.mod.exports;
}

(async () => {
   const uri = new URL(process.env.MONGODB_URI); uri.pathname = '/' + dbName;
   process.env.MONGODB_URI = uri.href;
   await mongoose.connect(uri.href, { serverSelectionTimeoutMS: 15000, autoIndex: false }); connected = true;
   const files = ['app/api/crm/parsing/[id]/workflow/route.js', 'app/api/crm/parsing/route.js', 'app/api/crm/parsing/[id]/route.js', 'app/api/crm/communications/route.js', 'app/api/crm/call-center/route.js', 'app/api/crm/call-center/assignees/route.js'];
   for (const file of files) await preload(file);
   let cachedLead;
   if (process.argv.includes('--warm-schema')) {
      // Reproduce a running dev server that compiled the pre-assignment schema.
      const legacy = fs.readFileSync('models/LeadProperty.js', 'utf8')
         .replace(/^import .*;\r?\n/gm, '')
         .replace(/^\s*(?:assignedToKey|assignedToName|responseCommunication|lastCommunication|lastProcessedAt):.*\r?\n/gm, '')
         .replace('export default LeadProperty;', '');
      vm.runInNewContext(legacy, { Schema: mongoose.Schema, model: mongoose.model.bind(mongoose), models: mongoose.models, installPhoneIndex: load('utils/crm/phoneIndex.js').installPhoneIndex });
      cachedLead = mongoose.models.LeadProperty;
      assert.equal(cachedLead.schema.path('callRequests').schema.path('assignedToKey'), undefined);
   }
   const routes = files.map(load), Lead = load('models/LeadProperty.js').default, Communication = load('models/Communication.js').default;
   if (cachedLead) {
      assert.equal(Lead, cachedLead);
      assert.ok(cachedLead.schema.path('callRequests').schema.path('assignedToKey'));
      console.log('PASS a running server\'s cached legacy model is upgraded in place');
   }
   await Communication.collection.createIndex({ 'meta.callCenter.requestId': 1 }, { unique: true, partialFilterExpression: { 'meta.callCenter.requestId': { $type: 'string' } } });
   const employees = {};
   for (const [key, role] of [['owner', 'owner'], ['manager', 'manager'], ['agent', 'realtor'], ['trainee', 'trainee'], ['otherTrainee', 'trainee']]) {
      const _id = new mongoose.Types.ObjectId(); employees[key] = { _id, role, name: 'QA ' + key };
      await mongoose.connection.db.collection('employees').insertOne({ _id, role, name: 'QA ' + key, isActive: true });
   }
   const actor = key => { const e = employees[key]; return { employeeId: String(e._id), userId: String(e._id), role: e.role, user: { name: e.name, employeeId: String(e._id), role: e.role } }; };
   async function call(index, key, method = 'GET', body, id = '', search = '') {
      currentSession = key ? actor(key) : null;
      const nextUrl = new URL('http://localhost/api?' + search);
      const request = { nextUrl, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body };
      const response = await routes[index][method](request, { params: { id: String(id) } });
      const text = await response.text(); let data; try { data = JSON.parse(text); } catch { data = { error: text }; }
      return { status: response.status, data };
   }
   const ok = response => { assert.equal(response.status, 200, JSON.stringify(response.data)); return response.data; };
   const lead = extra => Lead.create({ stage: 'raw', source: 'manual', sourceId: randomUUID(), title: 'QA task', phone: '0970000111', importedAt: new Date(), ...extra });
   const priority = (id, key, assignedToKey = '') => call(0, key, 'POST', { action: 'priority', level: 'interesting', note: 'QA request ' + key, assignedToKey }, id);
   const personal = await lead({ stage: 'qualified', importedAt: new Date(Date.now() - 86400000) });
   const general = await lead({ source: 'general-source', importedAt: new Date(Date.now() - 3600000) });
   const ordinary = await lead({ source: 'ordinary-source' });
   const assigned = ok(await priority(personal._id, 'owner', String(employees.agent._id)));
   assert.equal(assigned.item.callRequests[0].assignedToKey, String(employees.agent._id));
   assert.equal(assigned.item.callRequests[0].assignedToName, employees.agent.name);
   assert.equal((await Lead.collection.findOne({ _id: personal._id })).callRequests[0].assignedToKey, String(employees.agent._id), 'recipient is persisted, not merely echoed by the API');
   const requestId = assigned.item.callRequests[0]._id;
   const edited = ok(await call(0, 'owner', 'POST', { action: 'priority', assignedToKey: String(employees.agent._id), level: 'urgent', note: 'Confirm price urgently', dueAt: new Date(Date.now() + 86400000).toISOString() }, personal._id));
   assert.equal(edited.item.callRequests[0]._id, requestId);
   assert.equal(edited.item.callRequests[0].assignedToKey, String(employees.agent._id));
   assert.equal(edited.item.callRequests[0].assignedToName, employees.agent.name);
   const inbox = ok(await call(1, 'agent', 'GET', null, '', 'stage=all&callCenter=1&callQueue=assignedRequests'));
   assert.equal(inbox.items[0]._id, String(personal._id));
   assert.equal(inbox.items[0].callRequests[0].assignedToName, employees.agent.name);
   ok(await priority(general._id, 'owner'));
   assert.equal((await priority(ordinary._id, 'owner', new mongoose.Types.ObjectId().toString())).status, 400);
   for (const [page, expected] of [[1, personal], [2, general], [3, ordinary]]) {
      const list = ok(await call(1, 'agent', 'GET', null, '', `callCenter=1&stage=all&pageSize=1&page=${page}`));
      assert.equal(list.items[0]._id, String(expected._id)); assert.equal(list.total, 3);
   }
   console.log('PASS assignment validation and personal/general/ordinary ordering before pagination, including qualified listings');

   const addCommunication = (id, key, extra = {}) => call(3, key, 'POST', { entityType: 'leadProperty', entityId: String(id), type: 'call', text: 'QA reached owner', happenedAt: new Date().toISOString(), ...extra });
   let response = await addCommunication(personal._id, 'manager', { meta: { callCenter: { actorKey: String(employees.agent._id), requestContext: [{ complete: true }], requestId: randomUUID() } }, createdByEmployee: String(employees.agent._id) });
   assert.equal(response.status, 201, JSON.stringify(response.data));
   let record = await Lead.findById(personal._id).lean();
   assert.equal(record.callRequests[0].resolvedAt, null); assert.ok(record.callRequests[0].lastCommunication);
   assert.equal(String((await Communication.findById(record.callRequests[0].lastCommunication)).createdByEmployee), String(employees.manager._id));
   response = await addCommunication(personal._id, 'agent', { requestDecision: 'continue' }); assert.equal(response.status, 201);
   assert.equal((await Lead.findById(personal._id)).callRequests[0].resolvedAt, null);
   response = await addCommunication(personal._id, 'agent', { happenedAt: new Date(Date.now() - 60000).toISOString() }); assert.equal(response.status, 201);
   assert.equal((await Lead.findById(personal._id)).callRequests[0].resolvedAt, null);
   response = await addCommunication(personal._id, 'agent'); assert.equal(response.status, 201);
   record = await Lead.findById(personal._id).lean(); assert.ok(record.callRequests[0].resolvedAt); assert.equal(String(record.callRequests[0].responseCommunication), response.data.item._id); assert.equal(record.callPriorityRank, 0);
   assert.equal((await addCommunication(general._id, 'agent')).status, 201); assert.ok((await Lead.findById(general._id)).callRequests[0].resolvedAt);
   console.log('PASS other-manager processing, authenticated authorship, continue choice, backdated history, assignee completion and general completion');

   const task = await lead({ source: 'trainee-source' }), foreign = await lead({ source: 'foreign-source' });
   ok(await priority(task._id, 'owner', String(employees.trainee._id)));
   ok(await priority(task._id, 'manager', String(employees.otherTrainee._id)));
   ok(await priority(task._id, 'agent'));
   ok(await priority(foreign._id, 'owner', String(employees.otherTrainee._id)));
   let list = ok(await call(1, 'trainee', 'GET', null, '', 'stage=all&callCenter=1'));
   assert.equal(list.total, 1); assert.equal(list.items.length, 1); assert.equal(list.items[0].callRequests.length, 1);
   assert.deepEqual(list.sources, ['trainee-source']); assert.equal('phoneIntel' in list.items[0], false);
   assert.equal((await call(2, 'trainee', 'GET', null, foreign._id)).status, 404);
   assert.equal((await call(0, 'trainee', 'POST', { action: 'claim' }, foreign._id)).status, 404);
   assert.equal((await call(2, 'trainee', 'PATCH', { action: 'markBase' }, foreign._id)).status, 404);
   assert.equal((await call(3, 'trainee', 'GET', null, '', `entityType=leadProperty&entityId=${foreign._id}`)).status, 404);
   assert.equal((await addCommunication(foreign._id, 'trainee')).status, 404);
   assert.equal((await call(1, 'trainee', 'GET', null, '', 'catalog=base')).status, 403);
   assert.equal((await call(1, 'trainee', 'GET', null, '', 'callQueue=generalRequests')).status, 403);
   assert.equal((await call(5, 'trainee')).status, 403);
   const summary = ok(await call(4, 'trainee')); assert.equal(summary.queue.assignedRequests, 1); assert.equal(summary.queue.generalRequests, 0);
   console.log('PASS trainee lists, counts, sources, direct detail/read/write/workflow/history access and general-request isolation');

   async function outcome(outcome, extra = {}) {
      ok(await call(0, 'trainee', 'POST', { action: 'claim' }, task._id));
      return call(0, 'trainee', 'POST', { action: 'outcome', outcome, text: outcome === 'reached' ? 'QA complete' : '', submissionId: randomUUID(), ...extra }, task._id);
   }
   for (const failure of ['no_answer', 'busy', 'wrong_number']) {
      ok(await outcome(failure)); assert.ok((await Lead.findById(task._id)).callRequests.every(request => !request.resolvedAt));
   }
   const submissionId = randomUUID();
   ok(await outcome('reached', { requestDecision: 'continue' })); assert.ok((await Lead.findById(task._id)).callRequests.every(request => !request.resolvedAt));
   ok(await outcome('reached', { submissionId, retainClaim: true }));
   ok(await call(2, 'trainee', 'PATCH', { action: 'markBase', editableFields: true, location_text: 'QA corrected street', phone: '0970000111', contactType: 'owner', callCenter: { infoVerified: 'verified' } }, task._id));
   assert.equal((await Lead.findById(task._id)).stage, 'qualified');
   assert.equal((await Lead.findById(task._id)).reviewStatus, 'actual');
   assert.equal(ok(await call(4, 'trainee')).stats.addedBase, 1, 'A confirmed source listing counts without a duplicate Property');
   await priority(task._id, 'owner', String(employees.trainee._id)); // A new task after completion.
   ok(await call(0, 'trainee', 'POST', { action: 'outcome', outcome: 'reached', text: 'retry', submissionId, retainClaim: true }, task._id));
   record = await Lead.findById(task._id).lean();
   assert.equal(record.callRequests.filter(request => request.resolvedAt).length, 1);
   assert.equal(record.callRequests.filter(request => !request.resolvedAt && request.assignedToKey === String(employees.trainee._id)).length, 1);
   assert.equal(await Communication.countDocuments({ 'meta.callCenter.requestId': submissionId }), 1);
   assert.equal(record.callRequests.find(request => request.assignedToKey === String(employees.otherTrainee._id)).resolvedAt, null);
   assert.equal(record.callRequests.find(request => !request.assignedToKey).resolvedAt, null);
   assert.equal((await call(2, 'trainee', 'PATCH', { propertyId: String(ordinary._id) }, task._id)).status, 403);
   console.log('PASS missed/busy/wrong-number stay open; successful call completes only eligible tasks; trainee Base update; idempotent retry never closes a newer task');
   if (process.argv.includes('--browser')) await require('./call-requests-browser.cjs')({ db: mongoose.connection.db, employees, dbName });
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
   if (connected) {
      assert.match(mongoose.connection.name, /^krm_requestqa_[a-f0-9]{16}$/);
      assert.equal(mongoose.connection.name, dbName);
      await mongoose.connection.dropDatabase(); console.log('Disposable request QA database removed.');
   }
   await mongoose.disconnect();
   process.exit(process.exitCode || 0);
});
