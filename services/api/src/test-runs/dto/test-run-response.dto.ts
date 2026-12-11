import { sanitizeExecutionResultReasons } from '../callback-reason-sanitizer.js';
import type {
  ExecutionResult,
  TestRunError,
  TestRunPlannerOutput,
  TestRunRecord,
  TestRunStatus,
  TestRunStatusTransition,
} from '../test-runs.types.js';

export interface TestRunResponseDto {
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

export interface TestRunListResponseDto {
  items: TestRunResponseDto[];
  total: number;
}

function cloneExecutionResult(result: ExecutionResult): ExecutionResult {
  return {
    ...result,
    summary: { ...result.summary },
    steps: result.steps.map((step) => ({ ...step })),
    pageErrors: result.pageErrors.map((item) => ({ ...item })),
    http5xxResponses: result.http5xxResponses.map((item) => ({ ...item })),
    consoleErrors: result.consoleErrors.map((item) => ({ ...item })),
    blockedRequests: result.blockedRequests.map((item) => ({ ...item })),
    screenshot: result.screenshot ? { ...result.screenshot } : null,
    error: result.error ? { ...result.error } : null,
    ...(result.discoveryDurationMs !== undefined
      ? { discoveryDurationMs: result.discoveryDurationMs }
      : {}),
    ...(result.domInventory !== undefined
      ? {
          domInventory: result.domInventory
            ? {
                ...result.domInventory,
                countsByType: { ...result.domInventory.countsByType },
                linkCheckSummary: { ...result.domInventory.linkCheckSummary },
                elements: result.domInventory.elements.map((el) => ({ ...el })),
              }
            : null,
        }
      : {}),
    ...(result.findings !== undefined
      ? {
          findings: result.findings.map((finding) => ({
            ...finding,
            evidence: { ...finding.evidence },
          })),
        }
      : {}),
    ...(result.findingSummary !== undefined
      ? {
          findingSummary: {
            total: result.findingSummary.total,
            bySeverity: { ...result.findingSummary.bySeverity },
            byCategory: { ...result.findingSummary.byCategory },
            ...(result.findingSummary.byClassification !== undefined
              ? {
                  byClassification: {
                    ...result.findingSummary.byClassification,
                  },
                }
              : {}),
          },
        }
      : {}),
    ...(result.skippedChecks !== undefined
      ? {
          skippedChecks: result.skippedChecks.map((item) => ({ ...item })),
        }
      : {}),
    ...(result.interactiveTesting !== undefined
      ? {
          interactiveTesting: result.interactiveTesting
            ? {
                ...result.interactiveTesting,
                summary: { ...result.interactiveTesting.summary },
                actions: result.interactiveTesting.actions.map((action) => ({
                  ...action,
                  evidence: { ...action.evidence },
                })),
              }
            : null,
        }
      : {}),
  };
}

export function cloneTestRunRecord(record: TestRunRecord): TestRunRecord {
  return {
    id: record.id,
    websiteUrl: record.websiteUrl,
    testGoal: record.testGoal,
    status: record.status,
    statusHistory: record.statusHistory.map((transition) => ({
      ...transition,
    })),
    plannerOutput: record.plannerOutput
      ? {
          plannerMode: record.plannerOutput.plannerMode,
          plan: {
            ...record.plannerOutput.plan,
            steps: record.plannerOutput.plan.steps.map((step) => ({ ...step })),
            assertions: [...record.plannerOutput.plan.assertions],
          },
        }
      : null,
    executionResult: record.executionResult
      ? cloneExecutionResult(record.executionResult)
      : null,
    error: record.error ? { ...record.error } : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    plannedAt: record.plannedAt,
    queueDeadlineAt: record.queueDeadlineAt,
    executionStartedAt: record.executionStartedAt,
    executionDeadlineAt: record.executionDeadlineAt,
    completedAt: record.completedAt,
    failedAt: record.failedAt,
  };
}

export function toTestRunResponseDto(
  record: TestRunRecord,
): TestRunResponseDto {
  const cloned = cloneTestRunRecord(record);
  if (cloned.executionResult) {
    cloned.executionResult = sanitizeExecutionResultReasons(
      cloned.executionResult,
    );
  }
  return cloned;
}

export function toTestRunListResponseDto(
  records: TestRunRecord[],
): TestRunListResponseDto {
  const items = records.map(toTestRunResponseDto);
  return {
    items,
    total: items.length,
  };
}
