# AutoQA — High-Level Architecture

## 🎯 System Overview

**AutoQA** is an autonomous website testing platform that combines AI-powered test planning with automated browser execution. The system validates web applications through intelligent baseline checks, DOM discovery, interactive testing, and deterministic bug detection—all without requiring manual test scripts.

### Core Capabilities

- **Autonomous Test Planning**: Django-based AI planner generates deterministic baseline test strategies
- **Secure Browser Automation**: Playwright-driven Chromium execution with comprehensive SSRF protection
- **Interactive Testing**: Risk-classified form validation and navigation testing with safety boundaries
- **Intelligent Bug Detection**: 10+ deterministic rules detecting accessibility, validation, and runtime issues
- **DOM Discovery**: Bounded element inventory with structured link verification
- **Real-Time Dashboard**: React-based interface with live test execution monitoring

---

## 🏗️ System Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           USER INTERFACE LAYER                           │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │  React Dashboard (apps/web) — Port 5173                          │   │
│  │  • Test run creation & submission                                 │   │
│  │  • Live execution status polling                                  │   │
│  │  • Screenshot & evidence viewing                                  │   │
│  │  • Interactive testing results with risk badges                   │   │
│  │  • Finding reports with remediation suggestions                   │   │
│  │  Tech: React 19 + TypeScript + Vite                              │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                                   │                                       │
│                                   │ HTTP/REST                             │
│                                   ▼                                       │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────────────┐
│                      API GATEWAY & ORCHESTRATION                         │
├─────────────────────────────────────────────────────────────────────────┤
│                                                                           │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │  NestJS API Gateway (services/api) — Port 4000                   │   │
│  │  • Request validation (Zod Standard Schema)                       │   │
│  │  • SSRF/DNS security enforcement (UrlSecurityService)             │   │
│  │  • Test run lifecycle management (queued→planning→planned→        │   │
│  │    running→passed/failed)                                         │   │
│  │  • AI planner orchestration (PlannerClientService)                │   │
│  │  • Worker job dispatch & monitoring (WorkerClientService)         │   │
│  │  • Execution watchdog (timeout protection)                        │   │
│  │  • Screenshot proxying & validation                               │   │
│  │  • Worker callback authentication (SHA-256 timing-safe compare)   │   │
│  │  Tech: NestJS 12 + Axios + Express + Prisma (optional)           │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│                                   │                                       │
│            ┌──────────────────────┼──────────────────────┐              │
│            │                      │                      │               │
│            ▼                      ▼                      ▼               │
└─────────────────────────────────────────────────────────────────────────┘

┌──────────────────────┐  ┌─────────────────────┐  ┌───────────────────┐
│   AI PLANNING LAYER  │  │  PERSISTENCE LAYER   │  │  EXECUTION LAYER  │
├──────────────────────┤  ├─────────────────────┤  ├───────────────────┤
│                      │  │                      │  │                   │
│  Django AI Service   │  │  PostgreSQL          │  │  Playwright       │
│  (services/ai-       │  │  (Milestone 6A)      │  │  Automation       │
│   service)           │  │  or                  │  │  Worker           │
│  Port: 8000          │  │  In-Memory           │  │  (services/       │
│                      │  │  (Default)           │  │   automation-     │
│  • Baseline test     │  │                      │  │   worker)         │
│    plan generation   │  │  • test_runs table   │  │  Port: 4100       │
│  • Deterministic     │  │  • test_steps table  │  │                   │
│    strategy          │  │  • test_assertions   │  │  Detailed below → │
│  • Flow-aware        │  │  • CUID keys         │  │                   │
│    planning          │  │  • Status indexes    │  └───────────────────┘
│  Tech: Django 6.1 +  │  │  Tech: Prisma 5.22   │
│  DRF + google-genai  │  │  + PostgreSQL 12+    │
│  3.7.0 (Gemini SDK)  │  │                      │
└──────────────────────┘  └─────────────────────┘
         │                           ▲
         │                           │
         └───────────────────────────┘
              Planner persists via API
```

---

## 📦 Component Breakdown

### 1. **React Dashboard** (`apps/web`)

**Responsibility**: User interface for test run management and result visualization

**Technology Stack**:
- React 19.3.1 (Concurrent Features + Server Components ready)
- TypeScript 6.0.3
- Vite 8.4.0 (Build tool + Dev server)
- Native Fetch API for HTTP requests

**Key Features**:
- Test run submission form with URL/goal validation
- Automatic polling for active runs (`queued`, `planning`, `planned`, `running`)
- Status history timeline visualization
- Screenshot gallery with main + interactive action evidence
- Findings explorer with severity badges
- Interactive testing section with risk classifications
- Clear separation: Live API mode vs Sample Preview placeholders

**Security**:
- Never exposes `WORKER_SHARED_SECRET`
- CORS-restricted API calls
- CSP-compatible design

---

### 2. **NestJS API Gateway** (`services/api`)

**Responsibility**: Central orchestration, security enforcement, and state management

**Technology Stack**:
- NestJS 12.0.1 (ESM-only)
- Zod 4.6.7 (Standard Schema validation)
- Axios 1.21.1 (HTTP client)
- Prisma 5.22.0 (Optional ORM)
- Vitest 4.1.2 (Testing)

**Module Architecture**:

```
src/
├── config/              # Environment validation & configuration
│   ├── config.module.ts
│   └── config.validation.ts
├── health/              # Health check endpoints
│   ├── health.controller.ts
│   └── health.service.ts
├── test-runs/           # Core test run orchestration
│   ├── test-runs.controller.ts         # Public REST endpoints
│   ├── test-runs.service.ts            # Lifecycle management
│   ├── internal-test-runs.controller.ts # Worker callbacks
│   ├── worker-secret.guard.ts          # Callback authentication
│   ├── planner-client.service.ts       # Django integration
│   ├── worker-client.service.ts        # Worker dispatch
│   ├── url-security.service.ts         # SSRF protection
│   ├── dto/                             # Request/response schemas
│   └── __tests__/                       # Unit + E2E tests
└── database/            # Persistence abstraction
    ├── repositories/
    │   ├── test-runs.repository.interface.ts
    │   ├── in-memory-test-runs.repository.ts
    │   └── prisma-test-runs.repository.ts
    └── prisma/
        ├── schema.prisma
        └── migrations/
```

**Security Controls**:
1. **UrlSecurityService**: First-line SSRF defense
   - Scheme validation (`http://`, `https://` only)
   - Syntax validation (no credentials, control chars, backslashes)
   - DNS pre-resolution
   - Private/internal IP blocking (RFC1918, loopback, link-local, cloud metadata)
   - Hostname blacklist (localhost, *.local, *.internal)

2. **WorkerSecretGuard**: Callback authentication
   - Constant-time SHA-256 digest comparison (`crypto.timingSafeEqual`)
   - Prevents timing attacks
   - Validates `x-autoqa-worker-secret` header

3. **Execution Watchdog**: Prevents stuck runs
   - Configurable timeout (`WORKER_EXECUTION_TIMEOUT_MS`, default 45s)
   - Auto-fails runs if worker crashes or times out
   - Preserves planner output on failure

**State Management**:
- **In-Memory Mode** (Default): `InMemoryTestRunsRepository`
  - Fast, zero-setup development
  - Data lost on restart
  - Single-instance only

- **PostgreSQL Mode** (Production): `PrismaTestRunsRepository`
  - Durable persistence
  - Horizontal scaling support
  - Requires `DATABASE_URL` environment variable

---

### 3. **Django AI Service** (`services/ai-service`)

**Responsibility**: Intelligent test plan generation

**Technology Stack**:
- Django 6.1.3
- Django REST Framework 3.18.3
- google-genai 3.7.0 (Gemini SDK v3, Python 3.14+ compatible)
- python-dotenv 1.0.1

**Module Structure**:

```
services/ai-service/
├── config/              # Django project settings
│   ├── settings.py      # Gemini config (GEMINI_API_KEY, GEMINI_MODEL_NAME)
│   ├── urls.py
│   └── tests.py         # Configuration tests
├── planner/             # Test planning logic
│   ├── services.py      # Plan generation
│   ├── views.py         # REST endpoints
│   └── tests.py
├── analyzer/            # Future: Result analysis
├── bug_detection/       # Future: AI-powered bug detection
└── manage.py
```

**Current Capabilities**:
- **Deterministic Baseline Planning**: Generates structured test plans
  - `navigate` - Initial page load
  - `assert_page_ready` - Title + landmark validation
  - `inspect_navigation` - Link structure analysis
  - `check_runtime_errors` - JS/HTTP error detection
  - `capture_layout_snapshot` - Visual evidence

**Configuration**:
- `GEMINI_API_KEY`: Optional (falls back to deterministic-only mode)
- `GEMINI_MODEL_NAME`: Defaults to `gemini-3.8-flash` (SDK v3 compatible)
- Root `.env` file loading via `python-dotenv`

**Future Enhancements** (Not Yet Implemented):
- AI-enhanced test generation (requires Gemini API key)
- Complex flow inference
- Adaptive assertion generation

---

### 4. **Playwright Automation Worker** (`services/automation-worker`)

**Responsibility**: Secure browser automation and test execution

**Technology Stack**:
- Node.js 24.18.0
- TypeScript 6.0.2 (ESM)
- Playwright 1.59.1
- Express 5.1.0
- Zod 4.6.7
- Vitest 4.1.2

**Architecture**:

```
src/
├── config/              # Environment validation
│   ├── config.ts
│   └── config.validation.ts
├── queue/               # Job queue management
│   ├── single-concurrency-job-queue.ts
│   └── __tests__/
├── execution/           # Core browser automation
│   ├── playwright-job-runner.ts     # Main orchestrator
│   ├── baseline-checks.ts           # HTTP/DOM validation
│   ├── screenshot-capture.ts        # Evidence capture
│   └── __tests__/
├── discovery/           # DOM analysis
│   ├── dom-discovery.ts             # Element inventory
│   ├── link-checker.ts              # Internal link verification
│   └── __tests__/
├── interactive/         # Safe interaction testing
│   ├── interactive-runner.ts        # Phase 1 & 2 orchestrator
│   ├── action-planner.ts            # Risk classification
│   ├── form-testing.ts              # Validation checks
│   ├── navigation-testing.ts        # Link clicking
│   ├── bug-detector.ts              # Deterministic rules
│   └── __tests__/
├── security/            # SSRF protection
│   ├── worker-url-security.service.ts
│   ├── request-interceptor.ts       # Route-level validation
│   ├── websocket-interceptor.ts     # WebSocket validation
│   ├── worker-blocker.ts            # Web Worker/SharedWorker blocking
│   └── __tests__/
├── callback/            # Result delivery
│   ├── execution-callback.service.ts
│   └── __tests__/
├── schemas/             # Zod validation schemas
│   ├── job-payload.schema.ts
│   ├── execution-result.schema.ts
│   └── findings.schema.ts
└── types/               # TypeScript interfaces
    ├── job.types.ts
    ├── execution.types.ts
    └── findings.types.ts
```

**Key Components**:

#### A. **SingleConcurrencyJobQueue**
- In-memory FIFO queue
- Accepts jobs with `HTTP 202`
- Rejects duplicates (`409 Conflict` via `testRunId` dedup)
- Enforces `WORKER_MAX_QUEUED_JOBS` (default: 20)
- Single concurrent execution (`WORKER_MAX_CONCURRENT_JOBS=1`)
- Graceful drain on `SIGINT`/`SIGTERM`

#### B. **PlaywrightJobRunner**
Coordinates the entire execution pipeline:

1. **Initialization**
   - Launch headless Chromium context
   - Install security hooks (`context.addInitScript`)
   - Setup request/WebSocket interceptors
   - Enforce resource limits (pages, requests, redirects)

2. **Baseline Checks**
   - Navigate to target URL with hop-by-hop redirect validation
   - Verify HTTP status `< 400`
   - Assert page readiness (title + landmarks)
   - Capture main PNG screenshot (1280x800)

3. **DOM Discovery** (`discovery/dom-discovery.ts`)
   - Collect bounded element inventory (max 60 elements)
   - Build structured summary by element type
   - Never capture form values or sensitive data
   - Report truncation if limits exceeded

4. **Link Verification** (`discovery/link-checker.ts`)
   - Verify up to 10 same-origin internal links
   - DNS + SSRF validation per link
   - Detect broken/slow/blocked destinations
   - Skip external/unsafe/metadata links

5. **Interactive Testing** (`interactive/interactive-runner.ts`)

   **Phase 1 — Form Validation Testing**:
   - Classify forms by risk (`READ_ONLY`, `REVERSIBLE`, `DESTRUCTIVE_OR_EXTERNAL`)
   - Test up to 5 forms (`WORKER_MAX_FORMS_TO_TEST`)
   - Submit empty required fields (guarded by request blocker)
   - Test invalid email validation (`autoqa-invalid-email`)
   - Verify browser/inline validation states
   - Restore original form state
   - Capture action-specific screenshots (max 4)
   - **Skip**: Password/payment/contact/file-upload/deletion forms

   **Phase 2 — Navigation Testing**:
   - Click up to 5 same-origin links (`WORKER_MAX_NAVIGATION_ACTIONS`)
   - Enforce strict same-origin navigation lock
   - Verify destination HTTP `< 400` + content readiness
   - Detect navigation failures with detailed reasons
   - Restore entry page after each test
   - **Skip**: External/localhost/unsafe/popup/download/destructive links

6. **Bug Detection** (`interactive/bug-detector.ts`)
   - **10+ Deterministic Rules**:
     - Missing page title
     - Missing primary landmark
     - Uncaught JS errors (`pageerror`)
     - HTTP 5xx responses
     - Blocked requests (SSRF violations)
     - Console errors (error-level logs)
     - Form validation failures
     - Navigation failures
     - Broken internal links
     - Accessibility warnings

   - **Categorized Findings**:
     - `confirmed-defect`: Runtime errors, broken links
     - `accessibility-warning`: Missing landmarks, titles
     - `validation-failure`: Form validation issues
     - `navigation-failure`: Failed link navigations
     - `security-concern`: Blocked SSRF attempts

   - **Remediation Suggestions**: Actionable fixes per finding

7. **Callback Delivery**
   - POST structured `ExecutionResult` to NestJS
   - Includes: `domInventory`, `findings`, `interactiveTesting`, `skippedChecks`
   - Authenticated via `x-autoqa-worker-secret`
   - Retries on transient failures

#### C. **WorkerUrlSecurityService**
Comprehensive SSRF protection layer:

**Scheme Validation**:
- Allow: `http://`, `https://` only
- Block: `file:`, `data:`, `javascript:`, `blob:`, `ftp:`, `gopher:`, `ws:`, `wss:`

**Hostname Blacklist**:
- `localhost`, `*.localhost`, `*.local`, `*.localdomain`, `*.internal`
- `*.home.arpa`, single-label names
- Cloud metadata: `metadata`, `metadata.google.internal`, `instance-data`

**IP Range Blocking**:
- Loopback: `127.0.0.0/8`, `::1`
- RFC1918: `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`
- Link-local/IMDS: `169.254.0.0/16`, `fe80::/10`
- CGNAT: `100.64.0.0/10`
- Unspecified: `0.0.0.0/8`, `::`
- Multicast, reserved ranges
- IPv4-mapped/NAT64/6to4/Teredo IPv6

**DNS Pre-Resolution**:
- `dns.lookup` before `route.fetch`
- Validates resolved IPs against blocklist
- Applied to: Entry URL, redirects, internal links

**Hop-by-Hop Redirect Validation**:
- `route.fetch({ maxRedirects: 0 })`
- Explicit validation per `3xx` redirect hop
- Blocks unsafe destinations mid-chain
- Prevents `https:` → `http:` downgrades

#### D. **Worker & WebSocket Blocker**
Fail-closed security:

**Problem**: Chromium's `Worker` and `SharedWorker` bypass Playwright interception

**Solution**:
- `context.addInitScript()` locks Worker constructors
- Non-writable, non-configurable descriptors
- CDP `Runtime.addBinding` for host-side reporting
- Site functionality requiring workers is **unsupported**
- Marked in `skippedChecks` as `WEB_WORKER_UNSUPPORTED`

**WebSocket Validation**:
- `context.routeWebSocket()` intercepts all WebSocket connections
- Validates host/IP against SSRF rules before `connectToServer()`
- Blocks outgoing frames during guarded form interactions

---

## 🔐 Security Architecture

### Defense-in-Depth Layers

#### Layer 1: API Gateway (NestJS)
- Zod schema validation
- DNS pre-resolution
- Private IP blocking
- Worker secret authentication

#### Layer 2: Automation Worker
- Request route interception (`context.route`)
- WebSocket route validation (`context.routeWebSocket`)
- Worker/SharedWorker blocking (`context.addInitScript`)
- Per-request DNS validation

#### Layer 3: Chromium Isolation
- Headless mode (no UI access)
- Downloads disabled (`acceptDownloads: false`)
- Service workers blocked (`serviceWorkers: 'block'`)
- Single page limit (`WORKER_MAX_PAGES=1`)

#### Layer 4: Resource Limits
- Request cap (`WORKER_MAX_REQUESTS_PER_JOB=100`)
- Redirect limit (`WORKER_MAX_REDIRECTS=5`)
- Execution timeout (`WORKER_EXECUTION_TIMEOUT_MS`)
- Navigation timeout (`WORKER_NAVIGATION_TIMEOUT_MS`)

### Known Limitations

**DNS Rebinding (TOCTOU)**:
- DNS resolved at validation time
- Underlying socket resolves again at connect time
- Very short TTL (`TTL=0`) DNS could change between checks
- Mitigation: OS/proxy-level IP pinning (not implemented)

**Network Isolation**:
- No Docker/network namespaces (by design)
- No kernel-level firewall rules
- Relies on Playwright interception
- Chromium `sendBeacon`/keepalive fetches can bypass during unload

**Heuristic Form Classification**:
- Relies on DOM metadata (not server semantics)
- `GET` can mutate server state (outside scope)
- Skips `novalidate`/`formnovalidate` forms
- Password/payment/contact forms excluded

**In-Memory State**:
- Job queue lost on restart
- Duplicate-ID history reset on restart
- Watchdog timer protects against crashes

---

## 📊 Data Flow

### Test Run Lifecycle

```
1. User submits test run (React Dashboard)
   ↓
2. POST /api/v1/test-runs (NestJS)
   ├─ Validate URL/goal (Zod)
   ├─ SSRF check (UrlSecurityService)
   └─ Create run: status = "queued"
   ↓
3. Transition to "planning"
   ↓
4. POST /api/v1/planner/plan/ (Django)
   ├─ Generate deterministic baseline plan
   └─ Return plan object
   ↓
5. Persist plan + transition to "planned"
   ├─ Store plannerOutput
   └─ Record plannedAt timestamp
   ↓
6. POST /internal/jobs (Automation Worker)
   ├─ Header: x-autoqa-worker-secret
   ├─ Payload: { testRunId, websiteUrl, testGoal, plan }
   └─ Response: 202 Accepted
   ↓
7. Worker adds job to queue
   ├─ Check duplicate testRunId (409 if exists)
   ├─ Check queue capacity (503 if full)
   └─ Add to FIFO queue
   ↓
8. NestJS receives 202 → transition to "running"
   ├─ Record executionStartedAt
   └─ Arm watchdog timer (45s default)
   ↓
9. Worker executes job (PlaywrightJobRunner)
   ├─ Launch Chromium
   ├─ Install security hooks
   ├─ Run baseline checks
   ├─ Perform DOM discovery
   ├─ Verify internal links
   ├─ Execute interactive tests (forms + navigation)
   ├─ Run bug detection rules
   ├─ Capture screenshots
   └─ Build execution result
   ↓
10. POST /api/v1/internal/test-runs/:id/execution-result
    ├─ Header: x-autoqa-worker-secret
    ├─ Body: ExecutionResult (steps, findings, domInventory, etc.)
    └─ Response: 200 OK
    ↓
11. NestJS validates callback
    ├─ Authenticate secret (timing-safe)
    ├─ Validate strict schema (Zod)
    ├─ Clear watchdog timer
    └─ Transition to "passed" or "failed"
    ↓
12. Store final results
    ├─ Preserve plannerOutput
    ├─ Store executionResult
    ├─ Record findings
    ├─ Save interactiveTesting
    └─ Update completedAt/failedAt
    ↓
13. Dashboard polls & displays results
    ├─ Show execution timeline
    ├─ Display findings with remediation
    ├─ Render screenshots
    ├─ Show interactive action outcomes
    └─ Present risk classifications
```

---

## 🗄️ Persistence Strategy

### Milestone 6A: Dual-Mode Persistence

```typescript
// Repository abstraction
interface TestRunsRepository {
  create(data: CreateTestRunDto): Promise<TestRun>;
  findAll(): Promise<TestRun[]>;
  findById(id: string): Promise<TestRun | null>;
  update(id: string, data: UpdateTestRunDto): Promise<TestRun>;
  updateStatus(id: string, status: TestRunStatus): Promise<TestRun>;
}

// Auto-selected based on DATABASE_URL
const repository = process.env.DATABASE_URL
  ? new PrismaTestRunsRepository(prismaClient)
  : new InMemoryTestRunsRepository();
```

**In-Memory Mode** (Default):
- Zero configuration
- Fast development
- No database setup
- Data cleared on restart

**PostgreSQL Mode** (Production):
- Set `DATABASE_URL` environment variable
- Run `npx prisma migrate deploy`
- Durable storage across restarts
- Horizontal scaling support

**Schema** (Prisma):
```prisma
model TestRun {
  id                  String    @id @default(cuid())
  goal                String    @db.Text
  targetUrl           String    @db.VarChar(2048)
  status              String    @db.VarChar(50)
  createdAt           DateTime  @default(now())
  startedAt           DateTime?
  completedAt         DateTime?
  error               String?   @db.Text
  
  steps               TestStep[]
  assertions          TestAssertion[]
  
  @@index([status])
  @@index([createdAt])
}
```

---

## 🚀 Deployment Architecture

### Development (Current)

```
┌─────────────────────────────────────────┐
│  Local Development Environment          │
├─────────────────────────────────────────┤
│  • 4 Terminal Processes                 │
│  • No Docker required                   │
│  • In-memory storage                    │
│  • Hot reload enabled                   │
└─────────────────────────────────────────┘
```

### Production (Future)

```
┌─────────────────────────────────────────────────────────┐
│                    Load Balancer                         │
│                (HTTPS Termination)                       │
└──────────────────┬──────────────────────────────────────┘
                   │
         ┌─────────┴─────────┐
         │                   │
    ┌────▼─────┐      ┌─────▼────┐
    │  NestJS  │      │  NestJS  │  (Horizontal Scaling)
    │  API (1) │      │  API (2) │
    └────┬─────┘      └─────┬────┘
         │                   │
         └─────────┬─────────┘
                   │
         ┌─────────▼─────────┐
         │   PostgreSQL      │
         │   (Primary)       │
         └─────────┬─────────┘
                   │
         ┌─────────▼─────────┐
         │   PostgreSQL      │
         │   (Replica)       │  (Future)
         └───────────────────┘

┌──────────────────────────────────────────┐
│  Automation Worker Pool                  │
├──────────────────────────────────────────┤
│  Worker 1 (Single Concurrency)           │
│  Worker 2 (Single Concurrency)           │
│  Worker 3 (Single Concurrency)           │
│  ...                                     │
│  (Coordinated via Redis/BullMQ)          │
└──────────────────────────────────────────┘

┌──────────────────────────────────────────┐
│  Django AI Service                       │
│  (Stateless, Scalable)                   │
└──────────────────────────────────────────┘
```

---

## 🧪 Testing Strategy

### Test Coverage by Component

#### React Dashboard (`apps/web`)
- **Framework**: Node.js native test runner
- **Coverage**: Component logic, API client functions
- **Commands**: `pnpm test`

#### NestJS API (`services/api`)
- **Framework**: Vitest 4.1.2
- **Types**: 
  - Unit tests: Service/controller isolation
  - E2E tests: Full HTTP request flows
- **Commands**: `pnpm test`, `pnpm test:e2e`
- **Coverage**: Validation, orchestration, security guards

#### Django AI Service (`services/ai-service`)
- **Framework**: Django TestCase
- **Coverage**:
  - Configuration loading
  - Environment security
  - Planner determinism
- **Commands**: `python manage.py test`

#### Automation Worker (`services/automation-worker`)
- **Framework**: Vitest 4.1.2
- **Types**:
  - Unit tests: Security services, queue logic
  - Integration tests: Real Chromium execution
- **Commands**: `pnpm test`
- **Coverage**:
  - SSRF protection
  - Request interception
  - Interactive testing logic
  - Bug detection rules

---

## 📈 Future Roadmap

### Milestone 6B: Queue Persistence
- Redis for distributed job tracking
- BullMQ for durable queue management
- Job retry policies
- Worker health monitoring

### Milestone 7: Advanced AI Features
- Gemini API integration (requires `GEMINI_API_KEY`)
- Context-aware test generation
- Adaptive assertion inference
- Flow complexity analysis

### Milestone 8: Scalability
- Horizontal worker scaling
- Database read replicas
- CDN for screenshot delivery
- Worker pool coordination

### Milestone 9: Reporting & Analytics
- Historical trend analysis
- Regression detection
- Performance metrics
- Customizable dashboards

### Milestone 10: Enterprise Features
- Multi-tenant isolation
- Role-based access control
- SSO/SAML integration
- Audit logging
- Compliance reporting

---

## 🔧 Configuration Reference

### Environment Variables Summary

| Variable | Service | Default | Required | Description |
|----------|---------|---------|----------|-------------|
| `PORT` | API | 4000 | No | NestJS server port |
| `CORS_ORIGIN` | API | `http://localhost:5173` | No | Allowed CORS origin |
| `DATABASE_URL` | API | - | No | PostgreSQL connection string |
| `AI_SERVICE_BASE_URL` | API | `http://127.0.0.1:8000` | Yes | Django planner URL |
| `AI_SERVICE_TIMEOUT_MS` | API | 5000 | No | Planner request timeout |
| `WORKER_BASE_URL` | API | `http://127.0.0.1:4100` | Yes | Automation worker URL |
| `WORKER_DISPATCH_TIMEOUT_MS` | API | 5000 | No | Worker dispatch timeout |
| `WORKER_EXECUTION_TIMEOUT_MS` | API | 45000 | No | Watchdog timeout |
| `WORKER_SHARED_SECRET` | API + Worker | Dev fallback | Prod: Yes | Callback authentication secret (32+ chars) |
| `WORKER_HOST` | Worker | 127.0.0.1 | No | Worker bind host |
| `WORKER_PORT` | Worker | 4100 | No | Worker HTTP port |
| `API_BASE_URL` | Worker | `http://127.0.0.1:4000` | Yes | NestJS callback URL |
| `WORKER_HEADLESS` | Worker | true | No | Chromium headless mode |
| `WORKER_MAX_CONCURRENT_JOBS` | Worker | 1 | No | Concurrent browser jobs (fixed) |
| `WORKER_MAX_QUEUED_JOBS` | Worker | 20 | No | Queue depth limit |
| `WORKER_MAX_REDIRECTS` | Worker | 5 | No | HTTP redirect hop limit |
| `WORKER_MAX_PAGES` | Worker | 1 | No | Browser pages per job (fixed) |
| `WORKER_MAX_REQUESTS_PER_JOB` | Worker | 100 | No | Request cap per execution |
| `WORKER_MAX_DISCOVERED_ELEMENTS` | Worker | 60 | No | DOM inventory element limit |
| `WORKER_MAX_INTERNAL_LINKS` | Worker | 10 | No | Link verification limit |
| `WORKER_MAX_FORMS_TO_TEST` | Worker | 5 | No | Interactive form testing limit |
| `WORKER_MAX_NAVIGATION_ACTIONS` | Worker | 5 | No | Interactive navigation limit |
| `WORKER_ACTION_TIMEOUT_MS` | Worker | 5000 | No | Per-action timeout |
| `WORKER_MAX_INTERACTIVE_SCREENSHOTS` | Worker | 4 | No | Action evidence screenshot limit |
| `GEMINI_API_KEY` | AI Service | - | No | Google Gemini API key (optional) |
| `GEMINI_MODEL_NAME` | AI Service | `gemini-3.8-flash` | No | Gemini model identifier |

---

## 📝 Key Design Principles

### 1. **Security First**
- Multi-layer SSRF protection
- Fail-closed Worker/WebSocket blocking
- Timing-safe authentication
- DNS pre-resolution
- Comprehensive input validation

### 2. **Fault Tolerance**
- Watchdog timers prevent stuck runs
- Graceful degradation (planner → worker failure)
- Retry logic for transient errors
- Explicit skipped check reporting

### 3. **Developer Experience**
- Zero Docker requirement
- Fast local development (in-memory mode)
- Hot reload for all services
- Comprehensive test coverage
- Clear error messages

### 4. **Safety Boundaries**
- Risk-classified interactions (`READ_ONLY`, `REVERSIBLE`, `DESTRUCTIVE`)
- Explicit skip reasons
- Never guess credentials
- Never execute AI-generated JS
- DOM state restoration

### 5. **Transparency**
- Status history tracking
- Detailed finding explanations
- Remediation suggestions
- Evidence capture (screenshots)
- Explicit capability boundaries

### 6. **Extensibility**
- Repository abstraction (in-memory ↔ PostgreSQL)
- Plugin-ready architecture
- Modular bug detection rules
- Configurable resource limits
- Future AI enhancement hooks

---

## 🎓 Getting Started

### Prerequisites
- Node.js 24+
- pnpm 10+
- Python 3.12+ (3.14 recommended)
- PostgreSQL 12+ (optional, for persistence)

### Quick Start
```bash
# 1. Install dependencies
pnpm install
pnpm --dir services/automation-worker exec playwright install chromium

# 2. Setup Python environment
cd services/ai-service
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
cd ../..

# 3. Configure environment (copy .env.example → .env)
# 4. Start services (4 terminals)

# Terminal 1: Django AI Service
cd services/ai-service
.venv\Scripts\python manage.py runserver 8000

# Terminal 2: Automation Worker
pnpm dev:worker

# Terminal 3: NestJS API
pnpm dev:api

# Terminal 4: React Dashboard
pnpm dev:web
```

### Verification
```bash
# Health checks
curl http://localhost:4000/api/v1/health
curl http://127.0.0.1:4100/health
curl http://127.0.0.1:8000/api/v1/health

# Run tests
pnpm --dir services/api test
pnpm --dir services/automation-worker test
cd services/ai-service && python manage.py test

# Access dashboard
open http://localhost:5173
```

---

## 📚 Documentation Index

- **[README.md](README.md)**: Quick start guide
- **[docs/architecture.md](docs/architecture.md)**: Detailed technical architecture
- **[docs/api-design.md](docs/api-design.md)**: REST API specification
- **[docs/database-setup.md](docs/database-setup.md)**: PostgreSQL configuration guide
- **[.env.example](.env.example)**: Environment variable reference

---

## 🔍 Monitoring & Observability

### Current Status (Development)
- Console logging
- Error stack traces
- Status transitions
- Execution timings

### Future Enhancements
- NestJS Observe integration (telemetry ready via `ObserveModule`)
- Distributed tracing
- Performance metrics
- Alert thresholds
- Production dashboards

**Setup Observability**:
```bash
# Link to NestJS Observe (optional)
npx @nestjs/observe link

# Sets OBSERVE_APP_KEY and OBSERVE_APP_SECRET in .env
```

---

## 🤝 Contributing

### Code Style
- **TypeScript**: ESM modules, `.js` extensions for relative imports
- **Python**: PEP 8 compliant, Django conventions
- **Testing**: Vitest for TS, Django TestCase for Python
- **Linting**: oxlint for TS, Django checks for Python

### Module Guidelines
- Single responsibility per module
- Clear interface boundaries
- Comprehensive test coverage
- Security-first design

---

## 📄 License

**UNLICENSED** - Private project

---

**Last Updated**: 2026-11-28  
**Version**: Milestone 6A (PostgreSQL Persistence)  
**Architecture Document Version**: 1.0
