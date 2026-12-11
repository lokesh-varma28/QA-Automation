# Security Validation Boundaries

**Last Updated:** December 4, 2026  
**Document Purpose:** Define clear security responsibilities between Django planner and automation worker

---

## Overview

AutoQA implements defense-in-depth URL validation across two services:

1. **Django AI Service** - Validates plan structure and URL syntax
2. **Automation Worker** - Validates runtime navigation safety with full network context

This separation follows the principle of **layered security**: Django catches invalid plans early, while the worker makes final navigation decisions with complete security context.

---

## Django Planner (services/ai-service)

### Responsibilities

**What Django Validates:**
- ✅ URL length (maximum 2048 characters)
- ✅ Control characters (ASCII 0-31 and 127)
- ✅ HTTP/HTTPS scheme enforcement (rejects javascript:, file:, data:, ftp:, etc.)
- ✅ Hostname presence (rejects URLs without hostnames)
- ✅ Worker action compatibility (only 3 supported actions)
- ✅ Plan structure (required fields, step numbering, field lengths)
- ✅ Dangerous content patterns (script tags, event handlers, eval calls)

**What Django Does NOT Validate:**
- ❌ DNS resolution (hostname → IP address)
- ❌ IP address blocking (private, loopback, metadata)
- ❌ Redirect destination safety
- ❌ Embedded credential stripping
- ❌ Cloud metadata endpoint protection

### Validation Layers

Django applies validation at **three layers**:

1. **Serializer Layer** (`serializers.py`)
   - Validates incoming request parameters
   - Applies `validate_url_for_worker()` to `target_url`
   - Returns 400 Bad Request if validation fails

2. **Planner Function Layer** (`services.py`)
   - Deterministic: `generate_deterministic_plan()` validates target_url before generation
   - AI: `generate_ai_plan()` validates target_url before calling NVIDIA
   - Fallback: Inherits deterministic validation

3. **Plan Output Layer** (`_validate_plan_final()`)
   - Final validation before returning plan to NestJS
   - Validates navigate step targets as URLs
   - Last defense against invalid plans reaching the worker

### Code Locations

| Function | File | Purpose |
|----------|------|---------|
| `validate_url_for_worker()` | `planner/services.py:23` | Core URL validation logic |
| `_validate_plan_final()` | `planner/services.py:168` | Final plan validation |
| `_validate_ai_generated_plan()` | `planner/services.py:206` | AI-generated plan structure validation |
| `PlanRequestSerializer.validate()` | `planner/serializers.py:19` | Request-level validation |

---

## Automation Worker (services/automation-worker)

### Responsibilities

**What Worker Validates:**
- ✅ DNS resolution to public IP addresses
- ✅ IP address blocking:
  - IPv4: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 127.0.0.0/8, 169.254.0.0/16
  - IPv6: ::1, fe80::/10, fc00::/7, link-local, unique-local
- ✅ Cloud metadata endpoints: 169.254.169.254, metadata.google.internal, 100.100.100.200
- ✅ Hostname blocklist: localhost, .local, .internal, .home.arpa
- ✅ Redirect destination validation (prevents HTTPS → HTTP downgrade)
- ✅ Embedded credential stripping (removes username:password@)
- ✅ Sensitive query parameter redaction (logs only)
- ✅ DNS rebinding protection (rejects hostnames resolving to private IPs)

**What Worker Assumes:**
- Plans come from potentially untrusted sources
- Django validation may be bypassed (defense-in-depth)
- Worker is the final authority before browser navigation

### Validation Layers

Worker applies validation at **two layers**:

1. **Schema Layer** (`schemas/job.schema.ts`)
   - Zod validation on job submission
   - Enforces field types, lengths, and control character rejection
   - Validates action types against `SUPPORTED_ACTIONS`

2. **Runtime Layer** (`security/url-security.ts`)
   - `validatePublicTargetUrl()` before each navigation
   - DNS resolution with 3-second timeout
   - IP address verification against private/loopback/metadata ranges
   - Redirect validation before following HTTP 3xx responses

### Code Locations

| Function | File | Purpose |
|----------|------|---------|
| `executionJobRequestSchema` | `schemas/job.schema.ts:35` | Job submission validation |
| `validatePublicTargetUrl()` | `security/url-security.ts:62` | Public URL validation with DNS |
| `revalidateRedirectDestination()` | `security/url-security.ts:148` | Redirect safety validation |
| `isPublicRoutableIp()` | `security/url-security.utils.ts:234` | IP address classification |
| `sanitizeUrlForLog()` | `security/url-security.utils.ts:339` | Credential/secret redaction |

---

## Validation Flow Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                     Client Request                           │
│            POST /api/planner/ai-plan/                        │
│         { target_url, goal, max_steps }                      │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│          Django Layer 1: Serializer Validation              │
│  ✓ URL length (max 2048 chars)                             │
│  ✓ Control characters (ASCII 0-31, 127)                    │
│  ✓ HTTP/HTTPS scheme                                       │
│  ✓ Hostname presence                                        │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│       Django Layer 2: Planner Function Validation           │
│  ✓ Re-validate target_url before generation                │
│  ✓ Generate plan (deterministic or AI)                     │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│         Django Layer 3: Plan Output Validation              │
│  ✓ Validate plan structure                                 │
│  ✓ Validate navigate step targets as URLs                  │
│  ✓ Ensure all actions are worker-supported                 │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│                   Return Plan to NestJS                     │
│                  (Gateway Service)                          │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│          Worker Layer 1: Schema Validation                  │
│  ✓ Zod schema validation                                   │
│  ✓ Control character rejection                             │
│  ✓ Action type validation                                  │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│        Worker Layer 2: Runtime URL Validation               │
│  ✓ DNS resolution (hostname → IP)                          │
│  ✓ IP address blocking (private/loopback/metadata)         │
│  ✓ Hostname blocklist check                                │
│  ✓ Redirect destination validation                         │
└──────────────────────┬──────────────────────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────────────────────┐
│              Playwright Browser Navigation                  │
│           (Final execution with safety limits)              │
└─────────────────────────────────────────────────────────────┘
```

---

## Supported Actions

Only **3 actions** are supported across both services:

| Action | Target Type | Django Validation | Worker Validation |
|--------|-------------|-------------------|-------------------|
| `navigate` | URL | Full URL syntax check | DNS + IP blocking + SSRF protection |
| `assert_page_ready` | CSS selector | Control char check | No additional validation |
| `check_runtime_errors` | URL or selector | Control char check | No additional validation |

**Deprecated Actions (no longer supported):**
- `verify_auth_flow`, `verify_search_flow`, `verify_form_validation`
- `inspect_navigation`, `capture_layout_snapshot`

**Constant Synchronization:**
- Django: `WORKER_SUPPORTED_ACTIONS` in `services.py:12`
- Worker: `SUPPORTED_ACTIONS` in `job.schema.ts:15`

---

## Security Test Coverage

### Django Tests

| Test File | Lines | Coverage |
|-----------|-------|----------|
| `tests.py` | 241 | URL validation, endpoint protection, planner validation |
| `test_worker_compatibility.py` | 346 | Action compatibility, field lengths, dangerous patterns |
| `test_ai_planner.py` | 575 | AI plan validation, security patterns, API key protection |

**Total:** 118+ test cases

### Worker Tests

| Test File | Lines | Coverage |
|-----------|-------|----------|
| `security.spec.ts` | 191 | SSRF, DNS rebinding, metadata access, redirect validation |

**Total:** 25+ test cases

---

## Common Security Scenarios

### Scenario 1: Malicious URL in Request

**Input:** `javascript:alert(1)`

**Django Response:**
- ✅ Serializer catches at request level
- ✅ Returns 400 Bad Request
- ✅ Error: "target_url must use HTTP or HTTPS scheme"

**Worker Response:**
- ❌ Never reaches worker (blocked by Django)

---

### Scenario 2: Private IP in Request

**Input:** `http://192.168.1.1/admin`

**Django Response:**
- ✅ Passes serializer (syntactically valid)
- ✅ Passes planner (valid HTTP URL)
- ✅ Returns 200 OK with valid plan

**Worker Response:**
- ✅ Blocks at runtime validation
- ✅ Error: "Target URL must not target loopback, private network, link-local, or reserved IP addresses"
- ✅ Job fails before browser navigation

**Why this is correct:**
- Django validates syntax, Worker validates semantics
- Worker has network context (can verify IP classification)
- Defense-in-depth: Multiple opportunities to catch attack

---

### Scenario 3: DNS Rebinding Attack

**Input:** `https://rebind.example.com/`

**DNS Resolution:**
- First lookup: Returns public IP (93.184.216.34)
- Second lookup: Returns private IP (192.168.1.1)

**Django Response:**
- ✅ Passes serializer (syntactically valid)
- ✅ Returns 200 OK with valid plan

**Worker Response:**
- ✅ Performs DNS lookup before navigation
- ✅ Detects private IP in resolution
- ✅ Blocks navigation
- ✅ Error: "Target hostname resolved to a disallowed private, loopback, link-local, or reserved IP address"

**Why this is correct:**
- Django cannot perform DNS resolution (no network context at plan time)
- Worker performs DNS resolution at navigation time (has full network context)
- Worker is final authority for navigation decisions

---

### Scenario 4: HTTPS → HTTP Redirect

**Input:** `https://example.com/redirect-to-http`

**Server Response:** `302 Location: http://example.com/insecure`

**Django Response:**
- ✅ Passes all validation (original URL is valid HTTPS)

**Worker Response:**
- ✅ Follows redirect
- ✅ Detects protocol downgrade
- ✅ Error: "Redirect downgrade from https:// to http:// is not allowed"
- ✅ Stops navigation

**Why this is correct:**
- Django validates initial URL only (doesn't know about redirects)
- Worker validates redirect destinations at runtime
- Prevents SSL stripping attacks

---

## Synchronized Constants

Both services must maintain identical values for:

| Constant | Django | Worker | Value |
|----------|--------|--------|-------|
| Max URL length | `MAX_WEBSITE_URL_LENGTH` | `MAX_WEBSITE_URL_LENGTH` | 2048 |
| Max description | `MAX_DESCRIPTION_LENGTH` | (plan schema) | 500 |
| Max expected result | `MAX_EXPECTED_RESULT_LENGTH` | (plan schema) | 500 |
| Supported actions | `WORKER_SUPPORTED_ACTIONS` | `SUPPORTED_ACTIONS` | 3 actions |

**Verification:**
- Django: `services/ai-service/planner/services.py:11`
- Worker: `services/automation-worker/src/security/url-security.utils.ts:3`

---

## Why This Architecture?

### Design Principles

1. **Early Rejection**
   - Django catches obviously invalid URLs before expensive operations
   - Reduces load on worker and NVIDIA API

2. **Defense-in-Depth**
   - Multiple validation layers catch different attack classes
   - No single point of failure

3. **Separation of Concerns**
   - Django: Plan structure and syntax
   - Worker: Network security and runtime safety

4. **Context-Appropriate Validation**
   - Django validates at plan generation time (no network context)
   - Worker validates at navigation time (full network context)

5. **Worker as Final Authority**
   - Worker makes ultimate navigation decision
   - Worker has most complete security context
   - Worker protects against all attack vectors

---

## Development Guidelines

### When Adding New URL Fields

1. Apply `validate_url_for_worker()` in Django serializer
2. Add to `_validate_plan_final()` if field is in plan output
3. Worker will automatically validate at runtime (no changes needed)

### When Modifying Action Types

1. Update `WORKER_SUPPORTED_ACTIONS` in Django `services.py`
2. Update `SUPPORTED_ACTIONS` in Worker `job.schema.ts`
3. Update `AI_PLANNER_QUICK_REFERENCE.md`
4. Add tests in both Django and Worker test suites

### When Adding Security Checks

**Add to Django if:**
- Check is syntax-based (control characters, length, scheme)
- Check can be performed without network access
- Check should fail fast (before plan generation)

**Add to Worker if:**
- Check requires DNS resolution
- Check requires IP address classification
- Check is navigation-time specific (redirects, WebSockets)

---

## Production Deployment Checklist

- [ ] Django test suite passes (118+ tests)
- [ ] Worker test suite passes (25+ tests)
- [ ] `WORKER_SUPPORTED_ACTIONS` matches `SUPPORTED_ACTIONS`
- [ ] `MAX_WEBSITE_URL_LENGTH` synchronized (2048)
- [ ] Quick reference documentation updated
- [ ] Security audit findings addressed
- [ ] Integration tests with real NVIDIA API (if configured)

---

## References

- **Django Implementation:** `services/ai-service/planner/services.py`
- **Worker Implementation:** `services/automation-worker/src/security/url-security.ts`
- **Quick Reference:** `services/ai-service/planner/AI_PLANNER_QUICK_REFERENCE.md`
- **Security Audit:** Latest audit report in project root
- **Architecture Docs:** `docs/architecture.md`, `ARCHI.md`

---

**END OF SECURITY BOUNDARIES DOCUMENTATION**
