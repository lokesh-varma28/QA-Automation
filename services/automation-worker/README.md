# AutoQA Automation Worker (`services/automation-worker`)

Standalone TypeScript + Playwright (Chromium) execution worker for AutoQA. Runs natively on Node.js (no Docker required).

## Scripts

```powershell
# Development watch mode
pnpm --dir services/automation-worker dev

# Typecheck & lint
pnpm --dir services/automation-worker typecheck
pnpm --dir services/automation-worker lint

# Unit, HTTP server, and real headless Chromium fixture tests
pnpm --dir services/automation-worker test

# Production build & start
pnpm --dir services/automation-worker build
pnpm --dir services/automation-worker start
```

## Endpoints

- `GET /health` — Worker health, Chromium mode, concurrency (`1`), active and queued job counts (`503` while draining).
- `POST /internal/jobs` — Authenticated (`x-autoqa-worker-secret`) job intake returning `202 Accepted` (or `409 Conflict` for duplicate `testRunId`).
- `GET /internal/jobs/:testRunId/screenshot` — Authenticated (`x-autoqa-worker-secret`) PNG screenshot retrieval from `artifacts/screenshots/`.
- `GET /internal/jobs/:testRunId/screenshots/:fileName` — Authenticated (`x-autoqa-worker-secret`) bounded PNG action screenshot retrieval from `artifacts/screenshots/`.

## Supported Plan Actions

- `navigate`: Navigates to the validated HTTP/HTTPS target URL and checks HTTP response status `< 400`.
- `assert_page_ready`: Verifies non-empty document title and visible primary content.
- `check_runtime_errors`: Fails if any uncaught JavaScript `pageerror` or HTTP `5xx` response occurred.
- Unsupported actions (`verify_auth_flow`, `verify_search_flow`, `verify_form_validation`, `inspect_navigation`, `capture_layout_snapshot`, etc.) are explicitly marked `skipped` with an explanation.

## Milestone 5A: DOM Discovery & Deterministic Bug Detection

After successful navigation (`HTTP < 400`), the worker executes a bounded, read-only DOM inspection pass and deterministic quality checks:

### Discovered Element Types (`domInventory.countsByType`)
- `button`, `link`, `text-input`, `password-input`, `email-input`, `textarea`, `select`, `form`, `image`, `heading`, `nav-landmark`, `main-landmark`
- Captures safe metadata (`accessibleName`, truncated `visibleText`, `inputType`, `placeholder`, `accessibleLabel`, sanitized `href`/`src`, `alt`, `visible`, `enabled`, and stable `selector`) up to `WORKER_MAX_DISCOVERED_ELEMENTS` (default `60`). Never reads input `.value` on form fields, cookies, storage, or arbitrary HTML.

### Deterministic Detection Rules
| Rule ID | Category | Default Severity | Classification | Description |
| --- | --- | --- | --- | --- |
| `IMG_MISSING_ALT` | `accessibility` | `medium` | `accessibility-warning` | Visible/rendered `<img>` missing an `alt` attribute (decorative `alt=""` is allowed) |
| `FORM_INPUT_MISSING_ACCESSIBLE_NAME` | `accessibility` | `medium` | `accessibility-warning` | Visible form input (`text`, `email`, `password`, `textarea`, `select`) without `<label>`, `aria-label`, `aria-labelledby`, or `title` |
| `LINK_MISSING_ACCESSIBLE_NAME` | `accessibility` | `medium` | `accessibility-warning` | Visible link without meaningful text, `aria-label`, or nested image `alt` |
| `BUTTON_MISSING_ACCESSIBLE_NAME` | `accessibility` | `medium` | `accessibility-warning` | Visible button without meaningful text, `aria-label`, `title`, or image `alt` |
| `BROKEN_IMAGE` | `broken-resource` | `high` | `confirmed-defect` | Image missing `src`/`srcset` or loaded with `complete && naturalWidth === 0` |
| `BROKEN_INTERNAL_LINK` | `navigation` | `high` (`low` for 401/403) | `confirmed-defect` (`accessibility-warning` for 401/403) | Same-origin internal link returning HTTP `>= 400` under bounded verification |
| `DOCUMENT_MISSING_TITLE` | `content` | `medium` | `confirmed-defect` | Missing or whitespace-only `<title>` |
| `DOCUMENT_MISSING_MAIN_LANDMARK` | `accessibility` | `low` | `accessibility-warning` | Missing visible `<main>` or `[role="main"]` landmark |
| `DOCUMENT_EMPTY_PRIMARY_HEADING` / `DOCUMENT_MISSING_HEADING_STRUCTURE` / `DOCUMENT_MISSING_PRIMARY_HEADING` | `content` | `medium` / `low` | `confirmed-defect` / `accessibility-warning` | Empty `<h1>` or missing semantic heading / `<h1>` structure on pages with visible text |
| `RUNTIME_JS_ERROR` | `runtime` | `high` | `confirmed-defect` | Uncaught JavaScript `pageerror` events collected during execution (deduplicated) |

### Severity & Classification Semantics
- `confirmed-defect`: Concrete functional, resource, navigation, or runtime failure (`critical` / `high` / `medium`).
- `accessibility-warning`: Missing label/landmark/alt accessibility guidance (`medium` / `low` / `info`) kept distinct from functional failures.
- **Execution independence:** `ExecutionResult.status` (`passed` / `failed`) reflects planned execution steps and critical runtime/security/navigation failures; a run may complete `passed` while reporting detected findings.

### Internal Link & Interactive Testing Safety & Limitations
- Verifies at most `WORKER_MAX_INTERNAL_LINKS` (default `10`) unique same-origin links via HTTP (`HEAD`/`GET`), plus at most `WORKER_MAX_FORMS_TO_TEST` (default `5`) safe forms and `WORKER_MAX_NAVIGATION_ACTIONS` (default `5`) same-origin link clicks in Chromium bounded by `WORKER_ACTION_TIMEOUT_MS` (default `5000ms`).
- Resolves each form's effective submission method (including the selected submit control's `formmethod` override) and only considers `POST` forms with native HTML5 `required` validation (no `novalidate` or `formnovalidate`) for guarded required-field submission checks; `GET`, `dialog`, unknown/unsupported methods, `novalidate`, `formnovalidate`, and `aria-required`-only forms are never automatically submitted. Invalid-email checks remain non-submitting.
- Enforces active form-testing request protection beyond blocking `POST`/`PUT`/`PATCH`/`DELETE`: blocks all non-read-only methods, all cross-origin requests (including redirects), all navigations, `xhr`/`fetch`/streaming/`beacon`/`ping`/`other` API calls, WebSockets (`context.routeWebSocket()` including frames on pre-existing routed sockets), popup/`_blank` attempts, and potentially state-changing `GET` URL patterns.
- **Unconditional Web Worker Policy (Current Secure Mode):** Both Dedicated Web Workers (`Worker`) and `SharedWorker`s are blocked synchronously across every top-level page, `iframe`, `srcdoc`, and dynamic frame via `context.addInitScript()` (locked non-writable/non-configurable constructor traps) backed by a host-side CDP `Runtime.addBinding` event path (deleted from `globalThis` before page scripts run) plus CDP CSP/script checks. Dedicated Worker `WebSocket` connections bypass Playwright `context.routeWebSocket()`, so failing closed at Worker construction prevents Worker-initiated SSRF and guarded-test mutations. **Worker-dependent website functionality is unsupported in this execution mode**; when a site attempts to use `Worker` or `SharedWorker`, AutoQA blocks the request, records the attempt in `blockedRequests`, and reports `WEB_WORKER_UNSUPPORTED` in `skippedChecks`.
- **Execution & Interception Boundaries:** Browser-level Playwright interception (`context.route`, `context.routeWebSocket`, `context.addInitScript`, CDP hooks) is not equivalent to OS/kernel network namespace isolation or an outbound firewall. Remaining boundaries include Playwright `context.route()`/`routeWebSocket()` limitations for Chromium `pagehide` keepalive/`sendBeacon` fetches during document unload, DNS-rebinding TOCTOU between Node validation and Chromium TCP socket connect, same-origin passive subresources (`image`/`script`) without mutating URL patterns, and client-only DOM/`localStorage`/SPA state mutations.
- Excludes external origins, `localhost`/private/link-local/metadata IPs, unsafe schemes, fragments, popup/download links, password/payment/order/contact/deletion/file-upload/uncertain forms, and unknown button controls (never trusting button labels as proof of safety), recording them as explicitly skipped.
- Revalidates every HTTP `3xx` redirect hop and WebSocket target with `WorkerUrlSecurityService` (including rejecting `https:` -> `http:` redirect downgrades) before downstream requests occur.
- Redacts URL credentials, sensitive query/fragment parameters (`token`, `sessionId`, `auth_key`, `accessKey`, `private_key`, `bearer`, `password`, `secret`, etc.), and `consoleErrors`/`pageErrors` before storing or returning results.
- Never executes AI-generated JavaScript, never collects passwords or arbitrary field values, preserves live non-sensitive form field state via in-page snapshots during cleanup in `finally`, keeps the form guard active throughout URL restoration until cleanup completes (authorizing only single-use runner-initiated main-frame entry-URL GET restoration), and reports restoration outcomes honestly after cleanup finishes.
