// No database connection. Exercise real Mongoose casting with a warmed model cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const mongoose = require('mongoose');

const source = fs.readFileSync('models/LeadProperty.js', 'utf8')
   .replace(/^import .*;\r?\n/gm, '')
   .replace('export default LeadProperty;', 'globalThis.result = LeadProperty;');
const fields = ['assignedToKey', 'assignedToName', 'responseCommunication', 'lastCommunication', 'lastProcessedAt'];
function loadModel(instance, code = source) {
   const context = vm.createContext({ Schema: instance.Schema, model: instance.model.bind(instance), models: instance.models, installPhoneIndex() {} });
   vm.runInContext(code, context);
   return context.result;
}
function legacySource(removeFields = fields) {
   return source.replace(new RegExp(`^\\s*(?:${removeFields.join('|')}):.*\\r?\\n`, 'gm'), '');
}
const employeeId = '507f1f77bcf86cd799439011';
const request = () => ({ requestedByKey: 'author', requestedByName: 'Author', level: 'priority', note: 'Confirm price', assignedToKey: employeeId, assignedToName: 'Selected realtor' });
function castPush(Model) {
   const update = { $push: { callRequests: request() } };
   return Model.findOneAndUpdate({}, update)._castUpdate(update).$push.callRequests;
}
function assertAssignment(Model) {
   assert.equal(castPush(Model).assignedToKey, employeeId);
   assert.equal(castPush(Model).assignedToName, 'Selected realtor');
   const update = { $set: { 'callRequests.$.assignedToKey': employeeId, 'callRequests.$.assignedToName': 'Selected realtor' } };
   const cast = Model.findOneAndUpdate({}, update)._castUpdate(update);
   assert.equal(cast.$set['callRequests.$.assignedToKey'], employeeId);
   assert.equal(cast.$set['callRequests.$.assignedToName'], 'Selected realtor');
   const hydrated = Model.hydrate({ title: 'Preserve listing', callRequests: [request()] });
   assert.equal(hydrated.callRequests[0].assignedToKey, employeeId, 'hydrated subdocuments expose current getters');
   assert.equal(hydrated.callRequests[0].assignedToName, 'Selected realtor');
   assert.equal(hydrated.callRequests[0].note, 'Confirm price');
   assert.equal(hydrated.title, 'Preserve listing');
   const query = Model.find({ callRequests: { $elemMatch: { assignedToKey: employeeId, resolvedAt: null } } });
   assert.equal(query.cast(Model).callRequests.$elemMatch.assignedToKey, employeeId, 'strictQuery keeps the assignee filter');
}

test('a fresh LeadProperty model preserves request assignments in push, update, hydration and filters', () => {
   const instance = new mongoose.Mongoose(); instance.set('strictQuery', true);
   assertAssignment(loadModel(instance));
});

test('hot reload upgrades the cached model instead of silently dropping the selected realtor', () => {
   const instance = new mongoose.Mongoose(); instance.set('strictQuery', true);
   const cached = loadModel(instance, legacySource());
   assert.equal(cached.schema.path('callRequests').schema.path('assignedToKey'), undefined);
   assert.equal(castPush(cached).assignedToKey, undefined, 'reproduces the old silent assignment loss');
   const current = loadModel(instance);
   assert.equal(current, cached, 'existing route imports retain the repaired model');
   for (const field of fields) assert.ok(current.schema.path('callRequests').schema.path(field), field);
   assertAssignment(cached);
   const path = cached.schema.path('callRequests');
   assert.equal(loadModel(instance), cached);
   assert.equal(cached.schema.path('callRequests'), path, 'repeated reloads leave an up-to-date schema intact');
});

test('a partially updated request schema is also upgraded, preserving legacy history', () => {
   const instance = new mongoose.Mongoose(); instance.set('strictQuery', true);
   const cached = loadModel(instance, legacySource(fields.filter(field => field !== 'assignedToKey')));
   assert.ok(cached.schema.path('callRequests').schema.path('assignedToKey'));
   assert.equal(cached.schema.path('callRequests').schema.path('assignedToName'), undefined);
   loadModel(instance);
   assertAssignment(cached);
   const id = new mongoose.Types.ObjectId(), resolvedAt = new Date('2026-11-23T10:00:00Z');
   const row = cached.hydrate({ callRequests: [{ _id: id, requestedByKey: 'author', level: 'interesting', resolution: 'Legacy response', resolvedAt }] }).callRequests[0];
   assert.equal(String(row._id), String(id));
   assert.equal(row.resolution, 'Legacy response');
   assert.equal(+row.resolvedAt, +resolvedAt);
});
