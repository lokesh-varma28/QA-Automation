import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { firstValueFrom, TimeoutError, timeout } from 'rxjs';
import {
  aiServiceConfig,
  type AiServiceConfig,
} from '../config/ai-service.config.js';
import {
  djangoPlannerResponseSchema,
  validatePlannerResponse,
} from './dto/planner-response.dto.js';
import type {
  DjangoPlannerRequest,
  DjangoPlannerResponse,
  TestRunErrorCode,
} from './test-runs.types.js';

export { djangoPlannerResponseSchema };

export class PlannerClientError extends Error {
  readonly code: TestRunErrorCode;

  constructor(code: TestRunErrorCode, message: string) {
    super(message);
    this.name = 'PlannerClientError';
    this.code = code;
  }
}

@Injectable()
export class PlannerClientService {
  private readonly logger = new Logger(PlannerClientService.name);

  constructor(
    private readonly httpService: HttpService,
    @Inject(aiServiceConfig.KEY)
    private readonly config: AiServiceConfig,
  ) {}

  async generatePlan(
    request: DjangoPlannerRequest,
    testRunId?: string,
  ): Promise<DjangoPlannerResponse> {
    const endpointUrl = `${this.config.baseUrl}/api/v1/planner/ai-plan/`;
    const startedAt = Date.now();

    if (!this.config.sharedSecret) {
      throw new PlannerClientError(
        'PLANNER_CONFIG_ERROR',
        'AI service shared secret is not configured.',
      );
    }

    let rawData: unknown;
    try {
      const response = await firstValueFrom(
        this.httpService
          .post<unknown>(endpointUrl, request, {
            timeout: this.config.timeoutMs,
            maxRedirects: 0,
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'X-AI-Service-Secret': this.config.sharedSecret,
            },
          })
          .pipe(timeout(this.config.timeoutMs)),
      );
      rawData = response?.data;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const mapped = this.mapUpstreamError(error);
      this.logger.warn({
        message: 'AI planner request failed',
        testRunId: testRunId ?? null,
        errorCode: mapped.code,
        durationMs,
      });
      throw mapped;
    }

    const validation = validatePlannerResponse(rawData, request.target_url);
    if (!validation.valid) {
      const durationMs = Date.now() - startedAt;
      this.logger.warn({
        message: 'AI planner returned an unexpected response schema',
        testRunId: testRunId ?? null,
        errorCode: 'PLANNER_INVALID_RESPONSE',
        issueCount: validation.issuePaths.length,
        issuePaths: validation.issuePaths.slice(0, 10),
        durationMs,
      });
      throw new PlannerClientError(
        'PLANNER_INVALID_RESPONSE',
        'AI planner service returned an unexpected response format.',
      );
    }

    return validation.data;
  }

  private mapUpstreamError(error: unknown): PlannerClientError {
    if (error instanceof PlannerClientError) {
      return error;
    }

    if (error instanceof TimeoutError) {
      return new PlannerClientError(
        'PLANNER_TIMEOUT',
        `AI planner service timed out after ${this.config.timeoutMs}ms.`,
      );
    }

    if (isAxiosError(error)) {
      if (
        error.code === 'ECONNABORTED' ||
        error.code === 'ETIMEDOUT' ||
        /timeout/i.test(error.message)
      ) {
        return new PlannerClientError(
          'PLANNER_TIMEOUT',
          `AI planner service timed out after ${this.config.timeoutMs}ms.`,
        );
      }

      const status = error.response?.status;
      if (status !== undefined) {
        if (status === 504) {
          return new PlannerClientError(
            'PLANNER_TIMEOUT',
            'AI planner service timed out.',
          );
        }
        if (status === 502 || status === 503) {
          return new PlannerClientError(
            'PLANNER_UNAVAILABLE',
            'AI planner service is currently unavailable.',
          );
        }
        if (status >= 300 && status < 400) {
          return new PlannerClientError(
            'PLANNER_UPSTREAM_ERROR',
            'AI planner service returned an unexpected redirect response.',
          );
        }
        if (status >= 400 && status < 500) {
          return new PlannerClientError(
            'PLANNER_REJECTED',
            `AI planner service rejected the planning request (HTTP ${status}).`,
          );
        }
        return new PlannerClientError(
          'PLANNER_UPSTREAM_ERROR',
          `AI planner service failed with upstream status ${status}.`,
        );
      }

      return new PlannerClientError(
        'PLANNER_UNAVAILABLE',
        'AI planner service is unreachable.',
      );
    }

    if (error && typeof error === 'object' && 'code' in error) {
      const rawCode = (error as { code?: unknown }).code;
      const code = typeof rawCode === 'string' ? rawCode : '';
      if (code === 'ECONNABORTED' || code === 'ETIMEDOUT') {
        return new PlannerClientError(
          'PLANNER_TIMEOUT',
          `AI planner service timed out after ${this.config.timeoutMs}ms.`,
        );
      }
    }

    return new PlannerClientError(
      'PLANNER_UNAVAILABLE',
      'AI planner service is unreachable.',
    );
  }
}
