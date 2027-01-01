'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

let upstream;
const prisma = {
  hospital: { findFirst: async ({ where }) => where.id === 'hospital' ? { id: 'hospital' } : null },
  doctorHospitalAffiliation: { findMany: async ({ where }) => {
    assert.equal(where.hospitalId, 'hospital');
    assert.equal(where.doctor.isActive, true);
    return [{ department: { id: 'dep', name: 'Ophthalmology' }, doctor: {
      id: 'doctor', fullName: 'Test Doctor', specialization: 'Ophthalmology', consultationFee: 500,
    } }];
  } },
  doctorAvailability: { findMany: async () => [] },
  queue: { groupBy: async () => [] },
  consultationHistory: { groupBy: async () => [] },
};
for (const [path, exports] of [
  ['../src/utils/prisma', prisma],
  ['../src/utils/aiClient', { postToAI: (...args) => upstream(...args), warmAI: async () => {} }],
]) {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const { recommendDoctors } = require('../src/controllers/aiController');

async function request(body) {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await recommendDoctors({ body }, res);
  return res;
}

test('unreachable AI returns validated live-directory fallback for the selected hospital', async () => {
  upstream = async () => { throw Object.assign(new Error('unavailable'), { code: 'AI_UNAVAILABLE', status: 503 }); };
  const result = await request({ hospitalId: 'hospital', concernText: 'eyes', bookingType: 'ONLINE' });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.bookingType, 'ONLINE');
  assert.equal(result.body.recommendations[0].doctor.id, 'doctor');
  assert.ok(result.body.fallbackNotice);
});

test('invalid AI responses use the validated local fallback', async () => {
  upstream = async () => ({ status: 200, body: { isEmergency: false } });
  const result = await request({ hospitalId: 'hospital', concernText: 'eyes' });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.recommendations[0].doctor.id, 'doctor');
  assert.ok(result.body.fallbackNotice);
});

test('timeouts, HTTP 502/500, and invalid JSON all return live fallback doctors', async () => {
  for (const failure of [
    Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
    Object.assign(new Error('gateway'), { status: 502, code: 'AI_UNAVAILABLE' }),
    Object.assign(new Error('invalid JSON'), { status: 502, code: 'AI_INVALID_RESPONSE' }),
  ]) {
    upstream = async () => { throw failure; };
    const result = await request({ hospitalId: 'hospital', concernText: 'eyes', bookingType: 'OFFLINE' });
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.recommendations[0].doctor.id, 'doctor');
    assert.equal(result.body.bookingType, 'OFFLINE');
    assert.ok(result.body.fallbackNotice);
  }
  for (const status of [500, 502, 503, 504]) {
    upstream = async () => ({ status, body: { detail: 'upstream failure' }, contentType: 'application/json' });
    const result = await request({ hospitalId: 'hospital', concernText: 'eyes' });
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.recommendations[0].doctor.id, 'doctor');
  }
});

test('a doctor outside the selected hospital cannot be returned by upstream', async () => {
  upstream = async () => ({ status: 200, body: {
    isEmergency: false, safetyNotice: 'notice', detectedDepartments: ['Ophthalmology'],
    recommendations: [{ doctor: { id: 'other' }, score: 90, reasons: ['match'] }],
  } });
  const result = await request({ hospitalId: 'hospital', concernText: 'eyes' });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.recommendations.map((row) => row.doctor.id), ['doctor']);
  assert.ok(result.body.fallbackNotice);
});

test('missing hospitals do not call the AI service', async () => {
  upstream = async () => { throw new Error('Unexpected upstream call'); };
  const result = await request({ hospitalId: 'missing', concernText: 'eyes' });
  assert.equal(result.statusCode, 404);
});

test('urgent concerns receive immediate guidance without waiting for the AI service', async () => {
  upstream = async () => { throw new Error('Unexpected upstream call'); };
  const result = await request({ hospitalId: 'hospital', concernText: 'severe chest pain' });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.isEmergency, true);
  assert.deepEqual(result.body.recommendations, []);
});

test('optional queue data failure still permits the directory fallback', async () => {
  const original = prisma.queue.groupBy;
  prisma.queue.groupBy = async () => { throw Object.assign(new Error('database unavailable'), { code: 'P1001' }); };
  upstream = async () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); };
  try {
    const result = await request({ hospitalId: 'hospital', concernText: 'eyes' });
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.recommendations[0].doctor.id, 'doctor');
    assert.equal(result.body.recommendations[0].doctor.currentWaitMins, undefined);
  } finally {
    prisma.queue.groupBy = original;
  }
});

test('a failed core hospital lookup is not replaced with fabricated results', async () => {
  const original = prisma.hospital.findFirst;
  prisma.hospital.findFirst = async () => { throw Object.assign(new Error('database unavailable'), { code: 'P1001' }); };
  try {
    const result = await request({ hospitalId: 'hospital', concernText: 'eyes' });
    assert.ok(result.statusCode >= 500);
    assert.match(result.body.error, /hospital directory/i);
  } finally {
    prisma.hospital.findFirst = original;
  }
});
