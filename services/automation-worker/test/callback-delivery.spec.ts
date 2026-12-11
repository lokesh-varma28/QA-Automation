import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiCallbackClient,
  type CallbackClient,
} from '../src/callback/api-callback.client.js';
import {
  CallbackCapacityError,
  CallbackDeliveryQueue,
  DuplicateCallbackError,
} from '../src/callback/callback-delivery.js';
import { parseWorkerConfig } from '../src/config/env.js';
import {
  GENERIC_BLOCKED_REQUEST_REASON,
  GENERIC_SKIP_REASON_CODE,
  GENERIC_SKIP_REASON_MESSAGE,
} from '../src/security/callback-reason-sanitizer.js';
import type { ExecutionResult } from '../src/types/contracts.js';

function createDeferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSampleExecutionResult(
  overrides: Partial<ExecutionResult> = {},
): ExecutionResult {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status: 'passed',
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: '2026-12-06T10:00:01.000Z',
    durationMs: 1000,
    finalUrl: 'https://example.com/',
    httpStatus: 200,
    pageTitle: 'Example',
    summary: {
      totalSteps: 1,
      passedSteps: 1,
      failedSteps: 0,
      skippedSteps: 0,
      pageErrorCount: 0,
      http5xxCount: 0,
      consoleErrorCount: 0,
      blockedRequestCount: 0,
    },
    steps: [],
    pageErrors: [],
    http5xxResponses: [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: null,
    error: null,
    ...overrides,
  };
}

describe('CallbackDeliveryQueue', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('tracks active and queued callbacks independently and enforces FIFO ordering under concurrency bounds', async () => {
    const gates = new Map<string, ReturnType<typeof createDeferred>>();
    const startedOrder: string[] = [];
    const completedOrder: string[] = [];

    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId: string) => {
        startedOrder.push(testRunId);
        const gate = gates.get(testRunId);
        if (gate) {
          await gate.promise;
        }
        completedOrder.push(testRunId);
      }),
    };

    const queue = new CallbackDeliveryQueue(callbackClient, {
      maxConcurrentDeliveries: 2,
      maxQueuedDeliveries: 2,
    });

    gates.set('run-1', createDeferred());
    gates.set('run-2', createDeferred());
    gates.set('run-3', createDeferred());
    gates.set('run-4', createDeferred());

    queue.enqueue('run-1', createSampleExecutionResult());
    queue.enqueue('run-2', createSampleExecutionResult());
    queue.enqueue('run-3', createSampleExecutionResult());
    queue.enqueue('run-4', createSampleExecutionResult());

    expect(queue.getStats()).toMatchObject({
      activeCallbacks: 2,
      queuedCallbacks: 2,
      pendingCallbacks: 4,
      maxConcurrentCallbacks: 2,
      maxQueuedCallbacks: 2,
      totalCapacity: 4,
      capacityExhausted: true,
    });

    await vi.waitFor(() => {
      expect(startedOrder).toEqual(['run-1', 'run-2']);
    });

    // Release run-1; run-3 should start immediately in FIFO order.
    gates.get('run-1')!.resolve();
    await vi.waitFor(() => {
      expect(startedOrder).toEqual(['run-1', 'run-2', 'run-3']);
    });
    expect(queue.getStats()).toMatchObject({
      activeCallbacks: 2,
      queuedCallbacks: 1,
      capacityExhausted: false,
    });

    gates.get('run-2')!.resolve();
    gates.get('run-3')!.resolve();
    gates.get('run-4')!.resolve();

    const drainResult = await queue.drain(1000);
    expect(drainResult).toEqual({
      drained: true,
      remainingActive: 0,
      remainingQueued: 0,
      undeliveredTestRunIds: [],
    });
    expect(startedOrder).toEqual(['run-1', 'run-2', 'run-3', 'run-4']);
    expect(completedOrder).toHaveLength(4);
  });

  it('bounds callback queue growth and throws CallbackCapacityError explicitly when exhausted', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const gate1 = createDeferred();
    const gate2 = createDeferred();
    const reportResultSpy = vi.fn(async (testRunId: string) => {
      if (testRunId === 'run-1') {
        await gate1.promise;
      } else if (testRunId === 'run-2') {
        await gate2.promise;
      }
    });
    const callbackClient: CallbackClient = {
      reportResult: reportResultSpy,
    };

    const queue = new CallbackDeliveryQueue(callbackClient, {
      maxConcurrentDeliveries: 1,
      maxQueuedDeliveries: 1,
    });

    queue.enqueue('run-1', createSampleExecutionResult());
    queue.enqueue('run-2', createSampleExecutionResult());

    expect(queue.hasCapacity()).toBe(false);
    expect(() =>
      queue.enqueue('run-3', createSampleExecutionResult()),
    ).toThrow(CallbackCapacityError);

    expect(queue.getStats().rejectedCallbackCount).toBe(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]!.join(' ')).toContain('run-3');

    // Duplicate callback while tracked is also rejected explicitly.
    expect(() =>
      queue.enqueue('run-1', createSampleExecutionResult()),
    ).toThrow(DuplicateCallbackError);

    // Capacity recovers once run-1 completes.
    gate1.resolve();
    await queue.waitForCapacity();
    expect(queue.hasCapacity()).toBe(true);
    queue.enqueue('run-3', createSampleExecutionResult());

    gate2.resolve();
    const drained = await queue.drain(1000);
    expect(drained.drained).toBe(true);
    expect(reportResultSpy).toHaveBeenCalledTimes(3);
  });

  it('isolates rejected callback promises without losing tracking or blocking subsequent callbacks', async () => {
    const testSecret = 'callback-delivery-secret-value-123456';
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const delivered: string[] = [];
    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async (testRunId: string) => {
        if (testRunId === 'run-boom') {
          throw new Error(
            `Transport failed secret=${testSecret} postgresql://u:Pass123@db.internal:5432/app`,
          );
        }
        delivered.push(testRunId);
      }),
    };

    const queue = new CallbackDeliveryQueue(callbackClient, {
      maxConcurrentDeliveries: 1,
      maxQueuedDeliveries: 2,
      sharedSecretForLog: testSecret,
    });

    queue.enqueue('run-boom', createSampleExecutionResult());
    queue.enqueue('run-next', createSampleExecutionResult());

    const drainResult = await queue.drain(1000);
    expect(drainResult.drained).toBe(true);
    expect(delivered).toEqual(['run-next']);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('run-boom');
    expect(logged).not.toContain(testSecret);
    expect(logged).not.toContain('Pass123');
    expect(logged).toContain('postgresql:[REDACTED]');
  });

  it('waits within drain budget and explicitly reports undelivered callbacks when budget expires', async () => {
    vi.useFakeTimers();

    const gate1 = createDeferred();
    const callbackClient: CallbackClient = {
      reportResult: vi.fn(async () => {
        await gate1.promise;
      }),
    };

    const queue = new CallbackDeliveryQueue(callbackClient, {
      maxConcurrentDeliveries: 1,
      maxQueuedDeliveries: 2,
    });

    queue.enqueue('run-stuck-1', createSampleExecutionResult());
    queue.enqueue('run-queued-2', createSampleExecutionResult());

    const drainPromise = queue.drain(500);

    await vi.advanceTimersByTimeAsync(499);
    expect(queue.getPendingTestRunIds()).toEqual([
      'run-stuck-1',
      'run-queued-2',
    ]);

    await vi.advanceTimersByTimeAsync(1);
    const result = await drainPromise;

    expect(result).toEqual({
      drained: false,
      remainingActive: 1,
      remainingQueued: 1,
      undeliveredTestRunIds: ['run-stuck-1', 'run-queued-2'],
    });

    // Clean up pending delivery so no test state leaks.
    gate1.resolve();
    await queue.drain(500);
  });

  it('preserves ApiCallbackClient 3-attempt retries and sensitive-log sanitization through CallbackDeliveryQueue', async () => {
    vi.useFakeTimers();

    const testSecret = 'api-cb-queue-secret-value-1234567890';
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: testSecret,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockRejectedValueOnce(
        new Error(
          `Timeout with secret=${testSecret} postgresql://admin:SuperSecretPass@db.internal:5432/autoqa`,
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );

    const client = new ApiCallbackClient(config);
    const deliveryQueue = new CallbackDeliveryQueue(client, {
      maxConcurrentDeliveries: 2,
      maxQueuedDeliveries: 5,
      sharedSecretForLog: config.sharedSecret,
    });

    deliveryQueue.enqueue(
      'run-retry-sanitized',
      createSampleExecutionResult({
        blockedRequests: [
          {
            url: 'https://example.com/api',
            resourceType: 'fetch',
            reason: `Bearer SecretJwtToken999 ${testSecret}`,
            timestamp: '2026-12-06T10:00:00.000Z',
          },
        ],
        skippedChecks: [
          {
            checkType: 'internal-link',
            target: 'https://example.com/private',
            reasonCode: 'SECRET_REASON',
            reason: 'at SecretFn (/Users/dev/secret.ts:10:2)',
          },
        ],
      }),
    );

    const drainPromise = deliveryQueue.drain(2_000);
    await vi.advanceTimersByTimeAsync(750);
    const drainResult = await drainPromise;

    expect(drainResult.drained).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(errorSpy).not.toHaveBeenCalled();

    const rawBody = fetchSpy.mock.calls[2]?.[1]?.body as string;
    const sentPayload = JSON.parse(rawBody) as ExecutionResult;
    expect(sentPayload.blockedRequests[0]?.reason).toBe(
      GENERIC_BLOCKED_REQUEST_REASON,
    );
    expect(sentPayload.skippedChecks?.[0]).toEqual({
      checkType: 'internal-link',
      target: 'https://example.com/private',
      reasonCode: GENERIC_SKIP_REASON_CODE,
      reason: GENERIC_SKIP_REASON_MESSAGE,
    });
    expect(rawBody).not.toContain('SecretJwtToken999');
    expect(rawBody).not.toContain(testSecret);
  });
});
