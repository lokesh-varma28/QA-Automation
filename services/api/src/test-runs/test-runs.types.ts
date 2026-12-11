export const TEST_RUN_STATUSES = [
  'queued',
  'planning',
  'planned',
  'running',
  'passed',
  'failed',
] as const;

export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];

export interface TestRunStatusTransition {
  status: TestRunStatus;
  timestamp: string;
  note?: string;
}

export interface DjangoPlannerRequest {
  target_url: string;
  goal: string;
}

export const SUPPORTED_PLANNER_ACTIONS = [
  'navigate',
  'assert_page_ready',
  'check_runtime_errors',
] as const;

export type SupportedPlannerAction =
  (typeof SUPPORTED_PLANNER_ACTIONS)[number];

export interface PlannerStep {
  step_number: number;
  action: string;
  description: string;
  target: string;
  expected_result: string;
}

export interface PlannerPlan {
  plan_id: string;
  target_url: string;
  goal: string;
  strategy: string;
  estimated_steps: number;
  steps: PlannerStep[];
  assertions: string[];
}

export interface DjangoPlannerResponse {
  success: true;
  planner_mode: string;
  plan: PlannerPlan;
}

export interface TestRunPlannerOutput {
  plannerMode: string;
  plan: PlannerPlan;
}

export type ExecutedStepStatus = 'passed' | 'failed' | 'skipped';

export interface ExecutionStepResult {
  stepNumber: number;
  action: string;
  description: string;
  target: string;
  expectedResult: string;
  status: ExecutedStepStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  message: string;
  httpStatus?: number | null;
  finalUrl?: string | null;
}

export interface ExecutionPageError {
  message: string;
  name?: string;
  timestamp: string;
}

export interface ExecutionHttp5xxResponse {
  url: string;
  status: number;
  resourceType: string;
  timestamp: string;
}

export interface ExecutionConsoleError {
  text: string;
  timestamp: string;
}

export const BLOCKED_REQUEST_CATEGORIES = [
  'security_policy',
  'safety_guard',
  'execution_budget',
] as const;

export type BlockedRequestCategory =
  (typeof BLOCKED_REQUEST_CATEGORIES)[number];

export interface ExecutionBlockedRequest {
  url: string;
  resourceType: string;
  reason: string;
  category?: BlockedRequestCategory;
  timestamp: string;
}

export interface ExecutionScreenshotInfo {
  fileName: string;
  mimeType: 'image/png';
  sizeBytes: number;
  width: number;
  height: number;
  capturedAt: string;
}

export type ExecutionErrorCode =
  | 'EXECUTION_TIMEOUT'
  | 'EXECUTION_FAILED'
  | 'EXECUTION_NAVIGATION_FAILED'
  | 'EXECUTION_ASSERTION_FAILED'
  | 'EXECUTION_RUNTIME_ERRORS'
  | 'EXECUTION_SECURITY_BLOCKED'
  | 'NO_EXECUTABLE_STEPS';

export const DISCOVERED_ELEMENT_TYPES = [
  'button',
  'link',
  'text-input',
  'password-input',
  'email-input',
  'textarea',
  'select',
  'form',
  'image',
  'heading',
  'nav-landmark',
  'main-landmark',
] as const;

export type DiscoveredElementType = (typeof DISCOVERED_ELEMENT_TYPES)[number];

export type DiscoveredElementCountsByType = Record<
  DiscoveredElementType,
  number
>;

export interface DiscoveredDomElement {
  elementType: DiscoveredElementType;
  tagName: string;
  accessibleName: string | null;
  visibleText: string | null;
  inputType: string | null;
  placeholder: string | null;
  accessibleLabel: string | null;
  href: string | null;
  src: string | null;
  alt: string | null;
  visible: boolean;
  enabled: boolean;
  selector: string | null;
}

export interface LinkCheckSummary {
  totalCandidates: number;
  checkedCount: number;
  workingCount: number;
  brokenCount: number;
  skippedCount: number;
}

export interface DomInventorySummary {
  status: 'completed' | 'partial' | 'skipped';
  skipReason: string | null;
  pageUrl: string | null;
  totalElementsDiscovered: number;
  storedElementCount: number;
  truncated: boolean;
  countsByType: DiscoveredElementCountsByType;
  linkCheckSummary: LinkCheckSummary;
  elements: DiscoveredDomElement[];
}

export const FINDING_CATEGORIES = [
  'accessibility',
  'broken-resource',
  'navigation',
  'validation',
  'content',
  'runtime',
] as const;

export type FindingCategory = (typeof FINDING_CATEGORIES)[number];

export const FINDING_SEVERITIES = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
] as const;

export type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export const FINDING_CLASSIFICATIONS = [
  'confirmed-defect',
  'accessibility-warning',
  'navigation-failure',
  'validation-failure',
] as const;

export type FindingClassification = (typeof FINDING_CLASSIFICATIONS)[number];

export interface BugFinding {
  id: string;
  ruleId: string;
  category: FindingCategory;
  severity: FindingSeverity;
  classification: FindingClassification;
  title: string;
  description: string;
  affectedUrl: string;
  selector: string | null;
  elementDescription: string | null;
  detectedAt: string;
  remediationSuggestion?: string | null;
  evidence: Record<string, string | number | boolean | null>;
}

export interface FindingSummary {
  total: number;
  bySeverity: Record<FindingSeverity, number>;
  byCategory: {
    accessibility: number;
    'broken-resource': number;
    navigation: number;
    validation?: number;
    content: number;
    runtime: number;
  };
  byClassification?: Record<FindingClassification, number>;
}

export interface SkippedCheck {
  checkType:
    | 'dom-discovery'
    | 'internal-link'
    | 'rule'
    | 'interactive-form'
    | 'interactive-navigation'
    | 'interactive-control';
  target: string;
  reasonCode: string;
  reason: string;
}

export const ACTION_RISK_LEVELS = [
  'READ_ONLY',
  'REVERSIBLE',
  'DESTRUCTIVE_OR_EXTERNAL',
] as const;

export type ActionRiskLevel = (typeof ACTION_RISK_LEVELS)[number];

export const INTERACTIVE_ACTION_TYPES = [
  'test_form_required_fields',
  'test_form_invalid_email',
  'skip_form_interaction',
  'navigate_internal_link',
  'skip_navigation_link',
  'skip_unknown_control',
] as const;

export type InteractiveActionType = (typeof INTERACTIVE_ACTION_TYPES)[number];

export type InteractiveActionCategory = 'form' | 'navigation' | 'control';

export type InteractiveActionStatus = 'passed' | 'failed' | 'skipped';

export interface PlannedInteractiveAction {
  actionId: string;
  actionType: InteractiveActionType;
  category: InteractiveActionCategory;
  target: string;
  selector: string | null;
  targetDescription: string | null;
  riskLevel: ActionRiskLevel;
  reason: string;
  expectedOutcome: string;
  timeoutMs: number;
}

export interface InteractiveActionResult extends PlannedInteractiveAction {
  status: InteractiveActionStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  message: string;
  failureReason: string | null;
  skipReasonCode: string | null;
  evidence: Record<string, string | number | boolean | null>;
  screenshotFileName?: string | null;
}

export interface InteractiveTestingSummary {
  status: 'completed' | 'partial' | 'skipped';
  skipReason: string | null;
  durationMs: number;
  summary: {
    totalPlannedActions: number;
    executedActions: number;
    passedActions: number;
    failedActions: number;
    skippedActions: number;
    formsDiscovered: number;
    formTestsExecuted: number;
    formTestsPassed: number;
    formTestsFailed: number;
    formTestsSkipped: number;
    navigationCandidates: number;
    navigationTestsExecuted: number;
    navigationTestsPassed: number;
    navigationTestsFailed: number;
    navigationTestsSkipped: number;
    unknownControlsSkipped: number;
  };
  actions: InteractiveActionResult[];
}

export type CoverageStatus =
  | 'complete'
  | 'partial'
  | 'not_measured'
  | 'skipped'
  | 'not_applicable';

export type CoverageCheckCategory =
  | 'page_loading'
  | 'runtime'
  | 'accessibility'
  | 'broken_links'
  | 'performance'
  | 'responsiveness'
  | 'interactive_testing'
  | 'checkout_flow';

export interface CoverageCheck {
  status: CoverageStatus;
  planned: number;
  executed: number;
  passed: number;
  failed: number;
  skipped: number;
  reasonCodes: string[];
}

export interface CoverageReport {
  overallStatus: CoverageStatus;
  checks: Record<CoverageCheckCategory, CoverageCheck>;
}
export interface ExecutionResult {
  workerId: string;
  status: 'passed' | 'failed';
  startedAt: string;
  endedAt: string;
  durationMs: number;
  finalUrl: string | null;
  httpStatus: number | null;
  pageTitle: string | null;
  summary: {
    totalSteps: number;
    passedSteps: number;
    failedSteps: number;
    skippedSteps: number;
    pageErrorCount: number;
    http5xxCount: number;
    consoleErrorCount: number;
    blockedRequestCount: number;
  };
  steps: ExecutionStepResult[];
  pageErrors: ExecutionPageError[];
  http5xxResponses: ExecutionHttp5xxResponse[];
  consoleErrors: ExecutionConsoleError[];
  blockedRequests: ExecutionBlockedRequest[];
  screenshot: ExecutionScreenshotInfo | null;
  error: {
    code: ExecutionErrorCode;
    message: string;
  } | null;
  discoveryDurationMs?: number;
  domInventory?: DomInventorySummary | null;
  findings?: BugFinding[];
  findingSummary?: FindingSummary;
  skippedChecks?: SkippedCheck[];
  interactiveTesting?: InteractiveTestingSummary | null;
  coverage?: CoverageReport;
}

export type TestRunErrorCode =
  | 'PLANNER_CONFIG_ERROR'
  | 'PLANNER_TIMEOUT'
  | 'PLANNER_UNAVAILABLE'
  | 'PLANNER_INVALID_RESPONSE'
  | 'PLANNER_REJECTED'
  | 'PLANNER_UPSTREAM_ERROR'
  | 'WORKER_UNAVAILABLE'
  | 'WORKER_TIMEOUT'
  | 'WORKER_REJECTED'
  | 'WORKER_INVALID_RESPONSE'
  | 'WORKER_UPSTREAM_ERROR'
  | 'QUEUE_TIMEOUT'
  | ExecutionErrorCode;

export interface TestRunError {
  code: TestRunErrorCode;
  message: string;
}

export interface TestRunRecord {
  id: string;
  websiteUrl: string;
  testGoal: string;
  status: TestRunStatus;
  statusHistory: TestRunStatusTransition[];
  plannerOutput: TestRunPlannerOutput | null;
  executionResult: ExecutionResult | null;
  error: TestRunError | null;
  createdAt: string;
  updatedAt: string;
  plannedAt: string | null;
  queueDeadlineAt: string | null;
  executionStartedAt: string | null;
  executionDeadlineAt: string | null;
  completedAt: string | null;
  failedAt: string | null;
}
