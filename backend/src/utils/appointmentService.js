'use strict';
const { dateKey, isPastIstSlot, istDateKey } = require('./date');

const DAY_NAMES = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
function timeMinutes(value) { const [hours, minutes] = value.split(':').map(Number); return hours * 60 + minutes; }
function formatTime(minutes) { return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`; }
function weekday(date) { return DAY_NAMES[date.getUTCDay()]; }
function calculatePatientAge(dob, asOf = new Date()) {
  if (!dob) return null;
  const birth = dateKey(dob).split('-').map(Number);
  const today = istDateKey(asOf).split('-').map(Number);
  let age = today[0] - birth[0];
  if (today[1] < birth[1] || (today[1] === birth[1] && today[2] < birth[2])) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}
function calculatePriorityScore(urgencyLevel, patientAge) {
  const severity = { LOW: 0, MODERATE: 25, HIGH: 50 }[urgencyLevel] ?? 0;
  const ageBoost = patientAge !== null && patientAge !== undefined && (patientAge < 10 || patientAge >= 60) ? 20 : 0;
  return severity + ageBoost;
}
function queueLockKey(doctorId, date) { return `queue:${doctorId}:${dateKey(date)}`; }
async function lockKeys(tx, keys) {
  for (const key of [...new Set(keys)].sort()) {
    // PostgreSQL's advisory lock returns `void`, which Prisma cannot decode as a row.
    // Materialize the lock call but return a supported scalar to the client.
    await tx.$queryRaw`WITH acquired AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) SELECT 1::int AS locked FROM acquired`;
  }
}

async function verifySlot(tx, { doctorId, hospitalId, departmentId, date, slotStartTime, excludeAppointmentId, allowPendingConflicts = false }) {
  if (isPastIstSlot(dateKey(date), slotStartTime)) return { error: 'PAST' };
  const [hospital, doctor, affiliation] = await Promise.all([
    tx.hospital.findUnique({ where: { id: hospitalId }, select: { id: true, isActive: true } }),
    tx.doctor.findUnique({ where: { id: doctorId }, select: { id: true, isActive: true } }),
    tx.doctorHospitalAffiliation.findFirst({ where: { doctorId, hospitalId, departmentId }, select: { id: true } }),
  ]);
  if (!hospital?.isActive || !doctor?.isActive || !affiliation) return { error: 'NOT_FOUND' };
  const schedules = await tx.doctorAvailability.findMany({ where: { doctorId, hospitalId, dayOfWeek: weekday(date), isBlocked: false, blockedDate: null } });
  const chosen = schedules.find((row) => {
    const start = timeMinutes(row.startTime);
    return slotStartTime >= row.startTime && slotStartTime < row.endTime
      && start + row.slotDurationMins <= timeMinutes(row.endTime)
      && (timeMinutes(slotStartTime) - start) % row.slotDurationMins === 0;
  });
  if (!chosen) return { error: 'UNAVAILABLE' };
  const slotEndTime = formatTime(timeMinutes(slotStartTime) + chosen.slotDurationMins);
  const blocked = await tx.doctorAvailability.findFirst({
    where: { doctorId, hospitalId, isBlocked: true, blockedDate: date, startTime: { lt: slotEndTime }, endTime: { gt: slotStartTime } },
    select: { id: true },
  });
  if (blocked) return { error: 'BLOCKED' };
  const occupied = await tx.appointment.findMany({ where: {
    doctorId, appointmentDate: date, slotStartTime, status: { not: 'CANCELLED' },
    ...(excludeAppointmentId ? { id: { not: excludeAppointmentId } } : {}),
  }, select: { status: true } });
  if (occupied.length >= chosen.maxPatientsPerSlot
      && !(allowPendingConflicts && occupied.every((appointment) => appointment.status === 'PENDING'))) return { error: 'FULL' };
  return { slotEndTime, slotDurationMins: chosen.slotDurationMins };
}

async function averageConsultationMins(tx, doctorId, fallback = 15) {
  const result = await tx.consultationHistory.aggregate({ where: { doctorId }, _avg: { actualDurationMins: true } });
  return Math.max(1, Math.round(result._avg.actualDurationMins || fallback));
}

async function nextDailyToken(tx, doctorId, date) {
  const last = await tx.queue.findFirst({ where: { doctorId, queueDate: date }, orderBy: { tokenNumber: 'desc' }, select: { tokenNumber: true } });
  return (last?.tokenNumber || 0) + 1;
}
function tokenLabel(tokenNumber) { return `A-${String(tokenNumber).padStart(3, '0')}`; }

async function normalizeQueue(tx, doctorId, date) {
  const entries = await tx.queue.findMany({
    where: { doctorId, queueDate: date, status: { in: ['WAITING', 'IN_CONSULTATION'] } },
    orderBy: [{ tokenNumber: 'asc' }, { hospitalId: 'asc' }, { id: 'asc' }],
    include: { appointment: { select: { slotStartTime: true, slotEndTime: true, status: true } } },
  });
  for (let index = 0; index < entries.length; index += 1) {
    await tx.queue.update({ where: { id: entries[index].id }, data: { position: 2000000000 + index } });
  }
  const durations = entries.map((entry) => Math.max(1, timeMinutes(entry.appointment.slotEndTime) - timeMinutes(entry.appointment.slotStartTime)));
  const fallback = durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : 15;
  const average = entries.length ? await averageConsultationMins(tx, doctorId, fallback) : fallback;
  const normalized = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = await tx.queue.update({ where: { id: entries[index].id }, data: { position: index + 1, estimatedWaitMins: index * average } });
    normalized.push({ ...entry, appointmentStatus: entries[index].appointment.status });
  }
  return normalized;
}

module.exports = { timeMinutes, formatTime, weekday, calculatePatientAge, calculatePriorityScore, queueLockKey, lockKeys, verifySlot, averageConsultationMins, nextDailyToken, tokenLabel, normalizeQueue };
