'use strict';
const { z } = require('zod');

const recommendationResponseSchema = z.object({
  isEmergency: z.boolean(),
  safetyNotice: z.string().min(1),
  emergencyNotice: z.string().optional(),
  detectedDepartments: z.array(z.string()),
  recommendations: z.array(z.object({
    doctor: z.object({ id: z.string().min(1) }).passthrough(),
    score: z.number().finite(),
    reasons: z.array(z.string()),
  }).passthrough()),
  bookingType: z.enum(['ONLINE', 'OFFLINE']).optional(),
}).passthrough();

module.exports = { recommendationResponseSchema };
