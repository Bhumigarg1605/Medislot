'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fallbackRecommendations } = require('../src/utils/recommendationFallback');
const { recommendationResponseSchema } = require('../src/schemas/aiResponses');

const doctors = [
  { id: 'eye', specialization: 'Ophthalmology', departments: [{ name: 'Ophthalmology' }], availabilitySummary: [{}], currentWaitMins: 10 },
  { id: 'general', specialization: 'General Medicine (Internal Medicine)', departments: [{ name: 'General Medicine (Internal Medicine)' }] },
  { id: 'heart', specialization: 'Cardiology', departments: [{ name: 'Cardiology' }] },
];

test('fallback returns only matching live directory doctors and a visible notice', () => {
  const result = fallbackRecommendations({ concernText: 'eyes', hospitalId: 'hospital', bookingType: 'ONLINE', doctors });
  assert.equal(recommendationResponseSchema.safeParse(result).success, true);
  assert.equal(result.bookingType, 'ONLINE');
  assert.deepEqual(result.recommendations.map((row) => row.doctor.id), ['eye']);
  assert.match(result.fallbackNotice, /temporarily unavailable/);
});

test('fallback flags urgent symptoms and does not recommend a doctor', () => {
  const result = fallbackRecommendations({ concernText: 'severe chest pain', hospitalId: 'hospital', bookingType: 'OFFLINE', doctors });
  assert.equal(recommendationResponseSchema.safeParse(result).success, true);
  assert.equal(result.isEmergency, true);
  assert.deepEqual(result.recommendations, []);
  assert.ok(result.emergencyNotice);
});

test('vague concerns use general medicine and never invent doctors', () => {
  const result = fallbackRecommendations({ concernText: 'feeling unwell', hospitalId: 'hospital', bookingType: 'OFFLINE', doctors });
  assert.deepEqual(result.recommendations.map((row) => row.doctor.id), ['general']);
  assert.deepEqual(fallbackRecommendations({ concernText: 'eyes', hospitalId: 'hospital', bookingType: 'OFFLINE', doctors: [] }).recommendations, []);
});
