# Error Flow Diagram: Prisma Errors in AutoQA

## Scenario 1: Controller Request → Prisma Error → HTTP Response

```
┌─────────────────────────────────────────────────────────────────────────┐
│ HTTP Request: POST /api/v1/test-runs                                    │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │
                                 ▼
         ┌───────────────────────────────────────┐
         │ TestRunsController.create()           │
         │   → TestRunsService.createTestRun()   │
         └───────────────────┬───────────────────┘
                             │
                             ▼
         ┌────────────────────────────────────────────┐
         │ PrismaTestRunsRepository.create()          │
         │   await this.prisma.testRun.create({...})  │
         └───────────────────┬────────────────────────┘
                             │
                             ▼
         ┌─────────────────────────────────────────────────────────────┐
         │ 💥 DATABASE CONNECTION LOST!                                │
         │ Prisma throws:                                              │
         │ PrismaClientKnownRequestError {                             │
         │   code: 'P1017',                                            │
         │   message: 'Server closed connection for                    │
         │             postgresql://user:pass@host:5432/db'            │
         │ }                                                            │
         └───────────────────┬─────────────────────────────────────────┘
                             │
                             ▼ Exception propagates up (NO try-catch)
         ┌───────────────────────────────────────┐
         │ NestJS ExceptionsHandler              │
         │   → BaseExceptionFilter.catch()       │
         └───────────────────┬───────────────────┘
                             │
                             ▼ Checks: exception instanceof HttpException?
         ┌───────────────────────────────────────────────────────────────┐
         │ BaseExceptionFilter.handleUnknownError()                      │
         │                                                                │
         │ body = {                                                       │
         │   statusCode: 500,                                             │
         │   message: "Internal server error"  ← GENERIC, SAFE           │
         │ }                                                              │
         │                                                                │
         │ BaseExceptionFilter.logger.error(exception) ← FULL ERROR LOGGED│
         └───────────────────┬───────────────────────────────────────────┘
                             │
                             ▼
         ┌─────────────────────────────────────────┐
         │ HTTP Response: 500                      │
         │ {                                        │
         │   "statusCode": 500,                     │
         │   "message": "Internal server error"     │
         │ }                                        │
         │                                          │
         │ ✅ NO CREDENTIAL LEAKAGE                 │
         └─────────────────────────────────────────┘
                             │
                             ▼
         ┌──────────────────────────────────────────────────────────────┐
         │ NestJS Internal Logger (console.error):                      │
         │                                                               │
         │ [ExceptionsHandler] PrismaClientKnownRequestError: Server    │
         │ closed connection for postgresql://user:pass@host:5432/db    │
         │   at PrismaClient.$connect (...)                             │
         │   Stack trace...                                             │
         │                                                               │
         │ ⚠️ CREDENTIALS IN LOGS (but not in HTTP response)            │
         └──────────────────────────────────────────────────────────────┘
```

**Key Observations:**
1. ✅ Repository does NOT wrap Prisma operations → errors propagate naturally
2. ✅ NestJS catches ALL exceptions at the filter layer
3. ✅ HTTP response gets generic "Internal server error"
4. ✅ Full error (including credentials) is logged internally for debugging
5. ✅ Clients NEVER see raw Prisma error messages

---

## Scenario 2: Watchdog Timeout → Repository Error → Logger

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Timer expires: executionWatchdog for testRunId="abc-123"               │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │
                                 ▼
         ┌───────────────────────────────────────────────────────────┐
         │ TestRunsService.handleExecutionWatchdogTimeout()          │
         │   try {                                                    │
         │     const current = await repository.findById(testRunId); │
         └───────────────────┬───────────────────────────────────────┘
                             │
                             ▼
         ┌────────────────────────────────────────────────────────────┐
         │ PrismaTestRunsRepository.findById()                        │
         │   await this.prisma.testRun.findUnique({...})              │
         └───────────────────┬────────────────────────────────────────┘
                             │
                             ▼
         ┌─────────────────────────────────────────────────────────────┐
         │ 💥 DATABASE CONNECTION LOST!                                │
         │ Prisma throws:                                              │
         │ PrismaClientUnknownRequestError {                           │
         │   message: 'Connection to postgresql://user:pass@host:5432  │
         │             timed out (ETIMEDOUT)'                          │
         │ }                                                            │
         └───────────────────┬─────────────────────────────────────────┘
                             │
                             ▼ Exception propagates back to watchdog
         ┌────────────────────────────────────────────────────────────┐
         │ TestRunsService.handleExecutionWatchdogTimeout()           │
         │   } catch (error) {                                        │
         │     this.logger.error({                                    │
         │       message: 'Failed to mark timed-out test run as ...',│
         │       testRunId,                                           │
         │       error: error.message  ← CURRENT CODE (LINE 449)     │
         │     });                                                    │
         │   }                                                         │
         └───────────────────┬────────────────────────────────────────┘
                             │
                             ▼
         ┌──────────────────────────────────────────────────────────────┐
         │ NestJS Logger Output:                                        │
         │                                                               │
         │ {                                                             │
         │   "message": "Failed to mark timed-out test run as failed",  │
         │   "testRunId": "abc-123",                                     │
         │   "error": "Connection to postgresql://user:pass@host:5432   │
         │             timed out (ETIMEDOUT)"                            │
         │ }                                                             │
         │                                                               │
         │ ⚠️ CREDENTIALS LOGGED (not in HTTP, but in internal logs)    │
         └──────────────────────────────────────────────────────────────┘
```

**Key Observations:**
1. ⚠️ Watchdog catch block logs raw `error.message`
2. ⚠️ This is the ONLY code path that could log unsanitized Prisma errors
3. ✅ This is NOT an HTTP response (no client exposure)
4. ⚠️ Could be an issue if logs are sent to external/untrusted systems
5. ⚠️ Low likelihood (requires database failure during watchdog execution)

---

## Scenario 3: Startup Connection Error (Already Protected)

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Application Bootstrap: NestFactory.create(AppModule)                    │
└────────────────────────────────┬────────────────────────────────────────┘
                                 │
                                 ▼
         ┌───────────────────────────────────────┐
         │ PrismaService.onModuleInit()          │
         │   try {                                │
         │     await this.$connect();             │
         └───────────────────┬───────────────────┘
                             │
                             ▼
         ┌─────────────────────────────────────────────────────────────┐
         │ 💥 CONNECTION FAILED!                                        │
         │ Prisma throws:                                              │
         │ PrismaClientInitializationError {                           │
         │   code: 'P1001',                                            │
         │   message: "Can't reach database server at `host:6543`     │
         │             using postgresql://user:pass@host:6543/db      │
         │             (DIRECT_URL=postgresql://user:pass@...)"       │
         │ }                                                            │
         └───────────────────┬─────────────────────────────────────────┘
                             │
                             ▼
         ┌──────────────────────────────────────────────────────────────┐
         │ PrismaService.onModuleInit() catch block                     │
         │   } catch (error) {                                          │
         │     const sanitizedError = sanitizePrismaConnectionError(err)│
         │     console.error('[PrismaService] ✗ Failed: ' +             │
         │                   sanitizedError);                           │
         │     throw new Error('Failed to connect... Error: ' +         │
         │                     sanitizedError);                         │
         │   }                                                           │
         └───────────────────┬──────────────────────────────────────────┘
                             │
                             ▼
         ┌──────────────────────────────────────────────────────────────┐
         │ Console Output:                                              │
         │                                                               │
         │ [PrismaService] ✗ Failed to connect to PostgreSQL:           │
         │ [PrismaClientInitializationError | P1001] Connection refused │
         │ or database server unreachable                               │
         │                                                               │
         │ ✅ NO CREDENTIALS IN OUTPUT                                   │
         └──────────────────────────────────────────────────────────────┘
                             │
                             ▼
         ┌─────────────────────────────────────────────────────────────┐
         │ Application Startup FAILS                                   │
         │ (Before any HTTP requests can be received)                  │
         │                                                              │
         │ ✅ STARTUP ERRORS ALREADY SANITIZED                          │
         └─────────────────────────────────────────────────────────────┘
```

**Key Observations:**
1. ✅ Startup connection errors are ALREADY sanitized
2. ✅ `sanitizePrismaConnectionError()` removes all credentials
3. ✅ Application fails before accepting HTTP requests
4. ✅ This code path is well-protected

---

## Security Summary by Code Path

| Code Path | Prisma Error Source | Current Protection | HTTP Safe? | Log Safe? | Action Needed |
|-----------|---------------------|-------------------|------------|-----------|---------------|
| **HTTP Request → Controller → Service → Repository** | Query-time Prisma error | NestJS `BaseExceptionFilter` | ✅ YES | ⚠️ Logs contain credentials | ❌ None (HTTP safe) |
| **Startup → PrismaService.onModuleInit()** | Connection error | `sanitizePrismaConnectionError()` | ✅ YES | ✅ YES | ❌ None (already protected) |
| **Watchdog Timer → Repository** | Query-time Prisma error | None | ✅ N/A (no HTTP response) | ❌ NO | ✅ Add sanitization |

---

## Recommended Fix: Watchdog Logger Sanitization

### Before (Current Code):
```typescript
} catch (error) {
  this.logger.error({
    message: 'Failed to mark timed-out test run as failed',
    testRunId,
    error: error instanceof Error ? error.message : 'unknown error',
    //                               ^^^^^^^^^^^^
    //                               Could contain credentials
  });
}
```

### After (Recommended):
```typescript
} catch (error) {
  const sanitizedError = error instanceof Error
    ? sanitizePrismaConnectionError(error)
    : 'unknown error';
  
  this.logger.error({
    message: 'Failed to mark timed-out test run as failed',
    testRunId,
    error: sanitizedError,  // ✅ Always safe
  });
}
```

**Impact:** Single defensive improvement, zero architectural changes.
