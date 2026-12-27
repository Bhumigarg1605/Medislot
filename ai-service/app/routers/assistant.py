from __future__ import annotations

import re
from datetime import date, datetime, timezone
from typing import Any

from fastapi import APIRouter

from ..db import booking_slot_available, load_chat_context, patient_can_cancel
from ..schemas import AssistantChatRequest
from ..services.nlp import semantic_scores
from ..services.recommender import EMERGENCY_NOTICE, SAFETY_NOTICE, has_red_flag

router = APIRouter(prefix="/assistant", tags=["patient-assistant"])
TIME_PATTERN = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")
BOOK_PATTERN = re.compile(r"\b(book|schedule|make\s+an\s+appointment|reserve)\b", re.IGNORECASE)
CANCEL_PATTERN = re.compile(r"\b(cancel|cancellation)\b", re.IGNORECASE)
SLOT_PATTERN = re.compile(r"\b(slot|availability|available|appointment\s+time|opening)\b", re.IGNORECASE)
DOCTOR_PATTERN = re.compile(r"\b(doctor|specialist|physician|compare|specialty|department)\b", re.IGNORECASE)
RULES_PATTERN = re.compile(r"\b(policy|rules?|cutoff|refund|how\s+late)\b", re.IGNORECASE)


def retrieve_context(message: str, documents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not documents:
        return []
    scores = semantic_scores(message, [document["text"] for document in documents])
    return [document for _, document in sorted(zip(scores, documents), key=lambda pair: pair[0], reverse=True)[:5]]


def find_booking_proposal(request: AssistantChatRequest, docs: list[dict[str, Any]]) -> dict[str, Any] | None:
    draft = request.sessionContext.get("bookingDraft") or request.liveBackendData.get("bookingDraft")
    if not isinstance(draft, dict):
        return None
    doctor_id = draft.get("doctorId")
    hospital_id = draft.get("hospitalId") or request.selectedHospitalId
    department_id = draft.get("departmentId")
    appt_date = draft.get("appointmentDate") or draft.get("date")
    start_time = draft.get("slotStartTime") or draft.get("startTime")
    if not all(isinstance(value, str) and value for value in [doctor_id, hospital_id, department_id, appt_date, start_time]):
        return None
    doctor_doc = next((doc for doc in docs if doc["kind"] == "doctor" and doc.get("doctorId") == doctor_id and doc.get("hospitalId") == hospital_id and doc.get("departmentId") == department_id), None)
    if not doctor_doc:
        return None
    try:
        chosen_date = date.fromisoformat(appt_date)
    except (TypeError, ValueError):
        return None
    if not TIME_PATTERN.fullmatch(start_time) or chosen_date < datetime.now(timezone.utc).date():
        return None
    if not booking_slot_available(doctor_id, hospital_id, department_id, chosen_date, start_time):
        return None
    booking_type = draft.get("bookingType", "OFFLINE")
    if booking_type not in {"ONLINE", "OFFLINE"}:
        booking_type = "OFFLINE"
    return {"type": "BOOK_APPOINTMENT", "payload": {"doctorId": doctor_id, "hospitalId": hospital_id,
            "departmentId": department_id, "appointmentDate": appt_date, "slotStartTime": start_time,
            "bookingType": booking_type, "concernText": draft.get("concernText")}}


@router.post("/chat")
def chat(request: AssistantChatRequest) -> dict[str, Any]:
    if has_red_flag(request.message):
        return {"message": EMERGENCY_NOTICE, "isEmergency": True, "safetyNotice": SAFETY_NOTICE,
                "retrievedContext": [], "proposedAction": None, "requiresPatientConfirmation": False}

    documents = load_chat_context(request.selectedHospitalId)
    retrieved = retrieve_context(request.message, documents)
    readable = [doc["text"] for doc in retrieved]
    proposed_action = None

    if BOOK_PATTERN.search(request.message):
        proposed_action = find_booking_proposal(request, documents)
        if proposed_action:
            content = "I found the selected doctor and hospital in current MediSlot records. Review the proposed booking details below; the booking will only be submitted after you explicitly confirm it."
        else:
            content = "I can help prepare a booking. Choose a participating hospital, doctor, department, appointment date, and available start time first. I will ask you to confirm the details before anything is submitted."
    elif CANCEL_PATTERN.search(request.message) and RULES_PATTERN.search(request.message):
        content = "MediSlot records cancelled and completed appointments as separate statuses. I do not have a published cancellation cutoff or refund policy in the live hospital records, so confirm any timing or fee with the hospital before cancelling."
    elif CANCEL_PATTERN.search(request.message):
        appointment_id = request.sessionContext.get("appointmentId") or request.liveBackendData.get("appointmentId")
        if request.patientId and isinstance(appointment_id, str) and patient_can_cancel(request.patientId, appointment_id):
            proposed_action = {"type": "CANCEL_APPOINTMENT", "payload": {"appointmentId": appointment_id}}
            content = "This appointment is associated with your account and can be cancelled. Review and explicitly confirm the cancellation proposal before sending it to the booking service."
        else:
            content = "I can help you find a cancellable appointment. Select one of your appointments first; cancellation details and final eligibility are confirmed by MediSlot when you review the action."
    elif SLOT_PATTERN.search(request.message):
        content = "Current hospital and doctor records are available below. Recurring consultation hours are not a guarantee that a specific date still has an open slot; select a date and the booking service will validate live capacity."
    elif DOCTOR_PATTERN.search(request.message):
        content = "Here are the most relevant participating doctors and departments from current hospital records. I can explain their listed specialties and compare their experience, fee, languages, and hours, but I cannot diagnose symptoms."
    else:
        content = "I can help you discover participating hospitals, understand departments and specialties, compare listed doctors, and prepare an appointment. I do not diagnose or prescribe."

    action_confirmation = proposed_action is not None
    return {"message": content, "isEmergency": False, "safetyNotice": SAFETY_NOTICE,
            "retrievedContext": readable, "proposedAction": proposed_action,
            "requiresPatientConfirmation": action_confirmation, "dataSource": "live_postgresql"}
