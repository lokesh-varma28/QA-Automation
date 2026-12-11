import type { Frame, Page, Request, Response } from 'playwright';
import { evaluateInPage } from '../execution/browser-evaluate.js';
import {
  UrlSecurityError,
  type WorkerUrlSecurityService,
} from '../security/url-security.js';
import {
  sanitizeSensitiveTextForLog,
  sanitizeUrlForLog,
} from '../security/url-security.utils.js';
import type { InteractiveActionResult } from '../types/contracts.js';
import type { NavigationActionPlanEntry } from './action-planner.js';

export interface SameOriginNavigationLockState {
  active: boolean;
  authorizedOrigin: string;
  blockedReason: string | null;
  blockedUrl: string | null;
  resolvedFinalUrl?: string | null;
}

export interface ExecuteNavigationActionOptions {
  page: Page;
  entry: NavigationActionPlanEntry;
  initialRawPageUrl: string;
  authorizedOrigin: string;
  urlSecurityService: WorkerUrlSecurityService;
  remainingBudgetMs: () => number;
  setNavigationLock: (lock: SameOriginNavigationLockState) => void;
  captureActionScreenshot?: (actionId: string) => Promise<string | null>;
}

const SPA_TRANSITION_WAIT_CAP_MS = 1500;
const SPA_READINESS_WAIT_CAP_MS = 1500;
const SPA_POST_TRANSITION_SETTLE_MS = 150;
const MODAL_SETTLE_WAIT_MS = 200;
const POLL_INTERVAL_MS = 50;
const MAX_OBSERVED_TRANSITIONS = 10;

const AUTH_ROUTE_SEGMENT_PATTERN =
  /(?:^|\/)(?:login|signin|sign-in|sign_in|auth)(?:$|\/)/i;

interface PageDomSnapshot {
  readyState: string;
  title: string;
  titleLength: number;
  titleHash: number;
  bodyTextLength: number;
  mainContentLength: number;
  bodyTextHash: number;
  elementCount: number;
  visibleModalCount: number;
  visiblePasswordInputCount: number;
  visibleAuthDialogCount: number;
  hasBusyIndicator: boolean;
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || /timeout/i.test(error.message))
  );
}

function isAuthenticationRouteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return AUTH_ROUTE_SEGMENT_PATTERN.test(parsed.pathname);
  } catch {
    return false;
  }
}

function sanitizeNetworkFailureText(rawErrorText: string | null | undefined): string {
  if (typeof rawErrorText !== 'string' || rawErrorText.trim().length === 0) {
    return 'Navigation request failed.';
  }
  const trimmed = rawErrorText.trim();
  if (/^net::[A-Z0-9_]{3,64}$/.test(trimmed)) {
    return trimmed;
  }
  const sanitized = sanitizeSensitiveTextForLog(trimmed, 160);
  if (
    !sanitized ||
    /\b[A-Za-z0-9_]*Error\s*:/.test(sanitized) ||
    /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EACCES|ENOENT|EPERM|ETIMEDOUT|EAI_AGAIN)\b/.test(
      sanitized,
    )
  ) {
    return 'Navigation request failed.';
  }
  return sanitized;
}

function formatObservedTransitions(transitions: readonly string[]): string | null {
  if (transitions.length === 0) {
    return null;
  }
  const joined = transitions.join(' -> ');
  return joined.length > 500 ? `${joined.slice(0, 497)}...` : joined;
}

async function capturePageDomSnapshot(
  page: Page,
): Promise<PageDomSnapshot | null> {
  return evaluateInPage(page, () => {
    const fnv1a = (value: string): number => {
      let hash = 0x811c9dc5;
      for (let i = 0; i < value.length; i += 1) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
      }
      return hash >>> 0;
    };

    const isVisibleElement = (el: Element): boolean => {
      let cursor: Element | null = el;
      while (cursor) {
        if (cursor instanceof HTMLElement && cursor.hidden) {
          return false;
        }
        const style = window.getComputedStyle(cursor);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          style.visibility === 'collapse'
        ) {
          return false;
        }
        cursor = cursor.parentElement;
      }
      const style = window.getComputedStyle(el);
      if (Number.parseFloat(style.opacity) === 0) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return (
        rect.width > 0 || rect.height > 0 || el.getClientRects().length > 0
      );
    };

    const title = (document.title ?? '').trim();
    const bodyText = document.body
      ? (document.body.innerText ?? '').trim()
      : '';
    const mainEl = document.querySelector('main, [role="main"]');
    const mainText =
      mainEl instanceof HTMLElement
        ? (mainEl.innerText ?? '').trim()
        : mainEl
          ? (mainEl.textContent ?? '').trim()
          : bodyText;
    const elementCount = document.body
      ? document.body.querySelectorAll('*').length
      : 0;

    const modalCandidates = Array.from(
      document.querySelectorAll(
        'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal.show, .modal.open, .modal.is-open, [data-modal-open="true"]',
      ),
    );
    const visibleModals = modalCandidates.filter(isVisibleElement);

    const visiblePasswordInputs = Array.from(
      document.querySelectorAll('input[type="password"]'),
    ).filter(isVisibleElement);

    const authHeadingPattern = /\b(sign\s*in|log\s*in|login|authenticate)\b/i;
    const visibleAuthDialogs = visibleModals.filter((modal) => {
      if (modal.querySelector('input[type="password"]') !== null) {
        return true;
      }
      const heading = modal.querySelector('h1, h2, h3, [role="heading"]');
      return Boolean(
        heading && authHeadingPattern.test(heading.textContent ?? ''),
      );
    });

    const hasBusyIndicator =
      document.querySelector('[aria-busy="true"], [role="progressbar"]') !==
      null;

    return {
      readyState: document.readyState,
      title,
      titleLength: title.length,
      titleHash: fnv1a(title),
      bodyTextLength: bodyText.length,
      mainContentLength: mainText.length,
      bodyTextHash: fnv1a(bodyText.slice(0, 8192)),
      elementCount,
      visibleModalCount: visibleModals.length,
      visiblePasswordInputCount: visiblePasswordInputs.length,
      visibleAuthDialogCount: visibleAuthDialogs.length,
      hasBusyIndicator,
    };
  }).catch(() => null);
}

function didDomChange(
  pre: PageDomSnapshot | null,
  post: PageDomSnapshot | null,
): boolean | null {
  if (!pre || !post) {
    return null;
  }
  return (
    post.bodyTextHash !== pre.bodyTextHash ||
    post.bodyTextLength !== pre.bodyTextLength ||
    post.elementCount !== pre.elementCount ||
    post.titleHash !== pre.titleHash ||
    post.visibleModalCount !== pre.visibleModalCount
  );
}

async function sleepCancellable(
  ms: number,
  registerWake: (wake: () => void) => void,
  clearWake: () => void,
): Promise<void> {
  if (ms <= 0) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((resolve) => {
    const done = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      clearWake();
      resolve();
    };
    registerWake(done);
    timer = setTimeout(done, ms);
  });
}

async function restoreToEntryPage(
  page: Page,
  initialRawPageUrl: string,
  remainingBudgetMs: () => number,
): Promise<void> {
  if (page.url() === initialRawPageUrl) {
    return;
  }
  const budget = Math.max(500, Math.min(5000, remainingBudgetMs()));
  await page
    .goto(initialRawPageUrl, {
      waitUntil: 'load',
      timeout: budget,
    })
    .catch(() => undefined);
}

export async function executeNavigationAction(
  options: ExecuteNavigationActionOptions,
): Promise<InteractiveActionResult> {
  const { page, entry, initialRawPageUrl, authorizedOrigin } = options;
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  if (entry.action.actionType === 'skip_navigation_link') {
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt: startedAt,
      durationMs: 0,
      message: entry.action.reason,
      failureReason: null,
      skipReasonCode: entry.skipReasonCode ?? 'NAVIGATION_SKIPPED',
      evidence: {
        target: entry.action.target,
        reasonCode: entry.skipReasonCode ?? 'NAVIGATION_SKIPPED',
      },
      screenshotFileName: null,
    };
  }

  const budgetMs = Math.min(entry.action.timeoutMs, options.remainingBudgetMs());
  if (budgetMs < 250) {
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt: startedAt,
      durationMs: 0,
      message:
        'Skipped internal navigation click because remaining execution timeout budget was insufficient.',
      failureReason: null,
      skipReasonCode: 'EXECUTION_BUDGET_EXHAUSTED',
      evidence: {
        remainingBudgetMs: Math.max(0, options.remainingBudgetMs()),
      },
      screenshotFileName: null,
    };
  }

  const targetUrl = entry.resolvedUrl;
  const selector = entry.action.selector;
  if (!targetUrl || !selector) {
    const endedAt = new Date().toISOString();
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      message: 'Skipped navigation link because target URL or selector was unavailable.',
      failureReason: null,
      skipReasonCode: 'SELECTOR_UNAVAILABLE',
      evidence: {},
      screenshotFileName: null,
    };
  }

  const lockState: SameOriginNavigationLockState = {
    active: false,
    authorizedOrigin,
    blockedReason: null,
    blockedUrl: null,
    resolvedFinalUrl: null,
  };

  try {
    await restoreToEntryPage(page, initialRawPageUrl, options.remainingBudgetMs);

    try {
      await options.urlSecurityService.validatePublicTargetUrl(targetUrl);
    } catch (error) {
      const reason =
        error instanceof UrlSecurityError
          ? error.message
          : 'Destination URL failed security policy.';
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Navigation blocked by URL security policy: ${reason}`,
        failureReason: reason,
        skipReasonCode: null,
        evidence: {
          ruleHint: 'INTERACTIVE_NAV_BLOCKED',
          targetUrl: entry.action.target,
        },
        screenshotFileName: null,
      };
    }

    const locator = page.locator(selector).first();
    const visible = await locator.isVisible().catch(() => false);
    if (!visible) {
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'skipped',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message:
          'Skipped navigation link because it was not visible on the restored entry page.',
        failureReason: null,
        skipReasonCode: 'ELEMENT_NOT_VISIBLE',
        evidence: {
          selector,
        },
        screenshotFileName: null,
      };
    }

    const sanitizedTargetUrl = sanitizeUrlForLog(targetUrl);
    const expectedIsAuthRoute = isAuthenticationRouteUrl(targetUrl);
    const preSnapshot = await capturePageDomSnapshot(page);

    const observedTransitions: string[] = [];
    const recordTransition = (rawUrl: string): void => {
      const sanitized = sanitizeUrlForLog(rawUrl);
      if (!sanitized || sanitized === '[invalid-url]') {
        return;
      }
      if (
        observedTransitions.length < MAX_OBSERVED_TRANSITIONS &&
        observedTransitions[observedTransitions.length - 1] !== sanitized
      ) {
        observedTransitions.push(sanitized);
      }
    };

    const tracker: {
      navRequestStarted: boolean;
      mainResponseStatus: number | null;
      mainResponseUrl: string | null;
      navRequestFailedText: string | null;
      loadFired: boolean;
      urlTransitionObserved: boolean;
      lastFrameNavigatedAt: number | null;
      runtimeErrorsCount: number;
    } = {
      navRequestStarted: false,
      mainResponseStatus: null,
      mainResponseUrl: null,
      navRequestFailedText: null,
      loadFired: false,
      urlTransitionObserved: false,
      lastFrameNavigatedAt: null,
      runtimeErrorsCount: 0,
    };

    let resolveNavSettled!: () => void;
    const navSettledPromise = new Promise<void>((resolve) => {
      resolveNavSettled = resolve;
    });

    let wakeWaiter: (() => void) | null = null;
    const triggerWake = (): void => {
      if (wakeWaiter) {
        const fn = wakeWaiter;
        wakeWaiter = null;
        fn();
      }
    };

    const onRequest = (req: Request) => {
      try {
        if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
          tracker.navRequestStarted = true;
          tracker.loadFired = false;
          recordTransition(req.url());
          triggerWake();
        }
      } catch {
        // Ignore detached frame race
      }
    };

    const onResponse = (res: Response) => {
      try {
        if (
          res.request().isNavigationRequest() &&
          res.frame() === page.mainFrame()
        ) {
          tracker.mainResponseStatus = res.status();
          tracker.mainResponseUrl = sanitizeUrlForLog(res.url());
          recordTransition(res.url());
        }
      } catch {
        // Ignore detached frame race
      }
    };

    const onRequestFailed = (req: Request) => {
      try {
        if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
          tracker.navRequestFailedText = sanitizeNetworkFailureText(
            req.failure()?.errorText,
          );
          resolveNavSettled();
          triggerWake();
        }
      } catch {
        // Ignore detached frame race
      }
    };

    const onLoad = () => {
      if (tracker.navRequestStarted) {
        tracker.loadFired = true;
        resolveNavSettled();
        triggerWake();
      }
    };

    const onFrameNavigated = (frame: Frame) => {
      try {
        if (frame === page.mainFrame()) {
          const nextUrl = frame.url();
          recordTransition(nextUrl);
          tracker.lastFrameNavigatedAt = Date.now();
          if (nextUrl !== initialRawPageUrl) {
            tracker.urlTransitionObserved = true;
          }
          triggerWake();
        }
      } catch {
        // Ignore detached frame race
      }
    };

    const onPageError = () => {
      tracker.runtimeErrorsCount += 1;
    };

    const remainingActionMs = (): number =>
      Math.max(0, budgetMs - (Date.now() - startedAtMs));

    const waitForHttpSettlement = async (): Promise<boolean> => {
      const waitMs = remainingActionMs();
      if (waitMs <= 0) {
        return true;
      }
      let didTimeout = false;
      let waitTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        navSettledPromise,
        new Promise<void>((resolve) => {
          waitTimer = setTimeout(() => {
            didTimeout = true;
            resolve();
          }, waitMs);
        }),
      ]);
      if (waitTimer !== undefined) {
        clearTimeout(waitTimer);
      }
      return didTimeout;
    };

    lockState.active = true;
    options.setNavigationLock(lockState);

    page.on('request', onRequest);
    page.on('response', onResponse);
    page.on('requestfailed', onRequestFailed);
    page.on('load', onLoad);
    page.on('framenavigated', onFrameNavigated);
    page.on('pageerror', onPageError);

    let timedOut = false;
    let postSnapshot: PageDomSnapshot | null = null;
    try {
      await locator.click({ timeout: budgetMs });

      if (page.url() !== initialRawPageUrl) {
        tracker.urlTransitionObserved = true;
        recordTransition(page.url());
      }

      // Phase 1: Bounded transition detection (replaces fixed 100ms assumption).
      if (
        !tracker.navRequestStarted &&
        !tracker.urlTransitionObserved &&
        !lockState.blockedReason
      ) {
        const transitionDeadline =
          Date.now() + Math.min(remainingActionMs(), SPA_TRANSITION_WAIT_CAP_MS);
        let modalObservedAtMs: number | null = null;

        while (
          !tracker.navRequestStarted &&
          !tracker.urlTransitionObserved &&
          !lockState.blockedReason &&
          Date.now() < transitionDeadline &&
          remainingActionMs() > 0
        ) {
          const stepMs = Math.min(
            POLL_INTERVAL_MS,
            transitionDeadline - Date.now(),
            remainingActionMs(),
          );
          await sleepCancellable(
            stepMs,
            (wake) => {
              wakeWaiter = wake;
            },
            () => {
              wakeWaiter = null;
            },
          );

          const currentUrl = page.url();
          if (currentUrl !== initialRawPageUrl) {
            tracker.urlTransitionObserved = true;
            recordTransition(currentUrl);
            break;
          }

          if (tracker.navRequestStarted || lockState.blockedReason) {
            break;
          }

          postSnapshot = await capturePageDomSnapshot(page);
          if (preSnapshot && postSnapshot) {
            const modalOpened =
              postSnapshot.visibleModalCount > preSnapshot.visibleModalCount ||
              postSnapshot.visibleAuthDialogCount >
                preSnapshot.visibleAuthDialogCount;
            if (modalOpened) {
              if (modalObservedAtMs === null) {
                modalObservedAtMs = Date.now();
              } else if (Date.now() - modalObservedAtMs >= MODAL_SETTLE_WAIT_MS) {
                break;
              }
            }
          }
        }
      }

      // If an HTTP main-frame navigation started, wait for load/error up to action budget.
      if (
        tracker.navRequestStarted &&
        !tracker.loadFired &&
        !tracker.navRequestFailedText &&
        !lockState.blockedReason
      ) {
        timedOut = await waitForHttpSettlement();
      }

      // Phase 2: Bounded route readiness polling after a URL transition.
      const transitionOccurred =
        tracker.navRequestStarted ||
        tracker.urlTransitionObserved ||
        page.url() !== initialRawPageUrl;

      if (
        transitionOccurred &&
        !lockState.blockedReason &&
        !timedOut &&
        !tracker.navRequestFailedText &&
        (tracker.mainResponseStatus === null || tracker.mainResponseStatus < 400)
      ) {
        const readinessDeadline =
          Date.now() + Math.min(remainingActionMs(), SPA_READINESS_WAIT_CAP_MS);

        while (true) {
          const currentUrl = page.url();
          if (currentUrl !== initialRawPageUrl) {
            tracker.urlTransitionObserved = true;
            recordTransition(currentUrl);
          }

          if (lockState.blockedReason || tracker.navRequestFailedText) {
            break;
          }

          if (tracker.navRequestStarted && !tracker.loadFired) {
            timedOut = await waitForHttpSettlement();
            if (timedOut || lockState.blockedReason || tracker.navRequestFailedText) {
              break;
            }
            if (
              tracker.mainResponseStatus !== null &&
              tracker.mainResponseStatus >= 400
            ) {
              break;
            }
          }

          postSnapshot = await capturePageDomSnapshot(page);

          const currentUrlIsAuth = isAuthenticationRouteUrl(
            lockState.resolvedFinalUrl ?? page.url(),
          );
          const hasVisibleContent =
            postSnapshot !== null && postSnapshot.mainContentLength > 0;
          const notBusy =
            postSnapshot !== null && !postSnapshot.hasBusyIndicator;
          const spaSettled =
            tracker.navRequestStarted ||
            currentUrlIsAuth ||
            Date.now() - (tracker.lastFrameNavigatedAt ?? startedAtMs) >=
              SPA_POST_TRANSITION_SETTLE_MS;

          if (hasVisibleContent && notBusy && spaSettled) {
            break;
          }

          if (Date.now() >= readinessDeadline || remainingActionMs() <= 0) {
            break;
          }

          const stepMs = Math.min(
            POLL_INTERVAL_MS,
            readinessDeadline - Date.now(),
            remainingActionMs(),
          );
          await sleepCancellable(
            stepMs,
            (wake) => {
              wakeWaiter = wake;
            },
            () => {
              wakeWaiter = null;
            },
          );
        }
      } else if (!transitionOccurred && !postSnapshot && !lockState.blockedReason) {
        postSnapshot = await capturePageDomSnapshot(page);
      }
    } finally {
      wakeWaiter = null;
      page.off('request', onRequest);
      page.off('response', onResponse);
      page.off('requestfailed', onRequestFailed);
      page.off('load', onLoad);
      page.off('framenavigated', onFrameNavigated);
      page.off('pageerror', onPageError);
    }

    if (!postSnapshot && !lockState.blockedReason) {
      postSnapshot = await capturePageDomSnapshot(page);
    }

    if (lockState.resolvedFinalUrl) {
      recordTransition(lockState.resolvedFinalUrl);
    }

    const resultingRawUrl = lockState.resolvedFinalUrl ?? page.url();
    const sanitizedResultUrl = sanitizeUrlForLog(resultingRawUrl);
    const {
      mainResponseStatus,
      mainResponseUrl,
      navRequestFailedText,
      navRequestStarted,
      urlTransitionObserved,
      runtimeErrorsCount,
    } = tracker;

    const urlChanged =
      resultingRawUrl !== initialRawPageUrl || urlTransitionObserved;
    const domChanged = didDomChange(preSnapshot, postSnapshot);
    const modalAppeared =
      preSnapshot !== null &&
      postSnapshot !== null &&
      postSnapshot.visibleModalCount > preSnapshot.visibleModalCount;
    // const authPromptAppeared =
    //   preSnapshot !== null &&
    //   postSnapshot !== null &&
    //   (postSnapshot.visibleAuthDialogCount > preSnapshot.visibleAuthDialogCount ||
    //     postSnapshot.visiblePasswordInputCount >
    //       preSnapshot.visiblePasswordInputCount);
    // const finalIsAuthRoute = isAuthenticationRouteUrl(resultingRawUrl);
    // const isAuthRedirectOutcome =
    //   !expectedIsAuthRoute &&
    //   finalIsAuthRoute &&
    //   (navRequestStarted || urlChanged || observedTransitions.length > 0);
    // const isAuthPromptOutcome = !expectedIsAuthRoute && authPromptAppeared;
    // const isHttpAuthStatus =
    //   mainResponseStatus === 401 || mainResponseStatus === 403;
    // const authRelated =
    //   isAuthRedirectOutcome || isAuthPromptOutcome || isHttpAuthStatus;

    const authPromptAppeared =
  preSnapshot !== null &&
  postSnapshot !== null &&
  postSnapshot.visibleAuthDialogCount >
    preSnapshot.visibleAuthDialogCount;

const finalIsAuthRoute = isAuthenticationRouteUrl(resultingRawUrl);

const isAuthRedirectOutcome =
  !expectedIsAuthRoute &&
  finalIsAuthRoute &&
  (navRequestStarted || urlChanged || observedTransitions.length > 0);

const isAuthPromptOutcome = !expectedIsAuthRoute && authPromptAppeared;

const isHttpAuthStatus =
  mainResponseStatus === 401 || mainResponseStatus === 403;

const authRelated =
  isAuthRedirectOutcome || isAuthPromptOutcome || isHttpAuthStatus;
  // 

    const transitionsSummary = formatObservedTransitions(observedTransitions);
    const baseEvidence: Record<string, string | number | boolean | null> = {
      expectedUrl: sanitizedTargetUrl,
      finalUrl: sanitizedResultUrl,
      urlChanged,
      observedUrlTransitions: transitionsSummary,
      domChanged,
      authRelated,
    };

    const captureScreenshotSafely = async (): Promise<string | null> => {
      if (!options.captureActionScreenshot) {
        return null;
      }
      return options
        .captureActionScreenshot(entry.action.actionId)
        .catch(() => null);
    };

    if (lockState.blockedReason) {
      const screenshotFileName = await captureScreenshotSafely();
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Navigation blocked by safety/SSRF policy: ${lockState.blockedReason}`,
        failureReason: lockState.blockedReason,
        skipReasonCode: null,
        evidence: {
          ...baseEvidence,
          ruleHint: 'INTERACTIVE_NAV_BLOCKED',
          blockedUrl: lockState.blockedUrl ?? entry.action.target,
          httpStatus: mainResponseStatus,
        },
        screenshotFileName,
      };
    }

    if (timedOut) {
      const screenshotFileName = await captureScreenshotSafely();
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Internal navigation to ${entry.action.target} timed out after ${budgetMs}ms.`,
        failureReason: `Navigation exceeded timeout of ${budgetMs}ms.`,
        skipReasonCode: null,
        evidence: {
          ...baseEvidence,
          ruleHint: 'INTERACTIVE_NAV_FAILURE',
          timedOut: true,
          timeoutMs: budgetMs,
          navRequestStarted,
        },
        screenshotFileName,
      };
    }

    if (navRequestFailedText) {
      const screenshotFileName = await captureScreenshotSafely();
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Navigation to ${entry.action.target} failed (${navRequestFailedText}).`,
        failureReason: `Browser navigation failed: ${navRequestFailedText}`,
        skipReasonCode: null,
        evidence: {
          ...baseEvidence,
          ruleHint: 'INTERACTIVE_NAV_FAILURE',
          errorText: navRequestFailedText,
          resultingUrl: sanitizedResultUrl,
        },
        screenshotFileName,
      };
    }

    let parsedResultingUrl: URL | null = null;
    try {
      parsedResultingUrl = new URL(resultingRawUrl);
    } catch {
      parsedResultingUrl = null;
    }

    if (!parsedResultingUrl || parsedResultingUrl.origin !== authorizedOrigin) {
      const screenshotFileName = await captureScreenshotSafely();
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Navigation escaped authorized origin (${sanitizedResultUrl}).`,
        failureReason: `Resulting URL (${sanitizedResultUrl}) did not remain on authorized origin ${authorizedOrigin}.`,
        skipReasonCode: null,
        evidence: {
          ...baseEvidence,
          ruleHint: 'INTERACTIVE_NAV_BLOCKED',
          resultingUrl: sanitizedResultUrl,
          httpStatus: mainResponseStatus,
        },
        screenshotFileName,
      };
    }

    if (mainResponseStatus !== null && mainResponseStatus >= 400) {
      const screenshotFileName = await captureScreenshotSafely();
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Broken destination: ${mainResponseUrl ?? entry.action.target} returned HTTP ${mainResponseStatus}.`,
        failureReason: `Clicked link navigated to ${mainResponseUrl ?? entry.action.target} which responded with HTTP ${mainResponseStatus}.`,
        skipReasonCode: null,
        evidence: {
          ...baseEvidence,
          ruleHint: 'INTERACTIVE_NAV_BROKEN_DESTINATION',
          httpStatus: mainResponseStatus,
          finalUrl: mainResponseUrl ?? sanitizedResultUrl,
          accessRestricted: isHttpAuthStatus,
        },
        screenshotFileName,
      };
    }

    if (isAuthRedirectOutcome || isAuthPromptOutcome) {
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'skipped',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: isAuthRedirectOutcome
          ? `Protected route ${sanitizedTargetUrl} redirected to authentication route (${sanitizedResultUrl}) and requires sign-in.`
          : `Navigation to ${sanitizedTargetUrl} presented an authentication prompt and requires sign-in.`,
        failureReason: null,
        skipReasonCode: 'NAVIGATION_SKIPPED',
        evidence: {
          ...baseEvidence,
          outcomeKind: isAuthRedirectOutcome ? 'auth_redirect' : 'auth_prompt',
          accessRestricted: true,
          modalAppeared,
          httpStatus: mainResponseStatus,
        },
        screenshotFileName: null,
      };
    }

    if (!navRequestStarted && !urlChanged) {
      if (runtimeErrorsCount > 0) {
        const screenshotFileName = await captureScreenshotSafely();
        const endedMs = Date.now();
        return {
          ...entry.action,
          status: 'failed',
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          durationMs: Math.max(0, endedMs - startedAtMs),
          message: `Clicking link ${entry.action.target} triggered a runtime error without completing navigation.`,
          failureReason:
            'Link click triggered an uncaught runtime error without changing the URL.',
          skipReasonCode: null,
          evidence: {
            ...baseEvidence,
            ruleHint: 'INTERACTIVE_NAV_FAILURE',
            resultingUrl: sanitizedResultUrl,
            modalAppeared,
            runtimeErrorObserved: true,
          },
          screenshotFileName,
        };
      }

      if (modalAppeared || domChanged === true) {
        const endedMs = Date.now();
        return {
          ...entry.action,
          status: 'skipped',
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          durationMs: Math.max(0, endedMs - startedAtMs),
          message: modalAppeared
            ? `Anchor ${entry.action.target} opened an in-page modal without URL navigation (intentional UI interaction).`
            : `Anchor ${entry.action.target} updated DOM state without URL navigation (intentional UI interaction).`,
          failureReason: null,
          skipReasonCode: 'NAVIGATION_SKIPPED',
          evidence: {
            ...baseEvidence,
            outcomeKind: 'intentional_ui_interaction',
            intentionalUiInteraction: true,
            modalAppeared,
          },
          screenshotFileName: null,
        };
      }

      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'skipped',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Anchor ${entry.action.target} produced no observable URL transition or DOM change; outcome is ambiguous.`,
        failureReason: null,
        skipReasonCode: 'NAVIGATION_SKIPPED',
        evidence: {
          ...baseEvidence,
          outcomeKind: 'ambiguous_no_transition',
          ambiguousOutcome: true,
          modalAppeared: false,
        },
        screenshotFileName: null,
      };
    }

    const pageReadiness = postSnapshot ?? {
      title: '',
      titleLength: 0,
      bodyTextLength: 0,
    };

    if (
      pageReadiness.bodyTextLength === 0 &&
      pageReadiness.titleLength === 0
    ) {
      const screenshotFileName = await captureScreenshotSafely();
      const endedMs = Date.now();
      return {
        ...entry.action,
        status: 'failed',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: `Destination ${sanitizedResultUrl} rendered an empty document without title or visible content.`,
        failureReason:
          'Navigated destination returned an empty body and missing document title.',
        skipReasonCode: null,
        evidence: {
          ...baseEvidence,
          ruleHint: 'INTERACTIVE_NAV_FAILURE',
          httpStatus: mainResponseStatus,
          bodyTextLength: 0,
          emptyDocument: true,
        },
        screenshotFileName,
      };
    }

    const screenshotFileName = await captureScreenshotSafely();
    const endedMs = Date.now();
    return {
      ...entry.action,
      status: 'passed',
      startedAt,
      endedAt: new Date(endedMs).toISOString(),
      durationMs: Math.max(0, endedMs - startedAtMs),
      message:
        mainResponseStatus !== null
          ? `Navigated safely to ${sanitizedResultUrl} (HTTP ${mainResponseStatus}, title "${pageReadiness.title || 'untitled'}").`
          : `Verified same-origin SPA navigation to ${sanitizedResultUrl} (title "${pageReadiness.title || 'untitled'}").`,
      failureReason: null,
      skipReasonCode: null,
      evidence: {
        ...baseEvidence,
        httpStatus: mainResponseStatus,
        pageTitle: pageReadiness.title || null,
        bodyTextLength: pageReadiness.bodyTextLength,
        navigationMode: mainResponseStatus !== null ? 'http' : 'spa',
      },
      screenshotFileName,
    };
  } catch (error) {
    const endedMs = Date.now();
    const timedOut = isTimeoutError(error);
    const screenshotFileName = options.captureActionScreenshot
      ? await options
          .captureActionScreenshot(entry.action.actionId)
          .catch(() => null)
      : null;
    return {
      ...entry.action,
      status: 'failed',
      startedAt,
      endedAt: new Date(endedMs).toISOString(),
      durationMs: Math.max(0, endedMs - startedAtMs),
      message: timedOut
        ? `Internal navigation to ${entry.action.target} timed out after ${budgetMs}ms.`
        : lockState.blockedReason
          ? `Navigation blocked by safety/SSRF policy: ${lockState.blockedReason}`
          : 'Internal navigation check failed due to an unexpected interaction error.',
      failureReason:
        lockState.blockedReason ??
        (timedOut
          ? `Navigation exceeded timeout of ${budgetMs}ms.`
          : 'Navigation check failed due to an unexpected interaction error.'),
      skipReasonCode: null,
      evidence: {
        ruleHint: lockState.blockedReason
          ? 'INTERACTIVE_NAV_BLOCKED'
          : 'INTERACTIVE_NAV_FAILURE',
        expectedUrl: sanitizeUrlForLog(targetUrl),
        finalUrl: sanitizeUrlForLog(page.url()),
        timedOut,
      },
      screenshotFileName,
    };
  } finally {
    options.setNavigationLock({
      active: false,
      authorizedOrigin,
      blockedReason: null,
      blockedUrl: null,
      resolvedFinalUrl: null,
    });
  }
}
