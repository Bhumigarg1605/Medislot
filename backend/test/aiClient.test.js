'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { postToAI, safeTargetUrl } = require('../src/utils/aiClient');
const { recommendationResponseSchema } = require('../src/schemas/aiResponses');

const originalUrl = process.env.AI_SERVICE_URL;
process.env.AI_SERVICE_URL = 'https://ai.example.test';
after(() => {
  if (originalUrl === undefined) delete process.env.AI_SERVICE_URL;
  else process.env.AI_SERVICE_URL = originalUrl;
});

const valid = {
  isEmergency: false, safetyNotice: 'Discovery only', detectedDepartments: [],
  recommendations: [], bookingType: 'OFFLINE',
};
function json(body = valid, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
function clock(fetchImpl, overrides = {}) {
  let elapsed = 0;
  const waits = [];
  return {
    waits,
    options: {
      fetchImpl, now: () => elapsed,
      sleep: async (ms) => { waits.push(ms); elapsed += ms; },
      ...overrides,
    },
  };
}

test('warm service returns immediately with the existing response contract', async () => {
  let calls = 0;
  const { options, waits } = clock(async () => { calls += 1; return json(); });
  const result = await postToAI('/recommend-doctors', {}, options);
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
  assert.equal(recommendationResponseSchema.safeParse(result.body).success, true);
});

test('retries gateway HTML and network failures until the service responds', async () => {
  let calls = 0;
  const { options, waits } = clock(async () => {
    calls += 1;
    if (calls === 1) return new Response('<html>booting</html>', { status: 502 });
    if (calls === 2) throw new TypeError('fetch failed');
    if (calls === 3) return json({ detail: 'unavailable' }, 503);
    return json();
  });
  const result = await postToAI('/rank-slots', {}, options);
  assert.equal(result.status, 200);
  assert.equal(calls, 4);
  assert.deepEqual(waits, [3000, 6000, 39000]);
});

test('retries timeouts and HTML proxy pages', async () => {
  let calls = 0;
  const { options, waits } = clock(async () => {
    calls += 1;
    if (calls === 1) throw new DOMException('Timed out', 'TimeoutError');
    if (calls === 2) return new Response('<html>gateway</html>', { status: 500, headers: { 'content-type': 'text/html' } });
    if (calls === 3) return new Response('<html>gateway</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    return json();
  });
  assert.equal((await postToAI('/rank-slots', {}, options)).status, 200);
  assert.deepEqual(waits, [3000, 6000, 39000]);
});

test('stops after the budget and returns a friendly error', async () => {
  let calls = 0;
  const { options, waits } = clock(async () => { calls += 1; return new Response('gateway', { status: 504 }); },
    { timeoutMs: 10000 });
  await assert.rejects(() => postToAI('/recommend-doctors', {}, options), (error) => {
    assert.equal(error.status, 503);
    assert.match(error.message, /temporarily unavailable/i);
    return true;
  });
  assert.ok(calls <= 4);
  assert.ok(waits.reduce((sum, value) => sum + value, 0) <= 10000);
});

test('recommendations use only one fast retry before returning upstream failure', async () => {
  for (const failure of [
    () => new Response('<html>gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    () => new Response('unavailable', { status: 500 }),
    () => { throw new DOMException('Timed out', 'TimeoutError'); },
  ]) {
    let calls = 0;
    const { options, waits } = clock(async () => { calls += 1; return failure(); });
    await assert.rejects(() => postToAI('/recommend-doctors', {}, options), (error) => error.code === 'AI_UNAVAILABLE');
    assert.equal(calls, 2);
    assert.deepEqual(waits, [1000]);
  }
});

test('does not retry a missing route or invalid JSON success', async () => {
  for (const response of [
    () => json({ detail: 'Not Found' }, 404),
    () => new Response('invalid', { status: 200, headers: { 'content-type': 'text/plain' } }),
  ]) {
    let calls = 0;
    const { options, waits } = clock(async () => { calls += 1; return response(); });
    try { await postToAI('/recommend-doctors', {}, options); } catch (error) { assert.equal(error.status, 502); }
    assert.equal(calls, 1);
    assert.deepEqual(waits, []);
  }
  assert.equal(safeTargetUrl('https://user:pass@ai.example.test/path?token=secret'), 'https://ai.example.test/path');
});

test('retries rate limits and honors Retry-After within the budget', async () => {
  let calls = 0;
  const { options, waits } = clock(async () => {
    calls += 1;
    return calls === 1 ? new Response('limited', { status: 429, headers: { 'retry-after': '8' } }) : json();
  });
  assert.equal((await postToAI('/recommend-doctors', {}, options)).status, 200);
  assert.deepEqual(waits, [8000]);
});

test('does not retry client errors or expose response content in invalid JSON errors', async () => {
  const { options, waits } = clock(async () => new Response('private patient text', {
    status: 200, headers: { 'content-type': 'text/plain' },
  }));
  await assert.rejects(() => postToAI('/recommend-doctors', {}, options), (error) => {
    assert.equal(error.code, 'AI_INVALID_RESPONSE');
    assert.doesNotMatch(error.message, /private patient text/);
    return true;
  });
  assert.deepEqual(waits, []);
});
