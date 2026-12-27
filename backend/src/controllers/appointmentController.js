'use strict';
const { z } = require('zod');
const prisma = require('../utils/prisma');
const { parseDate, dateKey, utcToday, isPastIstSlot } = require('../utils/date');
const { publishBookingCreated, publishQueueUpdate, publishNotification } = require('../utils/queueEvents');
const { sendAppointmentStatusEmail } = require('../utils/mailer');
const { averageConsultationMins, calculatePatientAge, calculatePriorityScore, lockKeys, nextDailyToken, normalizeQueue, queueLockKey, tokenLabel, verifySlot } = require('../utils/appointmentService');

const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const bookingSchema = z.object({
  doctorId: z.string().min(1), hospitalId: z.string().min(1), departmentId: z.string().min(1),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotStartTime: z.string().regex(timePattern),
  bookingType: z.enum(['ONLINE', 'OFFLINE']).default('OFFLINE'),
  concernText: z.string().trim().max(3000).optional().nullable(),
  patientAge: z.number().int().min(0).max(120).optional().nullable(),
  urgencyLevel: z.enum(['LOW', 'MODERATE', 'HIGH']).default('LOW'),
}).strict();
const rescheduleSchema = z.object({
  hospitalId: z.string().min(1), departmentId: z.string().min(1),
  appointmentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slotStartTime: z.string().regex(timePattern),
}).strict();
function badRequest(res, parsed) { return res.status(400).json({ error: 'Invalid request', details: parsed.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) }); }
function conflict(res, error) {
  const messages = { NOT_FOUND: ['NOT_FOUND', 404, 'Active doctor, hospital, or department affiliation not found'], UNAVAILABLE: ['UNAVAILABLE', 409, 'That appointment slot is not available'], BLOCKED: ['BLOCKED', 409, 'That appointment slot has been blocked by the doctor'], FULL: ['FULL', 409, 'That appointment slot is full'], PAST: ['PAST', 409, 'That appointment time has already passed in India Standard Time. Choose a future slot.'], INVALID_STATUS: ['INVALID_STATUS', 409, 'This appointment cannot be changed in its current status'] };
  const [, status, message] = messages[error] || ['ERROR', 409, 'Appointment could not be changed'];
  return res.status(status).json({ error: message });
}
function appointmentDateFields(req, res, value) {
  const parsed = parseDate(value);
  if (!parsed || parsed < utcToday()) { res.status(400).json({ error: 'appointmentDate must be today or a future YYYY-MM-DD date' }); return null; }
  return parsed;
}
function publishQueue(doctorId, date, entries, reason, appointmentId, appointmentStatus) {
  publishQueueUpdate({ doctorId, date: dateKey(date), entries, reason,
    appointmentUpdate: appointmentId ? { appointmentId, status: appointmentStatus } : undefined });
}

async function createAppointment(req, res, next) {
  const parsed = bookingSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);
  const appointmentDate = appointmentDateFields(req, res, parsed.data.appointmentDate);
  if (!appointmentDate) return;
  if (isPastIstSlot(parsed.data.appointmentDate, parsed.data.slotStartTime)) return res.status(409).json({ error: 'That appointment time has already passed in India Standard Time. Choose a future slot.' });
  try {
    const data = parsed.data;
    const result = await prisma.$transaction(async (tx) => {
      await lockKeys(tx, [queueLockKey(data.doctorId, appointmentDate)]);
      const slot = await verifySlot(tx, { ...data, date: appointmentDate, allowPendingConflicts: true });
      if (slot.error) return { error: slot.error };
      const patient = await tx.patient.findUnique({ where: { id: req.auth.userId }, select: { fullName: true, email: true, dob: true } });
      if (!patient) return { error: 'PATIENT_NOT_FOUND' };
      const patientAge = calculatePatientAge(patient.dob) ?? data.patientAge ?? null;
      const priorityScore = calculatePriorityScore(data.urgencyLevel, patientAge);
      const appointment = await tx.appointment.create({ data: {
        patientId: req.auth.userId, doctorId: data.doctorId, hospitalId: data.hospitalId, departmentId: data.departmentId,
        appointmentDate, slotStartTime: data.slotStartTime, slotEndTime: slot.slotEndTime, status: 'PENDING', bookingType: data.bookingType, concernText: data.concernText ?? null,
        patientAge, urgencyLevel: data.urgencyLevel, priorityScore,
      } });
      const tokenNumber = await nextDailyToken(tx, data.doctorId, appointmentDate);
      const position = await tx.queue.count({ where: { doctorId: data.doctorId, queueDate: appointmentDate, status: { in: ['WAITING', 'IN_CONSULTATION'] } } }) + 1;
      const average = await averageConsultationMins(tx, data.doctorId, slot.slotDurationMins);
      const queue = await tx.queue.create({ data: {
        appointmentId: appointment.id, hospitalId: data.hospitalId, doctorId: data.doctorId, queueDate: appointmentDate,
        tokenNumber, position, status: 'WAITING', estimatedWaitMins: Math.max(0, position - 1) * average,
      } });
      const patientNotification = await tx.notification.create({ data: {
        userId: req.auth.userId, role: 'PATIENT', title: 'Appointment request sent',
        message: `Your request for ${dateKey(appointmentDate)} at ${data.slotStartTime} was sent to the doctor. Queue token ${tokenLabel(tokenNumber)} is reserved while it is reviewed.`,
      } });
      const doctorNotification = await tx.notification.create({ data: {
        userId: appointment.doctorId, role: 'DOCTOR', title: 'New appointment request',
        message: `${patient.fullName} (age ${patientAge ?? 'not provided'}) requested ${data.bookingType.toLowerCase()} care for ${data.concernText || 'a consultation'} at ${data.slotStartTime}. Urgency: ${data.urgencyLevel.toLowerCase()}; priority score ${priorityScore}.`,
      } });
      const doctor = await tx.doctor.findUnique({ where: { id: appointment.doctorId }, select: { fullName: true } });
      const hospital = await tx.hospital.findUnique({ where: { id: data.hospitalId }, select: { name: true } });
      const updatedQueue = await tx.queue.findMany({ where: { doctorId: data.doctorId, queueDate: appointmentDate, status: { in: ['WAITING', 'IN_CONSULTATION'] } }, orderBy: { position: 'asc' } });
      const slotConflictCount = await tx.appointment.count({ where: { doctorId: data.doctorId, appointmentDate, slotStartTime: data.slotStartTime, status: 'PENDING' } });
      return { appointment, queue, patient, doctor, hospital, patientNotification, doctorNotification, updatedQueue, slotConflictCount };
    }, { isolationLevel: 'Serializable' });
    if (result.error === 'PATIENT_NOT_FOUND') return res.status(401).json({ error: 'Patient account is unavailable. Please sign in again.' });
    if (result.error) return conflict(res, result.error);
    publishNotification(req.auth.userId, 'PATIENT', result.patientNotification);
    publishNotification(result.appointment.doctorId, 'DOCTOR', result.doctorNotification);
    publishBookingCreated({ doctorId: result.appointment.doctorId, date: dateKey(appointmentDate), appointmentId: result.appointment.id, status: result.appointment.status, tokenNumber: result.queue.tokenNumber, patientName: result.patient.fullName, patientAge: result.appointment.patientAge, urgencyLevel: result.appointment.urgencyLevel, priorityScore: result.appointment.priorityScore, slotConflictCount: result.slotConflictCount, concernText: result.appointment.concernText, bookingType: result.appointment.bookingType, slotStartTime: result.appointment.slotStartTime, hospitalName: result.hospital.name });
    publishQueue(result.appointment.doctorId, appointmentDate, result.updatedQueue, 'booked', result.appointment.id, result.appointment.status);
    return res.status(201).json({ appointment: { ...result.appointment, slotConflictCount: result.slotConflictCount, queue: { ...result.queue, tokenLabel: tokenLabel(result.queue.tokenNumber) } }, message: result.slotConflictCount > 1 ? `Appointment request sent. ${result.slotConflictCount} patients requested this slot; the doctor will review urgency and priority.` : 'Appointment request sent to the doctor for confirmation.' });
  } catch (error) { return next(error); }
}

async function listMyAppointments(req, res, next) {
  try {
    const appointments = await prisma.appointment.findMany({
      where: { patientId: req.auth.userId }, orderBy: [{ appointmentDate: 'desc' }, { slotStartTime: 'asc' }],
      include: { doctor: { select: { id: true, doctorCode: true, fullName: true, specialization: true } }, hospital: { select: { id: true, name: true, address: true, city: true } }, department: { select: { id: true, name: true } }, queue: true },
    });
    const withQueueLabels = appointments.map((appointment) => ({ ...appointment, queue: appointment.queue ? { ...appointment.queue, tokenLabel: tokenLabel(appointment.queue.tokenNumber) } : null }));
    const today = utcToday();
    const upcoming = withQueueLabels.filter((appointment) => appointment.appointmentDate >= today && !['CANCELLED', 'COMPLETED'].includes(appointment.status));
    const past = withQueueLabels.filter((appointment) => appointment.appointmentDate < today || ['CANCELLED', 'COMPLETED'].includes(appointment.status));
    return res.json({ appointments: withQueueLabels, upcoming, past });
  } catch (error) { return next(error); }
}

async function getAppointment(req, res, next) {
  try {
    const where = req.auth.role === 'ADMIN' ? { id: req.params.id }
      : req.auth.role === 'DOCTOR' ? { id: req.params.id, doctorId: req.auth.userId }
        : { id: req.params.id, patientId: req.auth.userId };
    const appointment = await prisma.appointment.findFirst({ where, include: {
      patient: { select: { id: true, fullName: true, email: true, phone: true } },
      doctor: { select: { id: true, doctorCode: true, fullName: true, specialization: true } },
      hospital: { select: { id: true, name: true, address: true, city: true, state: true } },
      department: { select: { id: true, name: true } }, queue: true, consultation: true,
    } });
    if (!appointment) return res.status(404).json({ error: 'Appointment not found' });
    return res.json({ appointment: { ...appointment, queue: appointment.queue ? { ...appointment.queue, tokenLabel: tokenLabel(appointment.queue.tokenNumber) } : null } });
  } catch (error) { return next(error); }
}

async function cancelAppointment(req, res, next) {
  const parsed = z.object({ reason: z.string().trim().max(500).optional().nullable() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return badRequest(res, parsed);
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockKeys(tx, [`appointment:${req.params.id}`]);
      const appointment = await tx.appointment.findFirst({ where: { id: req.params.id, patientId: req.auth.userId }, include: { queue: true } });
      if (!appointment) return { error: 'NOT_FOUND' };
      await lockKeys(tx, [queueLockKey(appointment.doctorId, appointment.appointmentDate)]);
      if (!['PENDING', 'CONFIRMED', 'IN_QUEUE'].includes(appointment.status) || (appointment.queue && appointment.queue.status !== 'WAITING')) return { error: 'INVALID_STATUS' };
      await tx.appointment.update({ where: { id: appointment.id }, data: { status: 'CANCELLED', cancelReason: parsed.data.reason ?? 'Cancelled by patient' } });
      if (appointment.queue) await tx.queue.update({ where: { id: appointment.queue.id }, data: { status: 'SKIPPED', position: -appointment.queue.tokenNumber, estimatedWaitMins: 0 } });
      const queue = await normalizeQueue(tx, appointment.doctorId, appointment.appointmentDate);
      const notification = await tx.notification.create({ data: { userId: req.auth.userId, role: 'PATIENT', title: 'Appointment cancelled', message: `Your appointment for ${dateKey(appointment.appointmentDate)} at ${appointment.slotStartTime} was cancelled.` } });
      const patient = await tx.patient.findUnique({ where: { id: req.auth.userId }, select: { fullName: true, email: true } });
      return { appointment, queue, patient, notification };
    }, { isolationLevel: 'Serializable' });
    if (result.error === 'NOT_FOUND') return res.status(404).json({ error: 'Appointment not found' });
    if (result.error) return conflict(res, result.error);
    try { await sendAppointmentStatusEmail({ kind: 'cancelled', to: result.patient.email, fullName: result.patient.fullName, appointment: result.appointment }); }
    catch (mailError) { console.error('Appointment cancellation email failed:', mailError.message); }
    publishNotification(req.auth.userId, 'PATIENT', result.notification);
    publishQueue(result.appointment.doctorId, result.appointment.appointmentDate, result.queue, 'cancelled', result.appointment.id, 'CANCELLED');
    const appointment = await prisma.appointment.findUnique({ where: { id: result.appointment.id }, include: { queue: true } });
    return res.json({ appointment: { ...appointment, queue: appointment.queue ? { ...appointment.queue, tokenLabel: tokenLabel(appointment.queue.tokenNumber) } : null } });
  } catch (error) { return next(error); }
}

async function rescheduleAppointment(req, res, next) {
  const parsed = rescheduleSchema.safeParse(req.body);
  if (!parsed.success) return badRequest(res, parsed);
  const targetDate = appointmentDateFields(req, res, parsed.data.appointmentDate);
  if (!targetDate) return;
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockKeys(tx, [`appointment:${req.params.id}`]);
      const appointment = await tx.appointment.findFirst({ where: { id: req.params.id, patientId: req.auth.userId }, include: { queue: true } });
      if (!appointment) return { error: 'NOT_FOUND' };
      await lockKeys(tx, [queueLockKey(appointment.doctorId, appointment.appointmentDate), queueLockKey(appointment.doctorId, targetDate)]);
      if (!['CONFIRMED', 'IN_QUEUE'].includes(appointment.status) || (appointment.queue && appointment.queue.status !== 'WAITING')) return { error: 'INVALID_STATUS' };
      const target = await verifySlot(tx, { doctorId: appointment.doctorId, hospitalId: parsed.data.hospitalId, departmentId: parsed.data.departmentId, date: targetDate, slotStartTime: parsed.data.slotStartTime, excludeAppointmentId: appointment.id });
      if (target.error) return { error: target.error };
      const updated = await tx.appointment.update({ where: { id: appointment.id }, data: {
        hospitalId: parsed.data.hospitalId, departmentId: parsed.data.departmentId, appointmentDate: targetDate,
        slotStartTime: parsed.data.slotStartTime, slotEndTime: target.slotEndTime, status: 'PENDING', confirmedAt: null,
        venueOrRoom: null, reminder30MinSent: false, statusMessage: 'Your rescheduled appointment request is waiting for the doctor to confirm the new time.',
      } });
      const tokenNumber = await nextDailyToken(tx, appointment.doctorId, targetDate);
      if (appointment.queue) {
        await tx.queue.update({ where: { id: appointment.queue.id }, data: { position: 2000000000 + tokenNumber, hospitalId: parsed.data.hospitalId, queueDate: targetDate, tokenNumber, status: 'WAITING' } });
      } else {
        await tx.queue.create({ data: { appointmentId: appointment.id, hospitalId: parsed.data.hospitalId, doctorId: appointment.doctorId, queueDate: targetDate, tokenNumber, position: 2000000000 + tokenNumber, status: 'WAITING', estimatedWaitMins: 0 } });
      }
      const oldQueue = dateKey(appointment.appointmentDate) === dateKey(targetDate) ? [] : await normalizeQueue(tx, appointment.doctorId, appointment.appointmentDate);
      const newQueue = await normalizeQueue(tx, appointment.doctorId, targetDate);
      const patientNotification = await tx.notification.create({ data: { userId: req.auth.userId, role: 'PATIENT', title: 'Reschedule request sent', message: `Your new time ${dateKey(targetDate)} at ${parsed.data.slotStartTime} is waiting for doctor confirmation. Queue token ${tokenLabel(tokenNumber)} remains reserved.` } });
      const patientName = await tx.patient.findUnique({ where: { id: req.auth.userId }, select: { fullName: true, email: true } });
      const doctor = await tx.doctor.findUnique({ where: { id: appointment.doctorId }, select: { fullName: true } });
      const hospital = await tx.hospital.findUnique({ where: { id: parsed.data.hospitalId }, select: { name: true } });
      const doctorNotification = await tx.notification.create({ data: { userId: appointment.doctorId, role: 'DOCTOR', title: 'Appointment reschedule request', message: `${patientName.fullName} requested a new time on ${dateKey(targetDate)} at ${parsed.data.slotStartTime}.` } });
      return { updated, oldDate: appointment.appointmentDate, oldQueue, newQueue, patient: patientName, doctor, hospital, patientNotification, doctorNotification, tokenNumber };
    }, { isolationLevel: 'Serializable' });
    if (result.error === 'NOT_FOUND') return res.status(404).json({ error: 'Appointment not found' });
    if (result.error) return conflict(res, result.error);
    try { if (result.patient.email) await sendAppointmentStatusEmail({ kind: 'rescheduled', to: result.patient.email, fullName: result.patient.fullName, appointment: result.updated, token: tokenLabel(result.tokenNumber) }); }
    catch (mailError) { console.error('Appointment reschedule email failed:', mailError.message); }
    publishNotification(req.auth.userId, 'PATIENT', result.patientNotification);
    publishNotification(result.updated.doctorId, 'DOCTOR', result.doctorNotification);
    publishBookingCreated({ doctorId: result.updated.doctorId, date: dateKey(targetDate), appointmentId: result.updated.id, status: 'PENDING', tokenNumber: result.tokenNumber, patientName: result.patient.fullName, concernText: result.updated.concernText, bookingType: result.updated.bookingType, slotStartTime: result.updated.slotStartTime, hospitalName: result.hospital.name });
    if (dateKey(result.oldDate) !== dateKey(targetDate)) publishQueue(result.updated.doctorId, result.oldDate, result.oldQueue, 'rescheduled');
    publishQueue(result.updated.doctorId, targetDate, result.newQueue, 'rescheduled', result.updated.id, result.updated.status);
    const appointment = await prisma.appointment.findUnique({ where: { id: result.updated.id }, include: { queue: true } });
    return res.json({ appointment: { ...appointment, queue: appointment.queue ? { ...appointment.queue, tokenLabel: tokenLabel(appointment.queue.tokenNumber) } : null } });
  } catch (error) { return next(error); }
}
module.exports = { createAppointment, listMyAppointments, getAppointment, cancelAppointment, rescheduleAppointment };
