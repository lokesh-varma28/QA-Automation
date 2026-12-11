import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiCallbackClient } from '../src/callback/api-callback.client.js';
import { parseWorkerConfig, WORKER_SHARED_SECRET_HEADER } from '../src/config/env.js';
import {
  GENERIC_BLOCKED_REQUEST_REASON,
  GENERIC_SKIP_REASON_CODE,
  GENERIC_SKIP_REASON_MESSAGE,
  SKIP_REASON_MESSAGES,
} from '../src/security/callback-reason-sanitizer.js';
import type { ExecutionResult } from '../src/types/contracts.js';

const TEST_SECRET = 'test-worker-callback-secret-123456';

function createExecutionResult(
  overrides: Partial<ExecutionResult> = {},
): ExecutionResult {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status: 'passed',
    startedAt: '2026-12-06T10:00:00.000Z',
    endedAt: '2026-12-06T10:00:02.000Z',
    durationMs: 2000,
    finalUrl: 'https://example.com/',
    httpStatus: 200,
    pageTitle: 'Example Domain',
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

describe('ApiCallbackClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('uses the 25,000 ms default timeout on callback requests', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const controller = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );

    const client = new ApiCallbackClient(config);
    await client.reportResult('run-default-25s', createExecutionResult());

    expect(config.callbackTimeoutMs).toBe(25_000);
    expect(timeoutSpy).toHaveBeenCalledTimes(1);
    expect(timeoutSpy).toHaveBeenCalledWith(25_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(
      'http://127.0.0.1:4000/api/v1/internal/test-runs/run-default-25s/execution-result',
    );
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(controller.signal);
    expect(init?.headers).toMatchObject({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      [WORKER_SHARED_SECRET_HEADER]: TEST_SECRET,
    });
  });

  it('uses explicit WORKER_CALLBACK_TIMEOUT_MS override on callback requests', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
      WORKER_CALLBACK_TIMEOUT_MS: '18500',
    });

    const controller = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );

    const client = new ApiCallbackClient(config);
    await client.reportResult('run-override', createExecutionResult());

    expect(config.callbackTimeoutMs).toBe(18_500);
    expect(timeoutSpy).toHaveBeenCalledWith(18_500);
    expect(fetchSpy.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it('aborts slow HTTP callback requests at configured timeout and retries up to 3 attempts', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    let receivedRequests = 0;
    const hangingServer: Server = createServer((_req, _res) => {
      receivedRequests += 1;
      // Intentionally leave response open to trigger AbortSignal.timeout
    });

    await new Promise<void>((resolve) => {
      hangingServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (hangingServer.address() as AddressInfo).port;

    try {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: `http://127.0.0.1:${port}`,
        WORKER_CALLBACK_TIMEOUT_MS: '250',
      });

      const client = new ApiCallbackClient(config);
      await client.reportResult('run-real-timeout', createExecutionResult());

      expect(receivedRequests).toBe(3);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logLine = errorSpy.mock.calls[0]!.join(' ');
      expect(logLine).toContain('run-real-timeout');
      expect(logLine).toMatch(/timeout|aborted/i);
      expect(logLine).not.toContain(TEST_SECRET);
    } finally {
      hangingServer.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        hangingServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  });

  it('preserves 3-attempt retry behavior and 250ms/500ms backoffs on 5xx responses', async () => {
    vi.useFakeTimers();

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const controller = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('err', { status: 503 }))
      .mockResolvedValueOnce(new Response('err', { status: 502 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );

    const client = new ApiCallbackClient(config);
    const pending = client.reportResult('run-retry-5xx', createExecutionResult());

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(249);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(499);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    await pending;
    expect(timeoutSpy).toHaveBeenCalledTimes(3);
    expect(timeoutSpy).toHaveBeenNthCalledWith(1, 25_000);
    expect(timeoutSpy).toHaveBeenNthCalledWith(2, 25_000);
    expect(timeoutSpy).toHaveBeenNthCalledWith(3, 25_000);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('preserves 3-attempt retry behavior and 250ms/500ms backoffs on timeout errors', async () => {
    vi.useFakeTimers();

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );

    const client = new ApiCallbackClient(config);
    const pending = client.reportResult(
      'run-retry-timeout',
      createExecutionResult(),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(249);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(499);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(3);

    await pending;
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toContain('run-retry-timeout');
    expect(errorSpy.mock.calls[0]?.[1]).toBe(
      'The operation was aborted due to timeout',
    );
  });

  it.each([400, 401, 404, 409])(
    'does not retry deterministic HTTP %i responses and omits secrets/body from logs',
    async (status) => {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: 'http://127.0.0.1:4000',
      });

      const errorSpy = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            message: `sensitive-body-leak ${TEST_SECRET}`,
          }),
          { status },
        ),
      );

      const client = new ApiCallbackClient(config);
      await client.reportResult(`run-${status}`, createExecutionResult());

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const serializedLogs = JSON.stringify(errorSpy.mock.calls);
      expect(serializedLogs).toContain(`testRunId=run-${status}`);
      expect(serializedLogs).toContain(`status=${status}`);
      expect(serializedLogs).not.toContain(TEST_SECRET);
      expect(serializedLogs).not.toContain('sensitive-body-leak');
    },
  );

  it('sanitizes timeout/retry error logs and outbound ExecutionResult reasons across retries', async () => {
    vi.useFakeTimers();

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const fakeDbUrl =
      'postgresql://fake_user:FakeDbPass666@db.internal:5432/autoqa';
    const fakeCredUrl =
      'https://svc:FakeWebhookPass999@api.internal:4000/cb?token=FakeQueryToken888';
    const fakeBearer = 'Bearer FakeJwtToken777';
    const fakePath = 'C:\\Users\\fake\\secret.ts:42:9';

    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const sensitiveError = new Error(
      `Timeout calling ${fakeCredUrl} with ${fakeBearer}, secret=${TEST_SECRET}, db=${fakeDbUrl}\n    at InternalClient.send (${fakePath})`,
    );

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(sensitiveError);

    const unsafeResult = createExecutionResult({
      blockedRequests: [
        {
          url: 'https://example.com/private',
          resourceType: 'fetch',
          reason: `Authorization: ${fakeBearer} ${fakeDbUrl}`,
          timestamp: '2026-12-06T10:00:01.000Z',
        },
      ],
      domInventory: {
        status: 'skipped',
        skipReason: `DOM discovery skipped due to inspection error: ${fakeDbUrl}`,
        pageUrl: 'https://example.com/',
        totalElementsDiscovered: 0,
        storedElementCount: 0,
        truncated: false,
        countsByType: {
          button: 0,
          link: 0,
          'text-input': 0,
          'password-input': 0,
          'email-input': 0,
          textarea: 0,
          select: 0,
          form: 0,
          image: 0,
          heading: 0,
          'nav-landmark': 0,
          'main-landmark': 0,
        },
        linkCheckSummary: {
          totalCandidates: 0,
          checkedCount: 0,
          workingCount: 0,
          brokenCount: 0,
          skippedCount: 0,
        },
        elements: [],
      },
      skippedChecks: [
        {
          checkType: 'internal-link',
          target: 'https://example.com/admin',
          reasonCode: 'CUSTOM_SECRET_LEAK',
          reason: `Stack at ${fakePath}`,
        },
      ],
    });

    const client = new ApiCallbackClient(config);
    const pending = client.reportResult('run-sanitize-retry', unsafeResult);

    await vi.advanceTimersByTimeAsync(1_000);
    await pending;

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    for (const call of fetchSpy.mock.calls) {
      const rawBody = call[1]?.body;
      expect(typeof rawBody).toBe('string');
      const sentPayload = JSON.parse(rawBody as string) as ExecutionResult;
      expect(sentPayload.blockedRequests[0]?.reason).toBe(
        GENERIC_BLOCKED_REQUEST_REASON,
      );
      expect(sentPayload.domInventory?.skipReason).toBe(
        SKIP_REASON_MESSAGES.DISCOVERY_ERROR,
      );
      expect(sentPayload.skippedChecks?.[0]).toEqual({
        checkType: 'internal-link',
        target: 'https://example.com/admin',
        reasonCode: GENERIC_SKIP_REASON_CODE,
        reason: GENERIC_SKIP_REASON_MESSAGE,
      });
      expect(rawBody).not.toContain('FakeDbPass666');
      expect(rawBody).not.toContain('FakeJwtToken777');
    }

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const serializedLogs = JSON.stringify(errorSpy.mock.calls);
    for (const leakedMarker of [
      TEST_SECRET,
      'FakeWebhookPass999',
      'FakeQueryToken888',
      'FakeJwtToken777',
      'FakeDbPass666',
      'InternalClient.send',
      'C:\\\\Users\\\\fake',
    ]) {
      expect(serializedLogs).not.toContain(leakedMarker);
    }
    expect(serializedLogs).toContain('postgresql:[REDACTED]');
    expect(serializedLogs).toContain('token=REDACTED');
    expect(serializedLogs).toContain('Bearer [REDACTED]');

    // Non-Error rejections should also remain sanitized.
    errorSpy.mockClear();
    fetchSpy.mockRejectedValue(`raw string leak ${TEST_SECRET} ${fakeDbUrl}`);
    const nonErrorPending = client.reportResult(
      'run-non-error',
      createExecutionResult(),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await nonErrorPending;

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[1]).toBe('unknown error');
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(TEST_SECRET);
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('FakeDbPass666');
  });
});
