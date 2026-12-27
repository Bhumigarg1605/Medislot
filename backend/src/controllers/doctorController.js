'use strict';
const bcrypt = require('bcrypt');
const { z } = require('zod');
const prisma = require('../utils/prisma');
const { dateKey, isPastIstSlot, parseDate, utcToday } = require('../utils/date');
const { publishQueueUpdate, publishNotification } = require('../utils/queueEvents');
const { calculatePatientAge, formatTime, lockKeys, nextDailyToken, normalizeQueue, queueLockKey, timeMinutes, verifySlot, weekday } = require('../utils/appointmentService');
const PASSWORD_ROUNDS = 12;
const emailSchema = z.string().trim().email().max(254).transform((value) => value.toLowerCase());

const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Time must use HH:mm');
const availabilitySchema = z.object({
  hospitalId: z.string().min(1), dayOfWeek: z.enum(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']).optional().nullable(),
  startTime: timeSchema, endTime: timeSchema, slotDurationMins: z.number().int().min(5).max(240), maxPatientsPerSlot: z.number().int().min(1).max(100).default(1),
  isBlocked: z.boolean().default(false), blockedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
}).strict().refine((data) => data.startTime < data.endTime, { path: ['endTime'], message: 'endTime must be after startTime' }).refine((data) => data.isBlocked ? Boolean(data.blockedDate) : Boolean(data.dayOfWeek) && !data.blockedDate, { message: 'Use a dayOfWeek for weekly hours or a blockedDate for a blocked period' });
const availabilityUpdateSchema = z.object({
  hospitalId: z.string().min(1).optional(), dayOfWeek: z.enum(['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']).optional().nullable(),
  startTime: timeSchema.optional(), endTime: timeSchema.optional(), slotDurationMins: z.number().int().min(5).max(240).optional(), maxPatientsPerSlot: z.number().int().min(1).max(100).optional(),
  isBlocked: z.boolean().optional(), blockedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
}).strict().refine((data) => Object.keys(data).length > 0, 'At least one field is required');
function badRequest(res, result) { res.status(400).json({ error: 'Invalid request', details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) }); }
async function ensureAffiliation(doctorId, hospitalId) { return prisma.doctorHospitalAffiliation.findFirst({ where: { doctorId, hospitalId }, select: { id: true } }); }

async function getProfile(req, res, next) {
  try {
    const doctor = await prisma.doctor.findUnique({ where: { id: req.auth.userId }, select: { id: true, doctorCode: true, doctorLoginId: true, fullName: true, email: true, phone: true, qualifications: true, specialization: true, experienceYears: true, consultationFee: true, languages: true, bio: true, isActive: true, createdAt: true, affiliations: { select: { isPrimary: true, hospital: { select: { id: true, name: true, city: true, state: true } }, department: { select: { id: true, name: true } } } } } });
    if (!doctor) return res.status(404).json({ error: 'Doctor not found' });
    return res.json({ doctor });
  } catch (error) { return next(error); }
}
async function updateProfile(req, res, next) {
  const schema = z.object({
    bio: z.string().trim().max(5000).nullable().optional(),
    languages: z.array(z.string().trim().min(2).max(80)).max(30).optional(),
    phone: z.string().trim().min(5).max(30).nullable().optional(),
    qualifications: z.string().trim().min(2).max(500).optional(),
    experienceYears: z.number().int().min(0).max(80).optional(),
    specialization: z.string().trim().min(2).max(150).optional(),
    consultationFee: z.number().min(0).max(10000000).optional(),
  }).strict().refine((data) => Object.keys(data).length > 0, 'At least one field is required');
  const parsed = schema.safeParse(req.body); if (!parsed.success) return badRequest(res, parsed);
  try {
    const updated = await prisma.doctor.updateMany({ where: { id: req.auth.userId, isActive: true }, data: parsed.data });
    if (!updated.count) return res.status(404).json({ error: 'Doctor not found or inactive' });
    const doctor = await prisma.doctor.findUnique({ where: { id: req.auth.userId }, select: { id: true, doctorCode: true, doctorLoginId: true, fullName: true, email: true, phone: true, qualifications: true, specialization: true, experienceYears: true, consultationFee: true, languages: true, bio: true, isActive: true } });
    return res.json({ doctor });
  } catch (error) { return next(error); }
}
async function changePassword(req, res, next) {
  const parsed = z.object({ email: emailSchema.optional(), doctorLoginId: z.string().trim().min(1).max(254).optional(), currentPassword: z.string().min(1).max(128), newPassword: z.string().min(12).max(128) }).strict().refine((data) => Boolean(data.email || data.doctorLoginId), 'Enter your email or Doctor Login ID').safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);
  try {
    const doctor = await prisma.doctor.findUnique({ where: { id: req.auth.userId }, select: { id: true, email: true, doctorLoginId: true, passwordHash: true, isActive: true } });
    if (!doctor || !doctor.isActive) return res.status(404).json({ error: 'Active doctor account not found' });
    if (parsed.data.email && doctor.email?.toLowerCase() !== parsed.data.email) return res.status(400).json({ error: 'Email does not match the signed-in doctor account' });
    if (parsed.data.doctorLoginId && doctor.doctorLoginId?.toLowerCase() !== parsed.data.doctorLoginId.toLowerCase()) return res.status(400).json({ error: 'Doctor Login ID does not match the signed-in doctor account' });
    if (!(await bcrypt.compare(parsed.data.currentPassword, doctor.passwordHash))) return res.status(400).json({ error: 'Current password is incorrect' });
    if (parsed.data.currentPassword === parsed.data.newPassword) return res.status(400).json({ error: 'New password must be different from the current password' });
    const passwordHash = await bcrypt.hash(parsed.data.newPassword, PASSWORD_ROUNDS);
    await prisma.doctor.update({ where: { id: doctor.id }, data: { passwordHash } });
    return res.json({ message: 'Password changed successfully.' });
  } catch (error) { return next(error); }
}
async function getAvailability(req, res, next) {
  try {
    const availability = await prisma.doctorAvailability.findMany({ where: { doctorId: req.auth.userId }, orderBy: [{ hospitalId: 'asc' }, { dayOfWeek: 'asc' }, { startTime: 'asc' }], include: { hospital: { select: { id: true, name: true, city: true } } } });
    return res.json({ availability });
  } catch (error) { return next(error); }
}
async function createAvailability(req, res, next) {
  const parsed = availabilitySchema.safeParse(req.body); if (!parsed.success) return badRequest(res, parsed);
  try {
    if (!(await ensureAffiliation(req.auth.userId, parsed.data.hospitalId))) return res.status(400).json({ error: 'Doctor is not affiliated with this hospital' });
    const data = { ...parsed.data, blockedDate: parsed.data.blockedDate ? parseDate(parsed.data.blockedDate) : null };
    return res.status(201).json({ availability: await prisma.doctorAvailability.create({ data: { ...data, doctorId: req.auth.userId } }) });
  } catch (error) { return next(error); }
}
async function updateAvailability(req, res, next) {
  const parsed = availabilityUpdateSchema.safeParse(req.body); if (!parsed.success) return badRequest(res, parsed);
  try {
    const current = await prisma.doctorAvailability.findFirst({ where: { id: req.params.id, doctorId: req.auth.userId } });
    if (!current) return res.status(404).json({ error: 'Availability not found' });
    const data = { ...parsed.data };
    if (data.hospitalId && !(await ensureAffiliation(req.auth.userId, data.hospitalId))) return res.status(400).json({ error: 'Doctor is not affiliated with this hospital' });
    if (data.blockedDate !== undefined) data.blockedDate = data.blockedDate ? parseDate(data.blockedDate) : null;
    const merged = { ...current, ...data };
    if (merged.startTime >= merged.endTime) return res.status(400).json({ error: 'endTime must be after startTime' });
    if (merged.isBlocked ? !merged.blockedDate : !merged.dayOfWeek || merged.blockedDate) return res.status(400).json({ error: 'Use a dayOfWeek for weekly hours or a blockedDate for a blocked period' });
    return res.json({ availability: await prisma.doctorAvailability.update({ where: { id: current.id }, data }) });
  } catch (error) { return next(error); }
}
async function deleteAvailability(req, res, next) {
  try {
    const deleted = await prisma.doctorAvailability.deleteMany({ where: { id: req.params.id, doctorId: req.auth.userId } });
    if (!deleted.count) return res.status(404).json({ error: 'Availability not found' });
    return res.status(204).end();
  } catch (error) { return next(error); }
}
async function getAppointments(req, res, next) {
  try {
    let date;
    if (req.query.date !== undefined) {
      date = parseDate(req.query.date);
      if (!date) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }
    const where = { doctorId: req.auth.userId, appointmentDate: date ? date : { gte: utcToday() }, status: { in: ['PENDING', 'CONFIRMED', 'IN_QUEUE', 'COMPLETED'] } };
    const appointments = await prisma.appointment.findMany({ where, orderBy: [{ appointmentDate: 'asc' }, { slotStartTime: 'asc' }, { priorityScore: 'desc' }, { createdAt: 'asc' }], include: { patient: { select: { id: true, fullName: true, phone: true, email: true, dob: true } }, hospital: { select: { id: true, name: true } }, department: { select: { id: true, name: true } }, queue: true } });
    const groups = new Map();
    for (const row of appointments.filter((item) => ['PENDING', 'CONFIRMED', 'IN_QUEUE'].includes(item.status))) {
      const key = `${dateKey(row.appointmentDate)}:${row.slotStartTime}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const withConflicts = appointments.map((row) => {
      const group = groups.get(`${dateKey(row.appointmentDate)}:${row.slotStartTime}`) || [];
      const sorted = [...group].sort((a, b) => b.priorityScore - a.priorityScore || a.createdAt - b.createdAt);
      const { dob, ...patient } = row.patient;
      return { ...row, patient, patientAge: row.patientAge ?? calculatePatientAge(dob, row.createdAt), slotConflictCount: group.length,
        slotConflicts: group.length > 1 ? sorted.map((item) => ({ id: item.id, patientName: item.patient.fullName, patientAge: item.patientAge ?? calculatePatientAge(item.patient.dob, item.createdAt), concernText: item.concernText, bookingType: item.bookingType, urgencyLevel: item.urgencyLevel, priorityScore: item.priorityScore, status: item.status, createdAt: item.createdAt })) : [] };
    });
    return res.json({ appointments: withConflicts });
  } catch (error) { return next(error); }
}
async function decideAppointment(req, res, next) {
  const parsed = z.object({
    decision: z.enum(['CONFIRM', 'DECLINE']),
    appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    slotStartTime: timeSchema.optional(),
    venueOrRoom: z.string().trim().min(2).max(1000).optional(),
    note: z.string().trim().max(500).optional(),
  }).strict().safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);
  const data = parsed.data;
  if (data.decision === 'CONFIRM' && (!data.appointmentDate || !data.slotStartTime || !data.venueOrRoom)) return res.status(400).json({ error: 'Confirming requires a date, time, and venue or consultation instructions' });
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockKeys(tx, [`appointment:${req.params.id}`]);
      const appointment = await tx.appointment.findFirst({ where: { id: req.params.id, doctorId: req.auth.userId }, include: { queue: true, patient: { select: { id: true, fullName: true } }, doctor: { select: { fullName: true } }, hospital: { select: { name: true } } } });
      if (!appointment) return { error: 'NOT_FOUND' };
      if (appointment.status !== 'PENDING') return { error: 'INVALID_STATUS' };
      await lockKeys(tx, [queueLockKey(appointment.doctorId, appointment.appointmentDate)]);
      if (data.decision === 'CONFIRM') {
        const confirmedDate = parseDate(data.appointmentDate);
        if (!confirmedDate || confirmedDate < utcToday()) return { error: 'INVALID_DATE' };
        await lockKeys(tx, [queueLockKey(appointment.doctorId, confirmedDate)]);
        const sameRequestedSlot = dateKey(confirmedDate) === dateKey(appointment.appointmentDate) && data.slotStartTime === appointment.slotStartTime;
        if (sameRequestedSlot) {
          const requests = await tx.appointment.findMany({ where: { doctorId: appointment.doctorId, appointmentDate: appointment.appointmentDate, slotStartTime: appointment.slotStartTime, status: 'PENDING' }, orderBy: [{ priorityScore: 'desc' }, { createdAt: 'asc' }], select: { id: true } });
          if (requests.length > 1 && requests[0].id !== appointment.id) return { error: 'PRIORITY_CONFLICT' };
        }
        const slot = await verifySlot(tx, { doctorId: appointment.doctorId, hospitalId: appointment.hospitalId, departmentId: appointment.departmentId, date: confirmedDate, slotStartTime: data.slotStartTime, excludeAppointmentId: appointment.id, allowPendingConflicts: sameRequestedSlot });
        if (slot.error) return { error: slot.error };
        const confirmedAt = new Date(`${data.appointmentDate}T${data.slotStartTime}:00+05:30`);
        if (confirmedAt <= new Date()) return { error: 'INVALID_TIME' };
        const statusMessage = `Your appointment with Dr. ${appointment.doctor.fullName} at ${appointment.hospital.name} is CONFIRMED for ${data.appointmentDate} at ${data.slotStartTime}. Venue/Room: ${data.venueOrRoom} (${appointment.bookingType}). Please arrive on time.`;
        const updated = await tx.appointment.update({ where: { id: appointment.id }, data: { status: 'CONFIRMED', appointmentDate: confirmedDate, slotStartTime: data.slotStartTime, slotEndTime: slot.slotEndTime, confirmedAt, venueOrRoom: data.venueOrRoom, statusMessage, reminder30MinSent: false } });
        if (appointment.queue && dateKey(appointment.appointmentDate) !== dateKey(confirmedDate)) {
          const tokenNumber = await nextDailyToken(tx, appointment.doctorId, confirmedDate);
          await tx.queue.update({ where: { id: appointment.queue.id }, data: { hospitalId: appointment.hospitalId, queueDate: confirmedDate, tokenNumber, position: 2000000000 + tokenNumber } });
        }
        const notification = await tx.notification.create({ data: { userId: appointment.patientId, role: 'PATIENT', title: 'Appointment confirmed', message: statusMessage } });
        const oldEntries = dateKey(appointment.appointmentDate) !== dateKey(confirmedDate) ? await normalizeQueue(tx, appointment.doctorId, appointment.appointmentDate) : [];
        const entries = await normalizeQueue(tx, appointment.doctorId, confirmedDate);
        return { appointment: updated, entries, oldEntries, oldDate: appointment.appointmentDate, notification };
      }
      const statusMessage = `Sorry, your appointment request with Dr. ${appointment.doctor.fullName} could not be confirmed for this slot. Reason: ${data.note || 'The doctor is unavailable.'} Please try another slot or doctor.`;
      const updated = await tx.appointment.update({ where: { id: appointment.id }, data: { status: 'CANCELLED', cancelReason: data.note || 'Doctor unavailable', statusMessage } });
      if (appointment.queue) await tx.queue.update({ where: { id: appointment.queue.id }, data: { status: 'SKIPPED', position: -appointment.queue.tokenNumber, estimatedWaitMins: 0 } });
      const entries = await normalizeQueue(tx, appointment.doctorId, appointment.appointmentDate);
      const notification = await tx.notification.create({ data: { userId: appointment.patientId, role: 'PATIENT', title: 'Appointment request declined', message: statusMessage } });
      return { appointment: updated, entries, notification };
    }, { isolationLevel: 'Serializable' });
    if (result.error === 'NOT_FOUND') return res.status(404).json({ error: 'Appointment not found' });
    if (result.error === 'INVALID_STATUS') return res.status(409).json({ error: 'Only pending appointment requests can be confirmed or declined' });
    if (result.error === 'INVALID_DATE') return res.status(400).json({ error: 'Confirmed date must be today or a future date' });
    if (result.error === 'INVALID_TIME') return res.status(400).json({ error: 'Confirmed time must be in the future' });
    if (result.error === 'PRIORITY_CONFLICT') return res.status(409).json({ error: 'A higher-priority request is waiting for this slot. Confirm that patient first or propose an alternative time.' });
    if (result.error) return res.status(409).json({ error: `The selected slot is unavailable (${result.error.toLowerCase()})` });
    publishNotification(result.appointment.patientId, 'PATIENT', result.notification);
    if (result.oldEntries?.length) publishQueueUpdate({ doctorId: result.appointment.doctorId, date: dateKey(result.oldDate), entries: result.oldEntries, reason: 'appointment-confirmed' });
    publishQueueUpdate({ doctorId: result.appointment.doctorId, date: dateKey(result.appointment.appointmentDate), entries: result.entries, reason: data.decision.toLowerCase(), appointmentUpdate: { appointmentId: result.appointment.id, status: result.appointment.status, confirmedAt: result.appointment.confirmedAt, venueOrRoom: result.appointment.venueOrRoom, statusMessage: result.appointment.statusMessage } });
    return res.json({ appointment: result.appointment, message: result.appointment.statusMessage });
  } catch (error) { return next(error); }
}

async function getAlternativeSlots(req, res, next) {
  try {
    const appointment = await prisma.appointment.findFirst({ where: { id: req.params.id, doctorId: req.auth.userId, status: 'PENDING' }, select: { id: true, appointmentDate: true, slotStartTime: true, hospitalId: true, departmentId: true } });
    if (!appointment) return res.status(404).json({ error: 'Pending appointment request not found' });
    const today = utcToday();
    const startDate = appointment.appointmentDate > today ? appointment.appointmentDate : today;
    const endDate = new Date(startDate); endDate.setUTCDate(endDate.getUTCDate() + 13);
    const [schedules, blocks, existing] = await Promise.all([
      prisma.doctorAvailability.findMany({ where: { doctorId: req.auth.userId, hospitalId: appointment.hospitalId, isBlocked: false, blockedDate: null, dayOfWeek: { not: null } }, orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }], select: { hospitalId: true, dayOfWeek: true, startTime: true, endTime: true, slotDurationMins: true, maxPatientsPerSlot: true } }),
      prisma.doctorAvailability.findMany({ where: { doctorId: req.auth.userId, hospitalId: appointment.hospitalId, isBlocked: true, blockedDate: { gte: startDate, lte: endDate } }, select: { blockedDate: true, startTime: true, endTime: true } }),
      prisma.appointment.findMany({ where: { doctorId: req.auth.userId, appointmentDate: { gte: startDate, lte: endDate }, status: { not: 'CANCELLED' }, id: { not: appointment.id } }, select: { appointmentDate: true, slotStartTime: true } }),
    ]);
    const alternatives = [];
    for (let offset = 0; offset < 14 && alternatives.length < 8; offset += 1) {
      const date = new Date(startDate); date.setUTCDate(date.getUTCDate() + offset);
      const dateString = dateKey(date);
      for (const schedule of schedules.filter((row) => row.dayOfWeek === weekday(date))) {
        for (let cursor = timeMinutes(schedule.startTime); cursor + schedule.slotDurationMins <= timeMinutes(schedule.endTime); cursor += schedule.slotDurationMins) {
          const startTime = formatTime(cursor); const endTime = formatTime(cursor + schedule.slotDurationMins);
          if (isPastIstSlot(dateString, startTime) || (dateString === dateKey(appointment.appointmentDate) && startTime <= appointment.slotStartTime)) continue;
          const blocked = blocks.some((row) => dateKey(row.blockedDate) === dateString && row.startTime < endTime && row.endTime > startTime);
          if (blocked) continue;
          const count = existing.filter((row) => dateKey(row.appointmentDate) === dateString && row.slotStartTime === startTime).length;
          if (count >= schedule.maxPatientsPerSlot) continue;
          alternatives.push({ appointmentDate: dateString, hospitalId: appointment.hospitalId, departmentId: appointment.departmentId, startTime, endTime });
          if (alternatives.length >= 8) break;
        }
        if (alternatives.length >= 8) break;
      }
    }
    return res.json({ appointmentId: appointment.id, alternatives });
  } catch (error) { return next(error); }
}

async function proposeAlternative(req, res, next) {
  const parsed = z.object({ appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotStartTime: timeSchema, venueOrRoom: z.string().trim().min(2).max(1000) }).strict().safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);
  const targetDate = parseDate(parsed.data.appointmentDate);
  if (!targetDate || targetDate < utcToday()) return res.status(400).json({ error: 'Alternative date must be today or a future date' });
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockKeys(tx, [`appointment:${req.params.id}`]);
      const appointment = await tx.appointment.findFirst({ where: { id: req.params.id, doctorId: req.auth.userId }, include: { queue: true, doctor: { select: { fullName: true } }, patient: { select: { id: true, fullName: true } } } });
      if (!appointment) return { error: 'NOT_FOUND' };
      if (appointment.status !== 'PENDING') return { error: 'INVALID_STATUS' };
      await lockKeys(tx, [queueLockKey(appointment.doctorId, appointment.appointmentDate), queueLockKey(appointment.doctorId, targetDate)]);
      const slot = await verifySlot(tx, { doctorId: appointment.doctorId, hospitalId: appointment.hospitalId, departmentId: appointment.departmentId, date: targetDate, slotStartTime: parsed.data.slotStartTime, excludeAppointmentId: appointment.id });
      if (slot.error) return { error: slot.error };
      const originalDate = dateKey(appointment.appointmentDate);
      const originalTime = appointment.slotStartTime;
      const newDate = dateKey(targetDate);
      const message = `Your requested slot (${originalDate} at ${originalTime}) with Dr. ${appointment.doctor.fullName} was assigned to a priority case. The best available alternative time for you is ${newDate} at ${parsed.data.slotStartTime} (${parsed.data.venueOrRoom}).`;
      const updated = await tx.appointment.update({ where: { id: appointment.id }, data: { appointmentDate: targetDate, slotStartTime: parsed.data.slotStartTime, slotEndTime: slot.slotEndTime, venueOrRoom: parsed.data.venueOrRoom, statusMessage: message, predictedWaitMins: null } });
      const tokenNumber = dateKey(appointment.appointmentDate) === newDate && appointment.queue ? appointment.queue.tokenNumber : await nextDailyToken(tx, appointment.doctorId, targetDate);
      if (appointment.queue) await tx.queue.update({ where: { id: appointment.queue.id }, data: { hospitalId: appointment.hospitalId, queueDate: targetDate, tokenNumber, position: 2000000000 + tokenNumber, status: 'WAITING' } });
      else await tx.queue.create({ data: { appointmentId: appointment.id, doctorId: appointment.doctorId, hospitalId: appointment.hospitalId, queueDate: targetDate, tokenNumber, position: 2000000000 + tokenNumber, status: 'WAITING', estimatedWaitMins: 0 } });
      const oldEntries = dateKey(appointment.appointmentDate) === newDate ? [] : await normalizeQueue(tx, appointment.doctorId, appointment.appointmentDate);
      const entries = await normalizeQueue(tx, appointment.doctorId, targetDate);
      const notification = await tx.notification.create({ data: { userId: appointment.patientId, role: 'PATIENT', title: 'Alternative appointment time proposed', message } });
      return { appointment: updated, oldDate: appointment.appointmentDate, oldEntries, entries, notification };
    }, { isolationLevel: 'Serializable' });
    if (result.error === 'NOT_FOUND') return res.status(404).json({ error: 'Appointment not found' });
    if (result.error === 'INVALID_STATUS') return res.status(409).json({ error: 'Only pending requests can be assigned an alternative time' });
    if (result.error) return res.status(409).json({ error: `The alternative slot is unavailable (${result.error.toLowerCase()})` });
    publishNotification(result.appointment.patientId, 'PATIENT', result.notification);
    if (result.oldEntries.length) publishQueueUpdate({ doctorId: result.appointment.doctorId, date: dateKey(result.oldDate), entries: result.oldEntries, reason: 'alternative-proposed' });
    publishQueueUpdate({ doctorId: result.appointment.doctorId, date: dateKey(result.appointment.appointmentDate), entries: result.entries, reason: 'alternative-proposed', appointmentUpdate: { appointmentId: result.appointment.id, status: 'PENDING', appointmentDate: result.appointment.appointmentDate, slotStartTime: result.appointment.slotStartTime, slotEndTime: result.appointment.slotEndTime, venueOrRoom: result.appointment.venueOrRoom, statusMessage: result.appointment.statusMessage } });
    return res.json({ appointment: result.appointment, message: result.appointment.statusMessage });
  } catch (error) { return next(error); }
}
async function changeAppointmentStatus(req, res, next) {
  const parsed = z.object({ status: z.enum(['IN_QUEUE', 'COMPLETED']), actualDurationMins: z.number().int().min(1).max(600).optional() }).strict().safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);
  const { status, actualDurationMins } = parsed.data;
  if (status === 'COMPLETED' && actualDurationMins === undefined) return res.status(400).json({ error: 'actualDurationMins is required when completing an appointment' });
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockKeys(tx, [`appointment:${req.params.id}`]);
      const appointment = await tx.appointment.findFirst({ where: { id: req.params.id, doctorId: req.auth.userId }, include: { queue: true } });
      if (!appointment) return { error: 'NOT_FOUND' };
      const date = dateKey(appointment.appointmentDate);
      await lockKeys(tx, [queueLockKey(appointment.doctorId, appointment.appointmentDate)]);
      if (status === 'IN_QUEUE') {
        if (!['CONFIRMED', 'IN_QUEUE'].includes(appointment.status) || (appointment.queue && appointment.queue.status !== 'WAITING')) return { error: 'INVALID_TRANSITION' };
        let queue = appointment.queue;
        if (!queue) {
          const tokenNumber = await nextDailyToken(tx, appointment.doctorId, appointment.appointmentDate);
          queue = await tx.queue.create({ data: { appointmentId: appointment.id, doctorId: appointment.doctorId, hospitalId: appointment.hospitalId, queueDate: appointment.appointmentDate, tokenNumber, position: 2000000000 + tokenNumber, status: 'WAITING', estimatedWaitMins: 0 } });
        }
        if (appointment.status === 'CONFIRMED') await tx.appointment.update({ where: { id: appointment.id }, data: { status: 'IN_QUEUE' } });
        const current = await tx.queue.findFirst({ where: { doctorId: appointment.doctorId, queueDate: appointment.appointmentDate, status: 'IN_CONSULTATION' }, select: { id: true } });
        if (!current) {
          const firstWaiting = await tx.queue.findFirst({ where: { doctorId: appointment.doctorId, queueDate: appointment.appointmentDate, status: 'WAITING' }, orderBy: [{ tokenNumber: 'asc' }, { id: 'asc' }], select: { id: true } });
          if (firstWaiting?.id === queue.id) queue = await tx.queue.update({ where: { id: queue.id }, data: { status: 'IN_CONSULTATION' } });
        }
        const entries = await normalizeQueue(tx, appointment.doctorId, appointment.appointmentDate);
        return { appointmentId: appointment.id, doctorId: appointment.doctorId, date, entries, queue };
      }
      if (appointment.status !== 'IN_QUEUE' || !appointment.queue || appointment.queue.status !== 'IN_CONSULTATION') return { error: 'INVALID_TRANSITION' };
      const queueLengthAtStart = await tx.queue.count({ where: { doctorId: appointment.doctorId, queueDate: appointment.appointmentDate, status: { in: ['WAITING', 'IN_CONSULTATION'] } } });
      await tx.consultationHistory.create({ data: { doctorId: appointment.doctorId, appointmentId: appointment.id, actualDurationMins, queueLengthAtStart } });
      await tx.appointment.update({ where: { id: appointment.id }, data: { status: 'COMPLETED' } });
      await tx.queue.update({ where: { appointmentId: appointment.id }, data: { status: 'DONE', position: -appointment.queue.tokenNumber, estimatedWaitMins: 0 } });
      const active = await tx.queue.findMany({ where: { doctorId: appointment.doctorId, queueDate: appointment.appointmentDate, status: { in: ['WAITING', 'IN_CONSULTATION'] } }, orderBy: { tokenNumber: 'asc' } });
      for (let index = 0; index < active.length; index += 1) await tx.queue.update({ where: { id: active[index].id }, data: { position: 2000000000 + index } });
      const avgDuration = await averageDuration(tx, appointment.doctorId);
      const entries = [];
      for (let index = 0; index < active.length; index += 1) {
        const entry = active[index];
        const nextStatus = index === 0 ? 'IN_CONSULTATION' : 'WAITING';
        entries.push(await tx.queue.update({ where: { id: entry.id }, data: { position: index + 1, status: nextStatus, estimatedWaitMins: index * avgDuration } }));
      }
      return { appointmentId: appointment.id, doctorId: appointment.doctorId, date, entries };
    }, { isolationLevel: 'Serializable' });
    if (result.error === 'NOT_FOUND') return res.status(404).json({ error: 'Appointment not found' });
    if (result.error === 'INVALID_TRANSITION') return res.status(409).json({ error: 'Invalid appointment status transition' });
    publishQueueUpdate({ doctorId: result.doctorId, date: result.date, entries: result.entries, reason: status.toLowerCase(), appointmentUpdate: status === 'COMPLETED' ? { appointmentId: result.appointmentId, status: 'COMPLETED', position: null, estimatedWaitMins: 0 } : undefined });
    return res.json({ appointment: await prisma.appointment.findUnique({ where: { id: result.appointmentId }, include: { queue: true, consultation: true } }), queue: result.entries });
  } catch (error) { return next(error); }
}
async function averageDuration(tx, doctorId) {
  const aggregate = await tx.consultationHistory.aggregate({ where: { doctorId }, _avg: { actualDurationMins: true } });
  return Math.max(1, Math.round(aggregate._avg.actualDurationMins || 15));
}
module.exports = { getProfile, updateProfile, changePassword, getAvailability, createAvailability, updateAvailability, deleteAvailability, getAppointments, decideAppointment, getAlternativeSlots, proposeAlternative, changeAppointmentStatus };
