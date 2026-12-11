import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { firstValueFrom, TimeoutError, timeout } from 'rxjs';
import { z } from 'zod';
import {
  workerConfig,
  type WorkerConfig,
} from '../config/worker.config.js';
import type { PlannerPlan, TestRunErrorCode } from './test-runs.types.js';
import { WORKER_SHARED_SECRET_HEADER } from './worker-secret.guard.js';

export interface WorkerJobDispatchRequest {
  testRunId: string;
  websiteUrl: string;
  testGoal: string;
  plan: PlannerPlan;
}

export const workerJobAcceptedSchema = z.object({
  accepted: z.literal(true),
  testRunId: z.string().min(1),
  status: z.literal('queued'),
  queuedPosition: z.number().int().nonnegative(),
  receivedAt: z.string().min(1),
});

export type WorkerJobAcceptedResponse = z.infer<typeof workerJobAcceptedSchema>;

export class WorkerClientError extends Error {
  readonly code: TestRunErrorCode;

  constructor(code: TestRunErrorCode, message: string) {
    super(message);
    this.name = 'WorkerClientError';
    this.code = code;
  }
}

@Injectable()
export class WorkerClientService {
  private readonly logger = new Logger(WorkerClientService.name);

  constructor(
    private readonly httpService: HttpService,
    @Inject(workerConfig.KEY)
    private readonly config: WorkerConfig,
  ) {}

  async dispatchExecutionJob(
    request: WorkerJobDispatchRequest,
  ): Promise<WorkerJobAcceptedResponse> {
    const endpointUrl = `${this.config.baseUrl}/internal/jobs`;
    const startedAt = Date.now();

    let rawData: unknown;
    try {
      const response = await firstValueFrom(
        this.httpService
          .post<unknown>(endpointUrl, request, {
            timeout: this.config.dispatchTimeoutMs,
            maxRedirects: 0,
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              [WORKER_SHARED_SECRET_HEADER]: this.config.sharedSecret,
            },
          })
          .pipe(timeout(this.config.dispatchTimeoutMs)),
      );
      rawData = response.data;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const mapped = this.mapUpstreamError(error);

      const workerErrorCode =
        isAxiosError(error) &&
        error.response?.data !== null &&
        typeof error.response?.data === 'object' &&
        'code' in error.response.data &&
        typeof error.response.data.code === 'string' &&
        /^[A-Z0-9_]{1,64}$/.test(error.response.data.code)
          ? error.response.data.code
          : undefined;

      this.logger.warn({
        message: 'Automation worker dispatch failed',
        testRunId: request.testRunId,
        errorCode: mapped.code,
        workerErrorCode,
        durationMs,
      });
      throw mapped;
    }

    const parsed = workerJobAcceptedSchema.safeParse(rawData);
    if (!parsed.success || parsed.data.testRunId !== request.testRunId) {
      this.logger.warn({
        message: 'Automation worker returned an unexpected response schema',
        testRunId: request.testRunId,
        errorCode: 'WORKER_INVALID_RESPONSE',
      });
      throw new WorkerClientError(
        'WORKER_INVALID_RESPONSE',
        'Automation worker returned an unexpected job acceptance response.',
      );
    }

    return parsed.data;
  }

  async fetchScreenshot(testRunId: string): Promise<Buffer> {
    const endpointUrl = `${this.config.baseUrl}/internal/jobs/${encodeURIComponent(testRunId)}/screenshot`;

    try {
      const response = await firstValueFrom(
        this.httpService
          .get<ArrayBuffer>(endpointUrl, {
            timeout: this.config.dispatchTimeoutMs,
            maxRedirects: 0,
            responseType: 'arraybuffer',
            headers: {
              Accept: 'image/png',
              [WORKER_SHARED_SECRET_HEADER]: this.config.sharedSecret,
            },
          })
          .pipe(timeout(this.config.dispatchTimeoutMs)),
      );
      return Buffer.from(response.data);
    } catch (error) {
      throw this.mapUpstreamError(error);
    }
  }

  async fetchActionScreenshot(
    testRunId: string,
    fileName: string,
  ): Promise<Buffer> {
    const endpointUrl = `${this.config.baseUrl}/internal/jobs/${encodeURIComponent(testRunId)}/screenshots/${encodeURIComponent(fileName)}`;

    try {
      const response = await firstValueFrom(
        this.httpService
          .get<ArrayBuffer>(endpointUrl, {
            timeout: this.config.dispatchTimeoutMs,
            maxRedirects: 0,
            responseType: 'arraybuffer',
            headers: {
              Accept: 'image/png',
              [WORKER_SHARED_SECRET_HEADER]: this.config.sharedSecret,
            },
          })
          .pipe(timeout(this.config.dispatchTimeoutMs)),
      );
      return Buffer.from(response.data);
    } catch (error) {
      throw this.mapUpstreamError(error);
    }
  }

  private mapUpstreamError(error: unknown): WorkerClientError {
    if (error instanceof WorkerClientError) {
      return error;
    }

    if (error instanceof TimeoutError) {
      return new WorkerClientError(
        'WORKER_TIMEOUT',
        `Automation worker timed out after ${this.config.dispatchTimeoutMs}ms.`,
      );
    }

    if (isAxiosError(error)) {
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        /timeout/i.test(error.message)
      ) {
        return new WorkerClientError(
          'WORKER_TIMEOUT',
          `Automation worker timed out after ${this.config.dispatchTimeoutMs}ms.`,
        );
      }

      const status = error.response?.status;
      if (status !== undefined) {
        if (status === 504) {
          return new WorkerClientError(
            'WORKER_TIMEOUT',
            'Automation worker timed out.',
          );
        }
        if (status === 502 || status === 503) {
          return new WorkerClientError(
            'WORKER_UNAVAILABLE',
            'Automation worker service is currently unavailable.',
          );
        }
        if (status >= 300 && status < 400) {
          return new WorkerClientError(
            'WORKER_UPSTREAM_ERROR',
            'Automation worker returned an unexpected redirect response.',
          );
        }
        if (status >= 400 && status < 500) {
          return new WorkerClientError(
            'WORKER_REJECTED',
            `Automation worker rejected the execution job (HTTP ${status}).`,
          );
        }
        return new WorkerClientError(
          'WORKER_UPSTREAM_ERROR',
          `Automation worker failed with upstream status ${status}.`,
        );
      }

      return new WorkerClientError(
        'WORKER_UNAVAILABLE',
        'Automation worker service is unreachable.',
      );
    }

    if (error && typeof error === 'object' && 'code' in error) {
      const rawCode = (error as { code?: unknown }).code;
      const code = typeof rawCode === 'string' ? rawCode : '';
      if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
        return new WorkerClientError(
          'WORKER_TIMEOUT',
          `Automation worker timed out after ${this.config.dispatchTimeoutMs}ms.`,
        );
      }
    }

    return new WorkerClientError(
      'WORKER_UNAVAILABLE',
      'Automation worker service is unreachable.',
    );
  }
}
