'use strict';

function getDefaultDoctorPassword() {
  return process.env.DEFAULT_DOCTOR_PASSWORD || 'MediSlot@123';
}

module.exports = { getDefaultDoctorPassword };
