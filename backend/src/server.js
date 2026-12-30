'use strict';
require('dotenv').config();
const http = require('node:http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');
const { z } = require('zod');
const prisma = require('./utils/prisma');
const { installSocketAuth } = require('./utils/socketAuth');
const { setSocketServer } = require('./utils/queueEvents');
const { startAppointmentReminders, stopAppointmentReminders } = require('./utils/appointmentReminders');
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const hospitalRoutes = require('./routes/hospitalRoutes');
const doctorRoutes = require('./routes/doctorRoutes');
const appointmentRoutes = require('./routes/appointmentRoutes');
const aiRoutes = require('./routes/aiRoutes');
const notificationRoutes = require('./routes/notificationRoutes');

const env = z.object({
  DATABASE_URL: z.string().min(1), JWT_SECRET: z.string().min(32), FRONTEND_URL: z.string().url(),
  AI_SERVICE_URL: z.string().url(), PORT: z.coerce.number().int().positive().default(4000),
}).parse(process.env);

function normalizeOrigin(value) {
  try { return new URL(value).origin; }
  catch { return null; }
}

const allowedWebOrigins = new Set([
  normalizeOrigin(env.FRONTEND_URL),
  'https://medislot-nes7.vercel.app',
].filter(Boolean));
const isAllowedWebOrigin = (origin, callback) => {
  if (!origin || allowedWebOrigins.has(normalizeOrigin(origin)) || /^https:\/\/medislot-nes7(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) {
    return callback(null, true);
  }
  return callback(null, false);
};
const corsOptions = {
  origin: isAllowedWebOrigin,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  optionsSuccessStatus: 204,
};
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet());
app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.use(express.json({ limit: '32kb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.get('/api/health', async (_req, res, next) => {
  try { await prisma.$queryRaw`SELECT 1`; res.json({ status: 'ok' }); }
  catch (error) { return next(error); }
});
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/hospitals', hospitalRoutes);
app.use('/api/doctor', doctorRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/notifications', notificationRoutes);
app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));
app.use((error, _req, res, _next) => {
  if (error.code === 'P2034') return res.status(409).json({ error: 'Concurrent update detected; please retry' });
  if (error.code === 'P2002') return res.status(409).json({ error: 'A conflicting record already exists' });
  console.error(error);
  return res.status(500).json({ error: 'Internal server error' });
});

const server = http.createServer(app);
const io = new Server(server, { cors: { ...corsOptions, methods: ['GET', 'POST'] } });
installSocketAuth(io);
setSocketServer(io);
server.listen(env.PORT, () => { console.log(`MediSlot API listening on port ${env.PORT}`); startAppointmentReminders(); });
async function shutdown() { stopAppointmentReminders(); server.close(async () => { io.close(); await prisma.$disconnect(); process.exit(0); }); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
