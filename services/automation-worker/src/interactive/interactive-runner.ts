import type { Page } from 'playwright';
import type { WorkerUrlSecurityService } from '../security/url-security.js';
import { sanitizeUrlForLog } from '../security/url-security.utils.js';
import type {
  InteractiveActionResult,
  InteractiveTestingSummary,
  SkippedCheck,
} from '../types/contracts.js';
import { planInteractiveActions } from './action-planner.js';
import {
  executeFormValidationAction,
  type MutatingRequestGuardState,
} from './form-tester.js';
import {
  executeNavigationAction,
  type SameOriginNavigationLockState,
} from './navigation-tester.js';
import { inspectInteractivePageElements } from './page-inspector.js';

export interface RunInteractiveTestingOptions {
  page: Page;
  initialRawPageUrl: string;
  authorizedOrigin: string;
  urlSecurityService: WorkerUrlSecurityService;
  maxFormsToTest: number;
  maxNavigationActions: number;
  actionTimeoutMs: number;
  remainingBudgetMs: () => number;
  setMutatingGuard: (guard: MutatingRequestGuardState) => void | Promise<void>;
  setNavigationLock: (lock: SameOriginNavigationLockState) => void;
  captureActionScreenshot?: (actionId: string) => Promise<string | null>;
  getMainFrameId?: () => Promise<string | null>;
}

export interface RunInteractiveTestingResult {
  interactiveTesting: InteractiveTestingSummary;
  skippedChecks: SkippedCheck[];
}

export function createSkippedInteractiveTesting(
  skipReason: string,
  durationMs = 0,
): InteractiveTestingSummary {
  return {
    status: 'skipped',
    skipReason,
    durationMs,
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
  };
}

export async function runInteractiveTestingSuite(
  options: RunInteractiveTestingOptions,
): Promise<RunInteractiveTestingResult> {
  const suiteStartMs = Date.now();
  const sanitizedPageUrl = sanitizeUrlForLog(options.initialRawPageUrl);

  if (options.remainingBudgetMs() < 350) {
    const skipReason =
      'Interactive testing was skipped because remaining execution timeout budget was insufficient.';
    return {
      interactiveTesting: createSkippedInteractiveTesting(skipReason, 0),
      skippedChecks: [
        {
          checkType: 'interactive-form',
          target: sanitizedPageUrl,
          reasonCode: 'EXECUTION_BUDGET_EXHAUSTED',
          reason: skipReason,
        },
      ],
    };
  }

  const inspection = await inspectInteractivePageElements(options.page);
  const plan = planInteractiveActions({
    inspection,
    pageUrl: options.initialRawPageUrl,
    authorizedOrigin: options.authorizedOrigin,
    maxFormsToTest: options.maxFormsToTest,
    maxNavigationActions: options.maxNavigationActions,
    actionTimeoutMs: options.actionTimeoutMs,
  });

  const actionResults: InteractiveActionResult[] = [];
  const skippedChecks: SkippedCheck[] = [];

  for (const formEntry of plan.formActions) {
    const result = await executeFormValidationAction({
      page: options.page,
      entry: formEntry,
      initialRawPageUrl: options.initialRawPageUrl,
      sanitizedPageUrl,
      authorizedOrigin: options.authorizedOrigin,
      remainingBudgetMs: options.remainingBudgetMs,
      setMutatingGuard: options.setMutatingGuard,
      captureActionScreenshot: options.captureActionScreenshot,
      getMainFrameId: options.getMainFrameId,
    });
    actionResults.push(result);

    if (result.status === 'skipped') {
      skippedChecks.push({
        checkType: 'interactive-form',
        target: result.target,
        reasonCode: result.skipReasonCode ?? 'FORM_SKIPPED',
        reason: result.message,
      });
    }
  }

  for (const navEntry of plan.navigationActions) {
    const result = await executeNavigationAction({
      page: options.page,
      entry: navEntry,
      initialRawPageUrl: options.initialRawPageUrl,
      authorizedOrigin: options.authorizedOrigin,
      urlSecurityService: options.urlSecurityService,
      remainingBudgetMs: options.remainingBudgetMs,
      setNavigationLock: options.setNavigationLock,
      captureActionScreenshot: options.captureActionScreenshot,
    });
    actionResults.push(result);

    if (result.status === 'skipped') {
      skippedChecks.push({
        checkType: 'interactive-navigation',
        target: result.target,
        reasonCode: result.skipReasonCode ?? 'NAVIGATION_SKIPPED',
        reason: result.message,
      });
    }
  }

  // Restore entry URL after interactive navigation runs if we navigated elsewhere.
  if (
    options.page.url() !== options.initialRawPageUrl &&
    options.remainingBudgetMs() >= 400
  ) {
    await options.page
      .goto(options.initialRawPageUrl, {
        waitUntil: 'load',
        timeout: Math.min(5000, Math.max(400, options.remainingBudgetMs())),
      })
      .catch(() => undefined);
  }

  const nowIso = new Date().toISOString();
  for (const ctrlEntry of plan.controlActions) {
    const result: InteractiveActionResult = {
      ...ctrlEntry.action,
      status: 'skipped',
      startedAt: nowIso,
      endedAt: nowIso,
      durationMs: 0,
      message: ctrlEntry.action.reason,
      failureReason: null,
      skipReasonCode: ctrlEntry.skipReasonCode,
      evidence: {
        tagName: ctrlEntry.control.tagName,
        reasonCode: ctrlEntry.skipReasonCode,
      },
      screenshotFileName: null,
    };
    actionResults.push(result);

    skippedChecks.push({
      checkType: 'interactive-control',
      target: result.target,
      reasonCode: ctrlEntry.skipReasonCode,
      reason: result.message,
    });
  }

  const formResults = actionResults.filter((a) => a.category === 'form');
  const navResults = actionResults.filter((a) => a.category === 'navigation');
  const ctrlResults = actionResults.filter((a) => a.category === 'control');

  const formTestsPassed = formResults.filter((a) => a.status === 'passed').length;
  const formTestsFailed = formResults.filter((a) => a.status === 'failed').length;
  const formTestsSkipped = formResults.filter((a) => a.status === 'skipped').length;
  const formTestsExecuted = formTestsPassed + formTestsFailed;

  const navigationTestsPassed = navResults.filter((a) => a.status === 'passed').length;
  const navigationTestsFailed = navResults.filter((a) => a.status === 'failed').length;
  const navigationTestsSkipped = navResults.filter((a) => a.status === 'skipped').length;
  const navigationTestsExecuted = navigationTestsPassed + navigationTestsFailed;

  const passedActions = actionResults.filter((a) => a.status === 'passed').length;
  const failedActions = actionResults.filter((a) => a.status === 'failed').length;
  const skippedActions = actionResults.filter((a) => a.status === 'skipped').length;
  const executedActions = passedActions + failedActions;

  const hadBudgetSkip = actionResults.some(
    (a) => a.skipReasonCode === 'EXECUTION_BUDGET_EXHAUSTED',
  );

  return {
    interactiveTesting: {
      status: hadBudgetSkip ? 'partial' : 'completed',
      skipReason: null,
      durationMs: Math.max(0, Date.now() - suiteStartMs),
      summary: {
        totalPlannedActions: actionResults.length,
        executedActions,
        passedActions,
        failedActions,
        skippedActions,
        formsDiscovered: inspection.forms.length,
        formTestsExecuted,
        formTestsPassed,
        formTestsFailed,
        formTestsSkipped,
        navigationCandidates: inspection.navigationLinks.length,
        navigationTestsExecuted,
        navigationTestsPassed,
        navigationTestsFailed,
        navigationTestsSkipped,
        unknownControlsSkipped: ctrlResults.length,
      },
      actions: actionResults.slice(0, 120),
    },
    skippedChecks: skippedChecks.slice(0, 120),
  };
}
