import type {
  CoverageCheck,
  CoverageCheckCategory,
  CoverageReport,
  CoverageStatus,
  DomInventorySummary,
  ExecutionStepResult,
  InteractiveTestingSummary,
} from '../types/contracts.js';

interface CoverageCalculatorInput {
  steps: ExecutionStepResult[];
  domInventory?: DomInventorySummary | null;
  interactiveTesting?: InteractiveTestingSummary | null;
}

function createCheck(
  status: CoverageStatus,
  values: Partial<CoverageCheck> = {},
): CoverageCheck {
  return {
    status,
    planned: 0,
    executed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    reasonCodes: [],
    ...values,
  };
}

function statusFromCounts(
  planned: number,
  executed: number,
  skipped: number,
): CoverageStatus {
  if (planned === 0) return 'not_measured';
  if (executed === 0 && skipped > 0) return 'skipped';
  if (skipped > 0 || executed < planned) return 'partial';
  return 'complete';
}

function createNotMeasuredCheck(reasonCode: string): CoverageCheck {
  return createCheck('not_measured', {
    reasonCodes: [reasonCode],
  });
}

function calculateStepCheck(
  steps: ExecutionStepResult[],
): CoverageCheck {
  if (steps.length === 0) {
    return createNotMeasuredCheck('NO_RELEVANT_STEPS');
  }

  const passed = steps.filter((step) => step.status === 'passed').length;
  const failed = steps.filter((step) => step.status === 'failed').length;
  const skipped = steps.filter((step) => step.status === 'skipped').length;
  const executed = passed + failed;

  return createCheck(
    statusFromCounts(steps.length, executed, skipped),
    {
      planned: steps.length,
      executed,
      passed,
      failed,
      skipped,
      reasonCodes: skipped > 0 ? ['SOME_STEPS_SKIPPED'] : [],
    },
  );
}

function calculateAccessibilityCheck(
  inventory?: DomInventorySummary | null,
): CoverageCheck {
  if (!inventory) {
    return createNotMeasuredCheck('DOM_DISCOVERY_UNAVAILABLE');
  }

  if (inventory.status === 'skipped') {
    return createCheck('skipped', {
      planned: 1,
      skipped: 1,
      reasonCodes: ['DOM_DISCOVERY_SKIPPED'],
    });
  }

  const isPartial = inventory.status === 'partial' || inventory.truncated;

  return createCheck(isPartial ? 'partial' : 'complete', {
    planned: 1,
    executed: 1,
    passed: 1,
    reasonCodes: isPartial ? ['DOM_DISCOVERY_PARTIAL'] : [],
  });
}

function calculateBrokenLinksCheck(
  inventory?: DomInventorySummary | null,
): CoverageCheck {
  if (!inventory || inventory.status === 'skipped') {
    return createNotMeasuredCheck('LINK_CHECK_UNAVAILABLE');
  }

  const links = inventory.linkCheckSummary;

  if (links.totalCandidates === 0) {
    if (inventory.status === 'partial' || inventory.truncated) {
      return createCheck('partial', {
        reasonCodes: ['DOM_DISCOVERY_PARTIAL'],
      });
    }

    return createCheck('not_applicable');
  }

  const planned = links.totalCandidates;
  const executed = links.checkedCount;
  const passed = links.workingCount;
  const failed = links.brokenCount;
  const skipped = links.skippedCount;

  let status = statusFromCounts(planned, executed, skipped);

  if (inventory.status === 'partial' && status === 'complete') {
    status = 'partial';
  }

  return createCheck(status, {
    planned,
    executed,
    passed,
    failed,
    skipped,
    reasonCodes: [
      ...(skipped > 0 ? ['SOME_LINKS_SKIPPED'] : []),
      ...(inventory.status === 'partial' ? ['DOM_DISCOVERY_PARTIAL'] : []),
    ],
  });
}

function calculateInteractiveCheck(
  result?: InteractiveTestingSummary | null,
): CoverageCheck {
  if (!result) {
    return createNotMeasuredCheck('INTERACTIVE_TESTING_UNAVAILABLE');
  }

  const summary = result.summary;

  if (result.status === 'completed' && summary.totalPlannedActions === 0) {
    return createCheck('not_applicable');
  }

  if (result.status === 'skipped') {
    return createCheck('skipped', {
      planned: summary.totalPlannedActions,
      skipped: summary.totalPlannedActions,
      reasonCodes: ['INTERACTIVE_TESTING_SKIPPED'],
    });
  }

  const status = statusFromCounts(
    summary.totalPlannedActions,
    summary.executedActions,
    summary.skippedActions,
  );

  return createCheck(
    result.status === 'partial' && status === 'complete'
      ? 'partial'
      : status,
    {
      planned: summary.totalPlannedActions,
      executed: summary.executedActions,
      passed: summary.passedActions,
      failed: summary.failedActions,
      skipped: summary.skippedActions,
      reasonCodes: [
        ...(summary.skippedActions > 0 ? ['SOME_ACTIONS_SKIPPED'] : []),
        ...(result.status === 'partial' ? ['INTERACTIVE_TESTING_PARTIAL'] : []),
      ],
    },
  );
}

function calculateOverallStatus(
  checks: Record<CoverageCheckCategory, CoverageCheck>,
): CoverageStatus {
  const applicableChecks = Object.values(checks).filter(
    (check) => check.status !== 'not_applicable',
  );

  const measuredChecks = applicableChecks.filter(
    (check) =>
      check.status === 'complete' ||
      check.status === 'partial' ||
      check.status === 'skipped',
  );

  if (measuredChecks.length === 0) return 'not_measured';

  if (measuredChecks.every((check) => check.status === 'skipped')) {
    return 'skipped';
  }

  if (
    applicableChecks.some(
      (check) =>
        check.status === 'partial' ||
        check.status === 'skipped' ||
        check.status === 'not_measured',
    )
  ) {
    return 'partial';
  }

  return 'complete';
}

export function calculateCoverageReport(
  input: CoverageCalculatorInput,
): CoverageReport {
  const pageLoadingSteps = input.steps.filter(
    (step) =>
      step.action === 'navigate' ||
      step.action === 'assert_page_ready',
  );

  const runtimeSteps = input.steps.filter(
    (step) => step.action === 'check_runtime_errors',
  );

  const checks: Record<CoverageCheckCategory, CoverageCheck> = {
    page_loading: calculateStepCheck(pageLoadingSteps),
    runtime: calculateStepCheck(runtimeSteps),
    accessibility: calculateAccessibilityCheck(input.domInventory),
    broken_links: calculateBrokenLinksCheck(input.domInventory),
    performance: createNotMeasuredCheck('PERFORMANCE_NOT_IMPLEMENTED'),
    responsiveness: createNotMeasuredCheck('RESPONSIVENESS_NOT_IMPLEMENTED'),
    interactive_testing: calculateInteractiveCheck(input.interactiveTesting),
    checkout_flow: createNotMeasuredCheck('CHECKOUT_FLOW_NOT_IMPLEMENTED'),
  };

  return {
    overallStatus: calculateOverallStatus(checks),
    checks,
  };
}


