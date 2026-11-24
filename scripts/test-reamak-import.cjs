// Real REAMAK import handler against an isolated in-memory store. No database/network access.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const clone = value => value == null ? value : structuredClone(value);
const filename = 'app/api/crm/integrations/reamak/import/route.js';
const source = fs.readFileSync(filename, 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/export (async function|function|const)/g, '$1');
const phoneSource = fs.readFileSync('utils/crm/phone.js', 'utf8').replace(/export (const|function)/g, '$1');
const phone = vm.runInNewContext(phoneSource + '\n({getPhoneValidation});');
const id = '507f1f77bcf86cd799439011';
const importItem = {
   reamakId: '123/456', siteId: '789', siteName: 'OLX', sourceUrl: 'https://www.olx.ua/updated',
   type_estate: 'flat', type_deal: 'продаж', rooms: 1, square_tot: 35, floor: 9, floors: 12,
   phone: '0965865644', cost: 96000, currency: 'USD', address: 'Львів, вул. З імпорту, 99',
   description: 'Новий опис із сайту', images: ['https://example.test/imported.jpg'], attrs: { contactKind: 'realtor' },
};
function record(extra = {}) {
   return {
      _id: id, source: 'reamak', sourceId: 'reamak:123/456', reamakId: '123/456', stage: 'qualified',
      title: 'Уточнена назва', location_text: 'Львів, вул. Наукова, 10', location: { city: 'Львів', street: 'Наукова', number: '10' },
      cost: 89000, currency: 'EUR', rooms: 2, square_tot: 64, floor: 4, floors: 9,
      description: 'Опис від рієлтора', phone: '0671234567', leadname: 'Власник',
      images: [{ url: 'https://example.test/verified.jpg' }], reviewNote: 'Перевірено особисто',
      attrs: { contactType: 'owner', manualMarker: 'keep', reamak: { siteName: 'OLX', siteId: '789', importedBy: 'hunter' } },
      sourceCheckedAt: new Date('2026-11-01T12:00:00Z'), updatedAt: new Date('2026-11-20T12:00:00Z'),
      priceHistory: [{ price: 89000, currency: 'EUR', note: 'Уточнив рієлтор' }],
      ...extra,
   };
}
function equal(actual, expected) {
   if (expected == null) return actual == null;
   if (expected instanceof Date) return actual != null && +new Date(actual) === +expected;
   return String(actual) === String(expected);
}
function fixture(helpers, doc, beforeWrite) {
   const state = { doc: clone(doc), updates: [], attempts: 0, creates: 0 };
   const LeadProperty = {
      find() {
         let fields;
         return {
            select(value) { fields = value.split(/\s+/); return this; }, limit() { return this; },
            async lean() {
               if (!state.doc) return [];
               // Honor projection: protection must read the workflow fields from the database.
               return [Object.fromEntries(fields.filter(key => state.doc[key] !== undefined).map(key => [key, clone(state.doc[key])]))];
            },
         };
      },
      async updateOne(filter, update) {
         state.attempts++;
         if (beforeWrite) { const callback = beforeWrite; beforeWrite = null; callback(state); }
         if (!Object.entries(filter).every(([key, expected]) => equal(state.doc[key], expected))) return { matchedCount: 0, modifiedCount: 0 };
         state.updates.push(clone(update));
         for (const [key, value] of Object.entries(update.$set || {})) state.doc[key] = clone(value);
         for (const key of Object.keys(update.$unset || {})) delete state.doc[key];
         for (const [key, value] of Object.entries(update.$push || {})) (state.doc[key] ||= []).push(clone(value));
         return { matchedCount: 1, modifiedCount: 1 };
      },
      async create(doc) { state.creates++; state.doc = clone(doc); return { _id: id, ...doc }; },
   };
   const api = vm.runInNewContext(source + '\n({POST});', {
      ...helpers, ...phone, LeadProperty, Response, Date, console, connectDB: async () => {}, process: { env: {} },
   }, { filename });
   return { state, async post(extra = {}) {
      const response = await api.POST({ headers: new Headers(), json: async () => ({ item: importItem, ...extra }) });
      assert.ok([200, 201].includes(response.status), await response.clone().text());
      return response.json();
   } };
}
(async () => {
   const helpers = await import('../utils/crm/parsingIdentity.mjs');
   const protectedCases = [
      ...['qualified', 'moved', 'duplicate', 'fake', 'rejected', 'unknown'].map(stage => ({ stage })),
      { stage: 'qualified', actualityGroup: 'paused' }, { stage: 'qualified', actualityGroup: 'inactive' },
      { stage: 'raw', duplicateOf: 'canonical-id' }, { stage: 'raw', propertyId: 'managed-property' },
      { stage: 'raw', duplicatePropertyId: 'legacy-property' }, { stage: 'raw', inspectedAt: new Date() },
      { stage: 'raw', inspectionReview: { result: 'not_taken' } },
      { stage: 'raw', inspectionReservation: { expiresAt: new Date(Date.now() + 60000) } },
      { stage: 'raw', parsingIntake: { employee: 'realtor', expiresAt: new Date(Date.now() + 60000) } },
      { stage: 'raw', callQueue: { ownerKey: 'realtor', expiresAt: new Date(Date.now() + 60000) } },
      { stage: 'raw', callCenter: { verifiedAddressText: 'Точна адреса з попередньої версії' } },
   ];
   for (const extra of protectedCases) {
      const saved = record(extra), client = fixture(helpers, saved);
      const result = await client.post();
      assert.deepEqual(client.state.doc, saved, `Protected workflow overwritten: ${JSON.stringify(extra)}`);
      assert.equal(client.state.attempts, 0); assert.equal(client.state.creates, 0);
      assert.equal(result.duplicates, 1); assert.equal(result.results[0].protectedFromImport, true); assert.equal(result.results[0].updated, false);
   }
   console.log('PASS processed/linked/reserved records: address, price/history, phone, photos, description and workflow remain intact; no duplicate creation.');
   for (const stage of ['raw', 'processing', 'called']) {
      const client = fixture(helpers, record({ stage }));
      const result = await client.post();
      assert.equal(client.state.doc.location_text, importItem.address);
      assert.equal(client.state.doc.cost, importItem.cost); assert.equal(client.state.doc.stage, stage);
      assert.equal(client.state.doc.description, importItem.description);
      assert.equal(client.state.doc.phone, '0671234567');
      assert.equal(client.state.updates.length, 1); assert.equal(client.state.creates, 0);
      assert.equal(result.results[0].updated, true);
   }
   const missed = fixture(helpers, record({ stage: 'raw', callQueue: { lastOutcome: 'no_answer', ownerKey: '', expiresAt: new Date(Date.now() - 60000) } }));
   await missed.post(); assert.equal(missed.state.doc.cost, importItem.cost);
   console.log('PASS New records still refresh; legacy New stages and a missed call without an active claim follow the same policy.');
   for (const changeStage of [true, false]) {
      const client = fixture(helpers, record({ stage: 'raw' }), state => {
         state.doc.location_text = 'Щойно збережена адреса'; state.doc.cost = 87000;
         state.doc.updatedAt = new Date('2026-11-20T12:00:01Z');
         if (changeStage) state.doc.stage = 'qualified';
      });
      const result = await client.post();
      assert.equal(client.state.doc.location_text, 'Щойно збережена адреса'); assert.equal(client.state.doc.cost, 87000);
      assert.equal(client.state.updates.length, 0); assert.equal(result.results[0].updated, false);
   }
   console.log('PASS concurrent realtor save wins, including edits that leave the New status unchanged.');
   const disabled = fixture(helpers, record({ stage: 'raw' }));
   await disabled.post({ updateExisting: false }); assert.equal(disabled.state.attempts, 0);
   const fresh = fixture(helpers, null); const created = await fresh.post();
   assert.equal(created.created, 1); assert.equal(fresh.state.creates, 1); assert.equal(fresh.state.doc.stage, 'raw');
   console.log('PASS first import creates a New record; disabling repeat updates still prevents writes.');
})().catch(error => { console.error(error); process.exitCode = 1; });
