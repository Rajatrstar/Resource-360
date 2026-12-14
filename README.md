# Resource360

Resource capacity, allocation and utilization management platform. This repository contains the first executable application foundation and Stage 1 architecture deliverables.

## Stack
- React + Vite frontend
- FastAPI backend
- SQLAlchemy 2 + PostgreSQL
- openpyxl Excel migration preview/commit
- HMAC-signed JWT authentication, PBKDF2 password hashing and server-side role checks

## Database
Data can live in PostgreSQL / Azure SQL (`DB_BACKEND=sql`) or MongoDB Atlas (`DB_BACKEND=mongo`), with no code change. See [docs/DATABASE_BACKENDS.md](docs/DATABASE_BACKENDS.md) for how it works and how to switch.

## Local setup

### 1. PostgreSQL
Create a database and user, for example:

```sql
CREATE USER resource360 WITH PASSWORD 'replace-this-password';
CREATE DATABASE resource360 OWNER resource360;
```

### 2. Backend

```bash
cd backend
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
```

Set environment variables (or create `backend/.env`):

```env
DATABASE_URL=postgresql+psycopg://resource360:replace-this-password@localhost:5432/resource360
JWT_SECRET=replace-with-a-long-random-secret
R360_ADMIN_EMAIL=admin@resource360.local
R360_ADMIN_PASSWORD=replace-with-a-strong-password
```

Initialize schema and seed an initial administrator:

```bash
python seed.py
uvicorn app.main:app --reload --port 8000
```

API docs: http://localhost:8000/docs

### 3. Frontend

```bash
cd ../frontend
npm install
npm run dev
```

Open http://localhost:5173. Set `VITE_API_URL` if the API is not at `http://localhost:8000`.

## Excel migration

Always preview first:

```bash
cd backend
python import_excel.py "/path/to/ResourceHeatMap-Project.xlsx" --report migration-preview.json
```

Review the generated JSON report and its `issues` list. Commit only after the preview is accepted:

```bash
python import_excel.py "/path/to/ResourceHeatMap-Project.xlsx" --commit --report migration-preview.json
```

The import is additive and idempotent for the current unique keys. It does not silently resolve ambiguous people, create actual hours, or infer missing contractual commitments.

## Tests

```bash
cd backend
pytest -q
```

## Important implementation status

This is an executable foundation, not yet a production-complete replacement. Current working areas: PostgreSQL-backed schema, JWT login, role-checked weekly allocation write API (Delivery Manager (assigned client/project portfolio) and Resource Manager only), centralized weekly calculations, heat-map API/UI, project contribution drill-down, CSV heat-map export, Excel preview/commit utility, Alembic baseline, and calculation tests.

Not yet complete: full CRUD screens for all master data, Delivery Manager portfolio scoping, actual-hours manual/import workflows, full planner editing UX, notifications, audit history UI, advanced reporting, database migration history via Alembic, full import exception resolution UI, integration tests, deployment manifests, backup/restore automation, SSO and production security review. Do not deploy with default secrets or sample credentials.
