from __future__ import annotations

import os
import logging
from contextlib import contextmanager
from datetime import date
from typing import Any, Iterator
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import psycopg
from fastapi import HTTPException
from psycopg.rows import dict_row


@contextmanager
def connection() -> Iterator[psycopg.Connection[Any]]:
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        raise HTTPException(status_code=503, detail="AI service database is not configured")
    try:
        parsed_url = urlsplit(database_url)
        query = [(key, value) for key, value in parse_qsl(parsed_url.query, keep_blank_values=True) if key != "schema"]
        psycopg_url = urlunsplit(parsed_url._replace(query=urlencode(query)))
        with psycopg.connect(
            psycopg_url,
            connect_timeout=5,
            row_factory=dict_row,
            options="-c default_transaction_read_only=on",
        ) as conn:
            yield conn
    except HTTPException:
        raise
    except psycopg.Error as exc:
        # Connection strings and SQL parameters may contain sensitive data.
        logging.getLogger(__name__).error(
            "AI database operation failed: type=%s sqlstate=%s",
            type(exc).__name__, getattr(exc, "sqlstate", None),
        )
        raise HTTPException(status_code=503, detail="Live database data is temporarily unavailable") from exc


def active_hospital_exists(hospital_id: str) -> bool:
    with connection() as conn:
        row = conn.execute('SELECT 1 FROM "Hospital" WHERE "id" = %s AND "isActive" = TRUE', (hospital_id,)).fetchone()
    return row is not None


def load_hospital_doctors(hospital_id: str, doctor_ids: list[str]) -> list[dict[str, Any]]:
    if not doctor_ids:
        return []
    with connection() as conn:
        rows = conn.execute(
            '''
            SELECT d."id", d."doctorCode", d."fullName", d."qualifications", d."specialization",
                   d."experienceYears", d."consultationFee"::float8 AS "consultationFee", d."languages", d."bio",
                   dep."id" AS "departmentId", dep."name" AS "departmentName"
            FROM "Doctor" d
            JOIN "DoctorHospitalAffiliation" a ON a."doctorId" = d."id" AND a."hospitalId" = %s
            JOIN "Department" dep ON dep."id" = a."departmentId"
            JOIN "Hospital" h ON h."id" = a."hospitalId"
            WHERE d."id" = ANY(%s) AND d."isActive" = TRUE AND h."isActive" = TRUE
            ORDER BY d."fullName", dep."name"
            ''',
            (hospital_id, doctor_ids),
        ).fetchall()
        availability = conn.execute(
            '''
            SELECT "doctorId", "dayOfWeek", "startTime", "endTime", "slotDurationMins", "maxPatientsPerSlot"
            FROM "DoctorAvailability"
            WHERE "doctorId" = ANY(%s) AND "hospitalId" = %s AND "isBlocked" = FALSE
              AND "dayOfWeek" IS NOT NULL AND "blockedDate" IS NULL
            ORDER BY "dayOfWeek", "startTime"
            ''',
            (doctor_ids, hospital_id),
        ).fetchall()
    by_id: dict[str, dict[str, Any]] = {}
    for row in rows:
        doctor = by_id.setdefault(row["id"], {
            "id": row["id"], "doctorCode": row["doctorCode"], "fullName": row["fullName"],
            "qualifications": row["qualifications"], "specialization": row["specialization"],
            "experienceYears": row["experienceYears"], "consultationFee": row["consultationFee"],
            "languages": row["languages"] or [], "bio": row["bio"], "departments": [], "availabilitySummary": [],
        })
        department = {"id": row["departmentId"], "name": row["departmentName"]}
        if department not in doctor["departments"]:
            doctor["departments"].append(department)
    for row in availability:
        doctor = by_id.get(row["doctorId"])
        if doctor is not None:
            doctor["availabilitySummary"].append({
                "dayOfWeek": row["dayOfWeek"], "startTime": row["startTime"],
                "endTime": row["endTime"], "slotDurationMins": row["slotDurationMins"],
                "maxPatientsPerSlot": row["maxPatientsPerSlot"],
            })
    return list(by_id.values())


def load_slot_context(doctor_id: str, slot_date: date) -> dict[str, Any]:
    with connection() as conn:
        doctor = conn.execute(
            'SELECT "id", "isActive" FROM "Doctor" WHERE "id" = %s', (doctor_id,)
        ).fetchone()
        if not doctor or not doctor["isActive"]:
            raise HTTPException(status_code=404, detail="Active doctor not found")
        weekday = slot_date.strftime("%A").upper()
        schedules = conn.execute(
            '''
            SELECT av."hospitalId", av."startTime", av."endTime", av."slotDurationMins", av."maxPatientsPerSlot"
            FROM "DoctorAvailability" av JOIN "Hospital" h ON h."id" = av."hospitalId"
            WHERE av."doctorId" = %s AND h."isActive" = TRUE AND av."isBlocked" = FALSE
              AND av."blockedDate" IS NULL AND av."dayOfWeek" = %s::"DayOfWeek"
            ''', (doctor_id, weekday),
        ).fetchall()
        blocked = conn.execute(
            '''SELECT "hospitalId", "startTime", "endTime" FROM "DoctorAvailability"
               WHERE "doctorId" = %s AND "isBlocked" = TRUE AND "blockedDate" = %s''', (doctor_id, slot_date)
        ).fetchall()
        appointments = conn.execute(
            '''SELECT "id", "hospitalId", "slotStartTime", "slotEndTime", "status"
               FROM "Appointment" WHERE "doctorId" = %s AND "appointmentDate" = %s
                 AND "status" IN ('PENDING', 'CONFIRMED', 'IN_QUEUE')''', (doctor_id, slot_date)
        ).fetchall()
        queue_rows = conn.execute(
            '''SELECT "hospitalId", COUNT(*)::int AS count FROM "Queue" WHERE "doctorId" = %s AND "queueDate" = %s
                 AND "status" IN ('WAITING', 'IN_CONSULTATION') GROUP BY "hospitalId"''', (doctor_id, slot_date)
        ).fetchall()
        history = conn.execute(
            '''SELECT "actualDurationMins", "queueLengthAtStart", "recordedAt"
               FROM "ConsultationHistory" WHERE "doctorId" = %s ORDER BY "recordedAt" DESC LIMIT 1000''', (doctor_id,)
        ).fetchall()
    return {"schedules": schedules, "blocked": blocked, "appointments": appointments, "queueCounts": {row["hospitalId"]: row["count"] for row in queue_rows}, "history": history}


def load_chat_context(selected_hospital_id: str | None) -> list[dict[str, Any]]:
    with connection() as conn:
        if selected_hospital_id:
            hospitals = conn.execute(
                '''SELECT "id", "name", "address", "city", "state", "description"
                   FROM "Hospital" WHERE "isActive" = TRUE AND "id" = %s
                   ORDER BY "name" LIMIT 100''', (selected_hospital_id,)
            ).fetchall()
        else:
            hospitals = conn.execute(
                '''SELECT "id", "name", "address", "city", "state", "description"
                   FROM "Hospital" WHERE "isActive" = TRUE ORDER BY "name" LIMIT 100'''
            ).fetchall()
        hospital_ids = [row["id"] for row in hospitals]
        if not hospital_ids:
            return []
        departments = conn.execute(
            '''SELECT dep."id", dep."hospitalId", dep."name", dep."description"
               FROM "Department" dep JOIN "Hospital" h ON h."id" = dep."hospitalId"
               WHERE dep."hospitalId" = ANY(%s) AND h."isActive" = TRUE ORDER BY dep."name"''', (hospital_ids,)
        ).fetchall()
        doctors = conn.execute(
            '''SELECT d."id", d."doctorCode", d."fullName", d."specialization", d."qualifications",
                      d."experienceYears", d."consultationFee"::float8 AS "consultationFee", d."languages", d."bio",
                      a."hospitalId", a."departmentId", dep."name" AS "departmentName"
               FROM "Doctor" d JOIN "DoctorHospitalAffiliation" a ON a."doctorId" = d."id"
               JOIN "Hospital" h ON h."id" = a."hospitalId"
               JOIN "Department" dep ON dep."id" = a."departmentId"
               WHERE a."hospitalId" = ANY(%s) AND d."isActive" = TRUE AND h."isActive" = TRUE
               ORDER BY d."fullName"''', (hospital_ids,)
        ).fetchall()
        schedules = conn.execute(
            '''SELECT av."doctorId", av."hospitalId", av."dayOfWeek", av."startTime", av."endTime", av."slotDurationMins"
               FROM "DoctorAvailability" av JOIN "Doctor" d ON d."id" = av."doctorId"
               JOIN "Hospital" h ON h."id" = av."hospitalId"
               WHERE av."hospitalId" = ANY(%s) AND d."isActive" = TRUE AND h."isActive" = TRUE AND av."isBlocked" = FALSE
               ORDER BY av."dayOfWeek", av."startTime"''', (hospital_ids,)
        ).fetchall()
    documents: list[dict[str, Any]] = []
    for hospital in hospitals:
        documents.append({"kind": "hospital", "hospitalId": hospital["id"], "text": "Hospital: " + ". ".join(str(v) for v in [hospital["name"], hospital["address"], hospital["city"], hospital["state"], hospital["description"] or ""] if v)})
    for department in departments:
        documents.append({"kind": "department", "hospitalId": department["hospitalId"], "text": f'Department: {department["name"]}. {department["description"] or ""}'})
    for doctor in doctors:
        documents.append({"kind": "doctor", "hospitalId": doctor["hospitalId"], "doctorId": doctor["id"], "departmentId": doctor["departmentId"], "departmentName": doctor["departmentName"], "text": f'Doctor: {doctor["fullName"]}, {doctor["specialization"]}, {doctor["qualifications"]}, {doctor["experienceYears"]} years experience. Fee {doctor["consultationFee"]}. Languages: {", ".join(doctor["languages"] or [])}. {doctor["bio"] or ""}. Department: {doctor["departmentName"]}.'})
    for schedule in schedules:
        documents.append({"kind": "availability", "hospitalId": schedule["hospitalId"], "doctorId": schedule["doctorId"], "text": f'Availability: {schedule["dayOfWeek"]} {schedule["startTime"]} to {schedule["endTime"]}, {schedule["slotDurationMins"]} minutes per consultation.'})
    return documents


def patient_can_cancel(patient_id: str, appointment_id: str) -> bool:
    with connection() as conn:
        row = conn.execute(
            '''SELECT 1 FROM "Appointment" ap
                 LEFT JOIN "Queue" q ON q."appointmentId" = ap."id"
                 WHERE ap."id" = %s AND ap."patientId" = %s
                   AND ap."status" IN ('CONFIRMED', 'IN_QUEUE')
                   AND (q."id" IS NULL OR q."status" = 'WAITING')''', (appointment_id, patient_id)
        ).fetchone()
    return row is not None


def booking_slot_available(doctor_id: str, hospital_id: str, department_id: str, slot_date: date, start_time: str) -> bool:
    weekday = slot_date.strftime("%A").upper()
    with connection() as conn:
        schedule = conn.execute(
            '''SELECT av."slotDurationMins", av."maxPatientsPerSlot", av."endTime"
               FROM "DoctorAvailability" av
               JOIN "DoctorHospitalAffiliation" a ON a."doctorId" = av."doctorId" AND a."hospitalId" = av."hospitalId"
               JOIN "Doctor" d ON d."id" = av."doctorId"
               JOIN "Hospital" h ON h."id" = av."hospitalId"
               WHERE av."doctorId" = %s AND av."hospitalId" = %s AND a."departmentId" = %s
                 AND d."isActive" = TRUE AND h."isActive" = TRUE AND av."isBlocked" = FALSE
                 AND av."blockedDate" IS NULL AND av."dayOfWeek" = %s::"DayOfWeek"
                 AND av."startTime"::time <= %s::time AND av."endTime"::time > %s::time
               ORDER BY av."startTime" LIMIT 1''', (doctor_id, hospital_id, department_id, weekday, start_time, start_time)
        ).fetchone()
        if not schedule:
            return False
        duration = int(schedule["slotDurationMins"])
        start_minute = int(start_time[:2]) * 60 + int(start_time[3:])
        end_minute = start_minute + duration
        if end_minute > 1439:
            return False
        end_time = f"{end_minute // 60:02}:{end_minute % 60:02}"
        schedule_start = conn.execute(
            '''SELECT 1 FROM "DoctorAvailability" av
               WHERE av."doctorId" = %s AND av."hospitalId" = %s AND av."dayOfWeek" = %s::"DayOfWeek"
                 AND av."isBlocked" = FALSE AND av."blockedDate" IS NULL
                 AND av."startTime"::time <= %s::time AND av."endTime"::time >= %s::time
                 AND MOD(EXTRACT(EPOCH FROM (%s::time - av."startTime"::time))::int / 60, av."slotDurationMins") = 0
                 AND av."slotDurationMins" = %s LIMIT 1''', (doctor_id, hospital_id, weekday, start_time, end_time, start_time, duration)
        ).fetchone()
        if not schedule_start:
            return False
        blocked = conn.execute(
            '''SELECT 1 FROM "DoctorAvailability" WHERE "doctorId" = %s AND "hospitalId" = %s
                 AND "isBlocked" = TRUE AND "blockedDate" = %s AND "startTime"::time < %s::time
                 AND "endTime"::time > %s::time LIMIT 1''', (doctor_id, hospital_id, slot_date, end_time, start_time)
        ).fetchone()
        if blocked:
            return False
        booked = conn.execute(
            '''SELECT COUNT(*)::int AS count FROM "Appointment" WHERE "doctorId" = %s AND "hospitalId" = %s
                 AND "appointmentDate" = %s AND "slotStartTime" = %s AND "status" <> 'CANCELLED''',
            (doctor_id, hospital_id, slot_date, start_time),
        ).fetchone()["count"]
    return booked < int(schedule["maxPatientsPerSlot"])
