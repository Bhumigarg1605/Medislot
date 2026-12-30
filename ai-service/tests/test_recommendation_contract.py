"""Exercise FastAPI serialization against the backend's Zod response schema."""

import asyncio
import json
import math
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ai-service"))

from app.routers import recommendations  # noqa: E402
from app.schemas import RecommendDoctorsRequest  # noqa: E402
from app.services import recommender  # noqa: E402
from app.services.medical_knowledge import SPECIALTIES  # noqa: E402
from app.services.nlp import analyze_concern, has_red_flag, semantic_scores  # noqa: E402

app = FastAPI()
app.include_router(recommendations.router)


async def request_recommendations(payload: dict) -> dict:
    body = json.dumps(payload).encode()
    messages = []
    received = False

    async def receive():
        nonlocal received
        if received:
            return {"type": "http.disconnect"}
        received = True
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(message):
        messages.append(message)

    await app({
        "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1", "method": "POST", "scheme": "http",
        "path": "/recommend-doctors", "raw_path": b"/recommend-doctors",
        "query_string": b"", "root_path": "", "headers": [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 1234), "server": ("test", 80),
    }, receive, send)
    status = next(message["status"] for message in messages if message["type"] == "http.response.start")
    if status != 200:
        raise AssertionError(f"Unexpected HTTP status {status}: {messages}")
    return json.loads(b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body"))


def check_backend_schema(response: dict) -> None:
    script = """
      const { recommendationResponseSchema } = require(process.argv[1]);
      const value = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
      const result = recommendationResponseSchema.safeParse(value);
      if (!result.success) { console.error(JSON.stringify(result.error.issues)); process.exitCode = 1; }
    """
    result = subprocess.run(
        ["node", "-e", script, str(ROOT / "backend/src/schemas/aiResponses.js")],
        input=json.dumps(response, allow_nan=False), text=True, capture_output=True, check=False,
    )
    if result.returncode:
        raise AssertionError(result.stderr)


class RecommendationContractTest(unittest.TestCase):
    def test_catalog_covers_seeded_departments(self):
        result = subprocess.run(
            ["node", "-e", "console.log(JSON.stringify(require(process.argv[1]).standardDepartments.map(d => d.name)))",
             str(ROOT / "backend/src/data/standardDepartments.js")],
            text=True, capture_output=True, check=True,
        )
        seeded = set(json.loads(result.stdout))
        catalog = {specialty.name for specialty in SPECIALTIES}
        self.assertFalse(seeded - catalog, f"Missing seeded departments: {seeded - catalog}")
        for name in seeded:
            with self.subTest(department=name):
                self.assertIn(name, [match.name for match in analyze_concern(name).matches])

    def test_everyday_queries_match_and_pass_backend_schema(self):
        cases = {
            "eyes": "Ophthalmology",
            "eye testing": "Ophthalmology",
            "blurry vision": "Ophthalmology",
            "my eyes are blurry": "Ophthalmology",
            "sugar check": "Endocrinology",
            "diabetis checkup": "Endocrinology",
            "loose motions": "Gastroenterology",
            "gas and acidity": "Gastroenterology",
            "BP check": "Cardiology",
            "heart racing": "Cardiology",
            "skin pimples": "Dermatology",
            "ear wax removal": "Otorhinolaryngology (ENT)",
            "knee swelling": "Orthopedics",
            "pain in my knee": "Orthopedics",
            "my shoulder hurts": "Orthopedics",
            "baby fever": "Pediatrics",
            "period pain": "Obstetrics & Gynecology (OB-GYN)",
            "migrane": "Neurology",
            "panic attacks": "Psychiatry",
            "chronic cough": "Respiratory Medicine (Pulmonology)",
            "high creatinine": "Nephrology",
            "burning urination": "Urology",
            "painful urination": "Urology",
            "low platelets": "Hematology",
            "hernia": "General Surgery",
            "pre anesthesia check": "Anesthesiology",
            "MRI scan": "Radiodiagnosis (Radiology)",
            "radiotherapy planning": "Radiation Oncology",
            "rehab consultation": "Physical Medicine & Rehabilitation",
            "PET scan": "Nuclear Medicine",
            "blood transfusion": "Transfusion Medicine",
            "hospice support": "Palliative Medicine",
            "frailty": "Geriatrics",
            "sports injury": "Sports Medicine",
            "family doctor": "Family Medicine",
            "child hernia": "Pediatric Surgery",
            "heart surgery consultation": "Cardiothoracic & Vascular Surgery (CTVS)",
            "scar revision": "Plastic & Reconstructive Surgery",
            "cancer surgery": "Surgical Oncology",
            "dental checkup": "Dentistry",
            "physio session": "Physiotherapy",
            "blood culture": "Microbiology",
            "biopsy report": "Pathology",
        }
        for concern, expected in cases.items():
            with self.subTest(concern=concern):
                doctors = [
                    {"id": "matching", "specialization": expected, "departments": [{"name": expected}],
                     "experienceYears": 10, "availabilitySummary": [{"dayOfWeek": "MONDAY"}]},
                    {"id": "unrelated", "specialization": "Anatomy", "departments": [{"name": "Anatomy"}],
                     "experienceYears": 25, "availabilitySummary": [{"dayOfWeek": "MONDAY"}]},
                ]
                with patch.object(recommendations, "active_hospital_exists", return_value=True), \
                     patch.object(recommendations, "load_hospital_doctors", return_value=doctors):
                    response = asyncio.run(request_recommendations({
                        "concernText": concern, "hospitalId": "test-hospital", "bookingType": "ONLINE",
                        "doctors": [{"id": doctor["id"]} for doctor in doctors],
                    }))
                check_backend_schema(response)
                self.assertFalse(response["isEmergency"])
                self.assertIn(expected, response["detectedDepartments"])
                self.assertEqual(response["recommendations"][0]["doctor"]["id"], "matching")
                self.assertGreaterEqual(response["recommendations"][0]["score"], 75)
                self.assertNotIn("unrelated", [row["doctor"]["id"] for row in response["recommendations"]])

    def test_general_fallback_and_emergencies(self):
        doctors = [
            {"id": "general", "specialization": "General Medicine", "departments": [{"name": "General Medicine"}]},
            {"id": "eye", "specialization": "Ophthalmology", "departments": [{"name": "Ophthalmology"}]},
        ]
        with patch.object(recommendations, "active_hospital_exists", return_value=True), \
             patch.object(recommendations, "load_hospital_doctors", return_value=doctors):
            for concern in ("I feel unwell and tired", "headache and knee pain", "something feels wrong"):
                with self.subTest(concern=concern):
                    response = asyncio.run(request_recommendations({
                        "concernText": concern, "hospitalId": "test-hospital",
                        "doctors": [{"id": doctor["id"]} for doctor in doctors],
                    }))
                    check_backend_schema(response)
                    self.assertEqual(response["recommendations"][0]["doctor"]["id"], "general")
                    self.assertTrue(any("General Medicine" in reason for reason in response["recommendations"][0]["reasons"]))
            for concern in ("severe chest pain", "I can't breathe", "face drooping and slurred speech",
                            "heavy bleeding", "unconscious", "sudden severe headache"):
                with self.subTest(concern=concern):
                    response = asyncio.run(request_recommendations({
                        "concernText": concern, "hospitalId": "test-hospital", "doctors": [],
                    }))
                    check_backend_schema(response)
                    self.assertTrue(response["isEmergency"])
                    self.assertTrue(response["emergencyNotice"])
                    self.assertEqual(response["recommendations"], [])
        self.assertFalse(has_red_flag("no chest pain but eye testing"))
        self.assertTrue(has_red_flag("I have no idea why chest pain started"))
        self.assertTrue(has_red_flag("not only chest pain but difficulty breathing"))

    def test_empty_tfidf_and_unrelated_specialties(self):
        self.assertEqual(semantic_scores("", ["", "!!!"]), [0.0, 0.0])
        self.assertEqual(recommender.recommend_doctors("eye testing", [
            {"id": "heart", "specialization": "Cardiology", "experienceYears": 30},
        ], None, None), [])

    def test_empty_and_punctuation_only_concerns_are_rejected(self):
        for concern in ("", "   ", "!!!", "___"):
            with self.subTest(concern=concern), self.assertRaises(ValidationError):
                RecommendDoctorsRequest.model_validate({
                    "concernText": concern, "hospitalId": "test-hospital", "doctors": [],
                })

    def test_serialized_responses_match_backend(self):
        doctor = {
            "id": "test-doctor", "doctorCode": "DOC-TEST", "fullName": "Test Doctor",
            "specialization": "General Medicine", "qualifications": "MBBS", "experienceYears": 8,
            "consultationFee": 500, "languages": ["English"], "bio": None,
            "departments": [{"id": "test-department", "name": "General Medicine"}],
            "availabilitySummary": [{"dayOfWeek": "MONDAY"}], "currentWaitMins": 0,
        }
        with patch.object(recommendations, "active_hospital_exists", return_value=True), \
             patch.object(recommendations, "load_hospital_doctors", return_value=[doctor]):
            for booking_type in ("OFFLINE", "ONLINE"):
                for concern in ("routine cough", "chest pain"):
                    with self.subTest(booking_type=booking_type, concern=concern):
                        response = asyncio.run(request_recommendations({
                            "concernText": concern, "hospitalId": "test-hospital", "bookingType": booking_type,
                            "doctors": [{"id": "test-doctor"}],
                        }))
                        self.assertEqual(response["bookingType"], booking_type)
                        self.assertNotIn(None, (response.get("emergencyNotice"),) if response["isEmergency"] else ())
                        if not response["isEmergency"]:
                            self.assertNotIn("emergencyNotice", response)
                            self.assertTrue(math.isfinite(response["recommendations"][0]["score"]))
                        check_backend_schema(response)

    def test_nonfinite_scoring_inputs_are_normalized(self):
        doctor = {"id": "test-doctor", "specialization": "General Medicine",
                  "experienceYears": float("inf"), "consultationFee": float("nan"),
                  "currentWaitMins": float("inf"), "currentQueueLength": float("nan")}
        with patch.object(recommender, "semantic_scores", return_value=[float("nan")]):
            result = recommender.recommend_doctors("routine cough", [doctor], None, None)
        json.dumps(result, allow_nan=False)
        self.assertTrue(math.isfinite(result[0]["score"]))


if __name__ == "__main__":
    unittest.main()
