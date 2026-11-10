// Transactional integration checks in a temporary database; no production CRM records are read or changed.
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const swc = require('next/dist/build/swc');
require('@next/env').loadEnvConfig(process.cwd());
const dbName = 'krm_objqa_' + randomUUID().replaceAll('-', '').slice(0, 16);
const compiled = new Map();
const root = process.cwd();
async function preload(filename) {
   filename = path.resolve(filename);
   if (compiled.has(filename)) return;
   compiled.set(filename, null);
   const source = fs.readFileSync(filename, 'utf8');
   const result = await swc.transform(source, { filename, jsc: { parser: { syntax: 'ecmascript' }, target: 'es2022' }, module: { type: 'commonjs' } });
   const mod = new Module(filename, module); mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
   compiled.set(filename, { code: result.code, mod, loaded: false });
   for (const [, specifier] of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      if (specifier.startsWith('@/') || specifier.startsWith('.')) await preload(resolveLocal(specifier, filename));
   }
}
function resolveLocal(specifier, from) {
   const base = specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) : path.resolve(path.dirname(from), specifier);
   return fs.existsSync(base) && fs.statSync(base).isFile() ? base : base + '.js';
}
function load(filename) {
   const entry = compiled.get(path.resolve(filename));
   if (!entry) throw new Error('Module was not precompiled: ' + filename);
   if (!entry.loaded) {
      entry.loaded = true;
      const nativeRequire = entry.mod.require.bind(entry.mod);
      entry.mod.require = specifier => specifier.startsWith('@/') || specifier.startsWith('.') ? load(resolveLocal(specifier, entry.mod.filename)) : nativeRequire(specifier);
      entry.mod._compile(entry.code, entry.mod.filename);
   }
   return entry.mod.exports;
}
let db;
(async () => {
   const uri = new URL(process.env.MONGODB_URI); uri.pathname = '/' + dbName;
   process.env.MONGODB_URI = uri.href;
   await mongoose.connect(uri.href, { serverSelectionTimeoutMS: 15000, autoIndex: false });
   db = mongoose.connection.db;
   assert.equal(db.databaseName, dbName);
   await preload('utils/crm/parsingObjects.js');
   const { mutateParsingObject: mutate, canonicalLead, getParsingObject } = load(path.resolve('utils/crm/parsingObjects.js'));
   const Property = load(path.resolve('models/Property.js')).default;
   const Lead = load(path.resolve('models/LeadProperty.js')).default;
   const Operation = load(path.resolve('models/OperationEvent.js')).default;
   const Communication = load(path.resolve('models/Communication.js')).default;
   const Employee = load(path.resolve('models/Employee.js')).default;
   await Promise.all([Property.init(), Lead.init(), Operation.init(), Communication.init(), Employee.init()]);
   await Operation.collection.createIndex({ 'review.submissionId': 1 }, { unique: true, partialFilterExpression: { 'review.submissionId': { $type: 'string' } } });
   const own = new mongoose.Types.ObjectId(), other = new mongoose.Types.ObjectId();
   await db.collection('employees').insertMany([{ _id: own, name: 'QA Realtor', role: 'realtor', isActive: true }, { _id: other, name: 'QA Other', role: 'realtor', isActive: true }]);
   const actor = { user: { name: 'QA Realtor' }, role: 'realtor', employeeId: own };
   const admin = { user: { name: 'QA Owner' }, role: 'owner', employeeId: own };
   const rival = { user: { name: 'QA Other' }, role: 'realtor', employeeId: other };
   const lead = async extra => Lead.create({ title: 'QA apartment', source: 'manual', sourceId: randomUUID(), type_estate: 'flat', type_deal: 'продаж', location_text: 'QA Street', phone: '+380000000111', ...extra });
   const rejects = (work, status) => assert.rejects(work, failure => failure.status === status);

   const a = await lead({ images: [{ url: 'https://example.test/old.jpg' }] });
   const submissionId = randomUUID();
   const prepared = await Promise.all([mutate(a._id, { action: 'prepare', submissionId }, actor), mutate(a._id, { action: 'prepare', submissionId }, actor)]);
   assert.equal(String(prepared[0].propertyId), String(prepared[1].propertyId));
   assert.equal(await Property.countDocuments({ sourceLeadId: a._id }), 0);
   const propertyId = prepared[0].propertyId;
   let property = await Property.findById(propertyId);
   assert.equal(property, null);
   await rejects(() => mutate(a._id, { action: 'prepare', submissionId: randomUUID() }, rival), 409);
   console.log('PASS concurrent/retried prepare: one reserved ID, zero Property records; rival blocked');

   const uploaded = { url: 'https://example.test/new.jpg', public_id: 'qa-new', stage: 'processed' };
   await mutate(a._id, { action: 'attach-images', submissionId }, actor, { uploadedImages: [uploaded] });
   assert.equal(await Property.countDocuments({ sourceLeadId: a._id }), 0);
   await rejects(() => mutate(a._id, { action: 'review', result: 'taken', submissionId, assignee: own, propertyData: { title: '' } }, actor), 400);
   assert.equal(await Property.countDocuments({ sourceLeadId: a._id }), 0);
   const take = { action: 'review', result: 'taken', submissionId, assignee: own, propertyData: { title: 'QA corrected', images: [uploaded] } };
   const completed = await Promise.all([mutate(a._id, take, actor), mutate(a._id, take, actor)]);
   property = await Property.findById(propertyId);
   assert.equal(property.crmStage, 'rs'); assert.equal(String(property.assignee), String(own)); assert.equal(property.title, 'QA corrected'); assert.equal(property.images.length, 1);
   assert.equal(await Operation.countDocuments({ 'review.submissionId': submissionId }), 1);
   assert.ok(!(await Lead.findById(a._id)).inspectionReservation?.expiresAt);
   assert.ok(completed.every(result => result.ok));
   await rejects(() => mutate(a._id, { action: 'review', result: 'not_taken', submissionId: randomUUID() }, rival), 403);
   console.log('PASS atomic take: failed validation creates nothing; concurrent retry creates one RS object/review with uploaded photos; source photos excluded');

   const b = await lead(), child = await lead({ duplicateOf: b._id, stage: 'duplicate' });
   await mutate(b._id, { action: 'duplicate', canonicalId: a._id }, admin);
   assert.equal(String((await Lead.findById(child._id)).duplicateOf), String(a._id));
   assert.equal(String((await Lead.findById(b._id)).duplicateOf), String(a._id));
   assert.equal(String((await canonicalLead(child._id))._id), String(a._id));
   assert.equal((await getParsingObject(child._id, admin)).duplicateCount, 2);
   await rejects(() => mutate(a._id, { action: 'duplicate', canonicalId: child._id }, admin), 400);
   console.log('PASS duplicates: children flattened to the canonical, group inherits the property; self/cycle linking rejected');

   const c = await lead();
   await mutate(c._id, { action: 'review', result: 'not_taken', submissionId: randomUUID(), reason: 'cosmic_price', note: 'QA price' }, actor);
   const declined = await Lead.findById(c._id);
   assert.ok(!declined.propertyId); assert.equal(await Property.countDocuments({ sourceLeadId: c._id }), 0); assert.equal(declined.actualityGroup, 'active');
   assert.equal(declined.inspectionReview.result, 'not_taken');
   assert.ok(declined.inspectedAt);
   const declinedEvent = await Operation.findOne({ 'review.sourceLeadId': c._id });
   assert.equal(declinedEvent.property, null); assert.equal(declinedEvent.review.source, 'parsing');
   await mutate(c._id, { action: 'review', result: 'not_held', submissionId: randomUUID(), note: 'QA repeat visit cancelled' }, actor);
   assert.ok((await Lead.findById(c._id)).inspectedAt, 'An aborted later visit must not erase a completed inspection');
   console.log('PASS not taken: inspected/free LeadProperty and counted review linked to source; zero Property records');

   const d = await lead({ inspectionReservation: { reservedByEmployee: other, reservedByName: 'QA Other', expiresAt: new Date(Date.now() + 3600000) } });
   await rejects(() => mutate(d._id, { action: 'prepare', submissionId: randomUUID() }, actor), 423);
   const absent = randomUUID();
   await mutate(d._id, { action: 'review', result: 'not_held', note: 'QA cancelled', submissionId: absent }, rival);
   await mutate(d._id, { action: 'review', result: 'not_held', note: 'QA cancelled', submissionId: absent }, rival);
   assert.equal(await Operation.countDocuments({ 'review.submissionId': absent }), 0);
   assert.equal(await Communication.countDocuments({ 'meta.parsingReview.submissionId': absent }), 1);
   assert.ok(!(await Lead.findById(d._id)).inspectionReservation?.expiresAt);
   console.log('PASS reservation ownership and cancellation: no completed inspection counted; one history entry on retry');

   const manual = await Property.create({ title: 'QA manual property', assignee: own, crmStage: 'rs', actualityGroup: 'active', images: [{ url: 'https://example.test/manual.jpg' }] });
   const e = await lead(), f = await lead();
   await mutate(e._id, { action: 'link', propertyId: manual._id }, actor);
   await mutate(f._id, { action: 'link', propertyId: manual._id }, actor);
   assert.equal(String((await Lead.findById(f._id)).duplicateOf), String(e._id));
   assert.equal(String((await Property.findById(manual._id)).sourceLeadId), String(e._id));
   assert.equal((await Property.findById(manual._id)).images[0].url, 'https://example.test/manual.jpg');
   await rejects(() => mutate(e._id, { action: 'link', propertyId: manual._id }, actor), 409);
   assert.equal((await getParsingObject(e._id, actor)).canReplaceDraft, false);
   await rejects(() => mutate(e._id, { action: 'link', propertyId: manual._id }, rival), 403);
   console.log('PASS late linking: manual property unchanged, new listing joins its existing canonical; phone alone never links anything');
   const g = await lead({ leadname: 'QA corrected owner', location_text: 'QA corrected address' });
   const operator = { ...actor, role: 'callcenter' };
   await mutate(g._id, { action: 'base', actualityGroup: 'inactive', marketReason: 'sold_owner', syncAddress: true }, operator, { callCenter: true });
   assert.equal(await Property.countDocuments({ sourceLeadId: g._id }), 0);
   const baseLead = await Lead.findById(g._id);
   assert.equal(baseLead.actualityGroup, 'inactive'); assert.equal(baseLead.actualityNote, 'sold_owner'); assert.equal(baseLead.stage, 'qualified');
   await mutate(g._id, { action: 'base', actualityGroup: 'active' }, operator, { callCenter: true });
   const initialView = await getParsingObject(g._id, admin);
   assert.equal(initialView.canReplaceDraft, false); assert.equal(initialView.property, null);
   assert.equal(initialView.canonical.owners[0].name, 'QA corrected owner');
   assert.equal(initialView.canonical.location_text, 'QA corrected address');
   await mutate(g._id, { action: 'link', propertyId: manual._id }, actor);
   assert.equal(String((await canonicalLead(g._id))._id), String(e._id));
   console.log('PASS Base: availability/contact stay on source; late manual link needs no duplicate draft or merge');
   const cancelled = await lead(); const cancelId = randomUUID();
   await mutate(cancelled._id, { action: 'prepare', submissionId: cancelId }, actor);
   await mutate(cancelled._id, { action: 'cancel', submissionId: cancelId }, actor);
   assert.equal(await Property.countDocuments({ sourceLeadId: cancelled._id }), 0); assert.ok(!(await Lead.findById(cancelled._id)).parsingIntake?.employee);
   const legacyLead = await lead({ stage: 'moved' });
   const legacy = await Property.create({ title: 'QA legacy Base', sourceLeadId: legacyLead._id, crmStage: 'base', createdByEmployee: own });
   await Lead.updateOne({ _id: legacyLead._id }, { $set: { propertyId: legacy._id } });
   const legacyBefore = JSON.stringify((await Property.findById(legacy._id)).toObject());
   await getParsingObject(legacyLead._id, actor);
   assert.equal(JSON.stringify((await Property.findById(legacy._id)).toObject()), legacyBefore);
   const legacyIntake = randomUUID(); await mutate(legacyLead._id, { action: 'prepare', submissionId: legacyIntake }, actor);
   await mutate(legacyLead._id, { action: 'review', result: 'taken', submissionId: legacyIntake, assignee: own, propertyData: { title: 'QA legacy taken', images: [] } }, actor);
   assert.equal(await Property.countDocuments({ sourceLeadId: legacyLead._id }), 1); assert.equal((await Property.findById(legacy._id)).crmStage, 'rs');
   console.log('PASS cancellation creates no Property; legacy read leaves records intact, taking reuses the existing Property');
   const available = await lead(), loyal = await lead({ stage: 'qualified', callCenter: { inspectionLoyalty: 'yes' }, inspectionReservation: { reservedByEmployee: own, expiresAt: new Date(Date.now() + 3600000) } });
   await mutate(loyal._id, { action: 'duplicate', canonicalId: available._id }, actor);
   const canonical = await Lead.findById(available._id);
   assert.equal(canonical.callCenter.inspectionLoyalty, 'yes'); assert.ok(canonical.inspectionReservation.expiresAt > new Date());
   const hidden = await getParsingObject(a._id, rival);
   assert.equal(hidden.property.ownerContactsHidden, true); assert.equal(hidden.property.owners.length, 0); assert.equal(hidden.canReview, false);
   assert.equal(hidden.canonical.ownerContactsHidden, true); assert.equal(hidden.canonical.owners.length, 0);
   const otherOperator = { ...rival, role: 'callcenter' };
   await mutate(a._id, { action: 'base', actualityGroup: 'paused', marketReason: 'thinking' }, otherOperator, { callCenter: true });
   assert.equal((await Property.findById(propertyId)).crmStage, 'rs');
   assert.equal(String((await Property.findById(propertyId)).assignee), String(own));
   await mutate(a._id, { action: 'base', actualityGroup: 'active' }, otherOperator, { callCenter: true });
   console.log('PASS canonical replacement retains inspection readiness/reservation; foreign property contacts remain hidden; operator market updates preserve RS/assignee');
   await preload('utils/crm/parsingStats.js');
   const { getParsingStats } = load(path.resolve('utils/crm/parsingStats.js'));
   const paused = await lead({ stage: 'qualified', actualityGroup: 'paused' });
   const stats = await getParsingStats({ _id: { $in: [c._id, paused._id, a._id] } });
   assert.equal(stats.inspected, 1); assert.equal(stats.paused, 1); assert.equal(stats.objects, 1);
   console.log('PASS shared Mongo counters: inspected source, paused source and working Property are distinct; cancelled repeat visit preserves inspection');
   const { retryCallQueueStages } = load(path.resolve('utils/crm/communicationOutcome.mjs'));
   const retryFixture = async (lastOutcome, nextContactAt = null) => lead({ stage: 'qualified', actualityGroup: 'active', callQueue: { lastOutcome, nextContactAt } });
   const recovered = await retryFixture('no_answer'), failedLatest = await retryFixture('reached'), legacyBusy = await retryFixture('');
   const noteOnly = await retryFixture('no_answer'), scheduled = await retryFixture('no_answer', new Date(Date.now() + 3600000)), wrongNumber = await retryFixture('no_answer');
   const attempt = (target, text, happenedAt, outcome, employee = own, type = 'call') => ({ entityType: 'leadProperty', entityId: target._id, type, text, happenedAt: new Date(happenedAt), createdByEmployee: employee, meta: outcome ? { callCenter: { outcome } } : {} });
   await Communication.create([
      attempt(recovered, 'Недодзвін', '2026-11-02T12:00:00Z', 'no_answer'),
      attempt(recovered, 'Поговорили, готовий до огляду', '2026-11-05T12:00:00Z', null, other),
      attempt(recovered, 'Нотатка після розмови', '2026-11-06T12:00:00Z', null, own, 'note'),
      attempt(failedLatest, 'Поговорили', '2026-11-02T12:00:00Z', 'reached'),
      attempt(failedLatest, 'Недодзвін', '2026-11-05T12:00:00Z', 'no_answer', other),
      attempt(legacyBusy, 'Зайнято', '2026-11-05T12:00:00Z'),
      attempt(noteOnly, 'Просто нотатка', '2026-11-05T12:00:00Z', null, own, 'note'),
      attempt(scheduled, 'Недодзвін', '2026-11-05T12:00:00Z', 'no_answer'),
      attempt(wrongNumber, 'Неправильний номер', '2026-11-05T12:00:00Z', 'wrong_number'),
   ]);
   const retryFilter = { _id: { $in: [recovered, failedLatest, legacyBusy, noteOnly, scheduled, wrongNumber].map(item => item._id) } };
   const filtered = await Lead.aggregate([{ $match: retryFilter }, ...retryCallQueueStages(), { $sort: { _id: 1 } }]);
   assert.deepEqual(filtered.map(item => String(item._id)).sort(), [failedLatest, legacyBusy, noteOnly].map(item => String(item._id)).sort());
   const [queueCount] = await Lead.aggregate([{ $match: retryFilter }, { $facet: { retry: [...retryCallQueueStages(), { $count: 'count' }] } }]);
   assert.equal(queueCount.retry[0].count, filtered.length);
   const [firstPage] = await Lead.aggregate([{ $match: retryFilter }, ...retryCallQueueStages(), { $facet: { items: [{ $limit: 1 }], count: [{ $count: 'count' }] } }]);
   assert.equal(firstPage.items.length, 1); assert.equal(firstPage.count[0].count, filtered.length);
   const retryStats = await getParsingStats(retryFilter, new Date(), { retryOnly: true });
   assert.equal(Object.values(retryStats).reduce((sum, count) => sum + count, 0), filtered.length);
   console.log('PASS retry queue/list/counters/pagination: latest call across managers wins, notes ignored, legacy busy recognized, scheduled callbacks separate');
   await preload('utils/crm/communicationScope.js');
   const { parsingCommunicationScope } = load(path.resolve('utils/crm/communicationScope.js'));
   const historyRoot = await lead({ stage: 'qualified', phone: '0971234567' });
   const historyDuplicate = await lead({ duplicateOf: historyRoot._id, stage: 'duplicate' });
   const historyNested = await lead({ duplicateOf: historyDuplicate._id, stage: 'duplicate' });
   const unrelated = await lead({ phone: '0971234567' });
   const historyProperty = await Property.create({ title: 'QA history old draft', sourceLeadId: historyRoot._id, crmStage: 'base', createdByEmployee: own,
      owners: [{ name: 'QA private owner', phones: ['0971234567'] }] });
   await Lead.updateOne({ _id: historyRoot._id }, { $set: { propertyId: historyProperty._id } });
   const historyTargets = [historyRoot, historyDuplicate, historyNested, historyProperty, unrelated];
   await Communication.create(historyTargets.map((target, index) => ({ entityType: index === 3 ? 'property' : 'leadProperty', entityId: target._id,
      text: 'QA shared history ' + index + ' 0971234567', type: 'note' })));
   const historyScope = await parsingCommunicationScope(historyNested._id, admin);
   const combinedHistory = await Communication.find(historyScope.filter).lean();
   assert.equal(combinedHistory.length, 4, 'Root, duplicate descendants and old Property history must be included; same-phone unrelated listing excluded');
   const privateScope = await parsingCommunicationScope(historyDuplicate._id, rival);
   const privateHistory = privateScope.redact(await Communication.find(privateScope.filter).lean());
   assert.equal(privateHistory.length, 4);
   assert.ok(!JSON.stringify(privateHistory).includes('0971234567'), 'Merged history must respect linked property contact hierarchy');
   assert.ok(JSON.stringify(historyScope.redact(combinedHistory)).includes('0971234567'));
   await rejects(() => parsingCommunicationScope(historyRoot._id, { ...admin, role: 'marketing' }), 403);
   await rejects(() => parsingCommunicationScope(new mongoose.Types.ObjectId(), admin), 404);
   console.log('PASS object history: canonical and nested duplicates + linked old Property, no phone-only matches, contact redaction and role access');
   const beforeRemoval = await Lead.findById(historyRoot._id).lean();
   const beforeRemovalProperty = await Property.findById(historyProperty._id).lean();
   for (const role of ['realtor', 'manager', 'trainee', 'callcenter', 'viewer']) {
      await rejects(() => mutate(historyRoot._id, { action: 'remove-base' }, { ...actor, role }), 403);
   }
   for (const role of ['owner', 'admin']) {
      await mutate(historyRoot._id, { action: 'remove-base' }, { ...admin, role });
      const removed = await Lead.findById(historyRoot._id).lean();
      assert.ok(removed.baseRemovedAt);
      assert.equal(removed.stage, beforeRemoval.stage);
      assert.equal(String(removed.propertyId), String(historyProperty._id));
      assert.equal(await Lead.countDocuments({ _id: historyRoot._id, baseRemovedAt: null }), 0);
      assert.equal(await Communication.countDocuments(historyScope.filter), 4);
      assert.deepEqual(await Property.findById(historyProperty._id).lean(), beforeRemovalProperty);
      assert.equal(String((await Lead.findById(historyDuplicate._id)).duplicateOf), String(historyRoot._id));
      await mutate(historyRoot._id, { action: 'base', actualityGroup: 'active' }, admin);
      assert.equal(await Lead.countDocuments({ _id: historyRoot._id, baseRemovedAt: null }), 1);
   }
   console.log('PASS Base removal: owner/admin only; parsing, history, Property and duplicate links preserved; marking Base restores catalog visibility');
   if (process.argv.includes('--browser')) await require('./parsing-objects-browser.cjs')({ db, own, other, dbName });
   console.log('PASS all parsing/object transaction scenarios; original database untouched');
})().catch(error => { console.error(error.stack); process.exitCode = 1; }).finally(async () => {
   if (db && /^krm_objqa_[a-f0-9]{16}$/.test(db.databaseName) && db.databaseName === dbName) await db.dropDatabase();
   await mongoose.disconnect();
   console.log('PASS temporary database cleanup complete');
   process.exit(process.exitCode || 0);
});
