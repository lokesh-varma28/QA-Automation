# AutoQA — Autonomous Website Testing Platform

AutoQA is a multi-service web QA automation platform built as a `pnpm` monorepo with a React dashboard, NestJS API gateway, Django AI test planner, and standalone Playwright Chromium automation worker.

## Architecture Overview

| Service | Path | Stack | Port | Role |
| --- | --- | --- | --- | --- |
| Dashboard | `apps/web` | React 19 + TypeScript + Vite | `5173` | Launch test runs, inspect plans, live execution results, and screenshots |
| API Gateway | `services/api` | NestJS 12 + Zod + Axios | `4000` | Public validation, SSRF protection, run lifecycle state, planner & worker orchestration |
| AI Planner | `services/ai-service` | Django + Django REST Framework | `8000` | Deterministic baseline test plan generation (`POST /api/v1/planner/plan/`) |
| Automation Worker | `services/automation-worker` | Node.js + TypeScript + Express + Playwright | `4100` | Async Chromium execution engine with strict SSRF interception and screenshot capture |

> **Milestone 6A Persistence:** PostgreSQL with Prisma ORM is now available for durable test run storage. The API automatically uses PostgreSQL when `DATABASE_URL` is configured, otherwise falls back to in-memory storage (`InMemoryTestRunsRepository`). Redis/BullMQ job queuing remains in later milestones. See [Database Setup Guide](docs/database-setup.md) for configuration details.

---

## Prerequisites

- **Node.js** `>= 24` (verified on `v24.18.0`)
- **pnpm** `>= 10` (verified on `v12.23.0`)
- **Python** `>= 3.12` (verified on `Python 3.14.6`)
- **Playwright Chromium** installed locally (`pnpm --dir services/automation-worker exec playwright install chromium`)

---

## Quick Start (Windows PowerShell)

### 1. Install Dependencies

```powershell
# Workspace JS/TS dependencies
pnpm install

# Install Playwright Chromium browser (no Docker required)
pnpm --dir services/automation-worker exec playwright install chromium

# Python virtual environment for Django AI service
cd services/ai-service
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
cd ..\..
```

### 2. Configure Environment

Copy `.env.example` to `.env` (and optionally `apps/web/.env.example` to `apps/web/.env`) and set a strong `WORKER_SHARED_SECRET` when running outside local dev.

### 3. Start All Services (4 Terminals)

**Terminal 1 — Django AI Planner (`http://127.0.0.1:8000`)**
```powershell
cd services/ai-service
.\.venv\Scripts\python.exe manage.py runserver 8000
```

**Terminal 2 — Playwright Automation Worker (`http://127.0.0.1:4100`)**
```powershell
pnpm dev:worker
```

**Terminal 3 — NestJS API Gateway (`http://localhost:4000/api/v1`)**
```powershell
pnpm dev:api
```

**Terminal 4 — React Dashboard (`http://localhost:5173`)**
```powershell
pnpm dev:web
```

---

## Verification & Test Commands

```powershell
# Automation Worker (typecheck, lint, unit + real Chromium integration tests, build)
pnpm --dir services/automation-worker typecheck
pnpm --dir services/automation-worker lint
pnpm --dir services/automation-worker test
pnpm --dir services/automation-worker build

# NestJS API Gateway (lint, unit tests, E2E tests, build)
pnpm --dir services/api lint
pnpm --dir services/api test
pnpm --dir services/api test:e2e
pnpm --dir services/api build

# React Dashboard (lint, unit tests, typecheck + production bundle)
pnpm --dir apps/web lint
pnpm --dir apps/web test
pnpm --dir apps/web build

# Django AI Service (from services/ai-service)
cd services/ai-service
.\.venv\Scripts\python.exe manage.py check
.\.venv\Scripts\python.exe manage.py test
```

---

## Supported Checks, Discovery & Interactive Testing (Milestone 5B)

- **Executed baseline checks:** `navigate` (HTTP status `< 400`), `assert_page_ready` (non-empty title + visible primary landmark/text), `check_runtime_errors` (uncaught JS `pageerror` + HTTP `5xx` responses), and desktop PNG screenshot capture (`1280x800`).
- **Unsupported planner actions:** `verify_auth_flow`, `verify_search_flow`, `verify_form_validation`, `inspect_navigation`, `capture_layout_snapshot`, and unknown planner steps remain explicitly marked `skipped` with an explanation — never claimed `passed`.
- **Bounded DOM discovery (Milestone 5A):** After successful navigation (`HTTP < 400`), the worker collects a bounded inventory (`WORKER_MAX_DISCOVERED_ELEMENTS`, default `60`) across 12 element types without capturing input values, cookies, or arbitrary page HTML.
- **Structured Interactive Action Planner (Milestone 5B):** Classifies candidate interactions into `READ_ONLY`, `REVERSIBLE`, and `DESTRUCTIVE_OR_EXTERNAL` with `actionId`, `actionType`, `target`, `riskLevel`, `reason`, `expectedOutcome`, and bounded `timeoutMs` (`WORKER_ACTION_TIMEOUT_MS`). Never infers safety from button labels alone and skips standalone buttons/controls with unknown behavior.
- **Phase 1 — Safe Form Validation Testing:** Tests safe empty required-field submissions (with mutating network requests guarded) and controlled local invalid-email validation (`autoqa-invalid-email`) up to `WORKER_MAX_FORMS_TO_TEST` (default `5`), verifies browser/inline validation states, restores original form state, and skips password/credential, payment/order, contact/email-sending, file-upload, account-deletion, and uncertain `POST` forms.
- **Phase 2 — Safe Internal Navigation Testing:** Clicks up to `WORKER_MAX_NAVIGATION_ACTIONS` (default `5`) eligible same-origin links under a strict same-origin navigation lock and `WorkerUrlSecurityService` SSRF/redirect checks, verifies destination HTTP status `< 400` and content readiness (including same-origin SPA `pushState` routes), detects broken/timed-out/blocked destinations, restores the entry page, and records skipped external, localhost/private IP, metadata, unsafe-scheme, popup, download, and destructive links with explicit reasons.
- **Categorized findings & reporting:** Evaluates all 10 Milestone 5A rules plus Milestone 5B validation/navigation failure rules with `remediationSuggestion`, distinguishing `confirmed-defect`, `accessibility-warning`, `navigation-failure`, `validation-failure`, and `skippedChecks`.
- **Zero AI JS eval & zero credential guessing:** The worker never executes AI-generated JavaScript, never collects password values, and never stores arbitrary prefilled form values.
- **Authorization & SSRF:** Only test websites you own or are authorized to test. Both NestJS and the worker validate schemes, block private/loopback/link-local/metadata networks, resolve DNS prior to navigation and link checks, and intercept browser requests/redirects/subresources. See [docs/architecture.md](docs/architecture.md) for remaining DNS-rebinding, heuristic-form-classification, and network-isolation limitations.
