from __future__ import annotations

import math
import re
from typing import Any

from .nlp import process_concern, semantic_scores

SAFETY_NOTICE = "This service assists with doctor discovery only and does not diagnose medical conditions or replace professional medical advice."
EMERGENCY_NOTICE = "Your message may describe a medical emergency. Seek immediate emergency care or call your local emergency number now. Do not wait for an online recommendation."
RED_FLAG_PATTERNS = [
    re.compile(r"\bchest\s+pain\b", re.IGNORECASE),
    re.compile(r"\b(severe\s+)?bleeding\b", re.IGNORECASE),
    re.compile(r"\b(difficulty|trouble|unable)\s+breathing\b", re.IGNORECASE),
    re.compile(r"\b(shortness\s+of\s+breath|can(?:not|'t)\s+breathe)\b", re.IGNORECASE),
    re.compile(r"\b(unconscious|not\s+waking|seizure|stroke\s+symptoms)\b", re.IGNORECASE),
]
SPECIALTY_HINTS = [
    (r"\b(cough|cold|runny nose|sore throat|flu|fever)\b", "General Medicine (Internal Medicine)", ("general medicine", "internal medicine", "general practice", "family medicine")),
    (r"\b(cough|cold|runny nose|sore throat|flu|fever)\b", "General Practice (MBBS)", ("general practice", "general practitioner", "family medicine")),
    (r"\b(rash|itch|itching|acne|skin|eczema)\b", "Dermatology", ("dermatology", "dermatologist")),
    (r"\b(knee|joint|bone|fracture|swelling|back pain|shoulder)\b", "Orthopedics", ("orthopedics", "orthopaedics", "orthopedic", "orthopaedic")),
    (r"\b(headache|migraine|dizziness|numbness)\b", "Neurology", ("neurology", "neurologist")),
    (r"\b(stone|stones|gallstone|kidney stone|renal calculus)\b", "General Surgery", ("general surgery", "surgical gastroenterology", "urology")),
    (r"\b(stomach|abdomen|digestion|acid reflux|bowel)\b", "Gastroenterology", ("gastroenterology", "gastroenterologist", "general medicine", "internal medicine")),
    (r"\b(stone|stones|gallstone|kidney stone|renal calculus)\b", "Urology", ("urology", "urologist", "general surgery", "surgical gastroenterology")),
    (r"\b(child|children|baby|infant)\b", "Pediatrics", ("pediatrics", "paediatrics", "pediatrician", "paediatrician")),
    (r"\b(pregnant|pregnancy|period|menstrual|gynecology)\b", "Obstetrics & Gynecology (OB-GYN)", ("obstetrics", "gynecology", "gynaecology", "ob-gyn")),
    (r"\b(anxiety|depression|panic|mental health)\b", "Psychiatry", ("psychiatry", "psychiatrist")),
]


def has_red_flag(text: str) -> bool:
    return any(pattern.search(text) for pattern in RED_FLAG_PATTERNS)


def detect_departments(text: str) -> list[str]:
    return list(dict.fromkeys(display for pattern, display, _aliases in SPECIALTY_HINTS if re.search(pattern, text, re.IGNORECASE)))


def finite_number(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return number if math.isfinite(number) else default


def recommend_doctors(
    concern_text: str,
    doctors: list[dict[str, Any]],
    preferred_language: str | None,
    max_fee: float | None,
    booking_type: str = "OFFLINE",
    detected_departments: list[str] | None = None,
) -> list[dict[str, Any]]:
    processed = process_concern(concern_text)
    specialty_texts = [
        "Medical specialty: " + ". ".join(
            str(value) for value in [doctor.get("specialization"), doctor.get("qualifications"), doctor.get("bio"),
                                     "; ".join(department.get("name", "") for department in (doctor.get("departments") or []))]
            if value
        )
        for doctor in doctors
    ]
    similarities = semantic_scores(
        f"Patient describes: {processed}. Medical specialty or department most appropriate to evaluate these concerns.",
        specialty_texts,
    )
    aliases_by_department = {display: aliases for _pattern, display, aliases in SPECIALTY_HINTS}
    detected = detected_departments or []
    ranked = []
    for doctor, similarity in zip(doctors, similarities):
        relevance = min(1.0, max(0.0, finite_number(similarity)))
        profile = " ".join([str(doctor.get("specialization") or ""), *(str(item.get("name", "")) for item in (doctor.get("departments") or []))]).casefold()
        matched_hints = [name for name in detected if any(alias in profile for alias in aliases_by_department.get(name, (name.casefold(),)))]
        if matched_hints:
            relevance = max(relevance, 0.82)
        years = max(0, int(finite_number(doctor.get("experienceYears"))))
        experience_score = min(years / 20.0, 1.0)
        availability_rows = doctor.get("availabilitySummary") or []
        availability_score = 1.0 if availability_rows else 0.0
        wait_mins = max(0, int(finite_number(doctor.get("currentWaitMins"))))
        wait_score = max(0.0, 1.0 - min(wait_mins, 120) / 120.0)
        fee = max(0.0, finite_number(doctor.get("consultationFee")))
        if max_fee is None:
            fee_score = 1.0
        elif fee <= max_fee:
            fee_score = 1.0
        else:
            fee_score = max(0.0, 1.0 - ((fee - max_fee) / max(max_fee, 1.0)))
        languages = [str(language).casefold() for language in (doctor.get("languages") or [])]
        language_score = 1.0 if not preferred_language else float(any(preferred_language.casefold() in language for language in languages))
        score = 100 * (0.45 * relevance + 0.15 * experience_score + 0.15 * availability_score + 0.15 * wait_score + 0.05 * fee_score + 0.05 * language_score)
        reasons = [f"Specialty relevance score: {relevance:.0%} based on semantic comparison with your concern."]
        if matched_hints:
            reasons.append(f"Symptom keywords suggest {', '.join(matched_hints)}; this doctor’s specialty or department matches.")
        reasons.append(f"The participating doctor profile lists {years} years of experience.")
        reasons.append("Recurring consultation hours are listed." if availability_score else "No recurring consultation hours are currently listed for this hospital.")
        reasons.append(f"Current queue estimate is about {wait_mins} minutes, based on today’s queue and recorded consultation times.")
        reasons.append(f"You selected {booking_type.lower()} booking.")
        if max_fee is not None:
            reasons.append(f"Consultation fee is {fee:.2f}; your stated maximum is {max_fee:.2f}." if fee <= max_fee else f"Consultation fee is {fee:.2f}, above your stated maximum of {max_fee:.2f}.")
        if preferred_language:
            reasons.append(f"Preferred language {preferred_language} is listed." if language_score else f"Preferred language {preferred_language} was not found in the listed languages.")
        doctor_payload = {key: doctor.get(key) for key in ["id", "doctorCode", "fullName", "qualifications", "specialization", "experienceYears", "consultationFee", "languages", "bio", "departments", "availabilitySummary", "currentQueueLength", "averageConsultationMins", "currentWaitMins"]}
        doctor_payload.update({
            "experienceYears": years, "consultationFee": fee, "currentWaitMins": wait_mins,
            "currentQueueLength": max(0, int(finite_number(doctor.get("currentQueueLength")))),
            "averageConsultationMins": max(0, int(finite_number(doctor.get("averageConsultationMins"), 15))),
        })
        ranked.append({
            "doctor": doctor_payload,
            "score": round(score, 2), "specialtyRelevance": round(relevance, 4), "reasons": reasons,
        })
    ranked.sort(key=lambda item: (-item["score"], item["doctor"]["id"]))
    return ranked
