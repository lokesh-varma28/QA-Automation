import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiExecutionStartClient } from '../src/clients/api-execution-start.client.js';
import {
  parseWorkerConfig,
  WORKER_SHARED_SECRET_HEADER,
} from '../src/config/env.js';

const TEST_SECRET = 'test-worker-execution-start-secret-123456';

describe('ApiExecutionStartClient', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends authenticated POST execution-start request with workerId and stable workerInstanceId', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
      WORKER_ID: 'autoqa-playwright-chromium-worker',
      WORKER_INSTANCE_ID: 'worker-instance-stable-01',
    });

    const controller = new AbortController();
    const timeoutSpy = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(controller.signal);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'run-start-1', status: 'running' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'run-start-2', status: 'running' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const client = new ApiExecutionStartClient(config);

    const ack1 = await client.notifyExecutionStart('run-start-1');
    const ack2 = await client.notifyExecutionStart('run-start-2');

    expect(ack1).toEqual({
      acknowledged: true,
      statusCode: 200,
      attempts: 1,
    });
    expect(ack2).toEqual({
      acknowledged: true,
      statusCode: 200,
      attempts: 1,
    });

    expect(timeoutSpy).toHaveBeenCalledTimes(2);
    expect(timeoutSpy).toHaveBeenNthCalledWith(1, 25_000);
    expect(timeoutSpy).toHaveBeenNthCalledWith(2, 25_000);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [url1, init1] = fetchSpy.mock.calls[0]!;
    const [url2, init2] = fetchSpy.mock.calls[1]!;

    expect(url1).toBe(
      'http://127.0.0.1:4000/api/v1/internal/test-runs/run-start-1/execution-start',
    );
    expect(url2).toBe(
      'http://127.0.0.1:4000/api/v1/internal/test-runs/run-start-2/execution-start',
    );
    expect(init1?.method).toBe('POST');
    expect(init1?.redirect).toBe('manual');
    expect(init1?.signal).toBe(controller.signal);
    expect(init1?.headers).toMatchObject({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      [WORKER_SHARED_SECRET_HEADER]: TEST_SECRET,
    });

    const parsedBody1 = JSON.parse(init1?.body as string) as Record<
      string,
      unknown
    >;
    const parsedBody2 = JSON.parse(init2?.body as string) as Record<
      string,
      unknown
    >;
    expect(parsedBody1).toEqual({
      workerId: 'autoqa-playwright-chromium-worker',
      workerInstanceId: 'worker-instance-stable-01',
    });
    expect(parsedBody2).toEqual(parsedBody1);
  });

  it('retries transient HTTP 5xx and 429/408 responses with bounded backoff and succeeds on later attempt', async () => {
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
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'run-transient-ok', status: 'running' }),
          { status: 200 },
        ),
      );

    const client = new ApiExecutionStartClient(config);
    const pending = client.notifyExecutionStart('run-transient-ok');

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

    const ack = await pending;
    expect(ack).toEqual({
      acknowledged: true,
      statusCode: 200,
      attempts: 3,
    });
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('aborts slow HTTP execution-start requests at configured timeout, retries bounded attempts, and fails closed with sanitized logs', async () => {
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    let receivedRequests = 0;
    const hangingServer: Server = createServer((_req, _res) => {
      receivedRequests += 1;
      // Leave open intentionally to trigger AbortSignal.timeout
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
        WORKER_EXECUTION_START_TIMEOUT_MS: '250',
        WORKER_EXECUTION_START_MAX_ATTEMPTS: '3',
      });

      const client = new ApiExecutionStartClient(config);
      const ack = await client.notifyExecutionStart('run-real-timeout');

      expect(receivedRequests).toBe(3);
      expect(ack).toEqual({
        acknowledged: false,
        reason: 'transient_exhausted',
        statusCode: null,
        attempts: 3,
        retryable: true,
      });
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

  it('exhausts bounded retries on persistent network errors and sanitizes secrets/DB URLs from logs', async () => {
    vi.useFakeTimers();

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
      WORKER_EXECUTION_START_MAX_ATTEMPTS: '2',
    });

    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const fakeDbUrl =
      'postgresql://fake_user:FakeDbPass666@db.internal:5432/autoqa';
    const sensitiveError = new Error(
      `connect failed secret=${TEST_SECRET} db=${fakeDbUrl} https://svc:FakePass99@api.internal/path?token=FakeTok88\n    at internal.ts:12:3`,
    );
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(sensitiveError);

    const client = new ApiExecutionStartClient(config);
    const pending = client.notifyExecutionStart('run-net-fail');

    await vi.advanceTimersByTimeAsync(250);
    const ack = await pending;

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(ack).toEqual({
      acknowledged: false,
      reason: 'transient_exhausted',
      statusCode: null,
      attempts: 2,
      retryable: true,
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const serialized = JSON.stringify(errorSpy.mock.calls);
    expect(serialized).not.toContain(TEST_SECRET);
    expect(serialized).not.toContain('FakeDbPass666');
    expect(serialized).not.toContain('FakePass99');
    expect(serialized).not.toContain('FakeTok88');
    expect(serialized).not.toContain('internal.ts:12:3');
    expect(serialized).toContain('postgresql:[REDACTED]');
  });

  it.each([
    'TEST_RUN_QUEUE_EXPIRED',
    'TEST_RUN_ALREADY_TERMINAL',
    'TEST_RUN_INVALID_STATE',
  ])(
    'does not retry HTTP 409 conflict (%s) and omits secret/arbitrary body details from logs',
    async (conflictCode) => {
      const config = parseWorkerConfig({
        NODE_ENV: 'test',
        WORKER_SHARED_SECRET: TEST_SECRET,
        API_BASE_URL: 'http://127.0.0.1:4000',
      });

      const warnSpy = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            statusCode: 409,
            code: conflictCode,
            message: `sensitive-body-marker ${TEST_SECRET}`,
          }),
          { status: 409 },
        ),
      );

      const client = new ApiExecutionStartClient(config);
      const ack = await client.notifyExecutionStart('run-409');

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(ack).toEqual({
        acknowledged: false,
        reason: 'conflict',
        statusCode: 409,
        attempts: 1,
        retryable: false,
        conflictCode,
      });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warnSpy.mock.calls);
      expect(logged).toContain('run-409');
      expect(logged).toContain(conflictCode);
      expect(logged).not.toContain(TEST_SECRET);
      expect(logged).not.toContain('sensitive-body-marker');
    },
  );

  it.each([
    { status: 401, expectedReason: 'auth_error' },
    { status: 403, expectedReason: 'auth_error' },
    { status: 400, expectedReason: 'invalid_request' },
    { status: 404, expectedReason: 'not_found' },
    { status: 422, expectedReason: 'invalid_request' },
    { status: 302, expectedReason: 'protocol_error' },
  ] as const)(
    'does not retry non-retryable HTTP $status response and fails closed',
    async ({ status, expectedReason }) => {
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
          JSON.stringify({ message: `secret-leak ${TEST_SECRET}` }),
          { status },
        ),
      );

      const client = new ApiExecutionStartClient(config);
      const ack = await client.notifyExecutionStart(`run-${status}`);

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(ack).toEqual({
        acknowledged: false,
        reason: expectedReason,
        statusCode: status,
        attempts: 1,
        retryable: false,
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).not.toContain(TEST_SECRET);
      expect(logged).not.toContain('secret-leak');
    },
  );

  it('rejects malformed or mismatched 200 OK payloads and invalid local testRunId without retrying', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });
    const errorSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('<html>Login</html>', { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'different-run-id', status: 'running' }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ id: 'run-bad-status', status: 'failed' }),
          { status: 200 },
        ),
      );

    const client = new ApiExecutionStartClient(config);

    const badHtml = await client.notifyExecutionStart('run-bad-html');
    const badId = await client.notifyExecutionStart('run-bad-id');
    const badStatus = await client.notifyExecutionStart('run-bad-status');
    const invalidRunId = await client.notifyExecutionStart('../escape');

    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(badHtml).toMatchObject({
      acknowledged: false,
      reason: 'protocol_error',
      attempts: 1,
      retryable: false,
    });
    expect(badId).toMatchObject({
      acknowledged: false,
      reason: 'protocol_error',
      attempts: 1,
      retryable: false,
    });
    expect(badStatus).toMatchObject({
      acknowledged: false,
      reason: 'protocol_error',
      attempts: 1,
      retryable: false,
    });
    expect(invalidRunId).toEqual({
      acknowledged: false,
      reason: 'invalid_request',
      statusCode: null,
      attempts: 0,
      retryable: false,
    });
    expect(errorSpy).toHaveBeenCalledTimes(4);
  });

  it('aborts cleanly during retry backoff when external signal aborts', async () => {
    vi.useFakeTimers();

    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      API_BASE_URL: 'http://127.0.0.1:4000',
    });

    const timeoutController = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeoutController.signal);
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('err', { status: 503 }));

    const abortController = new AbortController();
    const client = new ApiExecutionStartClient(config);
    const pending = client.notifyExecutionStart('run-abort-sleep', {
      signal: abortController.signal,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    abortController.abort();
    const ack = await pending;

    expect(ack).toEqual({
      acknowledged: false,
      reason: 'aborted',
      statusCode: 503,
      attempts: 1,
      retryable: false,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
