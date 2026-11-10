import test from 'node:test';
import assert from 'node:assert/strict';
import { parsingDisplayStage, parsingPropertyData, ownsParsingIntake } from '../utils/crm/parsingIdentity.mjs';

test('inspection result, reservation, availability and work are distinct states', () => {
   const now = Date.now(), base = { stage: 'moved', callCenter: { inspectionLoyalty: 'yes' }, propertyId: { crmStage: 'base', actualityGroup: 'active' } };
   assert.equal(parsingDisplayStage(base), 'inspection_ready');
   const inspected = { ...base, inspectionReview: { result: 'not_taken' }, propertyId: { ...base.propertyId, crmStage: 'inspection', inspectedAt: new Date() } };
   assert.equal(parsingDisplayStage(inspected), 'inspected');
   const reserved = { ...inspected, inspectionReservation: { expiresAt: new Date(now + 60000) } };
   assert.equal(parsingDisplayStage(reserved, now), 'inspection_reserved');
   assert.equal(parsingDisplayStage(reserved, now + 61000), 'inspected');
   assert.equal(parsingDisplayStage({ ...reserved, propertyId: { crmStage: 'rs' } }), 'objects');
   assert.equal(parsingDisplayStage({ ...base, propertyId: { actualityGroup: 'inactive' } }), 'inactive');
   assert.equal(parsingDisplayStage({ ...base, duplicateOf: 'canonical' }), 'duplicate');
});
test('parsing intake never imports source photos or assigns the property before completion', () => {
   const result = parsingPropertyData({ _id: 'lead', title: 'Apartment', phone: 'test', images: [{ url: 'old.jpg' }] });
   assert.deepEqual(result.images, []);
   assert.equal(result.sourceLeadId, 'lead'); assert.equal(result.crmStage, 'base'); assert.equal(result.assignee, undefined);
});
test('temporary form access expires and never grants access to assigned/working properties or other employees', () => {
   const actor = { employeeId: 'own', role: 'realtor' }, now = Date.now();
   const property = { crmStage: 'base', parsingIntake: { employee: 'own', expiresAt: new Date(now + 60000) } };
   assert.equal(ownsParsingIntake(actor, property, now), true);
   assert.equal(ownsParsingIntake(actor, property, now + 61000), false);
   assert.equal(ownsParsingIntake({ ...actor, role: 'viewer' }, property, now), false);
   assert.equal(ownsParsingIntake({ ...actor, employeeId: 'other' }, property, now), false);
   assert.equal(ownsParsingIntake(actor, { ...property, assignee: 'other' }, now), false);
   assert.equal(ownsParsingIntake(actor, { ...property, crmStage: 'rs' }, now), false);
});

test('Base availability and completed inspections are represented on the source without a Property', () => {
   const source = { stage: 'qualified', actualityGroup: 'active' };
   assert.equal(parsingDisplayStage(source), 'base');
   assert.equal(parsingDisplayStage({ ...source, callCenter: { inspectionLoyalty: 'yes' } }), 'inspection_ready');
   assert.equal(parsingDisplayStage({ ...source, inspectionReview: { result: 'not_taken' } }), 'inspected');
   assert.equal(parsingDisplayStage({ ...source, actualityGroup: 'paused', inspectionReview: { result: 'not_taken' } }), 'paused');
   assert.equal(parsingDisplayStage({ ...source, actualityGroup: 'inactive' }), 'inactive');
   assert.equal(parsingDisplayStage({ ...source, inspectedAt: new Date(), inspectionReview: { result: 'not_held' } }), 'inspected');
});
