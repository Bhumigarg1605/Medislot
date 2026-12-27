'use strict';

require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env') });
const bcrypt = require('bcrypt');
const { PrismaClient } = require('@prisma/client');
const { getDefaultDoctorPassword } = require('../src/utils/doctorPassword');
const { generateDoctorLoginId } = require('../src/utils/doctorLoginId');

async function main() {
  const prisma = new PrismaClient();
  try {
    const passwordHash = await bcrypt.hash(getDefaultDoctorPassword(), 12);
    const result = await prisma.doctor.updateMany({ where: { passwordHash: '' }, data: { passwordHash } });
    const doctors = await prisma.doctor.findMany({ where: { doctorLoginId: null }, select: { id: true, fullName: true, affiliations: { orderBy: { isPrimary: 'desc' }, take: 1, select: { hospital: { select: { name: true } } } } } });
    let idsUpdated = 0;
    for (const doctor of doctors) {
      const hospitalName = doctor.affiliations[0]?.hospital.name || 'Hospital';
      const doctorLoginId = await generateDoctorLoginId(prisma, doctor.fullName, hospitalName, doctor.id);
      const updated = await prisma.doctor.updateMany({ where: { id: doctor.id, doctorLoginId: null }, data: { doctorLoginId } });
      idsUpdated += updated.count;
    }
    const confirmed = await prisma.$executeRaw`UPDATE "Appointment" SET "confirmedAt" = (("appointmentDate"::text || ' ' || "slotStartTime" || ':00+05:30')::timestamptz) WHERE "status" = 'CONFIRMED' AND "confirmedAt" IS NULL`;
    console.log(`Initialized ${result.count} empty doctor password(s), backfilled ${idsUpdated} doctor login ID(s), and set confirmed timestamps on ${confirmed} appointment(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
