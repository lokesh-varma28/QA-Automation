# AutoQA AI Service

Django + Django REST Framework service for AutoQA test planning, page analysis, and bug detection.

## Project Structure

- `config/` — Django project settings, root URL routing, and health endpoint
- `planner/` — Test plan generation (`POST /api/v1/planner/plan/`)
- `analyzer/` — Page & DOM analysis module (scaffolded)
- `bug_detection/` — Autonomous bug detection module (scaffolded)

> External database (Cloud PostgreSQL) and Redis connections are intentionally deferred and not configured yet.

## Prerequisites

- Python 3.14+ (verified on Python 3.14.6)

## Local Setup (Windows PowerShell)

```powershell
cd services/ai-service

# Create virtual environment if not already present
python -m venv .venv

# Activate virtual environment
.\.venv\Scripts\Activate.ps1

# Install dependencies
pip install -r requirements.txt
```

## Verification & Running Locally

```powershell
# Django system checks
python manage.py check

# Run unit & API tests
python manage.py test

# Start development server on port 8000
python manage.py runserver 8000
```

## API Endpoints

### `GET /api/v1/health/`

Returns service health status:

```json
{
  "success": true,
  "application": "AutoQA",
  "service": "ai-service",
  "status": "healthy",
  "version": "1.0.0",
  "timestamp": "2026-11-27T17:15:00+00:00"
}
```

### `POST /api/v1/planner/plan/`

Generates a deterministic baseline test plan for a target URL.

Request body:

```json
{
  "target_url": "https://example.com",
  "goal": "Verify user login flow",
  "max_steps": 5
}
```

- `target_url` (or `url` alias): required valid URL
- `goal`: optional string (defaults to `"Verify core user journeys and page health"`)
- `max_steps`: optional integer between `1` and `20` (defaults to `5`)
