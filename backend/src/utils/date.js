'use strict';
const { z } = require('zod');
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
function parseDate(value) {
  if (!dateSchema.safeParse(value).success) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value ? null : date;
}
function dateKey(value) { return new Date(value).toISOString().slice(0, 10); }
function istParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map(({ type, value }) => [type, value]));
}
function istDateKey(now = new Date()) { const parts = istParts(now); return `${parts.year}-${parts.month}-${parts.day}`; }
function istMinutes(now = new Date()) { const parts = istParts(now); return Number(parts.hour) * 60 + Number(parts.minute); }
function isPastIstSlot(date, time, now = new Date()) {
  const today = istDateKey(now);
  return date < today || (date === today && Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) <= istMinutes(now));
}
function utcToday() { return parseDate(istDateKey()); }
module.exports = { parseDate, dateKey, utcToday, istDateKey, istMinutes, isPastIstSlot };
