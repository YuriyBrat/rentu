import test from 'node:test';
import assert from 'node:assert/strict';
import { canRespondToRequest, canAccessRequestedLead, requestContext, requestedLeadView, traineeRouteAllowed, requestAssigneeLabel } from '../utils/crm/callRequests.mjs';

const trainee = { role: 'trainee', key: 'trainee' }, agent = { role: 'realtor', key: 'agent' };
const createdAt = new Date('2026-11-23T10:00:00Z');
const request = (id, assignee, extra = {}) => ({ _id: id, assignedToKey: assignee, createdAt, resolvedAt: null, ...extra });

test('a missing employee display name never turns a personal request into a general one', () => {
   assert.equal(requestAssigneeLabel({ assignedToKey: 'agent', assignedToName: 'Agent name' }), 'Agent name');
   assert.equal(requestAssigneeLabel({ assignedToKey: 'agent' }), 'Призначений працівник');
   assert.equal(requestAssigneeLabel({}), 'Загальний запит');
});

test('only the assignee can answer a personal request; trainees cannot answer general ones', () => {
   assert.equal(canRespondToRequest(request('a', 'agent'), agent), true);
   assert.equal(canRespondToRequest(request('a', 'trainee'), agent), false);
   assert.equal(canRespondToRequest(request('a', ''), agent), true);
   assert.equal(canRespondToRequest(request('a', ''), trainee), false);
   assert.equal(canRespondToRequest(request('a', 'trainee'), trainee), true);
   assert.equal(canRespondToRequest(request('a', 'agent', { resolvedAt: createdAt }), agent), false);
});

test('a communication snapshots only existing requests and preserves the continue choice', () => {
   const item = { callRequests: [request('own', 'agent'), request('other', 'trainee'), request('general', ''), request('later', 'agent', { createdAt: new Date(+createdAt + 60000) })] };
   const context = requestContext(item, agent, createdAt);
   assert.deepEqual(context.map(row => [row.id, row.complete]), [['own', true], ['other', false], ['general', true]]);
   assert.equal(requestContext(item, agent, new Date(+createdAt - 60000)).length, 0);
   assert.ok(requestContext(item, agent, createdAt, 'continue').every(row => !row.complete));
});

test('trainees see assigned listings without foreign requests or linked Objects', () => {
   const item = { propertyId: 'secret', duplicateOf: 'secret', raw: { secret: true }, phoneIntel: { parsingCount: 99 }, parsingIntake: {}, callRequests: [request('own', 'trainee'), request('other', 'agent')] };
   assert.equal(canAccessRequestedLead(item, trainee), true);
   assert.equal(canAccessRequestedLead({ callRequests: [request('general', '')] }, trainee), false);
   const view = requestedLeadView(item, trainee);
   assert.deepEqual(view.callRequests.map(row => row._id), ['own']);
   for (const key of ['propertyId', 'duplicateOf', 'raw', 'phoneIntel', 'parsingIntake']) assert.equal(key in view, false);
   assert.equal(item.callRequests.length, 2, 'serialization never mutates stored data');
});

test('trainee route allowlist permits only their workspace and scoped task APIs', () => {
   const id = '507f1f77bcf86cd799439011';
   for (const [path, method] of [['/crm/call-center', 'GET'], ['/api/crm/me', 'GET'], ['/api/crm/parsing', 'GET'], [`/api/crm/parsing/${id}`, 'PATCH'], [`/api/crm/parsing/${id}/workflow`, 'POST'], ['/api/crm/communications', 'POST']]) assert.equal(traineeRouteAllowed(path, method), true, path);
   for (const [path, method] of [['/crm/objects3', 'GET'], ['/crm/base', 'GET'], ['/api/crm/employees', 'GET'], ['/api/crm/properties', 'GET'], ['/api/crm/parsing', 'POST'], [`/api/crm/parsing/${id}`, 'DELETE'], [`/api/crm/parsing/${id}/object`, 'POST'], ['/api/crm/communications/507f1f77bcf86cd799439011', 'DELETE']]) assert.equal(traineeRouteAllowed(path, method), false, path);
});
