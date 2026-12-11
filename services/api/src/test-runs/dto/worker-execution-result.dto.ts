import { z } from 'zod';
import { sanitizeExecutionResultReasons } from '../callback-reason-sanitizer.js';

export const SAFE_TEST_RUN_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
export const SAFE_SCREENSHOT_FILE_NAME_REGEX = /^[a-zA-Z0-9_-]{1,120}\.png$/;

export const testRunIdParamSchema = z
  .string()
  .trim()
  .regex(
    SAFE_TEST_RUN_ID_REGEX,
    'testRunId must be 1..64 alphanumeric, hyphen, or underscore characters',
  );

const executionStepResultSchema = z.strictObject({
  stepNumber: z.number().int().positive(),
  action: z.string().min(1).max(100),
  description: z.string().min(1).max(500),
  target: z.string().min(1).max(2048),
  expectedResult: z.string().min(1).max(500),
  status: z.enum(['passed', 'failed', 'skipped']),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  message: z.string().min(1).max(1000),
  httpStatus: z.number().int().min(100).max(599).nullable().optional(),
  finalUrl: z.string().max(2048).nullable().optional(),
});

const executionPageErrorSchema = z.strictObject({
  message: z.string().max(2000),
  name: z.string().max(200).optional(),
  timestamp: z.string().min(1),
});

const executionHttp5xxResponseSchema = z.strictObject({
  url: z.string().max(2048),
  status: z.number().int().min(500).max(599),
  resourceType: z.string().max(100),
  timestamp: z.string().min(1),
});

const executionConsoleErrorSchema = z.strictObject({
  text: z.string().max(2000),
  timestamp: z.string().min(1),
});

const blockedRequestCategorySchema = z.enum([
  'security_policy',
  'safety_guard',
  'execution_budget',
]);

const executionBlockedRequestSchema = z.strictObject({
  url: z.string().max(2048),
  resourceType: z.string().max(100),
  reason: z.string().max(1000),
  category: blockedRequestCategorySchema.optional(),
  timestamp: z.string().min(1),
});

const executionScreenshotInfoSchema = z.strictObject({
  fileName: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}\.png$/, 'Invalid screenshot fileName'),
  mimeType: z.literal('image/png'),
  sizeBytes: z.number().int().nonnegative(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  capturedAt: z.string().min(1),
});

const executionErrorCodeSchema = z.enum([
  'EXECUTION_TIMEOUT',
  'EXECUTION_FAILED',
  'EXECUTION_NAVIGATION_FAILED',
  'EXECUTION_ASSERTION_FAILED',
  'EXECUTION_RUNTIME_ERRORS',
  'EXECUTION_SECURITY_BLOCKED',
  'NO_EXECUTABLE_STEPS',
]);

const discoveredElementTypeSchema = z.enum([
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
]);

const discoveredElementCountsByTypeSchema = z.strictObject({
  button: z.number().int().nonnegative(),
  link: z.number().int().nonnegative(),
  'text-input': z.number().int().nonnegative(),
  'password-input': z.number().int().nonnegative(),
  'email-input': z.number().int().nonnegative(),
  textarea: z.number().int().nonnegative(),
  select: z.number().int().nonnegative(),
  form: z.number().int().nonnegative(),
  image: z.number().int().nonnegative(),
  heading: z.number().int().nonnegative(),
  'nav-landmark': z.number().int().nonnegative(),
  'main-landmark': z.number().int().nonnegative(),
});

const discoveredDomElementSchema = z.strictObject({
  elementType: discoveredElementTypeSchema,
  tagName: z.string().min(1).max(40),
  accessibleName: z.string().max(300).nullable(),
  visibleText: z.string().max(300).nullable(),
  inputType: z.string().max(40).nullable(),
  placeholder: z.string().max(300).nullable(),
  accessibleLabel: z.string().max(300).nullable(),
  href: z.string().max(2048).nullable(),
  src: z.string().max(2048).nullable(),
  alt: z.string().max(300).nullable(),
  visible: z.boolean(),
  enabled: z.boolean(),
  selector: z.string().max(500).nullable(),
});

const domInventorySummarySchema = z.strictObject({
  status: z.enum(['completed', 'partial', 'skipped']),
  skipReason: z.string().max(1000).nullable(),
  pageUrl: z.string().max(2048).nullable(),
  totalElementsDiscovered: z.number().int().nonnegative(),
  storedElementCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  countsByType: discoveredElementCountsByTypeSchema,
  linkCheckSummary: z.strictObject({
    totalCandidates: z.number().int().nonnegative(),
    checkedCount: z.number().int().nonnegative(),
    workingCount: z.number().int().nonnegative(),
    brokenCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
  }),
  elements: z.array(discoveredDomElementSchema).max(200),
});

const findingCategorySchema = z.enum([
  'accessibility',
  'broken-resource',
  'navigation',
  'validation',
  'content',
  'runtime',
]);

const findingSeveritySchema = z.enum([
  'critical',
  'high',
  'medium',
  'low',
  'info',
]);

const findingClassificationSchema = z.enum([
  'confirmed-defect',
  'accessibility-warning',
  'navigation-failure',
  'validation-failure',
]);

const evidenceMapSchema = z
  .record(
    z.string().min(1).max(64),
    z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
  )
  .refine((obj) => Object.keys(obj).length <= 20, 'Too many evidence fields');

const bugFindingSchema = z.strictObject({
  id: z.string().min(1).max(160),
  ruleId: z.string().min(1).max(100),
  category: findingCategorySchema,
  severity: findingSeveritySchema,
  classification: findingClassificationSchema,
  title: z.string().min(1).max(300),
  description: z.string().min(1).max(2000),
  affectedUrl: z.string().max(2048),
  selector: z.string().max(500).nullable(),
  elementDescription: z.string().max(500).nullable(),
  detectedAt: z.string().min(1),
  remediationSuggestion: z.string().max(1000).nullable().optional(),
  evidence: evidenceMapSchema,
});

const findingSummarySchema = z.strictObject({
  total: z.number().int().nonnegative(),
  bySeverity: z.strictObject({
    critical: z.number().int().nonnegative(),
    high: z.number().int().nonnegative(),
    medium: z.number().int().nonnegative(),
    low: z.number().int().nonnegative(),
    info: z.number().int().nonnegative(),
  }),
  byCategory: z.strictObject({
    accessibility: z.number().int().nonnegative(),
    'broken-resource': z.number().int().nonnegative(),
    navigation: z.number().int().nonnegative(),
    validation: z.number().int().nonnegative().optional(),
    content: z.number().int().nonnegative(),
    runtime: z.number().int().nonnegative(),
  }),
  byClassification: z
    .strictObject({
      'confirmed-defect': z.number().int().nonnegative(),
      'accessibility-warning': z.number().int().nonnegative(),
      'navigation-failure': z.number().int().nonnegative(),
      'validation-failure': z.number().int().nonnegative(),
    })
    .optional(),
});

const skippedCheckSchema = z.strictObject({
  checkType: z.enum([
    'dom-discovery',
    'internal-link',
    'rule',
    'interactive-form',
    'interactive-navigation',
    'interactive-control',
  ]),
  target: z.string().max(2048),
  reasonCode: z.string().min(1).max(100),
  reason: z.string().min(1).max(1000),
});

const interactiveActionResultSchema = z.strictObject({
  actionId: z.string().min(1).max(100),
  actionType: z.enum([
    'test_form_required_fields',
    'test_form_invalid_email',
    'skip_form_interaction',
    'navigate_internal_link',
    'skip_navigation_link',
    'skip_unknown_control',
  ]),
  category: z.enum(['form', 'navigation', 'control']),
  target: z.string().max(2048),
  selector: z.string().max(500).nullable(),
  targetDescription: z.string().max(500).nullable(),
  riskLevel: z.enum(['READ_ONLY', 'REVERSIBLE', 'DESTRUCTIVE_OR_EXTERNAL']),
  reason: z.string().min(1).max(1000),
  expectedOutcome: z.string().min(1).max(1000),
  timeoutMs: z.number().int().positive(),
  status: z.enum(['passed', 'failed', 'skipped']),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  message: z.string().min(1).max(1000),
  failureReason: z.string().max(1000).nullable(),
  skipReasonCode: z.string().max(100).nullable(),
  evidence: evidenceMapSchema,
  screenshotFileName: z
    .string()
    .regex(SAFE_SCREENSHOT_FILE_NAME_REGEX, 'Invalid action screenshot fileName')
    .nullable()
    .optional(),
});

const interactiveTestingSummarySchema = z.strictObject({
  status: z.enum(['completed', 'partial', 'skipped']),
  skipReason: z.string().max(1000).nullable(),
  durationMs: z.number().int().nonnegative(),
  summary: z.strictObject({
    totalPlannedActions: z.number().int().nonnegative(),
    executedActions: z.number().int().nonnegative(),
    passedActions: z.number().int().nonnegative(),
    failedActions: z.number().int().nonnegative(),
    skippedActions: z.number().int().nonnegative(),
    formsDiscovered: z.number().int().nonnegative(),
    formTestsExecuted: z.number().int().nonnegative(),
    formTestsPassed: z.number().int().nonnegative(),
    formTestsFailed: z.number().int().nonnegative(),
    formTestsSkipped: z.number().int().nonnegative(),
    navigationCandidates: z.number().int().nonnegative(),
    navigationTestsExecuted: z.number().int().nonnegative(),
    navigationTestsPassed: z.number().int().nonnegative(),
    navigationTestsFailed: z.number().int().nonnegative(),
    navigationTestsSkipped: z.number().int().nonnegative(),
    unknownControlsSkipped: z.number().int().nonnegative(),
  }),
  actions: z.array(interactiveActionResultSchema).max(120),
});

const coverageStatusSchema = z.enum([
  'complete',
  'partial',
  'not_measured',
  'skipped',
  'not_applicable',
]);

const coverageCheckSchema = z.strictObject({
  status: coverageStatusSchema,
  planned: z.number().int().nonnegative(),
  executed: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  reasonCodes: z.array(z.string().min(1).max(100)).max(20),
});

const coverageReportSchema = z.strictObject({
  overallStatus: coverageStatusSchema,
  checks: z.strictObject({
    page_loading: coverageCheckSchema,
    runtime: coverageCheckSchema,
    accessibility: coverageCheckSchema,
    broken_links: coverageCheckSchema,
    performance: coverageCheckSchema,
    responsiveness: coverageCheckSchema,
    interactive_testing: coverageCheckSchema,
    checkout_flow: coverageCheckSchema,
  }),
});
const workerExecutionResultCallbackObjectSchema = z.strictObject({
  workerId: z.string().min(1).max(128),
  status: z.enum(['passed', 'failed']),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  finalUrl: z.string().max(2048).nullable(),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  pageTitle: z.string().max(1000).nullable(),
  summary: z.strictObject({
    totalSteps: z.number().int().nonnegative(),
    passedSteps: z.number().int().nonnegative(),
    failedSteps: z.number().int().nonnegative(),
    skippedSteps: z.number().int().nonnegative(),
    pageErrorCount: z.number().int().nonnegative(),
    http5xxCount: z.number().int().nonnegative(),
    consoleErrorCount: z.number().int().nonnegative(),
    blockedRequestCount: z.number().int().nonnegative(),
  }),
  steps: z.array(executionStepResultSchema).max(50),
  pageErrors: z.array(executionPageErrorSchema).max(200),
  http5xxResponses: z.array(executionHttp5xxResponseSchema).max(200),
  consoleErrors: z.array(executionConsoleErrorSchema).max(200),
  blockedRequests: z.array(executionBlockedRequestSchema).max(200),
  screenshot: executionScreenshotInfoSchema.nullable(),
  error: z
    .strictObject({
      code: executionErrorCodeSchema,
      message: z.string().min(1).max(2000),
    })
    .nullable(),
  discoveryDurationMs: z.number().int().nonnegative().optional(),
  domInventory: domInventorySummarySchema.nullable().optional(),
  findings: z.array(bugFindingSchema).max(200).optional(),
  findingSummary: findingSummarySchema.optional(),
  skippedChecks: z.array(skippedCheckSchema).max(200).optional(),
  interactiveTesting: interactiveTestingSummarySchema.nullable().optional(),
  coverage: coverageReportSchema.optional(),
});

export type WorkerExecutionResultCallbackDto = z.infer<
  typeof workerExecutionResultCallbackObjectSchema
>;

export const workerExecutionResultCallbackSchema =
  workerExecutionResultCallbackObjectSchema.transform(
    (payload): WorkerExecutionResultCallbackDto =>
      sanitizeExecutionResultReasons(payload),
  );
