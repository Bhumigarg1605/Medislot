from __future__ import annotations

import re
from datetime import date
from statistics import median
from typing import Any

import numpy as np

TIME_PATTERN = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


def minutes(value: str) -> int:
    hours, mins = map(int, value.split(":"))
    return hours * 60 + mins


def format_workload(wait_mins: int, slot_duration: int) -> str:
    ratio = wait_mins / max(1, slot_duration)
    if ratio <= 1:
        return "Low"
    if ratio <= 3:
        return "Moderate"
    return "High"


def predict_consultation_durations(history: list[dict[str, Any]], features: list[list[float]], schedule_durations: list[int]) -> tuple[list[int], str]:
    usable = []
    for row in history:
        try:
            recorded = row["recordedAt"]
            if hasattr(recorded, "hour"):
                hour, weekday = float(recorded.hour), float(recorded.weekday())
            else:
                from datetime import datetime
                parsed = datetime.fromisoformat(str(recorded).replace("Z", "+00:00"))
                hour, weekday = float(parsed.hour), float(parsed.weekday())
            duration = float(row["actualDurationMins"])
            queue = float(row.get("queueLengthAtStart") or 0)
            if 1 <= duration <= 600:
                usable.append(([queue, hour, weekday], duration))
        except (KeyError, TypeError, ValueError):
            continue
    targets = [int(round(target)) for _, target in usable]
    if len(usable) >= 20:
        from sklearn.ensemble import GradientBoostingRegressor
        model = GradientBoostingRegressor(random_state=17, n_estimators=100, max_depth=2, loss="huber")
        model.fit(np.asarray([features for features, _ in usable]), np.asarray([target for _, target in usable]))
        label = "gradient_boosting"
    elif len(usable) >= 8:
        from sklearn.ensemble import RandomForestRegressor
        model = RandomForestRegressor(random_state=17, n_estimators=120, min_samples_leaf=2, n_jobs=1)
        model.fit(np.asarray([features for features, _ in usable]), np.asarray([target for _, target in usable]))
        label = "random_forest"
    elif targets:
        estimate = int(round(median(targets)))
        return [max(1, estimate) for _ in features], "historical_median_fallback"
    else:
        if not schedule_durations:
            raise ValueError("Live schedule duration is required for a no-history fallback")
        estimate = max(1, int(round(median(schedule_durations))))
        return [estimate for _ in features], "schedule_duration_fallback"
    predictions = np.clip(model.predict(np.asarray(features)), 1, 600)
    return [int(round(value)) for value in predictions], label


def rank_slots(
    requested_slots: list[dict[str, Any]],
    schedules: list[dict[str, Any]],
    blocked: list[dict[str, Any]],
    appointments: list[dict[str, Any]],
    queue_counts: dict[str, int],
    history: list[dict[str, Any]],
    slot_date: date,
    preferred_time: str | None,
) -> tuple[list[dict[str, Any]], str]:
    canonical: dict[tuple[str, str, str], dict[str, Any]] = {}
    durations: list[int] = []
    for schedule in schedules:
        duration = int(schedule["slotDurationMins"])
        durations.append(duration)
        start, end = minutes(str(schedule["startTime"])), minutes(str(schedule["endTime"]))
        cursor = start
        while cursor + duration <= end:
            slot_start = f"{cursor // 60:02}:{cursor % 60:02}"
            slot_end = f"{(cursor + duration) // 60:02}:{(cursor + duration) % 60:02}"
            canonical[(schedule["hospitalId"], slot_start, slot_end)] = {"hospitalId": schedule["hospitalId"], "startTime": slot_start, "endTime": slot_end, "slotDurationMins": duration, "maxPatientsPerSlot": int(schedule["maxPatientsPerSlot"])}
            cursor += duration
    slots: list[dict[str, Any]] = []
    for requested in requested_slots:
        start, end = requested.get("startTime"), requested.get("endTime")
        if not isinstance(start, str) or not isinstance(end, str) or not TIME_PATTERN.fullmatch(start) or not TIME_PATTERN.fullmatch(end):
            continue
        matches = [slot for (hospital_id, slot_start, slot_end), slot in canonical.items()
                   if slot_start == start and slot_end == end and (requested.get("hospitalId") is None or requested.get("hospitalId") == hospital_id)]
        for slot in matches:
            overlaps_block = any(
                block["hospitalId"] == slot["hospitalId"]
                and minutes(str(block["startTime"])) < minutes(slot["endTime"])
                and minutes(str(block["endTime"])) > minutes(slot["startTime"])
                for block in blocked
            )
            if overlaps_block:
                continue
            booked = sum(1 for appointment in appointments
                         if str(appointment["slotStartTime"]) == slot["startTime"])
            if booked >= slot["maxPatientsPerSlot"]:
                continue
            key = (slot["hospitalId"], slot["startTime"], slot["endTime"])
            if not any((item["hospitalId"], item["startTime"], item["endTime"]) == key for item in slots):
                slots.append(slot)
    if not slots:
        return [], "no_available_slots"

    preference_minutes = minutes(preferred_time) if preferred_time and TIME_PATTERN.fullmatch(preferred_time) else None
    features: list[list[float]] = []
    queue_ahead: list[int] = []
    for slot in slots:
        prior_confirmed = sum(1 for appointment in appointments
                              if str(appointment["slotStartTime"]) < slot["startTime"]
                              and appointment["status"] in {"PENDING", "CONFIRMED"})
        ahead = int(queue_counts.get(slot["hospitalId"], 0)) + prior_confirmed
        queue_ahead.append(ahead)
        features.append([float(ahead), float(minutes(slot["startTime"]) // 60), float(slot_date.weekday())])
    predicted_durations, model_name = predict_consultation_durations(history, features, durations)
    predicted_waits = [max(0, ahead * duration) for ahead, duration in zip(queue_ahead, predicted_durations)]
    max_wait = max(predicted_waits, default=0)
    max_deviation = max((abs(minutes(slot["startTime"]) - preference_minutes) for slot in slots), default=0) if preference_minutes is not None else 0
    ranked = []
    for slot, wait, consult_mins in zip(slots, predicted_waits, predicted_durations):
        label = format_workload(wait, slot["slotDurationMins"])
        workload_cost = {"Low": 0.0, "Moderate": 0.5, "High": 1.0}[label]
        wait_cost = wait / max(1, max_wait)
        time_cost = (abs(minutes(slot["startTime"]) - preference_minutes) / max(1, max_deviation)) if preference_minutes is not None else 0.0
        objective = 0.65 * wait_cost + 0.20 * workload_cost + 0.15 * time_cost
        ranked.append({
            "hospitalId": slot["hospitalId"], "startTime": slot["startTime"], "endTime": slot["endTime"],
            "predictedWaitMins": int(wait), "predictedConsultationMins": int(consult_mins),
            "workloadLabel": label, "objectiveScore": round(objective, 4), "recommended": False,
        })
    ranked.sort(key=lambda row: (row["objectiveScore"], row["startTime"], row["hospitalId"]))
    if ranked:
        ranked[0]["recommended"] = True
    return ranked, model_name
