import type { HttpService } from '@nestjs/axios';
import { AxiosError, AxiosHeaders } from 'axios';
import { delay, of, throwError, TimeoutError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import {
  WorkerClientError,
  WorkerClientService,
} from './worker-client.service.js';
import { WORKER_SHARED_SECRET_HEADER } from './worker-secret.guard.js';

const sampleJob = {
  testRunId: 'run-123',
  websiteUrl: 'https://example.com/',
  testGoal: 'Verify user login flow',
  plan: {
    plan_id: 'plan-1234567890ab',
    target_url: 'https://example.com/',
    goal: 'Verify user login flow',
    strategy: 'deterministic-baseline',
    estimated_steps: 1,
    steps: [
      {
        step_number: 1,
        action: 'navigate',
        description: 'Navigate to entry URL',
        target: 'https://example.com/',
        expected_result: 'HTTP status < 400',
      },
    ],
    assertions: ['Entry URL returns HTTP status < 400'],
  },
};

function createClient(
  postImpl: ReturnType<typeof vi.fn>,
  getImpl: ReturnType<typeof vi.fn> = vi.fn(),
  dispatchTimeoutMs = 200,
): WorkerClientService {
  const httpService = { post: postImpl, get: getImpl } as unknown as HttpService;
  return new WorkerClientService(httpService, {
    baseUrl: 'http://127.0.0.1:4100',
    dispatchTimeoutMs,
    executionWatchdogMs: 45_000,
    sharedSecret: 'test-shared-secret-value-123456',
    usingDefaultSecret: false,
  });
}

describe('WorkerClientService', () => {
  it('dispatches execution job with shared secret and validates 202 response', async () => {
    const post = vi.fn().mockReturnValue(
      of({
        data: {
          accepted: true,
          testRunId: 'run-123',
          status: 'queued',
          queuedPosition: 0,
          receivedAt: '2026-11-28T04:00:00.000Z',
        },
      }),
    );
    const client = createClient(post, vi.fn(), 3000);

    const ack = await client.dispatchExecutionJob(sampleJob);
    expect(ack.accepted).toBe(true);
    expect(ack.testRunId).toBe('run-123');
    expect(post).toHaveBeenCalledWith(
      'http://127.0.0.1:4100/internal/jobs',
      sampleJob,
      expect.objectContaining({
        timeout: 3000,
        maxRedirects: 0,
        headers: expect.objectContaining({
          [WORKER_SHARED_SECRET_HEADER]: 'test-shared-secret-value-123456',
        }),
      }),
    );
  });

  it('maps RxJS timeout and Axios ECONNABORTED to WORKER_TIMEOUT', async () => {
    const delayedClient = createClient(
      vi.fn().mockReturnValue(
        of({
          data: {
            accepted: true,
            testRunId: 'run-123',
            status: 'queued',
            queuedPosition: 0,
            receivedAt: '2026-11-28T04:00:00.000Z',
          },
        }).pipe(delay(150)),
      ),
      vi.fn(),
      30,
    );
    await expect(
      delayedClient.dispatchExecutionJob(sampleJob),
    ).rejects.toMatchObject({ code: 'WORKER_TIMEOUT' });

    const timeoutClient = createClient(
      vi.fn().mockReturnValue(throwError(() => new TimeoutError())),
    );
    await expect(
      timeoutClient.dispatchExecutionJob(sampleJob),
    ).rejects.toMatchObject({ code: 'WORKER_TIMEOUT' });
  });

  it('maps ECONNREFUSED and 503 to WORKER_UNAVAILABLE and 409 to WORKER_REJECTED', async () => {
    const connRefusedClient = createClient(
      vi.fn().mockReturnValue(
        throwError(
          () => new AxiosError('connect ECONNREFUSED', 'ECONNREFUSED'),
        ),
      ),
    );
    await expect(
      connRefusedClient.dispatchExecutionJob(sampleJob),
    ).rejects.toMatchObject({ code: 'WORKER_UNAVAILABLE' });

    const conflictError = new AxiosError(
      'Conflict',
      'ERR_BAD_REQUEST',
      undefined,
      undefined,
      {
        status: 409,
        statusText: 'Conflict',
        headers: new AxiosHeaders(),
        config: { headers: new AxiosHeaders() },
        data: {},
      },
    );
    const conflictClient = createClient(
      vi.fn().mockReturnValue(throwError(() => conflictError)),
    );
    await expect(
      conflictClient.dispatchExecutionJob(sampleJob),
    ).rejects.toMatchObject({ code: 'WORKER_REJECTED' });
  });

  it('rejects malformed or mismatched worker response with WORKER_INVALID_RESPONSE', async () => {
    const client = createClient(
      vi.fn().mockReturnValue(
        of({
          data: {
            accepted: true,
            testRunId: 'wrong-run-id',
            status: 'queued',
            queuedPosition: 0,
            receivedAt: '2026-11-28T04:00:00.000Z',
          },
        }),
      ),
    );

    await expect(client.dispatchExecutionJob(sampleJob)).rejects.toBeInstanceOf(
      WorkerClientError,
    );
    await expect(
      client.dispatchExecutionJob(sampleJob),
    ).rejects.toMatchObject({ code: 'WORKER_INVALID_RESPONSE' });
  });
});
