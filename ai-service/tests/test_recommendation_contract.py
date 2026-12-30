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

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "ai-service"))

from app.routers import recommendations  # noqa: E402
from app.services import recommender  # noqa: E402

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
        doctor = {"id": "test-doctor", "experienceYears": float("inf"), "consultationFee": float("nan"),
                  "currentWaitMins": float("inf"), "currentQueueLength": float("nan")}
        with patch.object(recommender, "semantic_scores", return_value=[float("nan")]):
            result = recommender.recommend_doctors("routine cough", [doctor], None, None)
        json.dumps(result, allow_nan=False)
        self.assertTrue(math.isfinite(result[0]["score"]))


if __name__ == "__main__":
    unittest.main()
