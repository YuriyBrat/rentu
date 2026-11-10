import test from 'node:test';
import assert from 'node:assert/strict';
import { communicationCallOutcome, communicationManagerName, mergeCommunicationHistory } from '../utils/crm/communicationOutcome.mjs';

test('legacy manual conversations confirm contact regardless of employee or informational tone', () => {
   assert.equal(communicationCallOutcome({ type: 'call', tone: 'info', text: 'приємна розмова , готовий об’єкт до огляду', responsibleEmployee: 'another-manager' }), 'reached');
   assert.equal(communicationCallOutcome({ type: 'call', text: 'Уточнили ціну', meta: {} }), 'reached');
});

test('legacy failure labels, empty calls, notes and SMS never confirm a conversation', () => {
   for (const text of ['Недодзвін', '  НЕДОДЗВІН. Передзвонити завтра', 'н.д.', 'Не відповідає', 'Не бере слухавку']) assert.equal(communicationCallOutcome({ type: 'call', text }), 'no_answer', text);
   assert.equal(communicationCallOutcome({ type: 'call', text: 'Зайнято' }), 'busy');
   assert.equal(communicationCallOutcome({ type: 'call', text: 'Неправильний номер' }), 'wrong_number');
   for (const entry of [{ type: 'call', text: '  ' }, { type: 'note', text: 'Поговорили' }, { type: 'sms', meta: { callCenter: { outcome: 'reached' } } }]) assert.equal(communicationCallOutcome(entry), '');
});

test('structured outcomes take precedence over legacy text', () => {
   assert.equal(communicationCallOutcome({ type: 'call', text: 'Недодзвін вчора, сьогодні поговорили', meta: { callCenter: { outcome: 'reached' } } }), 'reached');
   assert.equal(communicationCallOutcome({ type: 'call', text: 'Власник готовий до огляду', meta: { callCenter: { outcome: 'no_answer' } } }), 'no_answer');
});

test('card uses the same manager as the history, with creator and saved name fallbacks', () => {
   assert.equal(communicationManagerName({ responsibleEmployee: { name: 'QA Call Manager' }, createdByEmployee: { name: 'QA Creator' } }), 'QA Call Manager');
   assert.equal(communicationManagerName({ responsibleEmployee: null, createdByEmployee: { name: 'QA Creator' } }), 'QA Creator');
   assert.equal(communicationManagerName({ responsibleEmployee: 'missing-id', meta: { callCenter: { actorName: 'QA Saved Name' } } }), 'QA Saved Name');
   const call = { type: 'call', happenedAt: '2026-11-05T15:31:00Z', text: 'Поговорили', responsibleEmployee: { name: 'QA Call Manager' } };
   const stale = { _id: 'source', lastCallOutcome: 'reached', lastCallEmployeeName: '' };
   const result = mergeCommunicationHistory(stale, [{ type: 'note', happenedAt: '2026-11-06T15:31:00Z', responsibleEmployee: { name: 'QA Note Manager' } }, call]);
   assert.equal(result.lastCallEmployeeName, 'QA Call Manager'); assert.equal(result.lastCallAt, call.happenedAt);
   assert.equal(stale.lastCallEmployeeName, '', 'Updating the card does not mutate the original response');
   const fresh = { lastCallAt: '2026-11-07T15:31:00Z', lastCallEmployeeName: 'QA Newer Manager' };
   assert.equal(mergeCommunicationHistory(fresh, [call]), fresh, 'Older history responses cannot replace a newer call');
   assert.equal(mergeCommunicationHistory(fresh, [{ type: 'note' }]), fresh, 'A history page without phone calls does not clear the manager');
});
