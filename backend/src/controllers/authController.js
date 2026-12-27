'use strict';
const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('../utils/prisma');
const { sendPasswordResetEmail } = require('../utils/mailer');

const PASSWORD_ROUNDS = 12;
const passwordSchema = z.string().min(12).max(128);
const emailSchema = z.string().trim().email().max(254).transform((value) => value.toLowerCase());
const patientRegisterSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: emailSchema,
  phone: z.string().trim().min(5).max(30).optional().nullable(),
  password: passwordSchema,
  dob: z.coerce.date().optional().nullable(),
  gender: z.enum(['FEMALE', 'MALE', 'NON_BINARY', 'OTHER', 'PREFER_NOT_TO_SAY']).optional().nullable(),
  address: z.string().trim().max(500).optional().nullable(),
}).strict();
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict();
const doctorLoginSchema = z.object({
  email: emailSchema.optional(),
  doctorCode: z.string().trim().min(1).max(80).optional(),
  identifier: z.string().trim().min(1).max(254).optional(),
  password: z.string().min(1).max(128),
}).strict().refine((value) => Boolean(value.email || value.doctorCode || value.identifier), { message: 'Provide email, doctorCode, or identifier' });
const forgotSchema = z.object({ email: emailSchema, role: z.enum(['PATIENT', 'DOCTOR']) }).strict();
const resetSchema = z.object({ token: z.string().min(40).max(200), role: z.enum(['PATIENT', 'DOCTOR']), newPassword: passwordSchema }).strict();

function failValidation(result, res) {
  if (result.success) return false;
  res.status(400).json({ error: 'Invalid request', details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) });
  return true;
}
function issueToken(userId, role) {
  return jwt.sign({ role }, process.env.JWT_SECRET, { algorithm: 'HS256', subject: userId, expiresIn: process.env.JWT_EXPIRES_IN || '7d', issuer: 'medislot-api', audience: 'medislot-client' });
}
function safePatient(patient) {
  const { passwordHash, ...safe } = patient;
  return { ...safe, role: 'PATIENT' };
}
function authResponse(res, user, role, status = 200) {
  return res.status(status).json({ token: issueToken(user.id, role), user: { ...user, role } });
}

async function registerPatient(req, res, next) {
  try {
    const parsed = patientRegisterSchema.safeParse(req.body);
    if (failValidation(parsed, res)) return;
    const data = parsed.data;
    const existing = await prisma.patient.findUnique({ where: { email: data.email }, select: { id: true } });
    if (existing) return res.status(409).json({ error: 'An account with this email already exists' });
    const passwordHash = await bcrypt.hash(data.password, PASSWORD_ROUNDS);
    const user = await prisma.patient.create({ data: { fullName: data.fullName, email: data.email, phone: data.phone ?? null, passwordHash, dob: data.dob ?? null, gender: data.gender ?? null, address: data.address ?? null }, select: { id: true, fullName: true, email: true, phone: true, dob: true, gender: true, address: true, createdAt: true } });
    return authResponse(res, user, 'PATIENT', 201);
  } catch (error) {
    if (error.code === 'P2002') return res.status(409).json({ error: 'An account with this email already exists' });
    return next(error);
  }
}

async function loginPatient(req, res, next) {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (failValidation(parsed, res)) return;
    const user = await prisma.patient.findUnique({ where: { email: parsed.data.email } });
    if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return res.status(401).json({ error: 'Invalid email or password' });
    return authResponse(res, safePatient(user), 'PATIENT');
  } catch (error) { return next(error); }
}

async function loginDoctor(req, res, next) {
  try {
    const parsed = doctorLoginSchema.safeParse(req.body);
    if (failValidation(parsed, res)) return;
    const { email, doctorCode, identifier, password } = parsed.data;
    const loginId = String(identifier || email || doctorCode).trim();
    const isEmail = loginId.includes('@');
    const user = isEmail
      ? await prisma.doctor.findUnique({ where: { email: loginId.toLowerCase() } })
      : await prisma.doctor.findFirst({ where: { OR: [{ doctorLoginId: loginId.toLowerCase() }, { doctorCode: loginId.toUpperCase() }] } });
    if (!user || !user.isActive || !(await bcrypt.compare(password, user.passwordHash))) return res.status(401).json({ error: 'Invalid credentials or unavailable account' });
    const { passwordHash, ...safe } = user;
    return authResponse(res, safe, 'DOCTOR');
  } catch (error) { return next(error); }
}

async function loginAdmin(req, res, next) {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (failValidation(parsed, res)) return;
    const user = await prisma.admin.findUnique({ where: { email: parsed.data.email } });
    if (!user || !(await bcrypt.compare(parsed.data.password, user.passwordHash))) return res.status(401).json({ error: 'Invalid email or password' });
    const { passwordHash, ...safe } = user;
    return authResponse(res, safe, 'ADMIN');
  } catch (error) { return next(error); }
}

async function forgotPassword(req, res, next) {
  const generic = { message: 'If an account exists, a reset link has been sent' };
  try {
    const parsed = forgotSchema.safeParse(req.body);
    if (failValidation(parsed, res)) return;
    const { email, role } = parsed.data;
    const user = role === 'PATIENT'
      ? await prisma.patient.findUnique({ where: { email }, select: { id: true, fullName: true, email: true } })
      : await prisma.doctor.findUnique({ where: { email }, select: { id: true, fullName: true, email: true, isActive: true } });
    if (!user || (role === 'DOCTOR' && !user.isActive)) return res.status(200).json(generic);

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);
    await prisma.$transaction([
      prisma.passwordResetToken.updateMany({ where: { userId: user.id, role, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } }),
      prisma.passwordResetToken.create({ data: { userId: user.id, role, tokenHash, expiresAt } }),
    ]);
    const frontendUrl = process.env.FRONTEND_URL;
    const resetUrl = new URL('/reset-password', frontendUrl);
    resetUrl.searchParams.set('token', rawToken);
    resetUrl.searchParams.set('role', role);
    try {
      await sendPasswordResetEmail({ to: user.email, fullName: user.fullName, resetUrl: resetUrl.toString() });
    } catch (mailError) {
      await prisma.passwordResetToken.updateMany({ where: { tokenHash, usedAt: null }, data: { usedAt: new Date() } });
      console.error('Password reset email delivery failed:', mailError.message);
    }
    return res.status(200).json(generic);
  } catch (error) { return next(error); }
}

async function resetPassword(req, res, next) {
  try {
    const parsed = resetSchema.safeParse(req.body);
    if (failValidation(parsed, res)) return;
    const { token, role, newPassword } = parsed.data;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const now = new Date();
    const reset = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!reset || reset.role !== role || reset.usedAt || reset.expiresAt <= now) return res.status(400).json({ error: 'Reset link is invalid or expired' });
    const passwordHash = await bcrypt.hash(newPassword, PASSWORD_ROUNDS);
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.passwordResetToken.updateMany({ where: { id: reset.id, role, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (claimed.count !== 1) return false;
      if (role === 'PATIENT') await tx.patient.update({ where: { id: reset.userId }, data: { passwordHash } });
      else await tx.doctor.update({ where: { id: reset.userId }, data: { passwordHash } });
      await tx.passwordResetToken.updateMany({ where: { userId: reset.userId, role, id: { not: reset.id }, usedAt: null }, data: { usedAt: now } });
      return true;
    });
    if (!result) return res.status(400).json({ error: 'Reset link is invalid or expired' });
    return res.json({ message: 'Password reset successful. You can now sign in with your new password.' });
  } catch (error) { return next(error); }
}

module.exports = { registerPatient, loginPatient, loginDoctor, loginAdmin, forgotPassword, resetPassword };
