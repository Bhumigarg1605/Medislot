'use strict';
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('../utils/prisma');

const roles = ['ADMIN', 'DOCTOR', 'PATIENT'];
async function verifyToken(req, res, next) {
  const header = req.get('authorization');
  const bearer = header && /^Bearer\s+(.+)$/i.exec(header);
  const token = bearer?.[1];
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'], issuer: 'medislot-api', audience: 'medislot-client' });
    const parsed = z.object({ sub: z.string().min(1), role: z.enum(roles) }).safeParse(claims);
    if (!parsed.success) return res.status(401).json({ error: 'Invalid or expired token' });
    if (parsed.data.role === 'DOCTOR') {
      const doctor = await prisma.doctor.findUnique({ where: { id: parsed.data.sub }, select: { isActive: true } });
      if (!doctor?.isActive) return res.status(401).json({ error: 'Account unavailable' });
    }
    req.user = { id: parsed.data.sub, userId: parsed.data.sub, role: parsed.data.role };
    req.auth = req.user;
    return next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError' || error.name === 'NotBeforeError') return res.status(401).json({ error: 'Invalid or expired token' });
    return next(error);
  }
}

function requireRole(allowedRoles) {
  const allowed = z.array(z.enum(roles)).min(1).parse(allowedRoles);
  return (req, res, next) => {
    if (!req.auth) return res.status(401).json({ error: 'Authentication required' });
    if (!allowed.includes(req.auth.role)) return res.status(403).json({ error: 'Insufficient permissions' });
    return next();
  };
}

async function currentUser(req, res, next) {
  try {
    const { userId, role } = req.auth;
    const select = { id: true, fullName: true, email: true, createdAt: true };
    let user;
    if (role === 'PATIENT') {
      user = await prisma.patient.findUnique({ where: { id: userId }, select: { ...select, phone: true, dob: true, gender: true, address: true } });
    } else if (role === 'DOCTOR') {
      user = await prisma.doctor.findUnique({ where: { id: userId }, select: { ...select, doctorCode: true, doctorLoginId: true, qualifications: true, specialization: true, experienceYears: true, consultationFee: true, languages: true, bio: true, isActive: true } });
    } else {
      user = await prisma.admin.findUnique({ where: { id: userId }, select });
    }
    if (!user || (role === 'DOCTOR' && !user.isActive)) return res.status(401).json({ error: 'Account unavailable' });
    return res.json({ user: { ...user, role } });
  } catch (error) {
    return next(error);
  }
}

module.exports = { verifyToken, requireRole, currentUser };
