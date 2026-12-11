# AutoQA API Design (Milestone 5B)

## Overview

`services/api` (NestJS 12) acts as the central API gateway for AutoQA under the global prefix `/api/v1`.

In Milestone 5B:
- **NestJS (`services/api`)** validates incoming requests, enforces SSRF/DNS security rules, calls the Django AI planner, dispatches planned runs asynchronously to the Playwright automation worker, authenticates worker result callbacks (including DOM discovery summaries, interactive testing action plans/outcomes, categorized findings with remediation suggestions, and skipped checks), proxies captured PNG screenshots and interactive action screenshots, and tracks full lifecycle states (`queued` -> `planning` -> `planned` -> `running` -> `passed` | `failed`) in memory.
- **Django (`services/ai-service`)** generates deterministic baseline test plans via `POST /api/v1/planner/plan/`.
- **Playwright Worker (`services/automation-worker`)** executes baseline checks in headless Chromium (`GET /health`, `POST /internal/jobs`, `GET /internal/jobs/:testRunId/screenshot`, `GET /internal/jobs/:testRunId/screenshots/:fileName`), performs bounded DOM discovery and safe internal link verification, plans and executes risk-classified form validation and same-origin navigation checks, runs deterministic bug detection rules, and posts structured execution results back to NestJS.

> **Important Storage & Queue Notice:** Test runs remain stored in an **in-memory repository** (`InMemoryTestRunsRepository`) behind `TEST_RUNS_REPOSITORY`, and worker job tracking/deduplication runs in process memory (`SingleConcurrencyJobQueue`). PostgreSQL and Redis/BullMQ are deferred to later milestones. All state disappears when processes restart.

---

## Configuration

### `services/api` Environment Variables

| Variable | Default | Validation | Description |
| --- | --- | --- | --- |
| `PORT` | `4000` | Integer `1..65535` | HTTP port for `services/api` |
| `CORS_ORIGIN` | `http://localhost:5173` | Non-empty string | Allowed browser CORS origin |
| `AI_SERVICE_BASE_URL` | `http://127.0.0.1:8000` | Valid `http://` or `https://` URL without credentials | Django AI planner base URL |
| `AI_SERVICE_TIMEOUT_MS` | `5000` | Integer `100..60000` | Request timeout when calling Django |
| `WORKER_BASE_URL` | `http://127.0.0.1:4100` | Valid `http://` or `https://` URL without credentials | Automation worker base URL |
| `WORKER_DISPATCH_TIMEOUT_MS` | `5000` | Integer `100..60000` | Timeout for `POST /internal/jobs` and screenshot fetch |
| `WORKER_EXECUTION_TIMEOUT_MS` | `45000` | Integer `500..360000` | NestJS watchdog timeout for `running` jobs awaiting callback |
| `WORKER_SHARED_SECRET` | Dev fallback in non-prod; required in prod | `>= 32` chars in production (`>= 16` if set in dev/test) | Shared secret sent in `x-autoqa-worker-secret` |
| `LOCAL_TEST_FIXTURE_ORIGIN` | Unset | Strictly `http://127.0.0.1:<port>` (`1024..65535`) | Optional isolated local test-fixture allowlist origin |

### `services/automation-worker` Environment Variables

| Variable | Default | Validation | Description |
| --- | --- | --- | --- |
| `WORKER_HOST` | `127.0.0.1` | Non-empty string | Bind host for worker server |
| `WORKER_PORT` | `4100` | Integer `1..65535` | HTTP port for worker server |
| `API_BASE_URL` | `http://127.0.0.1:4000` | Valid `http://` or `https://` URL without credentials | Fixed NestJS base URL for execution callbacks |
| `WORKER_SHARED_SECRET` | Dev fallback in non-prod; required in prod | `>= 32` chars in production (`>= 16` if set in dev/test) | Shared secret for inbound `/internal/*` and outbound callbacks |
| `WORKER_EXECUTION_TIMEOUT_MS` | `30000` | Integer `500..300000` | Maximum browser job execution duration |
| `WORKER_NAVIGATION_TIMEOUT_MS` | `15000` | Integer `250..120000` | Maximum page navigation/request timeout |
| `WORKER_CALLBACK_TIMEOUT_MS` | `5000` | Integer `250..60000` | Timeout per callback attempt to NestJS |
| `WORKER_HEADLESS` | `true` | Boolean (`true` / `false`) | Launches Chromium in headless mode |
| `WORKER_MAX_CONCURRENT_JOBS` | `1` | Fixed `1` | Single concurrent browser job limit |
| `WORKER_MAX_QUEUED_JOBS` | `20` | Integer `1..100` | Maximum pending jobs in in-memory queue |
| `WORKER_MAX_REDIRECTS` | `5` | Integer `0..20` | Maximum HTTP redirect hops per request |
| `WORKER_MAX_PAGES` | `1` | Fixed `1` | Maximum pages per browser context |
| `WORKER_MAX_REQUESTS_PER_JOB` | `100` | Integer `10..500` | Maximum intercepted HTTP requests per job |
| `WORKER_MAX_DISCOVERED_ELEMENTS` | `60` | Integer `1..200` | Maximum discovered DOM elements retained in `domInventory.elements` |
| `WORKER_MAX_INTERNAL_LINKS` | `10` | Integer `0..50` | Maximum unique same-origin internal link verification attempts |
| `WORKER_LINK_CHECK_TIMEOUT_MS` | `3000` | Integer `250..15000` | Request timeout per internal link verification attempt |
| `WORKER_MAX_FORMS_TO_TEST` | `5` | Integer `0..20` | Maximum eligible forms tested interactively per job |
| `WORKER_MAX_NAVIGATION_ACTIONS` | `5` | Integer `0..20` | Maximum eligible same-origin links clicked interactively per job |
| `WORKER_ACTION_TIMEOUT_MS` | `5000` | Integer `250..30000` | Maximum timeout per interactive form or navigation action |
| `WORKER_MAX_INTERACTIVE_SCREENSHOTS` | `4` | Integer `0..10` | Maximum PNG screenshots captured for interactive action evidence |
| `WORKER_ARTIFACTS_DIR` | `<worker>/artifacts` | Path | Base directory where `screenshots/<testRunId>.png` is written |

---

## Public NestJS API Endpoints (`/api/v1`)

### 1. Health Check
`GET /api/v1/health` -> `200 OK`

```json
{
  "success": true,
  "application": "AutoQA",
  "status": "healthy",
  "version": "1.0.0",
  "timestamp": "2026-11-28T04:00:00.000Z"
}
```

### 2. Create & Dispatch Test Run
`POST /api/v1/test-runs`

1. Validates `websiteUrl` and `testGoal` (strict schema, SSRF & DNS validation).
2. Records `queued` -> `planning` and calls Django `POST /api/v1/planner/plan/`.
3. Persists `planned` with `plannerOutput` and `plannedAt`.
4. Dispatches job to worker `POST /internal/jobs` with `x-autoqa-worker-secret`.
5. On worker `202 Accepted`, transitions run to `running` (recording `executionStartedAt`), arms watchdog timer, and returns **`201 Created`**.
6. If worker dispatch fails (`503` unavailable, `504` timeout, `502` rejected/upstream error), transitions run `planned -> failed` **while preserving `plannerOutput` and `plannedAt`**, and returns the error payload containing `testRun`.

**Success Response (`201 Created`):**
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "websiteUrl": "https://example.com/login",
  "testGoal": "Verify user login flow and validation errors",
  "status": "running",
  "statusHistory": [
    { "status": "queued", "timestamp": "2026-11-28T04:00:00.000Z" },
    { "status": "planning", "timestamp": "2026-11-28T04:00:00.001Z" },
    { "status": "planned", "timestamp": "2026-11-28T04:00:00.025Z" },
    { "status": "running", "timestamp": "2026-11-28T04:00:00.040Z" }
  ],
  "plannerOutput": { "plannerMode": "deterministic", "plan": { "..." : "..." } },
  "executionResult": null,
  "error": null,
  "createdAt": "2026-11-28T04:00:00.000Z",
  "updatedAt": "2026-11-28T04:00:00.040Z",
  "plannedAt": "2026-11-28T04:00:00.025Z",
  "executionStartedAt": "2026-11-28T04:00:00.040Z",
  "completedAt": null,
  "failedAt": null
}
```

### 3. List Test Runs
`GET /api/v1/test-runs` -> `200 OK` (`{ items: TestRunResponseDto[], total: number }`, newest-first).

### 4. Get Test Run by ID
`GET /api/v1/test-runs/:id` -> `200 OK` or `404 Not Found`.

### 5. Get Captured Screenshot
`GET /api/v1/test-runs/:id/screenshot` -> `200 OK` (`Content-Type: image/png`, `X-Content-Type-Options: nosniff`) proxied from worker `GET /internal/jobs/:testRunId/screenshot` when `executionResult.screenshot` exists, or `404 Not Found`.

### 6. Get Interactive Action Screenshot
`GET /api/v1/test-runs/:id/screenshots/:fileName` -> `200 OK` (`Content-Type: image/png`, `X-Content-Type-Options: nosniff`) validating `fileName` against `^[a-zA-Z0-9_-]{1,120}\.png$` with `<id>-` prefix and membership in `executionResult.interactiveTesting.actions`, proxied from worker `GET /internal/jobs/:testRunId/screenshots/:fileName`.

---

## Internal Contracts (Authenticated via `x-autoqa-worker-secret`)

### 1. Worker Health
`GET ${WORKER_BASE_URL}/health` -> `200 OK` (`503` while draining)

```json
{
  "success": true,
  "application": "AutoQA",
  "service": "automation-worker",
  "status": "healthy",
  "version": "1.0.0",
  "timestamp": "2026-11-28T04:00:00.000Z",
  "browser": "chromium",
  "headless": true,
  "concurrency": 1,
  "activeJobs": 0,
  "queuedJobs": 0
}
```

### 2. NestJS -> Worker Job Dispatch
`POST ${WORKER_BASE_URL}/internal/jobs`
- Header: `x-autoqa-worker-secret: <WORKER_SHARED_SECRET>`
- Strict payload (`testRunId`, `websiteUrl`, `testGoal`, `plan`) — no callback URL or file paths allowed.
- Responses:
  - `202 Accepted`: `{ "accepted": true, "testRunId": "...", "status": "queued", "queuedPosition": 0, "receivedAt": "..." }`
  - `400 Bad Request`: invalid schema or unsafe target URL/DNS
  - `401 Unauthorized`: invalid/missing shared secret
  - `409 Conflict`: duplicate `testRunId` (`DUPLICATE_TEST_RUN`)
  - `503 Service Unavailable`: queue full (`WORKER_QUEUE_FULL`) or draining (`WORKER_DRAINING`)

### 3. Worker -> NestJS Execution Result Callback
`POST /api/v1/internal/test-runs/:id/execution-result`
- Header: `x-autoqa-worker-secret: <WORKER_SHARED_SECRET>`
- Body: `ExecutionResult`:
  - Core execution fields: `workerId`, `status: 'passed' | 'failed'`, `startedAt`, `endedAt`, `durationMs`, `finalUrl`, `httpStatus`, `pageTitle`, `summary`, `steps`, `pageErrors`, `http5xxResponses`, `consoleErrors`, `blockedRequests`, `screenshot`, `error`.
  - Milestone 5A & 5B optional/extended fields (always emitted by the Playwright worker, strictly validated by `workerExecutionResultCallbackSchema`):
    - `discoveryDurationMs`: integer ms spent in DOM discovery and link verification
    - `domInventory`: `{ status: 'completed' | 'partial' | 'skipped', skipReason, pageUrl, totalElementsDiscovered, storedElementCount, truncated, countsByType, linkCheckSummary, elements }`
    - `findings`: array of `BugFinding` (`id`, `ruleId`, `category`, `severity`, `classification`, `title`, `description`, `affectedUrl`, `selector`, `elementDescription`, `detectedAt`, `remediationSuggestion`, `evidence`)
    - `findingSummary`: `{ total, bySeverity, byCategory, byClassification }`
    - `skippedChecks`: array of `{ checkType, target, reasonCode, reason }`
    - `interactiveTesting`: `{ status: 'completed' | 'partial' | 'skipped', skipReason, durationMs, summary, actions }` where each action includes `actionId`, `actionType`, `category`, `target`, `selector`, `targetDescription`, `riskLevel` (`READ_ONLY` | `REVERSIBLE` | `DESTRUCTIVE_OR_EXTERNAL`), `reason`, `expectedOutcome`, `timeoutMs`, `status` (`passed` | `failed` | `skipped`), `durationMs`, `message`, `failureReason`, `skipReasonCode`, `evidence`, `screenshotFileName`
  - Execution `status` and finding severity are independent: a run whose steps pass can complete with `status: 'passed'` while reporting detected `findings`.
- Responses:
  - `200 OK`: updated `TestRunResponseDto` (`status` becomes `'passed'` or `'failed'`; `plannerOutput` preserved)
  - `400 Bad Request`: invalid `id` or strict callback schema failure
  - `401 Unauthorized`: invalid/missing shared secret
  - `404 Not Found`: unknown `testRunId`
  - `409 Conflict`: run already finalized or not in `running` status
