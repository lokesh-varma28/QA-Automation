import type { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';
import { AxiosError, AxiosHeaders } from 'axios';
import { delay, of, throwError, TimeoutError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_PLAN_ASSERTIONS,
  MAX_PLAN_ASSERTION_LENGTH,
  MAX_PLAN_GOAL_LENGTH,
  MAX_PLAN_ID_LENGTH,
  MAX_PLANNER_MODE_LENGTH,
  MAX_PLAN_STEP_DESCRIPTION_LENGTH,
  MAX_PLAN_STEP_EXPECTED_RESULT_LENGTH,
  MAX_PLAN_STEPS,
  MAX_PLAN_STRATEGY_LENGTH,
} from './dto/planner-response.dto.js';
import {
  PlannerClientError,
  PlannerClientService,
} from './planner-client.service.js';
import { MAX_WEBSITE_URL_LENGTH } from './url-security.utils.js';

const validDjangoResponse = {
  success: true as const,
  planner_mode: 'deterministic',
  plan: {
    plan_id: 'plan-1234567890ab',
    target_url: 'https://example.com/',
    goal: 'Verify user login flow',
    strategy: 'deterministic-baseline',
    estimated_steps: 3,
    steps: [
      {
        step_number: 1,
        action: 'navigate',
        description: 'Navigate to target application entry URL',
        target: 'https://example.com/',
        expected_result:
          'Document responds with HTTP 2xx/3xx and completes initial load',
      },
      {
        step_number: 2,
        action: 'assert_page_ready',
        description: 'Verify document title and primary landmark visibility',
        target: 'main, [role="main"], body',
        expected_result:
          'Page title is non-empty and primary content is visible',
      },
      {
        step_number: 3,
        action: 'check_runtime_errors',
        description: 'Monitor console and network errors',
        target: 'https://example.com/',
        expected_result: 'Zero uncaught page errors or HTTP 5xx responses',
      },
    ],
    assertions: ['Entry URL returns HTTP status < 400'],
  },
};

function makeUrlOfLength(length: number, prefix = 'https://example.com/'): string {
  return `${prefix}${'a'.repeat(length - prefix.length)}`;
}

function cloneValidResponse() {
  return structuredClone(validDjangoResponse);
}

function makeSteps(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    step_number: idx + 1,
    action: idx === 0 ? 'navigate' : 'assert_page_ready',
    description: `Step ${idx + 1} description`,
    target:
      idx === 0
        ? `https://example.com/step-${idx + 1}`
        : 'main, [role="main"], body',
    expected_result: `Step ${idx + 1} expected result`,
  }));
}

const TEST_SECRET = 'test-secret-123456789012345678901234';
const NO_SECRET = Symbol('NO_SECRET');

function createClient(
  postImpl: ReturnType<typeof vi.fn>,
  timeoutMs = 200,
  sharedSecret?: string | typeof NO_SECRET,
): PlannerClientService {
  const httpService = { post: postImpl } as unknown as HttpService;
  return new PlannerClientService(httpService, {
    baseUrl: 'http://127.0.0.1:8000',
    timeoutMs,
    sharedSecret: sharedSecret === NO_SECRET ? undefined : (sharedSecret ?? TEST_SECRET),
  });
}

describe('PlannerClientService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('authentication', () => {
    it('sends X-AI-Service-Secret header when secret is configured', async () => {
      const post = vi.fn().mockReturnValue(of({ data: validDjangoResponse }));
      const client = createClient(post, 3000, TEST_SECRET);

      await client.generatePlan({
        target_url: 'https://example.com/',
        goal: 'Verify user login flow',
      });

      expect(post).toHaveBeenCalledWith(
        'http://127.0.0.1:8000/api/v1/planner/ai-plan/',
        {
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        },
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-AI-Service-Secret': TEST_SECRET,
          }),
        }),
      );
    });

    it('throws PLANNER_CONFIG_ERROR before making HTTP request when secret is missing', async () => {
      const post = vi.fn().mockReturnValue(of({ data: validDjangoResponse }));
      const client = createClient(post, 3000, NO_SECRET);

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({
        name: 'PlannerClientError',
        code: 'PLANNER_CONFIG_ERROR',
        message: expect.stringContaining('not configured'),
      });

      expect(post).not.toHaveBeenCalled();
    });

    it('throws PLANNER_CONFIG_ERROR when secret is empty string', async () => {
      const post = vi.fn().mockReturnValue(of({ data: validDjangoResponse }));
      const client = createClient(post, 3000, '');

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({
        name: 'PlannerClientError',
        code: 'PLANNER_CONFIG_ERROR',
      });

      expect(post).not.toHaveBeenCalled();
    });

    it('error message does not leak the secret value', async () => {
      const post = vi.fn().mockReturnValue(of({ data: validDjangoResponse }));
      const secret = 'super-secret-value-not-to-be-logged-32';
      const client = createClient(post, 3000, secret);

      let error: unknown;
      try {
        await client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        });
      } catch (err) {
        error = err;
      }

      if (error instanceof Error) {
        expect(error.message).not.toContain(secret);
      }
    });

    it('warning logs do not contain the secret value', async () => {
      const warnSpy = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const secret = 'secret-not-to-be-logged-in-warnings-123';
      const timeoutError = new TimeoutError();
      const post = vi.fn().mockReturnValue(throwError(() => timeoutError));
      const client = createClient(post, 100, secret);

      await expect(
        client.generatePlan(
          {
            target_url: 'https://example.com/',
            goal: 'Verify user login flow',
          },
          'run-auth-test',
        ),
      ).rejects.toMatchObject({ code: 'PLANNER_TIMEOUT' });

      const serializedLogs = JSON.stringify(warnSpy.mock.calls);
      expect(serializedLogs).not.toContain(secret);
    });
  });

  describe('valid planner responses', () => {
    it('calls Django POST /api/v1/planner/ai-plan/ with expected payload and validates AI planner response', async () => {
      const post = vi.fn().mockReturnValue(of({ data: validDjangoResponse }));
      const client = createClient(post, 3000);

      const result = await client.generatePlan(
        {
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        },
        'run-1',
      );

      expect(post).toHaveBeenCalledWith(
        'http://127.0.0.1:8000/api/v1/planner/ai-plan/',
        {
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        },
        expect.objectContaining({
          timeout: 3000,
          maxRedirects: 0,
        }),
      );
      expect(result).toEqual(validDjangoResponse);
    });

    it('accepts AI and fallback planner responses using only the three supported actions', async () => {
      for (const [plannerMode, strategy] of [
        ['ai-nvidia', 'ai-generated'],
        ['deterministic-fallback', 'deterministic-fallback'],
      ] as const) {
        const response = cloneValidResponse();
        response.planner_mode = plannerMode;
        response.plan.strategy = strategy;
        response.plan.assertions = [];

        const client = createClient(
          vi.fn().mockReturnValue(of({ data: response })),
        );

        const result = await client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        });
        expect(result.planner_mode).toBe(plannerMode);
        expect(result.plan.strategy).toBe(strategy);
      }
    });

    it('accepts maximum boundary values (20 steps, 2048-char URL, 500-char text fields)', async () => {
      const maxUrl = makeUrlOfLength(MAX_WEBSITE_URL_LENGTH);
      const maxDesc = 'd'.repeat(MAX_PLAN_STEP_DESCRIPTION_LENGTH);
      const maxExpected = 'e'.repeat(MAX_PLAN_STEP_EXPECTED_RESULT_LENGTH);
      const maxGoal = 'g'.repeat(MAX_PLAN_GOAL_LENGTH);

      const response = {
        success: true,
        planner_mode: 'deterministic',
        plan: {
          plan_id: 'p'.repeat(MAX_PLAN_ID_LENGTH),
          target_url: maxUrl,
          goal: maxGoal,
          strategy: 's'.repeat(MAX_PLAN_STRATEGY_LENGTH),
          estimated_steps: MAX_PLAN_STEPS,
          steps: makeSteps(MAX_PLAN_STEPS).map((step, idx) =>
            idx === 0
              ? {
                  ...step,
                  target: maxUrl,
                  description: maxDesc,
                  expected_result: maxExpected,
                }
              : step,
          ),
          assertions: Array.from({ length: MAX_PLAN_ASSERTIONS }, () =>
            'a'.repeat(MAX_PLAN_ASSERTION_LENGTH),
          ),
        },
      };

      const client = createClient(
        vi.fn().mockReturnValue(of({ data: response })),
      );

      const result = await client.generatePlan({
        target_url: maxUrl,
        goal: maxGoal,
      });

      expect(result.plan.steps).toHaveLength(MAX_PLAN_STEPS);
      expect(result.plan.target_url).toHaveLength(MAX_WEBSITE_URL_LENGTH);
    });
  });

  describe('unsupported actions', () => {
    it.each([
      'execute_javascript',
      'verify_auth_flow',
      'verify_search_flow',
      'verify_form_validation',
      'inspect_navigation',
      'capture_layout_snapshot',
      'click_button',
      'arbitrary_action',
    ])(
      'rejects unsupported action "%s" without silently dropping the step',
      async (unsupportedAction) => {
        const response = cloneValidResponse();
        response.plan.steps[1] = {
          step_number: 2,
          action: unsupportedAction,
          description: 'Execute unsupported action',
          target: 'form',
          expected_result: 'Should fail validation',
        };

        const client = createClient(
          vi.fn().mockReturnValue(of({ data: response })),
        );

        await expect(
          client.generatePlan({
            target_url: 'https://example.com/',
            goal: 'Verify user login flow',
          }),
        ).rejects.toMatchObject({
          name: 'PlannerClientError',
          code: 'PLANNER_INVALID_RESPONSE',
        });
      },
    );
  });

  describe('missing required fields', () => {
    it.each([
      {
        name: 'missing success',
        build: () => {
          const r = cloneValidResponse() as Record<string, unknown>;
          delete r.success;
          return r;
        },
      },
      {
        name: 'missing planner_mode',
        build: () => {
          const r = cloneValidResponse() as Record<string, unknown>;
          delete r.planner_mode;
          return r;
        },
      },
      {
        name: 'missing plan',
        build: () => {
          const r = cloneValidResponse() as Record<string, unknown>;
          delete r.plan;
          return r;
        },
      },
      {
        name: 'missing plan_id',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).plan_id;
          return r;
        },
      },
      {
        name: 'missing target_url',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).target_url;
          return r;
        },
      },
      {
        name: 'missing goal',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).goal;
          return r;
        },
      },
      {
        name: 'missing strategy',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).strategy;
          return r;
        },
      },
      {
        name: 'missing estimated_steps',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).estimated_steps;
          return r;
        },
      },
      {
        name: 'missing steps',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).steps;
          return r;
        },
      },
      {
        name: 'empty steps array',
        build: () => {
          const r = cloneValidResponse();
          r.plan.steps = [];
          return r;
        },
      },
      {
        name: 'missing assertions',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan as Record<string, unknown>).assertions;
          return r;
        },
      },
      {
        name: 'missing step_number',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan.steps[0] as Record<string, unknown>).step_number;
          return r;
        },
      },
      {
        name: 'missing step action',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan.steps[0] as Record<string, unknown>).action;
          return r;
        },
      },
      {
        name: 'missing step description',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan.steps[0] as Record<string, unknown>).description;
          return r;
        },
      },
      {
        name: 'missing step target',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan.steps[0] as Record<string, unknown>).target;
          return r;
        },
      },
      {
        name: 'missing step expected_result',
        build: () => {
          const r = cloneValidResponse();
          delete (r.plan.steps[0] as Record<string, unknown>).expected_result;
          return r;
        },
      },
    ])('rejects payload when $name', async ({ build }) => {
      const client = createClient(
        vi.fn().mockReturnValue(of({ data: build() })),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });
  });

  describe('step count limits', () => {
    it('rejects plans with more than 20 steps', async () => {
      const response = cloneValidResponse();
      response.plan.estimated_steps = MAX_PLAN_STEPS + 1;
      response.plan.steps = makeSteps(MAX_PLAN_STEPS + 1);

      const client = createClient(
        vi.fn().mockReturnValue(of({ data: response })),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });
  });

  describe('URL validation and 2048-char limit', () => {
    it.each([
      '',
      '   ',
      'not-a-url',
      'example.com/login',
      'ftp://example.com/file',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'https://',
      'https://user:secret@example.com/',
      'https://example.com/path with spaces',
      'https://example.com/\x00test',
      'https://example.com/\n',
      'https://evil.example.org/',
      'http://example.com/',
      'http://127.0.0.1:8080/admin',
      'http://169.254.169.254/latest/meta-data/',
    ])('rejects invalid or mismatched plan.target_url: %s', async (badUrl) => {
      const response = cloneValidResponse();
      response.plan.target_url = badUrl;

      const client = createClient(
        vi.fn().mockReturnValue(of({ data: response })),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });

    it.each([
      'not-a-url',
      'main, body',
      'ftp://example.com/',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'https://user:pass@example.com/',
      'https://example.com/\x00path',
      'https://evil.example.org/phish',
      'http://127.0.0.1/secret',
      'http://169.254.169.254/latest/meta-data/',
    ])('rejects invalid navigate step.target: %s', async (badTarget) => {
      const response = cloneValidResponse();
      response.plan.steps[0]!.target = badTarget;

      const client = createClient(
        vi.fn().mockReturnValue(of({ data: response })),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });

    it('rejects dangerous scripts or invalid HTTP targets on non-navigate steps', async () => {
      for (const badTarget of [
        'javascript:alert(1)',
        '<script>alert(1)</script>',
        'https://',
        'https://evil.example.org/',
      ]) {
        const response = cloneValidResponse();
        response.plan.steps[2]!.target = badTarget;

        const client = createClient(
          vi.fn().mockReturnValue(of({ data: response })),
        );

        await expect(
          client.generatePlan({
            target_url: 'https://example.com/',
            goal: 'Verify user login flow',
          }),
        ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
      }
    });

    it('rejects URLs exceeding 2048 characters in plan.target_url and step targets', async () => {
      const oversizedUrl = makeUrlOfLength(MAX_WEBSITE_URL_LENGTH + 1);

      const badPlanUrl = cloneValidResponse();
      badPlanUrl.plan.target_url = oversizedUrl;
      await expect(
        createClient(
          vi.fn().mockReturnValue(of({ data: badPlanUrl })),
        ).generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });

      const badNavigateTarget = cloneValidResponse();
      badNavigateTarget.plan.steps[0]!.target = oversizedUrl;
      await expect(
        createClient(
          vi.fn().mockReturnValue(of({ data: badNavigateTarget })),
        ).generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });

      const badRuntimeTarget = cloneValidResponse();
      badRuntimeTarget.plan.steps[2]!.target = oversizedUrl;
      await expect(
        createClient(
          vi.fn().mockReturnValue(of({ data: badRuntimeTarget })),
        ).generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });
  });

  describe('field length limits', () => {
    it.each([
      {
        name: 'step.description exceeding 500 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.steps[0]!.description = 'd'.repeat(
            MAX_PLAN_STEP_DESCRIPTION_LENGTH + 1,
          );
        },
      },
      {
        name: 'whitespace-only step.description',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.steps[0]!.description = '   ';
        },
      },
      {
        name: 'step.expected_result exceeding 500 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.steps[0]!.expected_result = 'e'.repeat(
            MAX_PLAN_STEP_EXPECTED_RESULT_LENGTH + 1,
          );
        },
      },
      {
        name: 'whitespace-only step.expected_result',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.steps[0]!.expected_result = '   ';
        },
      },
      {
        name: 'plan.goal exceeding 500 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.goal = 'g'.repeat(MAX_PLAN_GOAL_LENGTH + 1);
        },
      },
      {
        name: 'plan.plan_id exceeding 128 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.plan_id = 'p'.repeat(MAX_PLAN_ID_LENGTH + 1);
        },
      },
      {
        name: 'plan.strategy exceeding 128 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.strategy = 's'.repeat(MAX_PLAN_STRATEGY_LENGTH + 1);
        },
      },
      {
        name: 'planner_mode exceeding 128 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.planner_mode = 'm'.repeat(MAX_PLANNER_MODE_LENGTH + 1);
        },
      },
      {
        name: 'whitespace-only planner_mode',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.planner_mode = '   ';
        },
      },
      {
        name: 'more than 50 assertions',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.assertions = Array.from(
            { length: MAX_PLAN_ASSERTIONS + 1 },
            (_, i) => `Assertion ${i + 1}`,
          );
        },
      },
      {
        name: 'assertion item exceeding 500 chars',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.assertions = ['a'.repeat(MAX_PLAN_ASSERTION_LENGTH + 1)];
        },
      },
      {
        name: 'whitespace-only assertion item',
        mutate: (r: ReturnType<typeof cloneValidResponse>) => {
          r.plan.assertions = ['   '];
        },
      },
    ])('rejects $name', async ({ mutate }) => {
      const response = cloneValidResponse();
      mutate(response);

      const client = createClient(
        vi.fn().mockReturnValue(of({ data: response })),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });
  });

  describe('malformed responses and safe error handling', () => {
    it.each([
      null,
      undefined,
      '<html>502 Bad Gateway</html>',
      12345,
      [],
      { success: false, error: 'Failed' },
      {
        success: true,
        planner_mode: 'deterministic',
        plan: { invalid: true },
      },
    ])('rejects malformed payload %j with PLANNER_INVALID_RESPONSE', async (payload) => {
      const client = createClient(
        vi.fn().mockReturnValue(of({ data: payload })),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toBeInstanceOf(PlannerClientError);

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
    });

    it('rejects unexpected extra fields and malformed step numbering or control characters', async () => {
      const extraTopLevel = {
        ...cloneValidResponse(),
        unexpectedField: 'injected',
      };
      const extraPlanField = cloneValidResponse();
      (extraPlanField.plan as Record<string, unknown>).extraPlanField = true;
      const extraStepField = cloneValidResponse();
      (extraStepField.plan.steps[0] as Record<string, unknown>).extraStepField =
        true;

      const badStepZero = cloneValidResponse();
      badStepZero.plan.steps[0]!.step_number = 0;

      const nonSequentialStep = cloneValidResponse();
      nonSequentialStep.plan.steps[1]!.step_number = 5;

      const badEstimatedSteps = cloneValidResponse();
      badEstimatedSteps.plan.estimated_steps = -1;

      const controlCharDescription = cloneValidResponse();
      controlCharDescription.plan.steps[0]!.description = 'Bad\x00description';

      for (const badPayload of [
        extraTopLevel,
        extraPlanField,
        extraStepField,
        badStepZero,
        nonSequentialStep,
        badEstimatedSteps,
        controlCharDescription,
      ]) {
        const client = createClient(
          vi.fn().mockReturnValue(of({ data: badPayload })),
        );

        await expect(
          client.generatePlan({
            target_url: 'https://example.com/',
            goal: 'Verify user login flow',
          }),
        ).rejects.toMatchObject({ code: 'PLANNER_INVALID_RESPONSE' });
      }
    });

    it('never exposes secrets, tokens, or stack traces in errors or warning logs', async () => {
      const warnSpy = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const secretToken = 'nvapi-super-secret-api-key-99999';
      const malformedWithSecret = {
        success: true,
        planner_mode: 'deterministic',
        apiKey: secretToken,
        stack: 'Error: internal trace at /app/secret.py:42',
        plan: {
          ...cloneValidResponse().plan,
          target_url: `https://example.com/?api_key=${secretToken}`,
        },
      };

      const client = createClient(
        vi.fn().mockReturnValue(of({ data: malformedWithSecret })),
      );

      let caughtError: unknown;
      try {
        await client.generatePlan(
          {
            target_url: 'https://example.com/',
            goal: 'Verify user login flow',
          },
          'run-secret-check',
        );
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(PlannerClientError);
      const errMessage = (caughtError as PlannerClientError).message;
      expect(errMessage).not.toContain(secretToken);
      expect(errMessage).not.toContain('internal trace');
      expect(errMessage).not.toContain('/app/secret.py');

      const serializedLogs = JSON.stringify(warnSpy.mock.calls);
      expect(serializedLogs).not.toContain(secretToken);
      expect(serializedLogs).not.toContain('internal trace');
      expect(serializedLogs).not.toContain('/app/secret.py');
    });
  });

  describe('upstream error mapping', () => {
    it('maps RxJS timeout and Axios ECONNABORTED errors to PLANNER_TIMEOUT', async () => {
      const delayedPost = vi
        .fn()
        .mockReturnValue(of({ data: validDjangoResponse }).pipe(delay(200)));
      const delayedClient = createClient(delayedPost, 30);

      await expect(
        delayedClient.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({
        name: 'PlannerClientError',
        code: 'PLANNER_TIMEOUT',
      });

      const timeoutPost = vi
        .fn()
        .mockReturnValue(throwError(() => new TimeoutError()));
      const timeoutClient = createClient(timeoutPost);
      await expect(
        timeoutClient.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_TIMEOUT' });

      const axiosTimeoutError = new AxiosError(
        'timeout of 5000ms exceeded',
        'ECONNABORTED',
      );
      const axiosTimeoutClient = createClient(
        vi.fn().mockReturnValue(throwError(() => axiosTimeoutError)),
      );
      await expect(
        axiosTimeoutClient.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({ code: 'PLANNER_TIMEOUT' });
    });

    it('maps connection errors and 503 responses to PLANNER_UNAVAILABLE without leaking upstream error details', async () => {
      const connRefusedError = new AxiosError(
        'connect ECONNREFUSED',
        'ECONNREFUSED',
      );
      const client = createClient(
        vi.fn().mockReturnValue(throwError(() => connRefusedError)),
      );

      await expect(
        client.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toMatchObject({
        name: 'PlannerClientError',
        code: 'PLANNER_UNAVAILABLE',
      });

      const secretBody = 'Authorization: Bearer nvapi-leak-12345';
      const serviceUnavailableError = new AxiosError(
        'Request failed with status code 503',
        'ERR_BAD_RESPONSE',
        undefined,
        undefined,
        {
          status: 503,
          statusText: 'Service Unavailable',
          headers: new AxiosHeaders(),
          config: { headers: new AxiosHeaders() },
          data: { detail: secretBody, trace: 'Traceback...' },
        },
      );
      const unavailableClient = createClient(
        vi.fn().mockReturnValue(throwError(() => serviceUnavailableError)),
      );
      await expect(
        unavailableClient.generatePlan({
          target_url: 'https://example.com/',
          goal: 'Verify user login flow',
        }),
      ).rejects.toSatisfy((err: PlannerClientError) => {
        expect(err.code).toBe('PLANNER_UNAVAILABLE');
        expect(err.message).not.toContain(secretBody);
        expect(err.message).not.toContain('Traceback');
        return true;
      });
    });
  });
});
