'use strict';
const { Prisma } = require('@prisma/client');
const { z } = require('zod');
const prisma = require('../utils/prisma');

const nearbySchema = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  radiusKm: z.coerce.number().positive().max(500).default(25),
  search: z.string().trim().max(160).optional(),
}).strict().refine((data) => (data.lat === undefined) === (data.lng === undefined), { message: 'Provide both lat and lng, or neither' }).refine((data) => data.lat !== undefined || Boolean(data.search), { message: 'Location or search is required' });
const citySchema = z.object({ city: z.string().trim().min(2).max(120) }).strict();

function validationError(result, res) {
  if (result.success) return false;
  res.status(400).json({ error: 'Invalid query', details: result.error.issues.map(({ path, message }) => ({ field: path.join('.'), message })) });
  return true;
}

async function nearby(req, res, next) {
  const parsed = nearbySchema.safeParse(req.query);
  if (validationError(parsed, res)) return;
  try {
    const { lat, lng, radiusKm, search } = parsed.data;
    const hasCoordinates = lat !== undefined && lng !== undefined;
    const distance = hasCoordinates
      ? Prisma.sql`(2 * 6371 * ASIN(SQRT(LEAST(1, POWER(SIN(RADIANS(h."latitude" - ${lat}) / 2), 2) + COS(RADIANS(${lat})) * COS(RADIANS(h."latitude")) * POWER(SIN(RADIANS(h."longitude" - ${lng}) / 2), 2)))))`
      : Prisma.sql`NULL::double precision`;
    const coordinateFilter = hasCoordinates ? Prisma.sql`AND h."latitude" IS NOT NULL AND h."longitude" IS NOT NULL AND ${distance} <= ${radiusKm}` : Prisma.empty;
    const searchFilter = search ? Prisma.sql`AND (h."name" ILIKE ${`%${search}%`} OR h."city" ILIKE ${`%${search}%`} OR h."state" ILIKE ${`%${search}%`} OR h."address" ILIKE ${`%${search}%`})` : Prisma.empty;
    const order = hasCoordinates ? Prisma.sql`"distanceKm" ASC, h."name" ASC` : Prisma.sql`h."name" ASC`;
    const hospitals = await prisma.$queryRaw(Prisma.sql`SELECT h."id", h."name", h."address", h."city", h."state", h."pincode", h."phone", h."email", h."latitude", h."longitude", h."description", ${distance} AS "distanceKm" FROM "Hospital" h WHERE h."isActive" = true ${coordinateFilter} ${searchFilter} ORDER BY ${order}`);
    if (!hospitals.length) return res.json({ hospitals: [] });
    const ids = hospitals.map((hospital) => hospital.id);
    const [departments, activeDoctors] = await Promise.all([
      prisma.department.groupBy({ by: ['hospitalId'], where: { hospitalId: { in: ids } }, _count: { _all: true } }),
      prisma.doctorHospitalAffiliation.findMany({ where: { hospitalId: { in: ids }, doctor: { isActive: true } }, select: { hospitalId: true, doctorId: true } }),
    ]);
    const departmentCounts = new Map(departments.map((row) => [row.hospitalId, row._count._all]));
    const doctorsByHospital = new Map();
    for (const row of activeDoctors) {
      if (!doctorsByHospital.has(row.hospitalId)) doctorsByHospital.set(row.hospitalId, new Set());
      doctorsByHospital.get(row.hospitalId).add(row.doctorId);
    }
    return res.json({ hospitals: hospitals.map((hospital) => ({ ...hospital, distanceKm: hospital.distanceKm == null ? null : Number(hospital.distanceKm), departmentCount: departmentCounts.get(hospital.id) || 0, activeDoctorCount: doctorsByHospital.get(hospital.id)?.size || 0 })) });
  } catch (error) { return next(error); }
}

async function listByCity(req, res, next) {
  const parsed = citySchema.safeParse(req.query);
  if (validationError(parsed, res)) return;
  try {
    const rows = await prisma.hospital.findMany({
      where: { isActive: true, city: { contains: parsed.data.city, mode: 'insensitive' } },
      orderBy: [{ name: 'asc' }],
      select: {
        id: true, name: true, address: true, city: true, state: true, pincode: true,
        phone: true, email: true, latitude: true, longitude: true, description: true,
        departments: { select: { id: true } },
        affiliations: { where: { doctor: { isActive: true } }, select: { doctorId: true } },
      },
    });
    const hospitals = rows.map((hospital) => {
      const { departments, affiliations, ...safeHospital } = hospital;
      return { ...safeHospital, departmentCount: departments.length, activeDoctorCount: new Set(affiliations.map((row) => row.doctorId)).size };
    });
    return res.json({ hospitals });
  } catch (error) { return next(error); }
}

async function details(req, res, next) {
  try {
    const hospital = await prisma.hospital.findFirst({
      where: { id: req.params.id, isActive: true },
      select: {
        id: true,
        name: true,
        address: true,
        city: true,
        state: true,
        pincode: true,
        phone: true,
        email: true,
        latitude: true,
        longitude: true,
        description: true,
        departments: { orderBy: { name: 'asc' }, select: { id: true, name: true, description: true } },
        affiliations: {
          where: { doctor: { isActive: true } },
          select: {
            department: { select: { id: true, name: true } },
            doctor: {
              select: {
                id: true,
                doctorCode: true,
                fullName: true,
                qualifications: true,
                specialization: true,
                experienceYears: true,
                consultationFee: true,
                languages: true,
                bio: true,
                availabilities: {
                  where: { hospitalId: req.params.id, isBlocked: false },
                  select: { dayOfWeek: true, startTime: true, endTime: true, slotDurationMins: true, maxPatientsPerSlot: true, blockedDate: true },
                },
              },
            },
          },
        },
      },
    });
    if (!hospital) return res.status(404).json({ error: 'Hospital not found' });
    const doctorMap = new Map();
    for (const affiliation of hospital.affiliations) {
      const row = affiliation.doctor;
      let doctor = doctorMap.get(row.id);
      if (!doctor) {
        doctor = { id: row.id, doctorCode: row.doctorCode, fullName: row.fullName, qualifications: row.qualifications, specialization: row.specialization, experienceYears: row.experienceYears, consultationFee: row.consultationFee, languages: row.languages, bio: row.bio, departments: [], availabilitySummary: row.availabilities };
        doctorMap.set(row.id, doctor);
      }
      if (!doctor.departments.some((department) => department.id === affiliation.department.id)) doctor.departments.push(affiliation.department);
    }
    const { affiliations, ...safeHospital } = hospital;
    return res.json({ hospital: { ...safeHospital, doctors: [...doctorMap.values()] } });
  } catch (error) { return next(error); }
}

module.exports = { listByCity, nearby, details };
