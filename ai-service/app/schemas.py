from __future__ import annotations

from datetime import date
from typing import Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, FiniteFloat, field_validator


class DoctorReference(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str | None = None
    doctorId: str | None = None

    @field_validator("doctorId")
    @classmethod
    def doctor_id_not_blank(cls, value: str | None) -> str | None:
        return value.strip() if value else value

    def resolved_id(self) -> str | None:
        value = self.id or self.doctorId
        return value.strip() if value else None


class RecommendDoctorsRequest(BaseModel):
    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    concernText: str = Field(min_length=3, max_length=4000, validation_alias=AliasChoices("concernText", "problem", "symptoms"))
    hospitalId: str = Field(min_length=1)
    bookingType: Literal['ONLINE', 'OFFLINE'] = 'OFFLINE'
    doctors: list[DoctorReference]
    preferredLocation: str | None = Field(default=None, max_length=120)
    city: str | None = Field(default=None, max_length=120)
    preferredLanguage: str | None = Field(default=None, max_length=80)
    maxFee: float | None = Field(default=None, gt=0, allow_inf_nan=False)

    @field_validator("concernText")
    @classmethod
    def meaningful_concern(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 3 or not any(character.isalnum() for character in value):
            raise ValueError("Provide a symptom or concern using words")
        return value


class RecommendedDoctor(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str = Field(min_length=1)


class DoctorRecommendation(BaseModel):
    model_config = ConfigDict(extra="allow")
    doctor: RecommendedDoctor
    score: FiniteFloat
    specialtyRelevance: FiniteFloat
    reasons: list[str]


class RecommendDoctorsResponse(BaseModel):
    model_config = ConfigDict(extra="allow", allow_inf_nan=False)
    isEmergency: bool
    safetyNotice: str
    emergencyNotice: str | None = None
    hospitalId: str | None = None
    bookingType: Literal['ONLINE', 'OFFLINE'] | None = None
    detectedDepartments: list[str]
    recommendations: list[DoctorRecommendation]
    dataSource: str | None = None


class AvailableSlot(BaseModel):
    model_config = ConfigDict(extra="allow")
    startTime: str = Field(validation_alias=AliasChoices("startTime", "slotStartTime"))
    endTime: str = Field(validation_alias=AliasChoices("endTime", "slotEndTime"))
    hospitalId: str | None = None


class RankSlotsRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    doctorId: str = Field(min_length=1)
    date: date
    availableSlots: list[AvailableSlot] = Field(min_length=1, max_length=300)
    existingAppointments: list[dict[str, Any]] = Field(default_factory=list)
    currentQueueLength: int = Field(default=0, ge=0)
    consultationHistory: list[dict[str, Any]] = Field(default_factory=list)
    preferredTime: str | None = None


class AssistantChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=4000)
    sessionContext: dict[str, Any] = Field(default_factory=dict)
    patientId: str | None = None
    selectedHospitalId: str | None = None
    liveBackendData: dict[str, Any] = Field(default_factory=dict)
