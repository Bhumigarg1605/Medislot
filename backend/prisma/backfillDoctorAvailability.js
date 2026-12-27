'use strict';

require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env') });
const { PrismaClient } = require('@prisma/client');
const { ensureDefaultAvailability } = require('../src/utils/defaultAvailability');

async function main() {
  const prisma = new PrismaClient();
  try {
    const doctors = await prisma.doctor.findMany({ select: { id: true, affiliations: { select: { hospitalId: true } } } });
    let created = 0;
    for (const doctor of doctors) {
      for (const affiliation of doctor.affiliations) {
        created += await ensureDefaultAvailability(prisma, doctor.id, affiliation.hospitalId);
      }
    }
    console.log(`Added ${created} default weekly availability window(s) across ${doctors.length} existing doctor account(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error.code || error.message); process.exitCode = 1; });
