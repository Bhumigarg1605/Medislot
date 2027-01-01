'use strict';
const { z } = require('zod');
const prisma = require('../utils/prisma');
const { postToAI, warmAI } = require('../utils/aiClient');
const { fallbackRecommendations, urgentRecommendation } = require('../utils/recommendationFallback');
const { recommendationResponseSchema } = require('../schemas/aiResponses');
const { parseDate, utcToday, isPastIstSlot } = require('../utils/date');
const { timeMinutes, formatTime } = require('../utils/appointmentService');

function validateRecommendationResponse(result, requestedBookingType, doctorIds) {
  const parsed = recommendationResponseSchema.safeParse(result.body);
  const issues = parsed.success ? [] : parsed.error.issues.map(({ path, code }) => ({ path: path.join('.'), code }));
  if (parsed.success && parsed.data.bookingType && parsed.data.bookingType !== requestedBookingType) {
    issues.push({ path: 'bookingType', code: 'booking_type_mismatch' });
  }
  if (parsed.success && doctorIds) {
    parsed.data.recommendations.forEach(({ doctor }, index) => {
      if (!doctorIds.has(doctor.id)) issues.push({ path: `recommendations.${index}.doctor.id`, code: 'doctor_not_in_hospital' });
    });
  }
  if (!issues.length) return parsed.data;
  throw Object.assign(new Error('AI recommendation response failed schema validation'), {
    code: 'AI_RESPONSE_SCHEMA', status: 502, upstreamStatus: result.status,
    contentType: result.contentType, validationErrors: issues,
  });
}

function logRecommendationFallback(error) {
  // Only log messages generated locally. Upstream bodies and arbitrary exception
  // messages can contain patient information or credentials.
  const safeMessages = new Set([
    'AI service is temporarily unavailable.',
    'The AI service returned an invalid response.',
    'The AI service returned an unexpected response shape.',
    'AI recommendation response failed schema validation',
    'AI upstream HTTP failure',
    'timeout',
    'fetch failed',
    'socket hang up',
    'AI recommendation response failed schema validation',
    'AI service is not configured. Please contact support.',
    'AI service is not configured correctly. Please contact support.',
  ]);
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'AI_UPSTREAM_ERROR';
  const safeReason = typeof error?.reason === 'string' &&
    /^(?:HTTP [1-5]\d\d|timeout|network error|HTML proxy response|ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)$/.test(error.reason);
  const reason = safeReason ? error.reason : (error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : code);
  console.error('[MediSlot AI] Using live-directory recommendation fallback', {
    path: '/recommend-doctors', status: error && 'upstreamStatus' in Object(error) ? error.upstreamStatus : error?.status ?? null,
    contentType: error?.contentType || null, code,
    message: safeMessages.has(error?.message) ? error.message : 'AI upstream request failed.',
    reason, attempts: error?.attempts || null, fallbackTriggered: true,
    ...(error?.validationErrors ? { validationErrors: error.validationErrors } : {}),
  });
}

const recommendSchema = z.object({
  concernText: z.string().trim().min(3).max(4000).optional(),
  problem: z.string().trim().min(3).max(4000).optional(),
  symptoms: z.string().trim().min(3).max(4000).optional(),
  hospitalId: z.string().min(1),
  bookingType: z.enum(['ONLINE', 'OFFLINE']).optional(),
  preferredLocation: z.string().trim().min(1).max(120).optional(),
  city: z.string().trim().min(1).max(120).optional(),
  preferredLanguage: z.string().trim().min(1).max(80).optional(),
  maxFee: z.number().positive().optional(),
}).strict().refine((data) => /[\p{L}\p{N}]/u.test(data.concernText || data.problem || data.symptoms || ''), { path: ['concernText'], message: 'Describe your concern using words' }).transform((data) => ({
  hospitalId: data.hospitalId,
  concernText: data.concernText || data.problem || data.symptoms,
  bookingType: data.bookingType || 'OFFLINE',
  preferredLocation: data.preferredLocation || data.city,
  preferredLanguage: data.preferredLanguage,
  maxFee: data.maxFee,
}));
const rankSchema = z.object({ doctorId: z.string().min(1), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), hospitalId: z.string().min(1).optional(), preferredTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).optional() }).strict();
const chatSchema = z.object({ message: z.string().trim().min(1).max(4000), sessionContext: z.record(z.string(), z.unknown()).optional(), selectedHospitalId: z.string().min(1).optional(), liveBackendData: z.record(z.string(), z.unknown()).optional() }).strict();
function invalid(res, parsed) { return res.status(400).json({ error: 'Invalid request', details: parsed.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) }); }
function forward(res, result) { return res.status(result.status).json(result.body); }
function aiError(res, error, operation) {
  console.error('[MediSlot AI] Request failed', { operation, type: error.name || 'Error', code: error.code || 'INTERNAL_ERROR', status: error.status || 500 });
  return res.status(error.status || 500).json({
    error: error.status ? error.message : 'The hospital directory could not be loaded. Please try again shortly or contact support.',
  });
}
function warmup(_req, res) {
  void warmAI();
  return res.status(202).json({ status: 'warming' });
}

async function recommendDoctors(req, res, next) {
  const parsed = recommendSchema.safeParse(req.body); if (!parsed.success) return invalid(res, parsed);
  try {
    const hospital = await prisma.hospital.findFirst({ where: { id: parsed.data.hospitalId, isActive: true }, select: { id: true } });
    if (!hospital) return res.status(404).json({ error: 'Participating hospital not found' });
    // Do not delay emergency guidance while an upstream service wakes up.
    const urgent = urgentRecommendation(parsed.data);
    if (urgent) {
      return res.json(validateRecommendationResponse({ status: 200, body: urgent }, parsed.data.bookingType));
    }
    const affiliations = await prisma.doctorHospitalAffiliation.findMany({
      where: { hospitalId: hospital.id, doctor: { isActive: true } },
      select: { department: { select: { id: true, name: true } }, doctor: { select: {
        id: true, doctorCode: true, fullName: true, qualifications: true, specialization: true,
        experienceYears: true, consultationFee: true, languages: true, bio: true,
      } } },
    });
    const byDoctor = new Map();
    for (const affiliation of affiliations) {
      let doctor = byDoctor.get(affiliation.doctor.id);
      if (!doctor) {
        doctor = { ...affiliation.doctor, consultationFee: Number(affiliation.doctor.consultationFee), departments: [], availabilitySummary: [] };
        byDoctor.set(doctor.id, doctor);
      }
      if (!doctor.departments.some((department) => department.id === affiliation.department.id)) doctor.departments.push(affiliation.department);
    }
    if (byDoctor.size) {
      const doctorIds = [...byDoctor.keys()];
      const details = await Promise.allSettled([
        prisma.doctorAvailability.findMany({ where: { hospitalId: hospital.id, doctorId: { in: doctorIds }, isBlocked: false, dayOfWeek: { not: null }, blockedDate: null }, select: { doctorId: true, dayOfWeek: true, startTime: true, endTime: true, slotDurationMins: true, maxPatientsPerSlot: true } }),
        prisma.queue.groupBy({ by: ['doctorId'], where: { hospitalId: hospital.id, doctorId: { in: doctorIds }, queueDate: utcToday(), status: { in: ['WAITING', 'IN_CONSULTATION'] } }, _count: { _all: true } }),
        prisma.consultationHistory.groupBy({ by: ['doctorId'], where: { doctorId: { in: doctorIds } }, _avg: { actualDurationMins: true } }),
      ]);
      const [availability, queues, history] = details.map((entry, index) => {
        if (entry.status === 'fulfilled') return entry.value;
        console.error('[MediSlot AI] Optional doctor context unavailable', {
          source: ['availability', 'queue', 'history'][index], code: entry.reason?.code || 'DATABASE_ERROR',
        });
        return [];
      });
      for (const row of availability) byDoctor.get(row.doctorId)?.availabilitySummary.push({ dayOfWeek: row.dayOfWeek, startTime: row.startTime, endTime: row.endTime, slotDurationMins: row.slotDurationMins, maxPatientsPerSlot: row.maxPatientsPerSlot });
      const queuesByDoctor = new Map(queues.map((row) => [row.doctorId, row._count._all]));
      const averageByDoctor = new Map(history.map((row) => [row.doctorId, Math.round(row._avg.actualDurationMins || 15)]));
      for (const doctor of byDoctor.values()) {
        doctor.currentQueueLength = queuesByDoctor.get(doctor.id) || 0;
        doctor.averageConsultationMins = averageByDoctor.get(doctor.id) || 15;
        if (details[1].status === 'fulfilled') {
          doctor.currentWaitMins = doctor.currentQueueLength * doctor.averageConsultationMins;
        }
      }
    }
    const { concernText, hospitalId, bookingType, preferredLocation, preferredLanguage, maxFee } = parsed.data;
    const doctors = [...byDoctor.values()];
    try {
      const result = await postToAI('/recommend-doctors', {
        concernText, hospitalId, bookingType, preferredLocation, preferredLanguage, maxFee, doctors,
      });
      if (result.status < 200 || result.status >= 300) {
        throw Object.assign(new Error('AI upstream HTTP failure'), {
          code: 'AI_HTTP_ERROR', upstreamStatus: result.status, contentType: result.contentType,
          reason: `HTTP ${result.status}`,
        });
      }
      const responseBody = validateRecommendationResponse(result, bookingType, new Set(byDoctor.keys()));
      return res.status(200).json(responseBody);
    } catch (error) {
      logRecommendationFallback(error);
      const fallback = fallbackRecommendations({ concernText, hospitalId, bookingType, doctors });
      return res.status(200).json(validateRecommendationResponse({ status: 200, body: fallback }, bookingType, new Set(byDoctor.keys())));
    }
  } catch (error) { return aiError(res, error, 'recommend-doctors'); }
}

async function rankSlots(req, res, next) {
  const parsed = rankSchema.safeParse(req.body); if (!parsed.success) return invalid(res, parsed);
  const appointmentDate = parseDate(parsed.data.date);
  if (!appointmentDate) return res.status(400).json({ error: 'date must be a real YYYY-MM-DD date' });
  const weekday = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][appointmentDate.getUTCDay()];
  try {
    const doctor = await prisma.doctor.findFirst({ where: { id: parsed.data.doctorId, isActive: true }, select: { id: true } });
    if (!doctor) return res.status(404).json({ error: 'Active doctor not found' });
    const [schedules, blocks, existingAppointments, currentQueueLength, consultationHistory] = await Promise.all([
      prisma.doctorAvailability.findMany({ where: { doctorId: doctor.id, ...(parsed.data.hospitalId ? { hospitalId: parsed.data.hospitalId } : {}), hospital: { isActive: true }, dayOfWeek: weekday, isBlocked: false, blockedDate: null }, select: { hospitalId: true, startTime: true, endTime: true, slotDurationMins: true } }),
      prisma.doctorAvailability.findMany({ where: { doctorId: doctor.id, ...(parsed.data.hospitalId ? { hospitalId: parsed.data.hospitalId } : {}), isBlocked: true, blockedDate: appointmentDate }, select: { hospitalId: true, startTime: true, endTime: true } }),
      prisma.appointment.findMany({ where: { doctorId: doctor.id, appointmentDate, status: { in: ['PENDING', 'CONFIRMED', 'IN_QUEUE'] } }, select: { id: true, hospitalId: true, slotStartTime: true, slotEndTime: true, status: true } }),
      prisma.queue.count({ where: { doctorId: doctor.id, queueDate: appointmentDate, status: { in: ['WAITING', 'IN_CONSULTATION'] } } }),
      prisma.consultationHistory.findMany({ where: { doctorId: doctor.id }, orderBy: { recordedAt: 'desc' }, take: 1000, select: { actualDurationMins: true, queueLengthAtStart: true, recordedAt: true } }),
    ]);
    const availableSlots = [];
    for (const schedule of schedules) {
      let cursor = timeMinutes(schedule.startTime);
      const end = timeMinutes(schedule.endTime);
      while (cursor + schedule.slotDurationMins <= end) {
        const startTime = formatTime(cursor); const endTime = formatTime(cursor + schedule.slotDurationMins);
        const isBlocked = blocks.some((block) => block.hospitalId === schedule.hospitalId && block.startTime < endTime && block.endTime > startTime);
        if (!isBlocked && !isPastIstSlot(parsed.data.date, startTime)) availableSlots.push({ hospitalId: schedule.hospitalId, startTime, endTime });
        cursor += schedule.slotDurationMins;
      }
    }
    if (!availableSlots.length) return res.json({ doctorId: doctor.id, date: parsed.data.date, rankedSlots: [], dataSource: 'postgresql' });
    const result = await postToAI('/rank-slots', { doctorId: doctor.id, date: parsed.data.date, availableSlots, existingAppointments, currentQueueLength, consultationHistory, preferredTime: parsed.data.preferredTime });
    return forward(res, result);
  } catch (error) { return aiError(res, error, 'rank-slots'); }
}

async function assistantChat(req, res, next) {
  const parsed = chatSchema.safeParse(req.body); if (!parsed.success) return invalid(res, parsed);
  try {
    let hospital = null; let departments = []; let doctors = [];
    if (parsed.data.selectedHospitalId) {
      hospital = await prisma.hospital.findFirst({ where: { id: parsed.data.selectedHospitalId, isActive: true }, select: { id: true, name: true, city: true, state: true, address: true, description: true } });
      if (!hospital) return res.status(404).json({ error: 'Participating hospital not found' });
      [departments, doctors] = await Promise.all([
        prisma.department.findMany({ where: { hospitalId: hospital.id }, orderBy: { name: 'asc' }, select: { id: true, name: true, description: true } }),
        prisma.doctorHospitalAffiliation.findMany({ where: { hospitalId: hospital.id, doctor: { isActive: true } }, select: { departmentId: true, department: { select: { name: true } }, doctor: { select: { id: true, fullName: true, specialization: true, experienceYears: true, languages: true } } } }),
      ]);
    }
    const result = await postToAI('/assistant/chat', {
      message: parsed.data.message, sessionContext: parsed.data.sessionContext || {}, patientId: req.auth.role === 'PATIENT' ? req.auth.userId : undefined,
      selectedHospitalId: hospital?.id, liveBackendData: { ...(parsed.data.liveBackendData || {}), hospital, departments, doctors },
    });
    return forward(res, result);
  } catch (error) { return aiError(res, error, 'assistant-chat'); }
}
module.exports = { recommendDoctors, rankSlots, assistantChat, warmup };
