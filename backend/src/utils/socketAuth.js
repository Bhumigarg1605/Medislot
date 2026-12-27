'use strict';
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('./prisma');
const { queueRoom, appointmentRoom, userRoom } = require('./queueEvents');

const tokenSchema = z.object({ sub: z.string().min(1), role: z.enum(['ADMIN', 'DOCTOR', 'PATIENT']) });
function installSocketAuth(io) {
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string') return next(new Error('Authentication required'));
      const claims = tokenSchema.parse(jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'medislot-api', audience: 'medislot-client' }));
      if (claims.role === 'DOCTOR') {
        const doctor = await prisma.doctor.findUnique({ where: { id: claims.sub }, select: { isActive: true } });
        if (!doctor?.isActive) return next(new Error('Account unavailable'));
      }
      socket.data.auth = { userId: claims.sub, role: claims.role };
      return next();
    } catch { return next(new Error('Invalid or expired token')); }
  });
  io.on('connection', (socket) => {
    const { userId, role } = socket.data.auth;
    socket.join(userRoom(role, userId));
    socket.on('subscribe:appointment', async (appointmentId, ack = () => {}) => {
      if (typeof appointmentId !== 'string') return ack({ ok: false });
      try {
        const { userId, role } = socket.data.auth;
        const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { id: true, patientId: true, doctorId: true } });
        const allowed = appointment && (role === 'ADMIN' || (role === 'PATIENT' && appointment.patientId === userId) || (role === 'DOCTOR' && appointment.doctorId === userId));
        if (!allowed) return ack({ ok: false });
        await socket.join(appointmentRoom(appointmentId));
        return ack({ ok: true });
      } catch { return ack({ ok: false }); }
    });
    socket.on('subscribe:queue', async ({ doctorId, date } = {}, ack = () => {}) => {
      if (typeof doctorId !== 'string' || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return ack({ ok: false });
      try {
        const { userId, role } = socket.data.auth;
        let allowed = role === 'ADMIN' || (role === 'DOCTOR' && userId === doctorId);
        if (!allowed && role === 'PATIENT') {
          allowed = Boolean(await prisma.appointment.findFirst({ where: { patientId: userId, doctorId, appointmentDate: new Date(`${date}T00:00:00.000Z`) }, select: { id: true } }));
        }
        if (!allowed) return ack({ ok: false });
        await socket.join(queueRoom(doctorId, date));
        return ack({ ok: true });
      } catch { return ack({ ok: false }); }
    });
  });
}
module.exports = { installSocketAuth };
