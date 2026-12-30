'use strict';

// Conservative, deterministic discovery aid for upstream outages. This is
// not a diagnostic model. Only doctors supplied from the live hospital query
// can be returned.
const SAFETY_NOTICE = 'This service assists with doctor discovery only and does not diagnose or replace professional medical advice.';
const EMERGENCY_NOTICE = 'Your message may describe a medical emergency. Seek immediate emergency care or call your local emergency number now. Do not wait for an online recommendation.';
const FALLBACK_NOTICE = 'The AI service is temporarily unavailable. These basic specialty matches use the selected hospital’s live doctor directory. Please verify the specialty with the hospital.';
const specialties = [
  ['Ophthalmology', /\b(eye|eyes|vision|blurry vision|blurred vision|cataract|eye test)\b/],
  ['Dermatology', /\b(skin|rash|acne|pimple|eczema|psoriasis|dermatology)\b/],
  ['Cardiology', /\b(heart|cardiac|cardiology|palpitations|blood pressure|bp)\b/],
  ['Pediatrics', /\b(child|children|baby|infant|pediatric|paediatric)\b/],
  ['Orthopedics', /\b(knee|joint|bone|fracture|orthopedic|orthopaedic|shoulder)\b/],
  ['Gastroenterology', /\b(stomach|tummy|acidity|gastric|loose motions|diarrhea|diarrhoea|digestive|gastro)\b/],
  ['Otorhinolaryngology (ENT)', /\b(ear|ears|nose|throat|ent|sinus|hearing)\b/],
  ['Neurology', /\b(migraine|migrane|headache|neurology|epilepsy|numbness)\b/],
  ['Psychiatry', /\b(anxiety|depression|panic|mental health|insomnia)\b/],
  ['Urology', /\b(burning urination|urine|urinary|prostate|kidney stone)\b/],
  ['Nephrology', /\b(kidney disease|creatinine|dialysis)\b/],
  ['Endocrinology', /\b(sugar|diabetes|diabetis|thyroid|hormone)\b/],
  ['Obstetrics & Gynecology (OB-GYN)', /\b(period|periods|pregnancy|pregnant|menstrual|gynecology)\b/],
  ['Respiratory Medicine (Pulmonology)', /\b(asthma|wheezing|chronic cough|pulmonology)\b/],
  ['General Surgery', /\b(hernia|surgery consultation|appendix)\b/],
  ['Dentistry', /\b(tooth|teeth|dental|dentist)\b/],
  ['Physical Medicine & Rehabilitation', /\b(physiotherapy|physio|rehab)\b/],
];
const general = 'General Medicine (Internal Medicine)';
const generalNames = /\b(general medicine|internal medicine|general practice|family medicine|family physician|general physician)\b/;
const labelAliases = {
  Ophthalmology: /\b(ophthalmology|ophthalmologist|eye specialist)\b/,
  Dermatology: /\b(dermatology|dermatologist)\b/,
  Cardiology: /\b(cardiology|cardiologist)\b/,
  Pediatrics: /\b(pediatrics|paediatrics|pediatrician|paediatrician)\b/,
  Orthopedics: /\b(orthopedics|orthopaedics|orthopedic|orthopaedic)\b/,
  Gastroenterology: /\b(gastroenterology|gastroenterologist)\b/,
  'Otorhinolaryngology (ENT)': /\b(otorhinolaryngology|ent|otolaryngology)\b/,
  Neurology: /\b(neurology|neurologist)\b/,
  Psychiatry: /\b(psychiatry|psychiatrist|mental health)\b/,
  Urology: /\b(urology|urologist)\b/,
  Nephrology: /\b(nephrology|nephrologist)\b/,
  Endocrinology: /\b(endocrinology|endocrinologist)\b/,
  'Obstetrics & Gynecology (OB-GYN)': /\b(obstetrics|gynecology|gynaecology|ob gyn)\b/,
  'Respiratory Medicine (Pulmonology)': /\b(respiratory medicine|pulmonology|pulmonologist)\b/,
  'General Surgery': /\bgeneral surgery\b/,
  Dentistry: /\b(dentistry|dentist|dental)\b/,
  'Physical Medicine & Rehabilitation': /\b(physical medicine|rehabilitation|physiotherapy)\b/,
};
const normalize = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const emergencyPatterns = [
  /\b(chest pain|chest pressure|chest tightness|crushing chest pain)\b/g,
  /\b(difficulty breathing|difficulty in breathing|trouble breathing|cannot breathe|can t breathe|not breathing|shortness of breath|struggling to breathe)\b/g,
  /\b(face drooping|facial droop|slurred speech|sudden weakness|sudden trouble speaking|stroke signs|possible stroke)\b/g,
  /\b(heavy bleeding|severe bleeding|uncontrolled bleeding|bleeding will not stop|vomiting blood|coughing up blood|unconscious|unresponsive|not waking|overdose|poisoning|throat closing|severe allergic reaction|sudden severe headache|worst headache of my life|sudden vision loss|sudden loss of vision|severe abdominal pain|black tarry stools|having a seizure|kill myself|suicidal)\b/g,
];

function emergencyConcern(text) {
  return emergencyPatterns.some((pattern) => {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const before = text.slice(0, match.index).trim().split(' ').slice(-2).join(' ');
      if (!/(?:^| )(?:no|without|denies|deny|not)(?: (?:any|severe|current|significant|have|having))?$/.test(before)) return true;
    }
    return false;
  });
}

function fallbackRecommendations({ concernText, hospitalId, bookingType, doctors }) {
  const text = normalize(concernText);
  if (emergencyConcern(text)) {
    return { isEmergency: true, emergencyNotice: EMERGENCY_NOTICE, safetyNotice: SAFETY_NOTICE,
      detectedDepartments: [], recommendations: [], bookingType, hospitalId, fallbackNotice: FALLBACK_NOTICE };
  }
  const detected = specialties.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  if (!detected.length) detected.push(general);
  const recommendations = [];
  for (const doctor of doctors) {
    const labels = [doctor.specialization, ...(doctor.departments || []).map((department) => department.name)].map(normalize);
    const match = detected.find((name) => {
      return name === general ? labels.some((value) => generalNames.test(value))
        : labels.some((value) => value === normalize(name) || labelAliases[name]?.test(value));
    });
    if (!match) continue;
    const wait = Number.isFinite(doctor.currentWaitMins) ? Math.max(0, doctor.currentWaitMins) : null;
    const score = Math.round(80 + (doctor.availabilitySummary?.length ? 4 : 0) + (wait === null ? 0 : Math.max(0, 3 - wait / 30)));
    recommendations.push({ doctor, score, reasons: [
      `Basic directory match for ${match}.`,
      ...(wait === null ? [] : [`Today's estimated queue wait is ${wait} minutes.`]),
    ] });
  }
  recommendations.sort((a, b) => b.score - a.score || a.doctor.id.localeCompare(b.doctor.id));
  return { isEmergency: false, safetyNotice: SAFETY_NOTICE, detectedDepartments: detected,
    recommendations: recommendations.slice(0, 5), bookingType, hospitalId, fallbackNotice: FALLBACK_NOTICE };
}

function urgentRecommendation({ concernText, hospitalId, bookingType }) {
  if (!emergencyConcern(normalize(concernText))) return null;
  return { isEmergency: true, emergencyNotice: EMERGENCY_NOTICE, safetyNotice: SAFETY_NOTICE,
    detectedDepartments: [], recommendations: [], hospitalId, bookingType };
}

module.exports = { fallbackRecommendations, urgentRecommendation };
