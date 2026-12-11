import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiCallbackClient } from '../src/callback/api-callback.client.js';
import { parseWorkerConfig } from '../src/config/env.js';
import { verifyInternalLinks, type FetchLike } from '../src/discovery/link-checker.js';
import {
  PlaywrightJobRunner,
  type BrowserLauncher,
} from '../src/execution/playwright-runner.js';
import { planInteractiveActions } from '../src/interactive/action-planner.js';
import {
  GENERIC_BLOCKED_REQUEST_REASON,
  GENERIC_DOM_INVENTORY_SKIP_REASON,
  GENERIC_INTERACTIVE_SKIP_REASON,
  GENERIC_SKIP_REASON_CODE,
  GENERIC_SKIP_REASON_MESSAGE,
  sanitizeExecutionResultReasons,
} from '../src/security/callback-reason-sanitizer.js';
import {
  WorkerUrlSecurityService,
  type DnsResolver,
} from '../src/security/url-security.js';
import type {
  ExecutionJobRequest,
  ExecutionResult,
} from '../src/types/contracts.js';

const FAKE_DB_USER = 'fake_worker_db_user';
const FAKE_DB_PASS = 'FakeWorkerDbPass_987!';
const FAKE_DB_HOST = 'fake-worker-db.example.invalid';
const FAKE_DB_URL = `postgresql://${FAKE_DB_USER}:${FAKE_DB_PASS}@${FAKE_DB_HOST}:6543/fake_qa_db?sslmode=require&pgbouncer=true`;
const FAKE_CRED_URL =
  'https://svc_worker:FakeWebhookSecret_321@hooks.example.invalid/notify?api_key=FakeApiKey999';
const FAKE_BEARER = 'Bearer fake.jwt.token.payload.signature123';
const FAKE_POSIX_PATH = '/srv/autoqa/worker/secrets/service-account.json';
const FAKE_WIN_PATH = 'C:\\Users\\fake-operator\\AutoQA\\.env';
const FAKE_STACK = `Error: connect ECONNREFUSED ${FAKE_DB_URL}\n    at TCPConnectWrap.afterConnect (${FAKE_POSIX_PATH}:42:13)\n    at Object.run (${FAKE_WIN_PATH}:10:2)`;

function buildBaseExecutionResult(
  overrides: Partial<ExecutionResult> = {},
): ExecutionResult {
  return {
    workerId: 'autoqa-playwright-chromium-worker',
    status: 'passed',
    startedAt: '2026-12-05T10:00:00.000Z',
    endedAt: '2026-12-05T10:00:02.000Z',
    durationMs: 2000,
    finalUrl: 'https://example.com/',
    httpStatus: 200,
    pageTitle: 'Example App',
    summary: {
      totalSteps: 2,
      passedSteps: 2,
      failedSteps: 0,
      skippedSteps: 0,
      pageErrorCount: 0,
      http5xxCount: 0,
      consoleErrorCount: 0,
      blockedRequestCount: 0,
    },
    steps: [
      {
        stepNumber: 1,
        action: 'navigate',
        description: 'Navigate to target URL',
        target: 'https://example.com/',
        expectedResult: 'HTTP 200',
        status: 'passed',
        startedAt: '2026-12-05T10:00:00.000Z',
        endedAt: '2026-12-05T10:00:01.000Z',
        durationMs: 1000,
        message: 'Navigated successfully (HTTP 200).',
        httpStatus: 200,
        finalUrl: 'https://example.com/',
      },
    ],
    pageErrors: [],
    http5xxResponses: [],
    consoleErrors: [],
    blockedRequests: [],
    screenshot: null,
    error: null,
    ...overrides,
  };
}

describe('Worker callback reason sanitization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves normal supported skip reasons and non-sensitive callback structure', () => {
    const input = buildBaseExecutionResult({
      domInventory: {
        status: 'skipped',
        skipReason:
          'DOM discovery was skipped because browser execution timed out.',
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
          target: 'https://external.example.org/',
          reasonCode: 'EXTERNAL_ORIGIN',
          reason:
            'Excluded external-origin target from same-origin verification.',
        },
        {
          checkType: 'dom-discovery',
          target: 'https://example.com/admin',
          reasonCode: 'NAVIGATION_HTTP_ERROR',
          reason:
            'DOM discovery was skipped because navigation returned HTTP 404.',
        },
      ],
      interactiveTesting: {
        status: 'skipped',
        skipReason:
          'Interactive testing was skipped because entry navigation returned HTTP 404.',
        durationMs: 0,
        summary: {
          totalPlannedActions: 0,
          executedActions: 0,
          passedActions: 0,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 0,
          formTestsExecuted: 0,
          formTestsPassed: 0,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [],
      },
    });

    const sanitized = sanitizeExecutionResultReasons(input);
    expect(sanitized.domInventory?.skipReason).toBe(
      'DOM discovery was skipped because browser execution timed out.',
    );
    expect(sanitized.skippedChecks).toEqual([
      {
        checkType: 'internal-link',
        target: 'https://external.example.org/',
        reasonCode: 'EXTERNAL_ORIGIN',
        reason:
          'Excluded external-origin target from same-origin verification.',
      },
      {
        checkType: 'dom-discovery',
        target: 'https://example.com/admin',
        reasonCode: 'NAVIGATION_HTTP_ERROR',
        reason:
          'DOM discovery was skipped because navigation returned HTTP 404.',
      },
    ]);
    expect(sanitized.interactiveTesting?.skipReason).toBe(
      'Interactive testing was skipped because entry navigation returned HTTP 404.',
    );
    expect(sanitized.status).toBe('passed');
    expect(sanitized.summary).toEqual(input.summary);
  });

  it('replaces arbitrary exceptions, fake DB URLs, credentials, stack traces, paths, and unknown codes without logging raw values', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const unsafePayload = buildBaseExecutionResult({
      blockedRequests: [
        {
          url: 'https://example.com/internal',
          resourceType: 'fetch',
          reason: `Authorization: ${FAKE_BEARER} failed against ${FAKE_DB_URL} in ${FAKE_POSIX_PATH}`,
          timestamp: '2026-12-05T10:00:01.000Z',
        },
      ],
      domInventory: {
        status: 'skipped',
        skipReason: `DOM discovery skipped due to inspection error: ${FAKE_STACK}`,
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
          checkType: 'dom-discovery',
          target: 'https://example.com/',
          reasonCode: 'DISCOVERY_ERROR',
          reason: `TypeError: upstream body {"secret":"${FAKE_DB_PASS}"} at ${FAKE_WIN_PATH} via ${FAKE_CRED_URL}`,
        },
        {
          checkType: 'internal-link',
          target: 'https://example.com/unknown',
          reasonCode: `INTERNAL_RAW_LEAK_${FAKE_DB_USER}`,
          reason: `Unhandled exception: ${FAKE_STACK}`,
        },
      ],
      interactiveTesting: {
        status: 'skipped',
        skipReason: `Interactive testing skipped due to execution error: DATABASE_URL=${FAKE_DB_URL}`,
        durationMs: 12,
        summary: {
          totalPlannedActions: 1,
          executedActions: 0,
          passedActions: 0,
          failedActions: 1,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 0,
          formTestsFailed: 1,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-form-1',
            actionType: 'test_form_required_fields',
            category: 'form',
            target: '#contact',
            selector: '#contact',
            targetDescription: '<form#contact>',
            riskLevel: 'REVERSIBLE',
            reason: `Unsafe DOM reason ${FAKE_CRED_URL}`,
            expectedOutcome: 'Blocks submission',
            timeoutMs: 3000,
            status: 'failed',
            startedAt: '2026-12-05T10:00:01.000Z',
            endedAt: '2026-12-05T10:00:01.100Z',
            durationMs: 100,
            message: `Error: ${FAKE_STACK}`,
            failureReason: `PrismaClientKnownRequestError: ${FAKE_DB_URL}\n    at Handler (${FAKE_POSIX_PATH}:99:4)`,
            skipReasonCode: 'CUSTOM_UNKNOWN_CODE',
            evidence: { requiredFieldCount: 1 },
            screenshotFileName: null,
          },
        ],
      },
    });

    const sanitized = sanitizeExecutionResultReasons(unsafePayload);

    expect(sanitized.domInventory?.skipReason).toBe(
      'DOM discovery was skipped due to an internal inspection error.',
    );
    expect(sanitized.interactiveTesting?.skipReason).toBe(
      'Interactive testing was skipped due to an internal execution error.',
    );
    expect(sanitized.blockedRequests[0]?.reason).toBe(
      GENERIC_BLOCKED_REQUEST_REASON,
    );
    expect(sanitized.skippedChecks).toEqual([
      {
        checkType: 'dom-discovery',
        target: 'https://example.com/',
        reasonCode: 'DISCOVERY_ERROR',
        reason:
          'DOM discovery was skipped due to an internal inspection error.',
      },
      {
        checkType: 'internal-link',
        target: 'https://example.com/unknown',
        reasonCode: GENERIC_SKIP_REASON_CODE,
        reason: GENERIC_SKIP_REASON_MESSAGE,
      },
    ]);
    expect(sanitized.interactiveTesting?.actions[0]?.skipReasonCode).toBe(
      GENERIC_SKIP_REASON_CODE,
    );
    expect(sanitized.interactiveTesting?.actions[0]?.failureReason).toBe(
      'Interactive action failed due to an internal error.',
    );

    const serialized = JSON.stringify(sanitized);
    for (const secret of [
      FAKE_DB_USER,
      FAKE_DB_PASS,
      FAKE_DB_HOST,
      FAKE_DB_URL,
      FAKE_CRED_URL,
      FAKE_BEARER,
      FAKE_POSIX_PATH,
      FAKE_WIN_PATH,
      'TCPConnectWrap',
      'FakeWebhookSecret_321',
      'FakeApiKey999',
      'INTERNAL_RAW_LEAK',
      'CUSTOM_UNKNOWN_CODE',
    ]) {
      expect(serialized).not.toContain(secret);
    }

    expect(consoleErrorSpy).not.toHaveBeenCalled();
    expect(consoleWarnSpy).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
  });

  it('normalizes non-skipped skipReason to null and unknown domInventory/interactive skipReason to generic safe values', () => {
    const input = buildBaseExecutionResult({
      domInventory: {
        status: 'completed',
        skipReason: 'should-not-exist-when-completed',
        pageUrl: 'https://example.com/',
        totalElementsDiscovered: 1,
        storedElementCount: 1,
        truncated: false,
        countsByType: {
          button: 1,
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
      interactiveTesting: {
        status: 'skipped',
        skipReason: 'Totally unknown internal failure text',
        durationMs: 0,
        summary: {
          totalPlannedActions: 0,
          executedActions: 0,
          passedActions: 0,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 0,
          formTestsExecuted: 0,
          formTestsPassed: 0,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [],
      },
    });

    const sanitized = sanitizeExecutionResultReasons(input);
    expect(sanitized.domInventory?.skipReason).toBeNull();
    expect(sanitized.interactiveTesting?.skipReason).toBe(
      GENERIC_INTERACTIVE_SKIP_REASON,
    );
  });

  it('prevents raw error messages and untrusted DOM attributes from entering link-checker or action-planner skip reasons', async () => {
    const dnsResolver: DnsResolver = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    const security = new WorkerUrlSecurityService(dnsResolver);
    vi.spyOn(security, 'validatePublicTargetUrl').mockRejectedValueOnce(
      new Error(`Unexpected DNS error for ${FAKE_DB_URL} at ${FAKE_POSIX_PATH}`),
    );

    const fetchMock: FetchLike = vi.fn(async () => new Response(null, { status: 200 }));
    const linkResult = await verifyInternalLinks({
      candidates: [
        {
          rawHref: '/unsafe-internal',
          selector: 'a',
          elementDescription: '<a>',
          visible: true,
        },
      ],
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      urlSecurityService: security,
      maxLinksToCheck: 5,
      linkTimeoutMs: 1000,
      maxRedirects: 2,
      remainingBudgetMs: () => 5000,
      fetchFn: fetchMock,
    });

    const serializedLinks = JSON.stringify(linkResult);
    expect(serializedLinks).not.toContain(FAKE_DB_USER);
    expect(serializedLinks).not.toContain(FAKE_DB_PASS);
    expect(serializedLinks).not.toContain(FAKE_POSIX_PATH);
    expect(linkResult.skippedChecks[0]?.reasonCode).toBe('SECURITY_BLOCKED');

    const plan = planInteractiveActions({
      inspection: {
        forms: [
          {
            formIndex: 0,
            selector: '#evil-attr-form',
            idAttr: 'evil-attr-form',
            nameAttr: null,
            classAttr: null,
            ariaLabel: null,
            dataTestId: null,
            headingContext: null,
            actionRaw: '/submit',
            method: `post_${FAKE_DB_URL}`,
            targetAttr: FAKE_WIN_PATH,
            enctype: 'application/x-www-form-urlencoded',
            hasNovalidate: false,
            hasOnsubmitAttribute: false,
            visible: true,
            fields: [
              {
                tagName: 'input',
                inputType: 'text',
                nameAttr: 'q',
                idAttr: 'q',
                accessibleLabel: 'Query',
                placeholder: null,
                autocomplete: null,
                required: true,
                nativeRequired: true,
                willValidate: true,
                enabled: true,
                readOnly: false,
                visible: true,
                selector: '#q',
              },
            ],
            submitControls: [
              {
                tagName: 'button',
                accessibleName: 'Go',
                selector: '#go-btn',
                enabled: true,
                visible: true,
                formMethod: null,
                formTarget: null,
                formNoValidate: false,
                formActionRaw: null,
              },
            ],
          },
        ],
        navigationLinks: [],
        standaloneControls: [],
      },
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      maxFormsToTest: 5,
      maxNavigationActions: 5,
      actionTimeoutMs: 2000,
    });

    const serializedPlan = JSON.stringify(plan.formActions[0]?.action);
    expect(serializedPlan).not.toContain(FAKE_DB_URL);
    expect(serializedPlan).not.toContain(FAKE_DB_PASS);
    expect(serializedPlan).not.toContain(FAKE_WIN_PATH);
  });

  it('sanitizes discovery exception reasons in PlaywrightJobRunner and outbound callbacks in ApiCallbackClient', async () => {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: 'worker-secret-test-value-123456',
      API_BASE_URL: 'http://127.0.0.1:4000',
    });
    const dnsResolver: DnsResolver = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    const security = new WorkerUrlSecurityService(dnsResolver);

    const mockPage = {
      setDefaultNavigationTimeout: vi.fn(),
      setDefaultTimeout: vi.fn(),
      on: vi.fn(),
      goto: vi.fn().mockResolvedValue({ status: () => 200 }),
      url: vi.fn().mockReturnValue('https://example.com/'),
      title: vi.fn().mockResolvedValue('Example Domain'),
      locator: vi.fn(() => ({
        first: () => ({
          isVisible: vi.fn().mockResolvedValue(true),
        }),
      })),
      screenshot: vi.fn().mockRejectedValue(new Error('skip screenshot')),
      viewportSize: vi.fn().mockReturnValue({ width: 1280, height: 800 }),
      evaluate: vi
        .fn()
        // First call: workerLockInitScript
        .mockResolvedValueOnce(undefined)
        // Second call: assert_page_ready visibleTextLength
        .mockResolvedValueOnce(120)
        // Third call: collectDomSnapshot throws raw DB + stack error
        .mockRejectedValueOnce(new Error(FAKE_STACK)),
    };

    const mockCdpSession = {
      send: vi.fn(async (method: string) => {
        if (method === 'Page.getFrameTree') {
          return { frameTree: { frame: { id: 'main-frame-1' } } };
        }
        return {};
      }),
      on: vi.fn(),
      detach: vi.fn().mockResolvedValue(undefined),
    };

    const mockContext = {
      route: vi.fn().mockResolvedValue(undefined),
      routeWebSocket: vi.fn().mockResolvedValue(undefined),
      addInitScript: vi.fn().mockResolvedValue(undefined),
      on: vi.fn(),
      newPage: vi.fn().mockResolvedValue(mockPage),
      newCDPSession: vi.fn().mockResolvedValue(mockCdpSession),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const mockBrowser = {
      newContext: vi.fn().mockResolvedValue(mockContext),
      close: vi.fn().mockResolvedValue(undefined),
    };

    const browserLauncher: BrowserLauncher = {
      launch: vi.fn().mockResolvedValue(mockBrowser as never),
    };

    const runner = new PlaywrightJobRunner(config, security, {
      browserLauncher,
    });

    const job: ExecutionJobRequest = {
      testRunId: 'run-sanitize-1',
      websiteUrl: 'https://example.com/',
      testGoal: 'Verify page loads safely',
      plan: {
        plan_id: 'plan-1',
        target_url: 'https://example.com/',
        goal: 'Verify page loads safely',
        strategy: 'deterministic-baseline',
        estimated_steps: 2,
        steps: [
          {
            step_number: 1,
            action: 'navigate',
            description: 'Navigate',
            target: 'https://example.com/',
            expected_result: 'HTTP 200',
          },
          {
            step_number: 2,
            action: 'assert_page_ready',
            description: 'Check ready',
            target: 'main, body',
            expected_result: 'Visible content',
          },
        ],
        assertions: ['HTTP < 400'],
      },
    };

    const result = await runner.executeJob(job);
    expect(result.status).toBe('passed');
    expect(result.domInventory?.status).toBe('skipped');
    expect(result.domInventory?.skipReason).toBe(
      'DOM discovery was skipped due to an internal inspection error.',
    );
    expect(result.skippedChecks).toContainEqual({
      checkType: 'dom-discovery',
      target: 'https://example.com/',
      reasonCode: 'DISCOVERY_ERROR',
      reason: 'DOM discovery was skipped due to an internal inspection error.',
    });

    let sentPayload: string | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentPayload = typeof init?.body === 'string' ? init.body : '';
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const callbackClient = new ApiCallbackClient(config);
    await callbackClient.reportResult(
      'run-sanitize-1',
      buildBaseExecutionResult({
        domInventory: {
          ...result.domInventory!,
          skipReason: `Unfiltered ${FAKE_DB_URL}`,
        },
        skippedChecks: [
          {
            checkType: 'dom-discovery',
            target: 'https://example.com/',
            reasonCode: 'UNKNOWN_LEAK',
            reason: FAKE_STACK,
          },
        ],
      }),
    );

    expect(sentPayload).toBeDefined();
    const parsedSent = JSON.parse(sentPayload!) as ExecutionResult;
    expect(parsedSent.domInventory?.skipReason).toBe(
      GENERIC_DOM_INVENTORY_SKIP_REASON,
    );
    expect(parsedSent.skippedChecks?.[0]).toEqual({
      checkType: 'dom-discovery',
      target: 'https://example.com/',
      reasonCode: GENERIC_SKIP_REASON_CODE,
      reason: GENERIC_SKIP_REASON_MESSAGE,
    });
    expect(sentPayload).not.toContain(FAKE_DB_PASS);
    expect(sentPayload).not.toContain(FAKE_POSIX_PATH);
  });

  it('preserves valid blockedRequests categories and keeps missing legacy categories omitted', () => {
    const result = sanitizeExecutionResultReasons(
      buildBaseExecutionResult({
        blockedRequests: [
          {
            url: 'http://169.254.169.254/latest',
            resourceType: 'fetch',
            reason:
              'Target URL must not target loopback, private network, link-local, or reserved IP addresses.',
            category: 'security_policy',
            timestamp: '2026-12-05T10:00:01.000Z',
          },
          {
            url: 'https://example.com/popup',
            resourceType: 'popup',
            reason: 'PAGE_LIMIT_EXCEEDED',
            category: 'safety_guard',
            timestamp: '2026-12-05T10:00:01.100Z',
          },
          {
            url: 'https://cdn.example.com/chunk.js',
            resourceType: 'script',
            reason: 'Request limit of 100 exceeded.',
            category: 'execution_budget',
            timestamp: '2026-12-05T10:00:01.200Z',
          },
          {
            url: 'https://legacy.example.com/old',
            resourceType: 'image',
            reason: 'Redirect destination failed security policy.',
            timestamp: '2026-12-05T10:00:01.300Z',
          },
        ],
      }),
    );

    expect(result.blockedRequests.map((item) => item.category)).toEqual([
      'security_policy',
      'safety_guard',
      'execution_budget',
      undefined,
    ]);
    expect('category' in (result.blockedRequests[3] ?? {})).toBe(false);
  });
});
