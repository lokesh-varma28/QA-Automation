import { describe, expect, it } from 'vitest';
import { calculateCoverageReport } from '../src/execution/coverage-calculator.js';
import type {
  DomInventorySummary,
  ExecutionStepResult,
  InteractiveTestingSummary,
} from '../src/types/contracts.js';

function makeStep(
  action: string,
  status: 'passed' | 'failed' | 'skipped' = 'passed',
): ExecutionStepResult {
  return {
    stepNumber: 1,
    action,
    description: 'Test step',
    target: '',
    expectedResult: 'Expected result',
    status,
    startedAt: '2026-12-08T00:00:00.000Z',
    endedAt: '2026-12-08T00:00:01.000Z',
    durationMs: 1000,
    message: 'Test result',
  };
}

function makeInventory(
  status: 'completed' | 'partial' | 'skipped' = 'completed',
): DomInventorySummary {
  return {
    status,
    skipReason: null,
    pageUrl: 'https://example.com/',
    totalElementsDiscovered: 10,
    storedElementCount: 10,
    truncated: false,
    countsByType: {} as DomInventorySummary['countsByType'],
    linkCheckSummary: {
      totalCandidates: 2,
      checkedCount: 2,
      workingCount: 2,
      brokenCount: 0,
      skippedCount: 0,
    },
    elements: [],
  };
}

function makeInteractiveResult(
  status: 'completed' | 'partial' | 'skipped' = 'completed',
): InteractiveTestingSummary {
  return {
    status,
    skipReason: null,
    durationMs: 100,
    summary: {
      totalPlannedActions: 2,
      executedActions: 2,
      passedActions: 2,
      failedActions: 0,
      skippedActions: 0,
      formsDiscovered: 0,
      formTestsExecuted: 0,
      formTestsPassed: 0,
      formTestsFailed: 0,
      formTestsSkipped: 0,
      navigationCandidates: 2,
      navigationTestsExecuted: 2,
      navigationTestsPassed: 2,
      navigationTestsFailed: 0,
      navigationTestsSkipped: 0,
      unknownControlsSkipped: 0,
    },
    actions: [],
  };
}

describe('calculateCoverageReport', () => {
  it('marks executed page loading and runtime checks as complete', () => {
    const report = calculateCoverageReport({
      steps: [
        makeStep('navigate'),
        makeStep('assert_page_ready'),
        makeStep('check_runtime_errors'),
      ],
    });

    expect(report.checks.page_loading.status).toBe('complete');
    expect(report.checks.page_loading.executed).toBe(2);
    expect(report.checks.runtime.status).toBe('complete');
    expect(report.checks.runtime.executed).toBe(1);
  });

  it('keeps unimplemented checks as not measured', () => {
    const report = calculateCoverageReport({ steps: [] });

    expect(report.checks.performance.status).toBe('not_measured');
    expect(report.checks.responsiveness.status).toBe('not_measured');
    expect(report.checks.checkout_flow.status).toBe('not_measured');
  });

  it('marks accessibility complete when DOM discovery completes', () => {
    const report = calculateCoverageReport({
      steps: [],
      domInventory: makeInventory('completed'),
    });

    expect(report.checks.accessibility.status).toBe('complete');
  });

  it('marks accessibility partial when DOM discovery is partial', () => {
    const report = calculateCoverageReport({
      steps: [],
      domInventory: makeInventory('partial'),
    });

    expect(report.checks.accessibility.status).toBe('partial');
  });

  it('counts broken links as failed link checks', () => {
    const inventory = makeInventory();
    inventory.linkCheckSummary = {
      totalCandidates: 3,
      checkedCount: 3,
      workingCount: 2,
      brokenCount: 1,
      skippedCount: 0,
    };

    const report = calculateCoverageReport({
      steps: [],
      domInventory: inventory,
    });

    expect(report.checks.broken_links.failed).toBe(1);
    expect(report.checks.broken_links.executed).toBe(3);
  });

  it('marks partially skipped interactive tests as partial', () => {
    const interactive = makeInteractiveResult('partial');
    interactive.summary.skippedActions = 1;
    interactive.summary.totalPlannedActions = 3;

    const report = calculateCoverageReport({
      steps: [],
      interactiveTesting: interactive,
    });

    expect(report.checks.interactive_testing.status).toBe('partial');
    expect(report.checks.interactive_testing.skipped).toBe(1);
  });

  it('marks unavailable DOM discovery as not measured', () => {
    const report = calculateCoverageReport({ steps: [] });

    expect(report.checks.accessibility.status).toBe('not_measured');
    expect(report.checks.broken_links.status).toBe('not_measured');
  });

  it('keeps overall coverage partial when important checks are not measured', () => {
    const report = calculateCoverageReport({
      steps: [
        makeStep('navigate'),
        makeStep('assert_page_ready'),
        makeStep('check_runtime_errors'),
      ],
      domInventory: makeInventory(),
      interactiveTesting: makeInteractiveResult(),
    });

    expect(report.checks.page_loading.status).toBe('complete');
    expect(report.checks.runtime.status).toBe('complete');
    expect(report.overallStatus).toBe('partial');
  });

  it('does not report fake successful link checks when no links exist', () => {
    const inventory = makeInventory();
    inventory.linkCheckSummary = {
      totalCandidates: 0,
      checkedCount: 0,
      workingCount: 0,
      brokenCount: 0,
      skippedCount: 0,
    };

    const report = calculateCoverageReport({
      steps: [],
      domInventory: inventory,
    });

    expect(report.checks.broken_links.status).toBe('not_applicable');
    expect(report.checks.broken_links.planned).toBe(0);
    expect(report.checks.broken_links.executed).toBe(0);
    expect(report.checks.broken_links.passed).toBe(0);
  });

  it('marks link verification skipped when every candidate is skipped', () => {
    const inventory = makeInventory();
    inventory.linkCheckSummary = {
      totalCandidates: 2,
      checkedCount: 0,
      workingCount: 0,
      brokenCount: 0,
      skippedCount: 2,
    };

    const report = calculateCoverageReport({
      steps: [],
      domInventory: inventory,
    });

    expect(report.checks.broken_links.status).toBe('skipped');
    expect(report.checks.broken_links.skipped).toBe(2);
  });

  it('marks accessibility partial when DOM inventory is truncated', () => {
    const inventory = makeInventory('completed');
    inventory.truncated = true;

    const report = calculateCoverageReport({
      steps: [],
      domInventory: inventory,
    });

    expect(report.checks.accessibility.status).toBe('partial');
  });

  it('marks interactive testing not applicable when no actions are eligible', () => {
    const interactive = makeInteractiveResult('completed');
    interactive.summary.totalPlannedActions = 0;
    interactive.summary.executedActions = 0;
    interactive.summary.passedActions = 0;
    interactive.summary.failedActions = 0;
    interactive.summary.skippedActions = 0;

    const report = calculateCoverageReport({
      steps: [],
      interactiveTesting: interactive,
    });

    expect(report.checks.interactive_testing.status).toBe('not_applicable');
    expect(report.checks.interactive_testing.planned).toBe(0);
  });

  it('keeps an explicitly skipped interactive suite skipped', () => {
    const interactive = makeInteractiveResult('skipped');

    const report = calculateCoverageReport({
      steps: [],
      interactiveTesting: interactive,
    });

    expect(report.checks.interactive_testing.status).toBe('skipped');
  });
  it('marks skipped steps as partial coverage', () => {
    const report = calculateCoverageReport({
      steps: [
        makeStep('navigate'),
        makeStep('assert_page_ready', 'skipped'),
      ],
    });

    expect(report.checks.page_loading.status).toBe('partial');
    expect(report.checks.page_loading.skipped).toBe(1);
  });
});

