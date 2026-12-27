'use strict';

const standardDepartmentGroups = [
  {
    name: 'MBBS / General',
    departments: [
      'General Practice (MBBS)',
      'Emergency Medicine',
      'Anatomy',
      'Physiology',
      'Biochemistry',
      'Pathology',
      'Microbiology',
      'Pharmacology',
      'Forensic Medicine & Toxicology',
      'Community Medicine (Preventive & Social Medicine)',
    ],
  },
  {
    name: 'MD',
    departments: [
      'General Medicine (Internal Medicine)',
      'Pediatrics',
      'Dermatology',
      'Venereology & Leprosy',
      'Psychiatry',
      'Respiratory Medicine (Pulmonology)',
      'Anesthesiology',
      'Radiodiagnosis (Radiology)',
      'Radiation Oncology',
      'Physical Medicine & Rehabilitation',
      'Nuclear Medicine',
      'Transfusion Medicine',
      'Palliative Medicine',
      'Geriatrics',
      'Sports Medicine',
      'Family Medicine',
      'Cardiology',
      'Neurology',
      'Nephrology',
      'Gastroenterology',
      'Endocrinology',
      'Hematology',
    ],
  },
  {
    name: 'MS',
    departments: [
      'General Surgery',
      'Orthopedics',
      'Ophthalmology',
      'Otorhinolaryngology (ENT)',
      'Obstetrics & Gynecology (OB-GYN)',
      'Neurosurgery',
      'Cardiothoracic & Vascular Surgery (CTVS)',
      'Urology',
      'Plastic & Reconstructive Surgery',
      'Pediatric Surgery',
      'Surgical Oncology',
    ],
  },
].map((group) => ({
  ...group,
  departments: group.departments.map((name) => ({ name, description: `${group.name} medical department` })),
}));

const standardDepartments = standardDepartmentGroups.flatMap((group) => group.departments);
const standardDepartmentNames = new Set(standardDepartments.map(({ name }) => name));

module.exports = { standardDepartmentGroups, standardDepartments, standardDepartmentNames };
