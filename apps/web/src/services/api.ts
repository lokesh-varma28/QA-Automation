import type {
  ApiHealthResponse,
  BackendRouteCapability,
  BugFinding,
  CreateTestRunRequest,
  CoverageCheckCategory,
  CoverageReport,
  DomInventorySummary,
  ExecutionResult,
  ExecutionStepResult,
  FindingSummary,
  InteractiveActionResult,
  InteractiveTestingSummary,
  PlannerPlan,
  PlannerStep,
  SkippedCheck,
  TestRun,
  TestRunError,
  TestRunListResponse,
  TestRunPlannerOutput,
  TestRunStatus,
  TestRunStatusTransition,
} from '../types/qa.ts';

const DEFAULT_API_BASE_URL = 'http://localhost:4000/api/v1';
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
export const CREATE_TEST_RUN_TIMEOUT_MS = 15_000;

/**
 * Resolves the NestJS API base URL from Vite environment configuration,
 * defaulting to the local development server configured in services/api/src/main.ts.
 */
export function getApiBaseUrl(): string {
  const configured = import.meta.env?.VITE_API_BASE_URL;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return configured.trim().replace(/\/+$/, '');
  }
  return DEFAULT_API_BASE_URL;
}

export function getHealthEndpointUrl(): string {
  return `${getApiBaseUrl()}/health`;
}

export function getTestRunsEndpointUrl(): string {
  return `${getApiBaseUrl()}/test-runs`;
}

export function getTestRunEndpointUrl(id: string): string {
  return `${getApiBaseUrl()}/test-runs/${encodeURIComponent(id)}`;
}

export function getTestRunScreenshotUrl(id: string): string {
  return `${getApiBaseUrl()}/test-runs/${encodeURIComponent(id)}/screenshot`;
}

export function getTestRunActionScreenshotUrl(
  id: string,
  fileName: string,
): string {
  return `${getApiBaseUrl()}/test-runs/${encodeURIComponent(id)}/screenshots/${encodeURIComponent(fileName)}`;
}

export interface ApiRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ApiRequestErrorOptions {
  httpStatus?: number | null;
  code?: string | null;
  errorLabel?: string | null;
  details?: string[];
  isTimeout?: boolean;
  isNetworkError?: boolean;
  testRunId?: string | null;
  testRun?: TestRun | null;
}

export class ApiRequestError extends Error {
  readonly httpStatus: number | null;
  readonly code: string | null;
  readonly errorLabel: string | null;
  readonly details: readonly string[];
  readonly isTimeout: boolean;
  readonly isNetworkError: boolean;
  readonly testRunId: string | null;
  readonly testRun: TestRun | null;

  constructor(message: string, options: ApiRequestErrorOptions = {}) {
    super(message);
    this.name = 'ApiRequestError';
    this.httpStatus = options.httpStatus ?? null;
    this.code = options.code ?? null;
    this.errorLabel = options.errorLabel ?? null;
    this.details = options.details ?? [];
    this.isTimeout = options.isTimeout ?? false;
    this.isNetworkError = options.isNetworkError ?? false;
    this.testRunId = options.testRunId ?? null;
    this.testRun = options.testRun ?? null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isApiHealthResponse(
  value: unknown,
): value is ApiHealthResponse {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.success === 'boolean' &&
    typeof value.application === 'string' &&
    typeof value.status === 'string' &&
    typeof value.version === 'string' &&
    typeof value.timestamp === 'string'
  );
}

function isTestRunStatus(value: unknown): value is TestRunStatus {
  return (
    value === 'queued' ||
    value === 'planning' ||
    value === 'planned' ||
    value === 'running' ||
    value === 'passed' ||
    value === 'failed'
  );
}

function isTestRunStatusTransition(
  value: unknown,
): value is TestRunStatusTransition {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isTestRunStatus(value.status) &&
    typeof value.timestamp === 'string' &&
    (value.note === undefined || typeof value.note === 'string')
  );
}

function isPlannerStep(value: unknown): value is PlannerStep {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.step_number === 'number' &&
    typeof value.action === 'string' &&
    typeof value.description === 'string' &&
    typeof value.target === 'string' &&
    typeof value.expected_result === 'string'
  );
}

function isPlannerPlan(value: unknown): value is PlannerPlan {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.plan_id === 'string' &&
    typeof value.target_url === 'string' &&
    typeof value.goal === 'string' &&
    typeof value.strategy === 'string' &&
    typeof value.estimated_steps === 'number' &&
    Array.isArray(value.steps) &&
    value.steps.every(isPlannerStep) &&
    Array.isArray(value.assertions) &&
    value.assertions.every((item) => typeof item === 'string')
  );
}

function isTestRunPlannerOutput(
  value: unknown,
): value is TestRunPlannerOutput {
  if (!isPlainObject(value)) {
    return false;
  }
  return typeof value.plannerMode === 'string' && isPlannerPlan(value.plan);
}

function isTestRunError(value: unknown): value is TestRunError {
  if (!isPlainObject(value)) {
    return false;
  }
  return typeof value.code === 'string' && typeof value.message === 'string';
}

function isExecutionStepResult(value: unknown): value is ExecutionStepResult {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.stepNumber === 'number' &&
    typeof value.action === 'string' &&
    typeof value.description === 'string' &&
    typeof value.target === 'string' &&
    typeof value.expectedResult === 'string' &&
    (value.status === 'passed' ||
      value.status === 'failed' ||
      value.status === 'skipped') &&
    typeof value.startedAt === 'string' &&
    typeof value.endedAt === 'string' &&
    typeof value.durationMs === 'number' &&
    typeof value.message === 'string'
  );
}

function isDomInventorySummary(value: unknown): value is DomInventorySummary {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    (value.status === 'completed' ||
      value.status === 'partial' ||
      value.status === 'skipped') &&
    typeof value.totalElementsDiscovered === 'number' &&
    typeof value.storedElementCount === 'number' &&
    typeof value.truncated === 'boolean' &&
    isPlainObject(value.countsByType) &&
    isPlainObject(value.linkCheckSummary) &&
    Array.isArray(value.elements)
  );
}

function isBugFinding(value: unknown): value is BugFinding {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    typeof value.ruleId === 'string' &&
    typeof value.category === 'string' &&
    typeof value.severity === 'string' &&
    typeof value.title === 'string' &&
    typeof value.description === 'string' &&
    typeof value.affectedUrl === 'string' &&
    typeof value.detectedAt === 'string'
  );
}

function isFindingSummary(value: unknown): value is FindingSummary {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.total === 'number' &&
    isPlainObject(value.bySeverity) &&
    isPlainObject(value.byCategory)
  );
}

function isSkippedCheck(value: unknown): value is SkippedCheck {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.checkType === 'string' &&
    typeof value.target === 'string' &&
    typeof value.reasonCode === 'string' &&
    typeof value.reason === 'string'
  );
}

function isInteractiveActionResult(
  value: unknown,
): value is InteractiveActionResult {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.actionId === 'string' &&
    typeof value.actionType === 'string' &&
    typeof value.category === 'string' &&
    typeof value.target === 'string' &&
    typeof value.riskLevel === 'string' &&
    typeof value.reason === 'string' &&
    typeof value.expectedOutcome === 'string' &&
    typeof value.timeoutMs === 'number' &&
    (value.status === 'passed' ||
      value.status === 'failed' ||
      value.status === 'skipped') &&
    typeof value.durationMs === 'number' &&
    typeof value.message === 'string' &&
    isPlainObject(value.evidence)
  );
}

function isInteractiveTestingSummary(
  value: unknown,
): value is InteractiveTestingSummary {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    (value.status === 'completed' ||
      value.status === 'partial' ||
      value.status === 'skipped') &&
    typeof value.durationMs === 'number' &&
    isPlainObject(value.summary) &&
    typeof value.summary.totalPlannedActions === 'number' &&
    typeof value.summary.passedActions === 'number' &&
    typeof value.summary.failedActions === 'number' &&
    typeof value.summary.skippedActions === 'number' &&
    Array.isArray(value.actions) &&
    value.actions.every(isInteractiveActionResult)
  );
}

const COVERAGE_STATUSES = [
  'complete',
  'partial',
  'not_measured',
  'skipped',
  'not_applicable',
] as const;

const COVERAGE_CATEGORIES: CoverageCheckCategory[] = [
  'page_loading',
  'runtime',
  'accessibility',
  'broken_links',
  'performance',
  'responsiveness',
  'interactive_testing',
  'checkout_flow',
];

function isCoverageStatus(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    COVERAGE_STATUSES.includes(value as (typeof COVERAGE_STATUSES)[number])
  );
}

function isCoverageReport(value: unknown): value is CoverageReport {
  if (!isPlainObject(value) || !isPlainObject(value.checks)) {
    return false;
  }

  const checks = value.checks;

  if (!isCoverageStatus(value.overallStatus)) {
    return false;
  }

  return COVERAGE_CATEGORIES.every((category) => {
    const check = checks[category];

    if (!isPlainObject(check)) {
      return false;
    }

    return (
      isCoverageStatus(check.status) &&
      ['planned', 'executed', 'passed', 'failed', 'skipped'].every(
        (key) =>
          typeof check[key] === 'number' &&
          Number.isInteger(check[key]) &&
          (check[key] as number) >= 0,
      ) &&
      Array.isArray(check.reasonCodes) &&
      check.reasonCodes.length <= 20 &&
      check.reasonCodes.every(
        (reasonCode) => typeof reasonCode === 'string',
      )
    );
  });
}
function isExecutionResult(value: unknown): value is ExecutionResult {
  if (!isPlainObject(value)) {
    return false;
  }
  if (!isPlainObject(value.summary)) {
    return false;
  }
  return (
    typeof value.workerId === 'string' &&
    (value.status === 'passed' || value.status === 'failed') &&
    typeof value.startedAt === 'string' &&
    typeof value.endedAt === 'string' &&
    typeof value.durationMs === 'number' &&
    Array.isArray(value.steps) &&
    value.steps.every(isExecutionStepResult) &&
    typeof value.summary.totalSteps === 'number' &&
    typeof value.summary.passedSteps === 'number' &&
    typeof value.summary.failedSteps === 'number' &&
    typeof value.summary.skippedSteps === 'number' &&
    (value.discoveryDurationMs === undefined ||
      typeof value.discoveryDurationMs === 'number') &&
    (value.domInventory === undefined ||
      value.domInventory === null ||
      isDomInventorySummary(value.domInventory)) &&
    (value.findings === undefined ||
      (Array.isArray(value.findings) && value.findings.every(isBugFinding))) &&
    (value.findingSummary === undefined ||
      isFindingSummary(value.findingSummary)) &&
    (value.skippedChecks === undefined ||
      (Array.isArray(value.skippedChecks) &&
        value.skippedChecks.every(isSkippedCheck))) &&
    (value.interactiveTesting === undefined ||
      value.interactiveTesting === null ||
      isInteractiveTestingSummary(value.interactiveTesting)) &&
    (value.coverage === undefined || isCoverageReport(value.coverage))
  );
}

export function isTestRun(value: unknown): value is TestRun {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.id === 'string' &&
    typeof value.websiteUrl === 'string' &&
    typeof value.testGoal === 'string' &&
    isTestRunStatus(value.status) &&
    Array.isArray(value.statusHistory) &&
    value.statusHistory.every(isTestRunStatusTransition) &&
    (value.plannerOutput === null ||
      isTestRunPlannerOutput(value.plannerOutput)) &&
    (value.executionResult === undefined ||
      value.executionResult === null ||
      isExecutionResult(value.executionResult)) &&
    (value.error === null || isTestRunError(value.error)) &&
    typeof value.createdAt === 'string' &&
    typeof value.updatedAt === 'string' &&
    (value.plannedAt === null || typeof value.plannedAt === 'string') &&
    (value.executionStartedAt === undefined ||
      value.executionStartedAt === null ||
      typeof value.executionStartedAt === 'string') &&
    (value.completedAt === undefined ||
      value.completedAt === null ||
      typeof value.completedAt === 'string') &&
    (value.failedAt === null || typeof value.failedAt === 'string')
  );
}

export function isTestRunListResponse(
  value: unknown,
): value is TestRunListResponse {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    Array.isArray(value.items) &&
    value.items.every(isTestRun) &&
    typeof value.total === 'number'
  );
}

function extractNestErrorInfo(
  payload: unknown,
  httpStatus: number,
  statusText: string,
): {
  message: string;
  code: string | null;
  errorLabel: string | null;
  details: string[];
  testRunId: string | null;
  testRun: TestRun | null;
} {
  if (!isPlainObject(payload)) {
    return {
      message: `API request failed with HTTP ${httpStatus} ${statusText || 'Error'}.`,
      code: null,
      errorLabel: statusText || null,
      details: [],
      testRunId: null,
      testRun: null,
    };
  }

  const rawMessage = payload.message;
  let details: string[] = [];
  if (Array.isArray(rawMessage)) {
    details = rawMessage.filter(
      (item): item is string =>
        typeof item === 'string' && item.trim().length > 0,
    );
  } else if (typeof rawMessage === 'string' && rawMessage.trim().length > 0) {
    details = [rawMessage.trim()];
  }

  const errorLabel =
    typeof payload.error === 'string' && payload.error.trim().length > 0
      ? payload.error.trim()
      : statusText || null;

  const code =
    typeof payload.code === 'string' && payload.code.trim().length > 0
      ? payload.code.trim()
      : null;

  const testRun = isTestRun(payload.testRun) ? payload.testRun : null;
  const testRunId =
    typeof payload.testRunId === 'string' && payload.testRunId.trim().length > 0
      ? payload.testRunId.trim()
      : testRun?.id ?? null;

  const message =
    details.length > 0
      ? details.join(' · ')
      : `API request failed with HTTP ${httpStatus}${errorLabel ? ` (${errorLabel})` : ''}.`;

  return {
    message,
    code,
    errorLabel,
    details,
    testRunId,
    testRun,
  };
}

interface RequestJsonConfig<T> {
  path: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  validate: (data: unknown) => data is T;
  contractErrorMessage: string;
  networkErrorMessage?: string;
}

interface RequestJsonResult<T> {
  data: T;
  httpStatus: number;
  latencyMs: number;
  endpointUrl: string;
}

async function requestJson<T>({
  path,
  method = 'GET',
  body,
  signal,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  validate,
  contractErrorMessage,
  networkErrorMessage,
}: RequestJsonConfig<T>): Promise<RequestJsonResult<T>> {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  const endpointUrl = `${getApiBaseUrl()}${path}`;
  const controller = new AbortController();
  let didTimeout = false;

  const handleExternalAbort = () => {
    controller.abort(signal?.reason);
  };

  if (signal) {
    signal.addEventListener('abort', handleExternalAbort, { once: true });
  }

  const timeoutId = globalThis.setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);

  const startedAt = performance.now();

  let response: Response;
  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    const fetchInit: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };

    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchInit.body = JSON.stringify(body);
    }

    response = await fetch(endpointUrl, fetchInit);
  } catch (error) {
    if (didTimeout) {
      throw new ApiRequestError(
        `Request to ${endpointUrl} timed out after ${timeoutMs}ms.`,
        { isTimeout: true },
      );
    }
    if (
      signal?.aborted ||
      (error instanceof DOMException && error.name === 'AbortError')
    ) {
      throw error;
    }
    throw new ApiRequestError(
      networkErrorMessage ??
        `Unable to reach NestJS API at ${endpointUrl}. Verify services/api is running on port 4000 with CORS enabled.`,
      { isNetworkError: true },
    );
  } finally {
    globalThis.clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', handleExternalAbort);
    }
  }

  const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));

  let rawText: string;
  try {
    rawText = await response.text();
  } catch {
    rawText = '';
  }

  let parsedJson: unknown = undefined;
  let jsonParseFailed = false;
  if (rawText.trim().length > 0) {
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      jsonParseFailed = true;
    }
  }

  if (!response.ok) {
    const errorInfo = extractNestErrorInfo(
      jsonParseFailed ? undefined : parsedJson,
      response.status,
      response.statusText,
    );
    throw new ApiRequestError(errorInfo.message, {
      httpStatus: response.status,
      code: errorInfo.code,
      errorLabel: errorInfo.errorLabel,
      details: errorInfo.details,
      testRunId: errorInfo.testRunId,
      testRun: errorInfo.testRun,
    });
  }

  if (jsonParseFailed || parsedJson === undefined) {
    throw new ApiRequestError(
      'Backend returned an invalid or empty JSON payload.',
      { httpStatus: response.status },
    );
  }

  if (!validate(parsedJson)) {
    throw new ApiRequestError(contractErrorMessage, {
      httpStatus: response.status,
    });
  }

  return {
    data: parsedJson,
    httpStatus: response.status,
    latencyMs,
    endpointUrl,
  };
}

export interface HealthCheckResult {
  data: ApiHealthResponse;
  latencyMs: number;
  httpStatus: number;
  endpointUrl: string;
}

/**
 * Calls GET /api/v1/health on the NestJS backend.
 */
export async function fetchApiHealth(
  signal?: AbortSignal,
): Promise<HealthCheckResult> {
  return requestJson<ApiHealthResponse>({
    path: '/health',
    method: 'GET',
    signal,
    timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    validate: isApiHealthResponse,
    contractErrorMessage:
      'Health endpoint response did not match the expected AutoQA health contract.',
    networkErrorMessage: `Unable to reach NestJS API at ${getHealthEndpointUrl()}. Verify services/api is running on port 4000 with CORS enabled for http://localhost:5173.`,
  });
}

/**
 * Calls POST /api/v1/test-runs to validate the target URL and generate a test plan.
 */
export async function createTestRun(
  payload: CreateTestRunRequest,
  options: ApiRequestOptions = {},
): Promise<TestRun> {
  const result = await requestJson<TestRun>({
    path: '/test-runs',
    method: 'POST',
    body: {
      websiteUrl: payload.websiteUrl,
      testGoal: payload.testGoal,
    },
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? CREATE_TEST_RUN_TIMEOUT_MS,
    validate: isTestRun,
    contractErrorMessage:
      'POST /test-runs response did not match the expected TestRun schema.',
  });
  return result.data;
}

/**
 * Calls GET /api/v1/test-runs to fetch all test runs stored in the NestJS backend.
 */
export async function fetchTestRuns(
  options: ApiRequestOptions = {},
): Promise<TestRunListResponse> {
  const result = await requestJson<TestRunListResponse>({
    path: '/test-runs',
    method: 'GET',
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    validate: isTestRunListResponse,
    contractErrorMessage:
      'GET /test-runs response did not match the expected TestRunList schema.',
  });
  return result.data;
}

/**
 * Calls GET /api/v1/test-runs/:id to retrieve a single test run by ID.
 */
export async function fetchTestRunById(
  id: string,
  options: ApiRequestOptions = {},
): Promise<TestRun> {
  const trimmedId = id.trim();
  if (!trimmedId) {
    throw new ApiRequestError('Test run ID is required.', {
      httpStatus: 400,
    });
  }

  const result = await requestJson<TestRun>({
    path: `/test-runs/${encodeURIComponent(trimmedId)}`,
    method: 'GET',
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    validate: isTestRun,
    contractErrorMessage:
      'GET /test-runs/:id response did not match the expected TestRun schema.',
  });
  return result.data;
}

/**
 * Accurate inventory of NestJS backend endpoints verified in services/api/src.
 */
export const BACKEND_ROUTE_CAPABILITIES: readonly BackendRouteCapability[] = [
  {
    method: 'GET',
    path: '/api/v1/health',
    purpose: 'Service availability, application metadata, version, and ISO timestamp',
    status: 'live',
    notes: 'Implemented in HealthController; actively polled by the dashboard.',
  },
  {
    method: 'POST',
    path: '/api/v1/test-runs',
    purpose:
      'Validate target URL & goal, run SSRF checks, generate AI plan via Django, and dispatch to Playwright worker',
    status: 'live',
    notes:
      'Implemented in TestRunsController; returns run in running status once accepted by worker.',
  },
  {
    method: 'GET',
    path: '/api/v1/test-runs',
    purpose: 'List test runs held in NestJS memory ordered newest-first',
    status: 'live',
    notes:
      'Implemented in TestRunsController; backed by InMemoryTestRunsRepository.',
  },
  {
    method: 'GET',
    path: '/api/v1/test-runs/:id',
    purpose: 'Retrieve a specific test run including status history, planner output, execution results, and errors',
    status: 'live',
    notes: 'Implemented in TestRunsController; returns 404 when run ID is missing.',
  },
  {
    method: 'GET',
    path: '/api/v1/test-runs/:id/screenshot',
    purpose: 'Retrieve the captured Playwright Chromium PNG screenshot for an executed run',
    status: 'live',
    notes: 'Proxied safely from services/automation-worker using internal shared secret.',
  },
  {
    method: 'GET',
    path: '/api/v1/test-runs/:id/screenshots/:fileName',
    purpose: 'Retrieve bounded interactive action PNG evidence screenshots for an executed run',
    status: 'live',
    notes: 'Validates filename membership against executionResult.interactiveTesting.actions.',
  },
  {
    method: 'GET',
    path: '/api/v1/reports',
    purpose: 'Persisted cross-run analytics, bug triage, and long-term history reports',
    status: 'planned',
    notes: 'Deferred until PostgreSQL and Redis/BullMQ persistence milestones.',
  },
];
