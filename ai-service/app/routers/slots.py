import re
from datetime import date

from fastapi import APIRouter, HTTPException

from ..db import load_slot_context
from ..schemas import RankSlotsRequest
from ..services.slot_ranker import rank_slots

router = APIRouter(tags=["slot-ranking"])
TIME_PATTERN = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


@router.post("/rank-slots")
def rank(request: RankSlotsRequest) -> dict:
    if request.preferredTime and not TIME_PATTERN.fullmatch(request.preferredTime):
        raise HTTPException(status_code=422, detail="preferredTime must use HH:mm")
    context = load_slot_context(request.doctorId, request.date)
    ranked, model = rank_slots(
        requested_slots=[slot.model_dump() for slot in request.availableSlots],
        schedules=context["schedules"], blocked=context["blocked"], appointments=context["appointments"],
        queue_counts=context["queueCounts"], history=context["history"], slot_date=request.date,
        preferred_time=request.preferredTime,
    )
    return {"doctorId": request.doctorId, "date": request.date.isoformat(), "rankedSlots": ranked,
            "model": model, "dataSource": "live_postgresql"}
