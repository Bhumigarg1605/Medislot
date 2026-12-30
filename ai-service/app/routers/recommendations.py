from fastapi import APIRouter, HTTPException

from ..db import active_hospital_exists, load_hospital_doctors
from ..schemas import RecommendDoctorsRequest, RecommendDoctorsResponse
from ..services.nlp import analyze_concern, has_red_flag
from ..services.recommender import EMERGENCY_NOTICE, SAFETY_NOTICE, doctor_labels, recommend_doctors

router = APIRouter(tags=["doctor-discovery"])


@router.post("/recommend-doctors", response_model=RecommendDoctorsResponse, response_model_exclude_none=True)
def recommend(request: RecommendDoctorsRequest) -> dict:
    if has_red_flag(request.concernText):
        return {"isEmergency": True, "emergencyNotice": EMERGENCY_NOTICE, "safetyNotice": SAFETY_NOTICE, "bookingType": request.bookingType, "detectedDepartments": [], "recommendations": []}
    if not active_hospital_exists(request.hospitalId):
        raise HTTPException(status_code=404, detail="Participating hospital not found")
    doctor_ids = [reference.resolved_id() for reference in request.doctors]
    if any(not doctor_id for doctor_id in doctor_ids):
        raise HTTPException(status_code=422, detail="Each doctor must include a real database id")
    unique_ids = list(dict.fromkeys(doctor_ids))
    doctors = load_hospital_doctors(request.hospitalId, unique_ids)
    context_by_id = {reference.resolved_id(): reference.model_dump(exclude_none=True) for reference in request.doctors}
    doctors = [{**doctor, **{key: value for key, value in context_by_id.get(doctor['id'], {}).items() if key in {'currentQueueLength', 'averageConsultationMins', 'currentWaitMins'}}} for doctor in doctors]
    found_ids = {doctor["id"] for doctor in doctors}
    missing = [doctor_id for doctor_id in unique_ids if doctor_id not in found_ids]
    if missing:
        raise HTTPException(status_code=422, detail="Every supplied doctor must be active and affiliated with the selected hospital")
    labels = tuple(label for doctor in doctors for label in doctor_labels(doctor))
    analysis = analyze_concern(request.concernText, labels)
    detected = [match.name for match in analysis.matches]
    recommendations = recommend_doctors(request.concernText, doctors, request.preferredLanguage, request.maxFee, request.bookingType, analysis)
    return {"isEmergency": False, "safetyNotice": SAFETY_NOTICE, "hospitalId": request.hospitalId, "bookingType": request.bookingType, "detectedDepartments": detected, "recommendations": recommendations[:5], "dataSource": "live_postgresql"}
