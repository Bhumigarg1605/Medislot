'use strict';

let io;
function setSocketServer(server) { io = server; }
function queueRoom(doctorId, date) { return `queue:${doctorId}:${date}`; }
function appointmentRoom(appointmentId) { return `appointment:${appointmentId}`; }
function userRoom(role, userId) { return `user:${role}:${userId}`; }
function tokenLabel(tokenNumber) { return `A-${String(tokenNumber).padStart(3, '0')}`; }
function publishQueueUpdate({ doctorId, date, entries, reason = 'updated', appointmentUpdate }) {
  if (!io) return;
  const payload = { doctorId, date, reason, entries: entries.map((entry) => ({ appointmentId: entry.appointmentId, tokenNumber: entry.tokenNumber, tokenLabel: tokenLabel(entry.tokenNumber), position: entry.position, status: entry.status, estimatedWaitMins: entry.estimatedWaitMins })) };
  io.to(queueRoom(doctorId, date)).emit('queue:update', payload);
  for (const entry of entries) io.to(appointmentRoom(entry.appointmentId)).emit('appointment:update', { appointmentId: entry.appointmentId, status: entry.appointmentStatus || entry.appointment?.status, queueStatus: entry.status, position: entry.position, estimatedWaitMins: entry.estimatedWaitMins });
  if (appointmentUpdate) io.to(appointmentRoom(appointmentUpdate.appointmentId)).emit('appointment:update', appointmentUpdate);
}
function publishBookingCreated({ doctorId, date, appointmentId, status, tokenNumber, patientName, patientAge, urgencyLevel, priorityScore, slotConflictCount, concernText, bookingType, slotStartTime, hospitalName }) {
  if (!io) return;
  const payload = { appointmentId, doctorId, date, status, tokenNumber, tokenLabel: tokenLabel(tokenNumber), patientName, patientAge, urgencyLevel, priorityScore, slotConflictCount, concernText, bookingType, slotStartTime, hospitalName };
  io.to(queueRoom(doctorId, date)).emit('booking:created', payload);
  io.to(userRoom('DOCTOR', doctorId)).emit('appointment:request', payload);
  io.to(appointmentRoom(appointmentId)).emit('appointment:update', { appointmentId, status });
}
function publishNotification(userId, role, notification) {
  if (!io) return;
  io.to(userRoom(role, userId)).emit('notification:new', notification);
}
module.exports = { setSocketServer, queueRoom, appointmentRoom, userRoom, publishQueueUpdate, publishBookingCreated, publishNotification };
