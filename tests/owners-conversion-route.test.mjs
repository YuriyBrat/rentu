// Exercise the real route with in-memory dependencies: no CRM or Telegram writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { createOwnerRequestLimiter, ownerRequestToNavodka, validateOwnerRequest } from '../utils/owners/request.mjs';

const source = readFileSync(new URL('../app/api/public/owner-requests/route.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '')
  .replace(/export const /g, 'const ')
  .replace('export async function POST', 'async function POST');
const savedId = '507f1f77bcf86cd799439011';
const payload = { location: 'Львів', rooms: '2', name: 'Тест', phone: '0679850911', contact: 'phone', readiness: 'unknown', consent: true };

function route({ create = async () => ({ _id: savedId }), notify = async () => {}, recent = false, readyState = 1 } = {}) {
  const context = vm.createContext({
    Buffer, Date, createHash, process: { env: { MONGODB_URI: 'in-memory-test' } },
    console: { error() {} }, SITE_PHONE_DISPLAY: 'test',
    NextResponse: { json: (body, init) => new Response(JSON.stringify(body), init) },
    mongoose: { connection: { readyState } }, connectDB: async () => {},
    Navodka: { exists: async () => recent, create }, notifyOwnerRequest: notify,
    createOwnerRequestLimiter, ownerRequestToNavodka, validateOwnerRequest,
  });
  vm.runInContext(source + '\nglobalThis.handler = POST;', context);
  return (data = payload) => {
    const request = new Request('https://karamax.com.ua/api/public/owner-requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    });
    request.nextUrl = new URL(request.url);
    return context.handler(request);
  };
}

test('success and an opaque conversion ID are returned only after CRM persistence completes', async () => {
  let save, notifyCount = 0, finished = false;
  const post = route({
    create: () => new Promise(resolve => { save = resolve; }),
    notify: async () => { notifyCount++; },
  });
  const pending = post().then(response => { finished = true; return response; });
  for (let i = 0; i < 10 && !save; i++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(save, 'CRM create was reached');
  assert.equal(finished, false);
  assert.equal(notifyCount, 0);
  save({ _id: savedId });
  const response = await pending;
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.equal(body.conversionId, createHash('sha256').update(`owners:${savedId}`).digest('hex'));
  assert.equal(notifyCount, 1);
  assert.deepEqual(Object.keys(body).sort(), ['conversionId', 'success']);
  assert.ok(!JSON.stringify(body).includes(savedId));
});

test('failed persistence, duplicates, invalid input and unavailable CRM never return a conversion ID', async () => {
  for (const [options, input, status] of [
    [{ create: async () => { throw new Error('save failed'); } }, payload, 500],
    [{ recent: true }, payload, 429],
    [{ readyState: 0 }, payload, 503],
    [{}, { ...payload, phone: '123' }, 400],
  ]) {
    let notified = false;
    const response = await route({ ...options, notify: async () => { notified = true; } })(input);
    assert.equal(response.status, status);
    const body = await response.json();
    assert.equal(body.success, undefined);
    assert.equal(body.conversionId, undefined);
    assert.equal(notified, false);
  }
});

test('Telegram failure after saving still confirms the saved lead for conversion tracking', async () => {
  const response = await route({ notify: async () => { throw new Error('Telegram unavailable'); } })();
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.success, true);
  assert.match(body.conversionId, /^[a-f0-9]{64}$/);
});
