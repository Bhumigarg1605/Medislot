'use strict';

require('dotenv').config({ path: require('node:path').resolve(__dirname, '../.env') });
const { PrismaClient } = require('@prisma/client');
const bcrypt = require('bcrypt');
const { z } = require('zod');
const { standardDepartments } = require('../src/data/standardDepartments');

const envSchema = z.object({
  ADMIN_EMAIL: z.string().trim().email(),
  ADMIN_PASSWORD: z.string().min(12, 'ADMIN_PASSWORD must be at least 12 characters'),
});

async function main() {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Set ADMIN_EMAIL and a strong ADMIN_PASSWORD in backend/.env before seeding. ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  const email = parsed.data.ADMIN_EMAIL.toLowerCase();
  const prisma = new PrismaClient();
  try {
    const passwordHash = await bcrypt.hash(parsed.data.ADMIN_PASSWORD, 12);
    const result = await prisma.admin.upsert({
      where: { email },
      create: { fullName: 'MediSlot Administrator', email, passwordHash },
      update: { passwordHash },
    });
    console.log(`Admin account ready: ${result.email}`);
    console.log(`ADMIN_EMAIL=${result.email}`);
    console.log('Admin password was hashed and stored. Password value not logged.');

    const hospitals = await prisma.hospital.findMany({ select: { id: true, name: true } });
    for (const hospital of hospitals) {
      await prisma.department.createMany({
        data: standardDepartments.map((department) => ({ ...department, hospitalId: hospital.id })),
        skipDuplicates: true,
      });
      console.log(`Ensured ${standardDepartments.length} standard departments for ${hospital.name}.`);
    }
    console.log(`Standard department catalog ready for ${hospitals.length} hospitals.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
