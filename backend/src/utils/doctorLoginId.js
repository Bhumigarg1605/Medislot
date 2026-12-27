'use strict';

function sanitizeLoginPart(value, fallback) {
  const sanitized = String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return sanitized || fallback;
}

async function generateDoctorLoginId(client, fullName, hospitalName, excludeDoctorId) {
  const base = `${sanitizeLoginPart(fullName, 'doctor')}_${sanitizeLoginPart(hospitalName, 'hospital')}`;
  for (let suffix = 1; suffix <= 10000; suffix += 1) {
    const candidate = `${base}${suffix === 1 ? '' : suffix}.edu`;
    const existing = await client.doctor.findUnique({ where: { doctorLoginId: candidate }, select: { id: true } });
    if (!existing || existing.id === excludeDoctorId) return candidate;
  }
  throw new Error('Unable to allocate a unique doctor login ID; retry the request');
}

module.exports = { generateDoctorLoginId, sanitizeLoginPart };
