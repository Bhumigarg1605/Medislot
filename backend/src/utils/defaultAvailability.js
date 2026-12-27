'use strict';

const DAYS_OF_WEEK = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
const DEFAULT_WINDOWS = [['09:00', '13:00'], ['16:00', '19:00']];

async function ensureDefaultAvailability(client, doctorId, hospitalId) {
  const existing = await client.doctorAvailability.findMany({
    where: { doctorId, hospitalId, dayOfWeek: { not: null }, blockedDate: null, isBlocked: false },
    select: { dayOfWeek: true, startTime: true, endTime: true },
  });
  const existingKeys = new Set(existing.map((row) => `${row.dayOfWeek}|${row.startTime}|${row.endTime}`));
  const rows = [];
  for (const dayOfWeek of DAYS_OF_WEEK) {
    for (const [startTime, endTime] of DEFAULT_WINDOWS) {
      const key = `${dayOfWeek}|${startTime}|${endTime}`;
      const overlapsExisting = existing.some((row) => row.dayOfWeek === dayOfWeek && row.startTime < endTime && row.endTime > startTime);
      if (existingKeys.has(key) || overlapsExisting) continue;
      rows.push({ doctorId, hospitalId, dayOfWeek, startTime, endTime, slotDurationMins: 20, maxPatientsPerSlot: 1, isBlocked: false });
    }
  }
  if (rows.length) await client.doctorAvailability.createMany({ data: rows });
  return rows.length;
}

module.exports = { ensureDefaultAvailability, DAYS_OF_WEEK, DEFAULT_WINDOWS };
