# MediSlot

MediSlot is a React/Vite frontend, Express/Prisma API, PostgreSQL database, and FastAPI AI service. The repository contains no demo accounts or seeded clinical records. The sole seed operation can create the initial administrator from explicitly configured environment variables.

## Requirements

- Node.js 20 or newer and npm
- Docker with Docker Compose, or an available PostgreSQL 14+ server
- Python 3.10 or newer

## Install and configure

From the repository root:

```sh
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
cp ai-service/.env.example ai-service/.env
npm install
python3 -m venv ai-service/.venv
. ai-service/.venv/bin/activate
pip install -r ai-service/requirements.txt
```

Edit `backend/.env`: set a unique `JWT_SECRET` of at least 32 characters and set SMTP credentials for email delivery. For the local Compose database, `DATABASE_URL` must use the same password as `POSTGRES_PASSWORD` in the root `.env` (or the Compose default shown in the example). Set `ADMIN_EMAIL` and a unique `ADMIN_PASSWORD` of at least 12 characters only when creating the initial admin. These credentials are never committed.

## Start PostgreSQL

Option A, Docker Compose (run from root):

```sh
docker compose up -d postgres
```

Option B, existing PostgreSQL: create a database and user, then point `DATABASE_URL` in `backend/.env` at them. PostgreSQL must be reachable before applying migrations.

## Migrate and seed

```sh
npm run db:generate
npm --workspace backend run db:migrate -- --name init
npm run db:seed
```

The seed is safe to rerun: it leaves an existing admin unchanged and creates no other records. Never commit `.env` files.

## Run locally

In separate terminal windows, from the repository root:

```sh
npm run dev:backend
npm run dev:frontend
```

Start the AI service in another terminal:

```sh
. ai-service/.venv/bin/activate
uvicorn app.main:app --app-dir ai-service --host 0.0.0.0 --port 8000 --reload
```

Frontend: `http://localhost:5173`; API health: `http://localhost:4000/api/health`; AI health: `http://localhost:8000/health`.

## Authentication API

- `POST /api/auth/patient/register` creates a patient account and returns a bearer token with a sanitized profile.
- `POST /api/auth/patient/login`, `POST /api/auth/doctor/login`, and `POST /api/auth/admin/login` issue bearer tokens. Doctor login accepts `email` or `doctorCode` (also supported as `identifier`) with `password`; doctor registration is intentionally absent.
- `GET /api/auth/me` requires `Authorization: Bearer <token>`. `verifyToken` and `requireRole([...])` are exported from `backend/src/middleware/auth.js` for protected routes.
- `POST /api/auth/forgot-password` accepts `{ "email": "...", "role": "PATIENT" | "DOCTOR" }`; `POST /api/auth/reset-password` accepts `{ "token": "...", "role": "PATIENT" | "DOCTOR", "newPassword": "..." }`. SMTP must be configured for delivery. Reset tokens expire after 15 minutes and only their SHA-256 hashes are stored.

All auth passwords require at least 12 characters and are hashed with bcrypt using 12 salt rounds. Auth and reset endpoints have separate rate limits.

## Platform and discovery API

All admin endpoints require an admin bearer token. `POST /api/admin/hospitals`, `GET /api/admin/hospitals`, `PUT /api/admin/hospitals/:id`, and `DELETE /api/admin/hospitals/:id` manage hospitals. Departments use `POST|GET /api/admin/hospitals/:hospitalId/departments` and `DELETE /api/admin/departments/:id`. Admin doctor management uses `POST|GET /api/admin/doctors`, `PUT /api/admin/doctors/:id`, and `PATCH /api/admin/doctors/:id/status`. `GET /api/admin/overview` and `GET /api/admin/appointments` provide platform counts and appointment monitoring. Doctor creation makes a random `DOC-<year>-<4 digits>` ID and emails a one-use password setup link; SMTP must be configured.

Public discovery is available at `GET /api/hospitals/nearby?lat=<lat>&lng=<lng>&radiusKm=<km>&search=<query>` (coordinates are optional when `search` is provided) and `GET /api/hospitals/:id`. Nearby distance is computed with the Haversine formula in PostgreSQL.

Doctor endpoints require a doctor bearer token: `GET|PUT /api/doctor/profile`, `GET|POST /api/doctor/availability`, `PUT|DELETE /api/doctor/availability/:id`, `GET /api/doctor/appointments?date=YYYY-MM-DD`, and `PATCH /api/doctor/appointments/:id/status`. Completing an appointment requires `actualDurationMins`; it records consultation history and recalculates the remaining queue. Patients can book a slot with `POST /api/appointments` using `doctorId`, `hospitalId`, `departmentId`, `appointmentDate`, `slotStartTime`, and optional `concernText`.

Socket.IO uses the same bearer JWT in the connection auth object, for example `{ auth: { token } }`. Clients may request `subscribe:queue` with `{ doctorId, date: "YYYY-MM-DD" }` or `subscribe:appointment` with the appointment ID; room membership is checked against the authenticated account. Queue rooms are named `queue:<doctorId>:<date>` and appointment rooms `appointment:<appointmentId>`. Events include `booking:created`, `queue:update`, and `appointment:update`.

After changing backend dependencies, run `npm install` from the repository root to synchronize the workspace lockfile.

## AI proxy and appointment API

All `/api/ai/*` routes require a bearer token. `POST /api/ai/recommend-doctors` accepts `{ "hospitalId", "concernText", "preferredLanguage?", "maxFee?" }`; Node loads every active affiliated doctor and forwards the live records. `POST /api/ai/rank-slots` accepts `{ "doctorId", "date": "YYYY-MM-DD", "hospitalId?", "preferredTime?" }`; Node builds slots and supplies current appointments, queue length, and consultation history. `POST /api/ai/chat` accepts `{ "message", "selectedHospitalId?", "sessionContext?", "liveBackendData?" }`.

`POST /api/appointments` is patient-only and atomically validates availability/capacity, creates a confirmed appointment, daily doctor queue token, and notification. Email sends happen after commit; an SMTP failure does not roll back a valid booking. Queue labels are returned and broadcast as `A-001`, `A-002`, and so on. `GET /api/appointments/my` returns the authenticated patient's past and upcoming appointments; `GET /api/appointments/:id` is limited to the patient, assigned doctor, or admin. Patients can cancel confirmed or waiting appointments with `PATCH /api/appointments/:id/cancel`; cancellation is unavailable after a doctor starts consultation or completes the appointment. Rescheduling uses `PATCH /api/appointments/:id/reschedule` with `hospitalId`, `departmentId`, `appointmentDate`, and `slotStartTime`. `GET /api/notifications` lists the authenticated user's notifications, and `PATCH /api/notifications/:id/read` marks one as read.

## AI service database and endpoints

The AI service opens read-only PostgreSQL connections to the same database used by the backend. Create a separate least-privilege role and put its connection string in `ai-service/.env` (do not reuse an application superuser in production). For the local Compose database, connect with `docker compose exec postgres psql -U medislot -d medislot` and run the following after replacing the password:

```sql
CREATE ROLE medislot_ai LOGIN PASSWORD 'replace-with-a-unique-password';
GRANT CONNECT ON DATABASE medislot TO medislot_ai;
GRANT USAGE ON SCHEMA public TO medislot_ai;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO medislot_ai;
ALTER DEFAULT PRIVILEGES FOR ROLE medislot IN SCHEMA public GRANT SELECT ON TABLES TO medislot_ai;
```

`POST /recommend-doctors` verifies every supplied doctor ID is active and affiliated with the selected active hospital. `POST /rank-slots` validates proposed slots against live availability, blocked dates, appointments, queues, and consultation history; the request's structured appointment/history fields are accepted for compatibility, while database records remain authoritative. `POST /assistant/chat` retrieves current active hospitals, departments, doctors, and recurring availability from PostgreSQL.

Run the service on port 8000 from the repository root:

```sh
python3 -m venv ai-service/.venv
. ai-service/.venv/bin/activate
pip install -r ai-service/requirements.txt
python -m spacy download en_core_web_sm
uvicorn app.main:app --app-dir ai-service --host 0.0.0.0 --port 8000
```

The first semantic request loads `all-MiniLM-L6-v2`; allow the model to be present in the Hugging Face cache or allow outbound access for its initial download. `/health` checks PostgreSQL connectivity. The assistant only proposes actions; the frontend must get explicit confirmation and send the action to the authenticated Node API.

## Environment variables

- `backend/.env`: `DATABASE_URL`, `JWT_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, optional `SMTP_FROM`, `FRONTEND_URL`, `AI_SERVICE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `PORT`.
- `frontend/.env`: `VITE_API_URL` and `VITE_SOCKET_URL`. Defaults point to `http://localhost:4000/api` and `http://localhost:4000`.
- `ai-service/.env`: read-only `DATABASE_URL`, `AI_SERVICE_URL`, and optional `SPACY_MODEL` / `SENTENCE_TRANSFORMER_MODEL`.


## Frontend

The Vite frontend includes patient registration/login, protected patient/doctor/admin routes, nearby hospital discovery, hospital detail and booking flows, live queue views, AI assistant confirmations, doctor profile/availability tools, admin management screens, and notification controls. Copy `frontend/.env.example` to `frontend/.env`, then run `npm install` from the repository root and `npm run dev:frontend`. The frontend expects the Node API at `http://localhost:4000` by default and uses the same origin for Socket.IO.
