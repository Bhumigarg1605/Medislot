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

test('invalid AI responses are rejected instead of silently falling back', async () => {
  upstream = async () => ({ status: 200, body: { isEmergency: false } });
  const result = await request({ hospitalId: 'hospital', concernText: 'eyes' });
  assert.equal(result.statusCode, 502);
  assert.match(result.body.error, /could not be verified/);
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
