'use strict';
const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { z } = require('zod');
const prisma = require('../utils/prisma');
const { sendDoctorWelcomeEmail } = require('../utils/mailer');
const { parseDate, utcToday } = require('../utils/date');
const { standardDepartments, standardDepartmentGroups, standardDepartmentNames } = require('../data/standardDepartments');
const { getDefaultDoctorPassword } = require('../utils/doctorPassword');
const { generateDoctorLoginId } = require('../utils/doctorLoginId');
const { ensureDefaultAvailability } = require('../utils/defaultAvailability');

const optionalText = (max) => z.string().trim().max(max).optional().nullable();
const hospitalFields = {
  name: z.string().trim().min(2).max(180), address: z.string().trim().min(3).max(500), city: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(120), pincode: z.string().trim().min(3).max(20), phone: optionalText(30), email: z.string().trim().email().max(254).optional().nullable(),
  latitude: z.number().min(-90).max(90).optional().nullable(), longitude: z.number().min(-180).max(180).optional().nullable(), description: optionalText(5000), isActive: z.boolean().optional(),
};
const hospitalCreateSchema = z.object(hospitalFields).strict();
const hospitalUpdateSchema = z.object(Object.fromEntries(Object.entries(hospitalFields).map(([key, schema]) => [key, schema.optional()]))).strict().refine((data) => Object.keys(data).length > 0, 'At least one field is required');
const departmentSchema = z.object({ name: z.string().trim().min(2).max(150), description: optionalText(2000) }).strict();
const doctorCreateSchema = z.object({
  fullName: z.string().trim().min(2).max(120), email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()).optional().nullable(), phone: optionalText(30),
  qualifications: z.string().trim().min(2).max(500), specialization: z.string().trim().min(2).max(150).optional(), experienceYears: z.number().int().min(0).max(80).optional(),
  consultationFee: z.number().min(0).max(10000000).optional(), languages: z.array(z.string().trim().min(2).max(80)).max(30).optional(), bio: optionalText(5000),
  hospitalId: z.string().min(1), departmentId: z.string().min(1), isPrimary: z.boolean().default(true),
}).strict();
const doctorUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(), email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()).optional().nullable(),
  phone: optionalText(30), qualifications: z.string().trim().min(2).max(500).optional(), specialization: z.string().trim().min(2).max(150).optional(),
  experienceYears: z.number().int().min(0).max(80).optional(), consultationFee: z.number().min(0).max(10000000).optional(), languages: z.array(z.string().trim().min(2).max(80)).max(30).optional(), bio: optionalText(5000),
}).strict().refine((data) => Object.keys(data).length > 0, 'At least one field is required');
const paginationSchema = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) });
function validationError(result, res) {
  if (result.success) return false;
  res.status(400).json({ error: 'Invalid request', details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) });
  return true;
}
function notFound(res, resource) { return res.status(404).json({ error: `${resource} not found` }); }
function conflict(res, message) { return res.status(409).json({ error: message }); }
function mapDbError(error, res) {
  if (error.code === 'P2002') return conflict(res, 'A record with a unique value already exists');
  if (['P2003', 'P2014'].includes(error.code)) return conflict(res, 'This record is referenced by existing data and cannot be removed');
  return false;
}

async function createHospital(req, res, next) {
  const parsed = hospitalCreateSchema.safeParse(req.body); if (validationError(parsed, res)) return;
  try {
    const hospital = await prisma.hospital.create({
      data: { ...parsed.data, departments: { create: standardDepartments } },
      include: { _count: { select: { departments: true } } },
    });
    return res.status(201).json({ hospital });
  }
  catch (error) { if (!mapDbError(error, res)) return next(error); }
}
async function listHospitals(req, res, next) {
  const parsed = paginationSchema.safeParse(req.query); if (validationError(parsed, res)) return;
  try {
    const where = {};
    if (req.query.isActive === 'true') where.isActive = true;
    if (req.query.isActive === 'false') where.isActive = false;
    const [total, hospitals] = await Promise.all([prisma.hospital.count({ where }), prisma.hospital.findMany({ where, orderBy: [{ name: 'asc' }], skip: (parsed.data.page - 1) * parsed.data.limit, take: parsed.data.limit, include: { _count: { select: { departments: true, affiliations: true } } } })]);
    return res.json({ hospitals, pagination: { page: parsed.data.page, limit: parsed.data.limit, total } });
  } catch (error) { return next(error); }
}
async function updateHospital(req, res, next) {
  const parsed = hospitalUpdateSchema.safeParse(req.body); if (validationError(parsed, res)) return;
  try {
    const updated = await prisma.hospital.updateMany({ where: { id: req.params.id }, data: parsed.data });
    if (!updated.count) return notFound(res, 'Hospital');
    return res.json({ hospital: await prisma.hospital.findUnique({ where: { id: req.params.id } }) });
  } catch (error) { if (!mapDbError(error, res)) return next(error); }
}
async function deleteHospital(req, res, next) {
  try { await prisma.hospital.delete({ where: { id: req.params.id } }); return res.status(204).end(); }
  catch (error) { if (error.code === 'P2025') return notFound(res, 'Hospital'); if (!mapDbError(error, res)) return next(error); }
}
async function createDepartment(req, res, next) {
  const parsed = departmentSchema.safeParse(req.body); if (validationError(parsed, res)) return;
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.hospitalId }, select: { id: true } });
    if (!hospital) return notFound(res, 'Hospital');
    return res.status(201).json({ department: await prisma.department.create({ data: { ...parsed.data, hospitalId: hospital.id } }) });
  } catch (error) { if (!mapDbError(error, res)) return next(error); }
}
async function listDepartments(req, res, next) {
  try {
    const hospital = await prisma.hospital.findUnique({ where: { id: req.params.hospitalId }, select: { id: true } });
    if (!hospital) return notFound(res, 'Hospital');
    const departments = await prisma.department.findMany({ where: { hospitalId: hospital.id }, orderBy: { name: 'asc' }, include: { _count: { select: { affiliations: true } } } });
    const departmentsByName = new Map(departments.map((department) => [department.name, department]));
    const groups = standardDepartmentGroups.map((group) => ({
      name: group.name,
      departments: group.departments.map(({ name }) => departmentsByName.get(name)).filter(Boolean),
    }));
    const customDepartments = departments.filter((department) => !standardDepartmentNames.has(department.name));
    return res.json({ departments, groups, customDepartments });
  } catch (error) { return next(error); }
}
async function deleteDepartment(req, res, next) {
  try { await prisma.department.delete({ where: { id: req.params.id } }); return res.status(204).end(); }
  catch (error) { if (error.code === 'P2025') return notFound(res, 'Department'); if (!mapDbError(error, res)) return next(error); }
}
async function createDoctor(req, res, next) {
  const parsed = doctorCreateSchema.safeParse(req.body); if (validationError(parsed, res)) return;
  try {
    const data = parsed.data;
    const department = await prisma.department.findFirst({ where: { id: data.departmentId, hospitalId: data.hospitalId }, select: { id: true } });
    const hospital = await prisma.hospital.findUnique({ where: { id: data.hospitalId }, select: { id: true, isActive: true } });
    if (!hospital || !department) return res.status(400).json({ error: 'Hospital and department must exist and belong together' });
    if (!hospital.isActive) return res.status(400).json({ error: 'Doctor must be assigned to an active hospital' });
    const temporaryPassword = getDefaultDoctorPassword();
    const passwordHash = await bcrypt.hash(temporaryPassword, 12);
    const doctorCode = await generateDoctorCode();
    const hospitalRecord = await prisma.hospital.findUnique({ where: { id: data.hospitalId }, select: { name: true } });
    const doctorLoginId = await generateDoctorLoginId(prisma, data.fullName, hospitalRecord.name);
    const departmentRecord = await prisma.department.findUnique({ where: { id: data.departmentId }, select: { name: true } });
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const doctor = await prisma.$transaction(async (tx) => {
      const created = await tx.doctor.create({ data: {
        doctorCode, doctorLoginId, fullName: data.fullName, email: data.email || null, phone: data.phone ?? null, passwordHash,
        qualifications: data.qualifications, specialization: data.specialization || departmentRecord.name, experienceYears: data.experienceYears ?? 0,
        consultationFee: data.consultationFee ?? 0, languages: data.languages || [], bio: data.bio ?? null,
        affiliations: { create: { hospitalId: data.hospitalId, departmentId: data.departmentId, isPrimary: data.isPrimary } },
      }, select: { id: true, doctorCode: true, doctorLoginId: true, fullName: true, email: true, qualifications: true, isActive: true, createdAt: true } });
      await ensureDefaultAvailability(tx, created.id, data.hospitalId);
      if (created.email) await tx.passwordResetToken.create({ data: { userId: created.id, role: 'DOCTOR', tokenHash, expiresAt } });
      return created;
    });
    let emailSent = true;
    try {
      if (!doctor.email) throw new Error('No doctor email was provided');
      const resetUrl = new URL('/reset-password', process.env.FRONTEND_URL);
      resetUrl.searchParams.set('token', rawToken); resetUrl.searchParams.set('role', 'DOCTOR');
      const loginUrl = new URL('/login?role=doctor', process.env.FRONTEND_URL).toString();
      await sendDoctorWelcomeEmail({ to: doctor.email, fullName: doctor.fullName, doctorCode: doctor.doctorLoginId, loginUrl, resetUrl: resetUrl.toString() });
    } catch (error) {
      emailSent = false;
      await prisma.passwordResetToken.updateMany({ where: { tokenHash, usedAt: null }, data: { usedAt: new Date() } });
      console.error('Doctor welcome email delivery failed:', error.message);
    }
    return res.status(201).json({ doctor, emailSent, temporaryPassword, message: emailSent ? 'Doctor created and welcome email sent' : 'Doctor created; share the displayed login ID and temporary password securely.' });
  } catch (error) { if (!mapDbError(error, res)) return next(error); }
}
async function generateDoctorCode() {
  const year = new Date().getUTCFullYear();
  for (let i = 0; i < 12; i += 1) {
    const code = `DOC-${year}-${crypto.randomInt(0, 10000).toString().padStart(4, '0')}`;
    if (!(await prisma.doctor.findUnique({ where: { doctorCode: code }, select: { id: true } }))) return code;
  }
  throw new Error('Unable to allocate a unique doctor code; retry the request');
}
async function listDoctors(req, res, next) {
  const parsed = paginationSchema.safeParse(req.query); if (validationError(parsed, res)) return;
  try {
    const where = {};
    if (req.query.isActive === 'true') where.isActive = true;
    if (req.query.isActive === 'false') where.isActive = false;
    if (typeof req.query.search === 'string' && req.query.search.trim()) where.OR = [{ fullName: { contains: req.query.search.trim(), mode: 'insensitive' } }, { email: { contains: req.query.search.trim(), mode: 'insensitive' } }, { doctorCode: { contains: req.query.search.trim(), mode: 'insensitive' } }, { specialization: { contains: req.query.search.trim(), mode: 'insensitive' } }];
    const [total, doctors] = await Promise.all([prisma.doctor.count({ where }), prisma.doctor.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (parsed.data.page - 1) * parsed.data.limit, take: parsed.data.limit, select: { id: true, doctorCode: true, doctorLoginId: true, fullName: true, email: true, phone: true, qualifications: true, specialization: true, experienceYears: true, consultationFee: true, languages: true, bio: true, isActive: true, createdAt: true, affiliations: { select: { isPrimary: true, hospital: { select: { id: true, name: true, city: true } }, department: { select: { id: true, name: true } } } } } })]);
    return res.json({ doctors, pagination: { page: parsed.data.page, limit: parsed.data.limit, total } });
  } catch (error) { return next(error); }
}
async function updateDoctor(req, res, next) {
  const parsed = doctorUpdateSchema.safeParse(req.body); if (validationError(parsed, res)) return;
  try {
    const updated = await prisma.doctor.updateMany({ where: { id: req.params.id }, data: parsed.data });
    if (!updated.count) return notFound(res, 'Doctor');
    const doctor = await prisma.doctor.findUnique({ where: { id: req.params.id }, select: { id: true, doctorCode: true, fullName: true, email: true, phone: true, qualifications: true, specialization: true, experienceYears: true, consultationFee: true, languages: true, bio: true, isActive: true, createdAt: true } });
    return res.json({ doctor });
  } catch (error) { if (!mapDbError(error, res)) return next(error); }
}
async function updateDoctorStatus(req, res, next) {
  const parsed = z.object({ isActive: z.boolean() }).strict().safeParse(req.body); if (validationError(parsed, res)) return;
  try {
    const updated = await prisma.doctor.updateMany({ where: { id: req.params.id }, data: { isActive: parsed.data.isActive } });
    if (!updated.count) return notFound(res, 'Doctor');
    return res.json({ doctor: await prisma.doctor.findUnique({ where: { id: req.params.id }, select: { id: true, doctorCode: true, fullName: true, email: true, isActive: true } }) });
  } catch (error) { return next(error); }
}
async function overview(_req, res, next) {
  try {
    const today = utcToday();
    const [totalHospitals, activeDoctors, registeredPatients, todaysAppointments, activeQueues] = await Promise.all([
      prisma.hospital.count(), prisma.doctor.count({ where: { isActive: true } }), prisma.patient.count(),
      prisma.appointment.count({ where: { appointmentDate: today } }),
      prisma.queue.count({ where: { queueDate: today, status: { in: ['WAITING', 'IN_CONSULTATION'] } } }),
    ]);
    return res.json({ totalHospitals, activeDoctors, registeredPatients, todaysAppointments, activeQueues, asOf: new Date().toISOString() });
  } catch (error) { return next(error); }
}
async function listAppointments(req, res, next) {
  const page = paginationSchema.safeParse(req.query); if (validationError(page, res)) return;
  try {
    const where = {};
    if (req.query.status !== undefined) {
      const status = z.enum(['PENDING', 'CONFIRMED', 'IN_QUEUE', 'COMPLETED', 'CANCELLED']).safeParse(req.query.status);
      if (!status.success) return res.status(400).json({ error: 'Invalid appointment status' });
      where.status = status.data;
    }
    if (typeof req.query.hospitalId === 'string' && req.query.hospitalId) where.hospitalId = req.query.hospitalId;
    if (typeof req.query.date === 'string') {
      const date = parseDate(req.query.date); if (!date) return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
      where.appointmentDate = date;
    }
    const [total, appointments] = await Promise.all([prisma.appointment.count({ where }), prisma.appointment.findMany({ where, orderBy: [{ appointmentDate: 'desc' }, { slotStartTime: 'asc' }], skip: (page.data.page - 1) * page.data.limit, take: page.data.limit, include: { patient: { select: { id: true, fullName: true, email: true, phone: true } }, doctor: { select: { id: true, doctorCode: true, fullName: true, specialization: true } }, hospital: { select: { id: true, name: true } }, department: { select: { id: true, name: true } }, queue: true } })]);
    return res.json({ appointments, pagination: { page: page.data.page, limit: page.data.limit, total } });
  } catch (error) { return next(error); }
}
module.exports = { createHospital, listHospitals, updateHospital, deleteHospital, createDepartment, listDepartments, deleteDepartment, createDoctor, listDoctors, updateDoctor, updateDoctorStatus, overview, listAppointments };
