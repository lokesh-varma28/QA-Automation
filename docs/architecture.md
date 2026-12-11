# AutoQA Architecture (Milestone 5B)

## End-to-End Execution Pipeline

```
React Dashboard (apps/web, :5173)
   │  POST /api/v1/test-runs { websiteUrl, testGoal }
   ▼
NestJS API Gateway (services/api, :4000)
   ├── 1. Strict Zod validation & SSRF/DNS check (UrlSecurityService)
   ├── 2. Persist run in memory (queued -> planning)
   ├── 3. Call Django AI Planner ──► POST /api/v1/planner/plan/ (:8000)
   ├── 4. Persist plan (planned; plannerOutput + plannedAt)
   ├── 5. Dispatch job (x-autoqa-worker-secret) ──► POST /internal/jobs (:4100)
   │      Returns HTTP 202 immediately; NestJS marks run 'running' + starts watchdog
   ▼
Playwright Automation Worker (services/automation-worker, :4100)
   ├── 6. Re-validate payload & target URL/DNS; enforce dedup (testRunId) & concurrency=1
   ├── 7. Launch isolated headless Chromium context (downloads disabled, SW blocked)
   ├── 8. Intercept all requests/redirects/subresources via route.fetch({ maxRedirects: 0 })
   ├── 9. Execute baseline checks, mark unsupported planner steps 'skipped', capture PNG screenshot
   ├── 10. Collect bounded DOM inventory (dom-discovery.ts) & verify bounded same-origin links (link-checker.ts)
   ├── 11. Plan & execute risk-classified interactive checks (interactive-runner.ts):
   │       - Structured Action Planner (READ_ONLY / REVERSIBLE / DESTRUCTIVE_OR_EXTERNAL)
   │       - Phase 1: Safe form validation testing (only POST forms with native HTML5 required validation and no novalidate/formnovalidate; non-submitting invalid-email checks; broad request protection blocking mutating methods, cross-origin requests, navigations, and dynamic/state-changing GETs; live DOM state restoration)
   │       - Phase 2: Safe same-origin navigation testing (click + URL/HTTP verification + origin lock + redirect SSRF guard)
   │       - Run deterministic rules (bug-detector.ts) for defects, accessibility, validation failures, and navigation failures
   └── 12. POST callback (x-autoqa-worker-secret) ──► /api/v1/internal/test-runs/:id/execution-result
           NestJS clears watchdog, validates strict DTO, stores executionResult + interactiveTesting + findings,
           transitions running -> passed | failed
```

---

## Component Responsibilities

### 1. `apps/web` (React + TypeScript + Vite)
- Submits `POST /api/v1/test-runs` and receives the run in `running` status (or `failed` on planner/worker errors).
- Automatically polls `GET /api/v1/test-runs` and open `RunDetailModal` views while runs are in active states (`queued`, `planning`, `planned`, `running`).
- Displays step statuses (`passed`, `failed`, `skipped`), execution timings, uncaught JS `pageErrors`, `http5xxResponses`, `blockedRequests`, captured screenshots via `GET /api/v1/test-runs/:id/screenshot` and `GET /api/v1/test-runs/:id/screenshots/:fileName`, Milestone 5A DOM discovery counts and findings, plus Milestone 5B interactive testing summaries (`InteractiveTestingSection`), action risk badges (`READ_ONLY`, `REVERSIBLE`, `DESTRUCTIVE_OR_EXTERNAL`), individual action results, failure explanations, remediation suggestions, and evidence.
- Strictly separates Live API runs from Sample Preview placeholder data; never fabricates findings in Live API mode.
- Never receives or stores `WORKER_SHARED_SECRET`.

### 2. `services/api` (NestJS 12)
- **`UrlSecurityService`:** First line of SSRF defense on user-supplied `websiteUrl`.
- **`PlannerClientService`:** Calls Django planner with bounded timeout (`AI_SERVICE_TIMEOUT_MS`).
- **`WorkerClientService`:** Dispatches planned jobs to `WORKER_BASE_URL/internal/jobs` and retrieves PNG screenshot bytes from `WORKER_BASE_URL/internal/jobs/:testRunId/screenshot` and `WORKER_BASE_URL/internal/jobs/:testRunId/screenshots/:fileName` using `x-autoqa-worker-secret`.
- **`WorkerSecretGuard` & `InternalTestRunsController`:** Validates `POST /api/v1/internal/test-runs/:id/execution-result` using constant-time SHA-256 digest comparison (`crypto.timingSafeEqual`) and strict Zod schema validation.
- **`TestRunsService`:** Orchestrates `queued -> planning -> planned -> running -> passed | failed`, preserves `plannerOutput` and `plannedAt` if worker dispatch or execution fails, validates interactive action screenshot requests against `executionResult.interactiveTesting.actions`, and enforces an execution watchdog (`WORKER_EXECUTION_TIMEOUT_MS`) so crashed workers do not leave runs permanently stuck in `running`.

### 3. `services/ai-service` (Django REST Framework)
- Generates deterministic baseline plans (`navigate`, `assert_page_ready`, optional flow step, `inspect_navigation`, `check_runtime_errors`, `capture_layout_snapshot`).

### 4. `services/automation-worker` (TypeScript + Express + Playwright)
- Standalone HTTP service (no Docker required) launching headless Chromium via Playwright.
- **`SingleConcurrencyJobQueue`:** Accepts jobs with `HTTP 202`, rejects duplicate `testRunId` values with `HTTP 409`, limits queue depth (`WORKER_MAX_QUEUED_JOBS`), executes 1 browser job at a time (`WORKER_MAX_CONCURRENT_JOBS=1`), and supports graceful draining on `SIGINT`/`SIGTERM`.
- **`PlaywrightJobRunner`:**
  - Enforces strict execution timeout (`WORKER_EXECUTION_TIMEOUT_MS`), navigation timeout (`WORKER_NAVIGATION_TIMEOUT_MS`), per-action timeout (`WORKER_ACTION_TIMEOUT_MS`), redirect hop limit (`WORKER_MAX_REDIRECTS`), single-page limit (`WORKER_MAX_PAGES=1`), and request cap (`WORKER_MAX_REQUESTS_PER_JOB`).
  - Uses `context.route('**/*', ...)` with `route.fetch({ maxRedirects: 0 })` to inspect and validate **every** main navigation, HTTP `3xx` redirect `Location` target, and subresource request before Chromium contacts any downstream host, plus scoped form-testing request protection (blocking non-read-only methods, cross-origin requests, navigations, `fetch`/`xhr`/streaming requests, and destructive GET routes during form checks) and strict same-origin navigation locks during Phase 2 link clicks.
  - Captures PNG screenshots strictly inside `WORKER_ARTIFACTS_DIR/screenshots/<safeTestRunId>.png` and bounded interactive action screenshots `<safeTestRunId>-<safeActionId>.png`.
  - Runs bounded DOM discovery (`collectDomSnapshot` / `buildDomInventorySummary`), safe same-origin link checking (`verifyInternalLinks`), risk-classified interactive testing (`runInteractiveTestingSuite` using `planInteractiveActions`, `executeFormValidationAction`, and `executeNavigationAction`), and deterministic bug detection (`detectDeterministicFindings`), keeping execution `status` independent of finding severity.

---

## Security Controls & Honest Limitations

### Implemented Controls
1. **Strict Scheme & Syntax Validation:** Entry, link, and HTTP navigation validation accepts only `http://` and `https://` URLs without embedded credentials, whitespace, control characters, backslashes, or IPv6 zone IDs (`%`), rejecting `file:`, `data:`, `javascript:`, `blob:`, `ftp:`, `gopher:`, `ws:`, and `wss:` at the HTTP API and entry boundaries. Runtime browser `ws://`/`wss://` WebSocket connections are intercepted via `context.routeWebSocket()`, validated by host/IP SSRF rules before `connectToServer()`, and blocked (along with outgoing frames on pre-existing routed sockets) during guarded form interactions.
2. **Private/Internal IP & Hostname Blocking:** Blocks `localhost`, `*.localhost`, `*.local`, `*.localdomain`, `*.internal`, `*.home.arpa`, single-label names, cloud metadata hostnames (`metadata`, `metadata.google.internal`, `metadata.goog`, `instance-data`), loopback (`127.0.0.0/8`, `::1`), RFC1918 private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/IMDS (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), unspecified (`0.0.0.0/8`, `::`), multicast, reserved ranges, and IPv4-mapped/NAT64/6to4/Teredo IPv6 encapsulations.
3. **DNS Pre-Resolution & Hop-by-Hop Redirect Interception:** Because Chromium's `route.continue()` does not re-invoke Playwright's `context.route` on HTTP `3xx` redirects, the worker executes `route.fetch({ maxRedirects: 0 })` and explicitly validates each redirect hop (blocking unsafe destinations and `https:` -> `http:` downgrades) before continuing.
4. **Fail-Closed Worker Blocking & Guard Lifecycle Integrity:** Because `WebSocket` connections inside Dedicated Workers and requests inside `SharedWorker`s bypass Playwright's `context.routeWebSocket()` and `context.route()`, secure execution unconditionally blocks both `Worker` and `SharedWorker` creation synchronously in every frame (`context.addInitScript()` with locked non-writable/non-configurable descriptors) backed by a host-side CDP `Runtime.addBinding` reporting path (removed from `globalThis` before page scripts run) and fails closed if required hooks cannot install. Worker-dependent site functionality is therefore unsupported (`WEB_WORKER_UNSUPPORTED` in `skippedChecks`). During guarded form testing, single-use runner-initiated entry-URL GET restoration is validated against CDP request initiators while keeping the guard active until `finally` cleanup completes.
5. **Payload & Path Hardening:** Job payloads use `z.strictObject` and forbid `callbackUrl`, `screenshotPath`, `executablePath`, or script fields. Callback URLs come solely from `API_BASE_URL` config; screenshot paths are derived strictly from sanitized `testRunId` values inside `screenshotsDir`.
6. **Log & Result Redaction:** `sanitizeUrlForLog` and `sanitizeSensitiveTextForLog` strip embedded URL credentials and redact sensitive query/fragment keys and log/error strings (`token`, `access_token`, `sessionId`, `auth_key`, `accessKey`, `private_key`, `bearer`, `api_key`, `secret`, `password`, `credentials`, etc.) across `blockedRequests`, `consoleErrors`, `pageErrors`, and navigation/worker errors.

### Remaining Security & Reliability Limitations
1. **DNS-Rebinding TOCTOU Window:** Node's `dns.lookup` verification runs immediately prior to `route.fetch` and internal link `fetch`, while the underlying socket stack resolves DNS again when establishing TCP connections. Without an OS/proxy-level IP-pinning socket connector, a very short-TTL (`TTL=0`) authoritative DNS server could return a public IP during validation and a private IP milliseconds later during socket connect.
2. **Playwright Interception vs. OS/Container Network Egress Isolation:** Without Docker/network namespaces or an enforced outbound egress proxy, browser isolation relies on Playwright `context.route`, `context.routeWebSocket`, `context.addInitScript`, CDP hooks, and Chromium context settings (`acceptDownloads: false`, `serviceWorkers: 'block'`) rather than kernel-level firewall rules. Chromium `pagehide` keepalive/`sendBeacon` fetches during document unload can bypass frame-level route interception, and Worker-dependent sites will see `Worker`/`SharedWorker` calls blocked.
3. **Heuristic Form Classification, GET Side-Effect & Restoration Boundaries:** Interactive form classification relies on DOM metadata (`method`, `formmethod`, `action`, `formaction`, `autocomplete`, `input[type]`, `required`, `novalidate`, `formnovalidate`, and field/form keyword tokens) rather than full server-side semantic knowledge. Required-field submission tests only target same-origin `POST` forms with native HTML5 validation enabled (`GET`, `dialog`, unsupported methods, `novalidate`, `formnovalidate`, and `aria-required`-only forms are skipped, and blocking only `POST/PUT/PATCH/DELETE` is never relied on alone since `GET` requests can also mutate server state). During active form tests, request protection blocks non-read-only methods, cross-origin requests, navigations, `xhr`/`fetch`/streaming requests, and destructive GET path/query patterns, though benign-looking same-origin passive subresources (e.g., an image/script URL without mutating patterns) or client-side `history.pushState`/`localStorage` mutations without network calls remain outside network-level interception. Password/credential, payment/order, contact/email-sending, deletion/irreversible, file-upload, and standalone unknown button controls are skipped, and complex authenticated multi-step SPAs remain out of scope without explicit test credentials and safe environment contracts.
4. **In-Memory State & Job Tracking:** `InMemoryTestRunsRepository` (NestJS) and `SingleConcurrencyJobQueue` (worker) store all runs, deduplication IDs, and queued jobs only in process memory. A process restart loses queued jobs, active runs, and duplicate-ID history; an unexpected worker crash relies on NestJS's `WORKER_EXECUTION_TIMEOUT_MS` watchdog to mark runs `failed`. PostgreSQL and Redis/BullMQ will address durability in upcoming milestones.
