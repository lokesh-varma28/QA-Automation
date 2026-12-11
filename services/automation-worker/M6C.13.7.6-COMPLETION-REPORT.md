# M6C.13.7.6: Enforce Mandatory Execution-Start Client — Completion Report

## Objective
Make `executionStartClient` a mandatory constructor dependency for `SingleConcurrencyJobQueue` to enforce fail-closed guarantees for every job execution.

## Changes Made

### 1. Core Queue Implementation (`src/queue/job-queue.ts`)

#### Constructor Signature Change
- **Before**: `executionStartClient` was optional in `JobQueueOptions`
- **After**: `executionStartClient` is now a required constructor parameter (3rd parameter)

```typescript
// Old signature
constructor(
  executor: JobExecutor,
  callbackClient: CallbackClient,
  maxQueuedJobs = 20,
  options: JobQueueOptions = {},
)

// New signature
constructor(
  executor: JobExecutor,
  callbackClient: CallbackClient,
  executionStartClient: ExecutionStartClient,
  maxQueuedJobs = 20,
  options: JobQueueOptions = {},
)
```

#### Removed Optional Conditional
- Removed `if (this.executionStartClient)` conditional in `executeTrackedJob()`
- Execution-start is now **always** called before browser launch
- No code path exists that allows Playwright to start without API acknowledgement

#### Type Changes
- `executionStartClient?: ExecutionStartClient` removed from `JobQueueOptions`
- `private readonly executionStartClient?: ExecutionStartClient` changed to required field
- `private readonly executionStartClient: ExecutionStartClient`

### 2. Production Server Wiring (`src/server.ts`)

Updated `createWorkerApp()` to pass `executionStartClient` as a constructor parameter:

```typescript
const queue = new SingleConcurrencyJobQueue(
  runner,
  callbackClient,
  executionStartClient,  // Now 3rd parameter
  config.maxQueuedJobs,
  {
    // executionStartClient removed from options
    maxConcurrentCallbacks: config.maxConcurrentCallbacks,
    maxQueuedCallbacks: config.maxQueuedCallbacks,
    sharedSecretForLog: config.sharedSecret,
    workerId: config.workerId,
    ...options.queueOptions,
  },
);
```

### 3. Test Updates

#### Created `test/mandatory-execution-start.spec.ts` (7 tests)
New comprehensive test suite covering:
1. ✅ Constructor requires execution-start client
2. ✅ Successful acknowledgement allows execution
3. ✅ HTTP 409 conflict prevents execution without blocking queue
4. ✅ Retry exhaustion prevents execution and delivers failure callback
5. ✅ Queue continues processing after rejected execution-start
6. ✅ Shutdown aborts in-flight execution-start cleanly
7. ✅ Existing callback and shutdown behavior preserved

#### Updated `test/job-queue.spec.ts` (7 tests)
- Added import for `ExecutionStartClient` interface
- Created `createMockExecutionStartClient()` helper
- Updated all 7 queue instantiations to include mock execution-start client

#### Updated `test/shutdown-lifecycle.spec.ts` (4 tests)
- Added import for `ExecutionStartClient` interface  
- Created `createMockExecutionStartClient()` helper
- Updated 2 queue instantiations to include mock execution-start client

## Verification Results

### Test Results

#### Focused Queue & Execution-Start Tests
```
✓ test/mandatory-execution-start.spec.ts (7 tests) - ALL PASSED
✓ test/job-queue.spec.ts (7 tests) - ALL PASSED
✓ test/execution-start-integration.spec.ts (5 tests) - ALL PASSED
✓ test/shutdown-lifecycle.spec.ts (4 tests) - ALL PASSED
✓ test/http-server.spec.ts (17 tests) - ALL PASSED
✓ test/api-execution-start.client.spec.ts (15 tests) - ALL PASSED

Combined: 55 tests PASSED
```

#### Full Test Suite
```
Test Files: 1 failed (pre-existing) | 21 passed (22)
Tests: 1 failed (pre-existing tsx issue) | 244 passed (245)
Duration: 109.54s
```

**Note**: The single failure in `browser-evaluate-tsx.spec.ts` is a pre-existing issue unrelated to this milestone (tsx `__name` serialization regression).

### Production Build & Type Check
```
✓ npm run build - SUCCESS (TypeScript production build)
✓ npm run lint - SUCCESS (1 pre-existing warning unrelated to changes)
✗ npm run typecheck - 1 pre-existing error in test/job-schema.spec.ts (unrelated)
```

## Behavioral Guarantees

### Enforced Fail-Closed Behavior
1. **Every** `SingleConcurrencyJobQueue` instance **must** have an `executionStartClient`
2. **Every** dequeued job **must** receive API acknowledgement before browser launch
3. **No** code path allows Playwright to start without execution-start confirmation

### Rejection Handling
Jobs rejected by execution-start (409, 401/403, 400/404, transient exhaustion):
- ✅ Never launch browser
- ✅ Never block subsequent jobs in FIFO queue
- ✅ Emit failure callback only for transient exhaustion (not conflicts/auth failures)
- ✅ Preserve duplicate-job protection even after rejection

### Shutdown Integration
- ✅ In-flight execution-start aborts cleanly via `AbortSignal`
- ✅ Aborted jobs do not launch browser or emit callbacks
- ✅ Counted as `unstartedShutdownJobsCount` for watchdog reconciliation
- ✅ Shutdown budget and drain behavior unchanged

## Files Modified

### Source Files (3)
1. `src/queue/job-queue.ts` - Made executionStartClient mandatory, removed conditional path
2. `src/server.ts` - Updated queue instantiation to pass executionStartClient as parameter
3. *(No changes to `src/clients/api-execution-start.client.ts` - interface unchanged)*

### Test Files (3 updated, 1 created)
1. `test/job-queue.spec.ts` - Updated 7 queue instantiations with mock client
2. `test/shutdown-lifecycle.spec.ts` - Updated 2 queue instantiations with mock client
3. `test/mandatory-execution-start.spec.ts` - **Created** comprehensive mandatory enforcement test suite
4. *(No changes required to integration tests - `createWorkerApp()` automatically provides client)*

## Remaining Limitations

### None Related to This Milestone
All requirements met:
- ✅ Execution-start is mandatory for every queue instance
- ✅ No conditional path allows skipping execution-start
- ✅ All tests supply explicit mock execution-start clients
- ✅ Production wiring preserved
- ✅ Existing retry, authentication, conflict, timeout, shutdown behavior intact
- ✅ Playwright cannot start without valid acknowledgement
- ✅ Failed execution-start does not block FIFO queue
- ✅ No unnecessary abstractions or dependencies added

### Pre-Existing Issues (Not Addressed)
1. `test/browser-evaluate-tsx.spec.ts` - tsx `__name` serialization failure (unrelated)
2. `test/job-schema.spec.ts` - TypeScript strict null check warning (unrelated)
3. `src/execution/playwright-runner.ts` - oxlint unbound-method warning (unrelated)

## Summary

**Status**: ✅ **COMPLETE**

M6C.13.7.6 successfully enforces mandatory execution-start client for `SingleConcurrencyJobQueue`. Every queue instance now requires an `ExecutionStartClient`, and no code path allows Playwright execution without API acknowledgement. The fail-closed guarantee is now structurally enforced at construction time.

**Test Coverage**: 55 focused tests passing across queue, execution-start, shutdown, and integration test suites.

**Breaking Change**: Queue constructor signature changed, but all instantiations (production and test) updated successfully.

**Next Milestone**: Not started (per constraints).
