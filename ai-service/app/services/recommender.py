from __future__ import annotations

import math
from typing import Any

from .nlp import (
    GENERAL_MEDICINE, GENERAL_NAMES, ConcernAnalysis, SpecialtyMatch, analyze_concern,
    detect_departments, has_red_flag, process_concern, semantic_scores, specialty_names_for_label,
)

SAFETY_NOTICE = "This service assists with doctor discovery only and does not diagnose medical conditions or replace professional medical advice. Match scores are estimates of service fit."
EMERGENCY_NOTICE = "Your message may describe a medical emergency. Seek immediate emergency care or call your local emergency number now. Do not wait for an online recommendation."


def finite_number(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return number if math.isfinite(number) else default


def doctor_labels(doctor: dict[str, Any]) -> tuple[str, ...]:
    return tuple(str(label) for label in [
        doctor.get("specialization"), *(department.get("name") for department in (doctor.get("departments") or [])),
    ] if label)


def best_specialty_match(doctor: dict[str, Any], analysis: ConcernAnalysis) -> SpecialtyMatch | None:
    labels = doctor_labels(doctor)
    names = set().union(*(specialty_names_for_label(label) for label in labels)) if labels else set()
    normalized_labels = {process_concern(label) for label in labels}
    matches = [match for match in analysis.matches if match.name in names or process_concern(match.name) in normalized_labels]
    if not matches and GENERAL_MEDICINE in {match.name for match in analysis.matches} and names & GENERAL_NAMES:
        # A GP or family physician can provide the initial general assessment.
        general = next(match for match in analysis.matches if match.name == GENERAL_MEDICINE)
        matches = [SpecialtyMatch(general.name, general.strength * 0.90, general.coverage, general.phrases)]
    return max(matches, key=lambda match: (match.strength, match.coverage), default=None)


def recommend_doctors(
    concern_text: str,
    doctors: list[dict[str, Any]],
    preferred_language: str | None,
    max_fee: float | None,
    booking_type: str = "OFFLINE",
    analysis: ConcernAnalysis | None = None,
) -> list[dict[str, Any]]:
    if analysis is None:
        labels = tuple(label for doctor in doctors for label in doctor_labels(doctor))
        analysis = analyze_concern(concern_text, labels)
    matched = [(doctor, best_specialty_match(doctor, analysis)) for doctor in doctors]
    matched = [(doctor, match) for doctor, match in matched if match is not None]
    if not matched:
        return []

    # Catalog evidence drives ranking. TF-IDF contributes a small amount of
    # additional overlap without penalizing short phrases such as "eye testing".
    expanded_query = " ".join([concern_text, *(match.name for match in analysis.matches),
                               *(phrase for match in analysis.matches for phrase in match.phrases)])
    profiles = [" ".join(doctor_labels(doctor)) for doctor, _match in matched]
    similarities = semantic_scores(expanded_query, profiles)
    ranked = []
    for (doctor, match), similarity in zip(matched, similarities):
        overlap = min(1.0, max(0.0, finite_number(similarity)))
        relevance = min(1.0, 0.80 * match.strength + 0.15 * match.coverage + 0.05 * overlap)
        years = max(0, int(finite_number(doctor.get("experienceYears"))))
        experience = min(years / 15.0, 1.0)
        availability = 1.0 if doctor.get("availabilitySummary") else 0.25
        wait = max(0, int(finite_number(doctor.get("currentWaitMins"))))
        wait_score = max(0.0, 1.0 - wait / 90.0) if doctor.get("currentWaitMins") is not None else 0.5
        fee = max(0.0, finite_number(doctor.get("consultationFee")))
        fee_score = 0.5 if max_fee is None else (1.0 if fee <= max_fee else max(0.0, 1.0 - (fee - max_fee) / max(max_fee, 1.0)))
        languages = [str(language).casefold() for language in (doctor.get("languages") or [])]
        language_score = 0.5 if not preferred_language else float(any(preferred_language.casefold() in language for language in languages))
        score = 100 * (0.86 * relevance + 0.05 * experience + 0.04 * availability
                       + 0.025 * wait_score + 0.015 * language_score + 0.01 * fee_score)
        if analysis.fallback_reason:
            score = min(score, 84.0 if match.name == GENERAL_MEDICINE else 78.0)

        reasons = []
        if analysis.fallback_reason and match.name == GENERAL_MEDICINE:
            reasons.append(analysis.fallback_reason)
        elif match.phrases:
            reasons.append(f"Your wording matches {match.name}: {', '.join(match.phrases[:3])}.")
        reasons.append(f"The doctor's listed specialty or department matches {match.name}.")
        reasons.append(f"Listed experience: {years} years.")
        reasons.append("Consultation hours are listed." if doctor.get("availabilitySummary") else "No recurring consultation hours are listed.")
        if doctor.get("currentWaitMins") is not None:
            reasons.append(f"Today's estimated queue wait is {wait} minutes.")
        if preferred_language:
            reasons.append("Preferred language is listed." if language_score else "Preferred language is not listed.")
        if max_fee is not None:
            reasons.append(f"Consultation fee is {fee:.2f}, {'within' if fee <= max_fee else 'above'} your stated maximum.")
        reasons.append(f"You selected {booking_type.lower()} booking.")

        payload = {key: doctor.get(key) for key in (
            "id", "doctorCode", "fullName", "qualifications", "specialization", "languages", "bio",
            "departments", "availabilitySummary",
        )}
        payload.update({
            "experienceYears": years, "consultationFee": fee, "currentWaitMins": wait,
            "currentQueueLength": max(0, int(finite_number(doctor.get("currentQueueLength")))),
            "averageConsultationMins": max(0, int(finite_number(doctor.get("averageConsultationMins"), 15))),
        })
        ranked.append({"doctor": payload, "score": round(max(0.0, min(100.0, score)), 2),
                       "specialtyRelevance": round(relevance, 4), "reasons": reasons})
    ranked.sort(key=lambda item: (-item["score"], item["doctor"]["id"]))
    return ranked
