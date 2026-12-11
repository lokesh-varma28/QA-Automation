import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Frame,
  type Page,
  type Request,
  type Response,
  type WebSocketRoute,
} from 'playwright';
import { DEFAULT_WORKER_ID, type WorkerConfig } from '../config/env.js';
import {
  addBrowserInitScript,
  evaluateInPage,
  evaluateInWorker,
} from './browser-evaluate.js';
import {
  buildFindingSummary,
  detectDeterministicFindings,
  detectRuntimeOnlyFindings,
} from '../discovery/bug-detector.js';
import { calculateCoverageReport } from './coverage-calculator.js';
import {
  buildDomInventorySummary,
  collectDomSnapshot,
  createSkippedDomInventory,
} from '../discovery/dom-discovery.js';
import {
  verifyInternalLinks,
  type FetchLike,
} from '../discovery/link-checker.js';
import {
  resolveSafeActionScreenshotPath,
  resolveSafeScreenshotPath,
} from '../security/artifacts.js';
import {
  UrlSecurityError,
  type WorkerUrlSecurityService,
} from '../security/url-security.js';
import {
  sanitizeObjectForLog,
  sanitizeSensitiveTextForLog,
  sanitizeUrlForLog,
} from '../security/url-security.utils.js';
import { sanitizeExecutionResultReasons } from '../security/callback-reason-sanitizer.js';
import {
  createInactiveMutatingGuard,
  evaluateFormRequestGuard,
  type MutatingRequestGuardState,
} from '../interactive/form-tester.js';
import {
  createSkippedInteractiveTesting,
  runInteractiveTestingSuite,
} from '../interactive/interactive-runner.js';
import type { SameOriginNavigationLockState } from '../interactive/navigation-tester.js';
import type {
  BlockedRequestCategory,
  BugFinding,
  DomInventorySummary,
  ExecutionBlockedRequest,
  ExecutionConsoleError,
  ExecutionErrorCode,
  ExecutionHttp5xxResponse,
  ExecutionJobRequest,
  ExecutionPerformanceMetrics,
  ExecutionPageError,
  ExecutionResult,
  ExecutionScreenshotInfo,
  ExecutionStepResult,
  InteractiveTestingSummary,
  PlannerStep,
  SkippedCheck,
} from '../types/contracts.js';

export const WORKER_ID = DEFAULT_WORKER_ID;
const SAFE_PRIMARY_LANDMARK_SELECTOR = 'main, [role="main"], body';

export class ExecutionTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Browser execution exceeded timeout of ${timeoutMs}ms.`);
    this.name = 'ExecutionTimeoutError';
  }
}

export interface BrowserLauncher {
  launch(options: { headless: boolean; args: string[] }): Promise<Browser>;
}

const defaultBrowserLauncher: BrowserLauncher = {
  launch: (options) => chromium.launch(options),
};

function countRedirectHops(request: Request): number {
  let hops = 0;
  let current = request.redirectedFrom();
  while (current !== null) {
    hops += 1;
    current = current.redirectedFrom();
    if (hops > 50) {
      break;
    }
  }
  return hops;
}

function buildSkippedStep(
  step: PlannerStep,
  reason: string,
): ExecutionStepResult {
  const now = new Date().toISOString();
  return {
    stepNumber: step.step_number,
    action: step.action,
    description: step.description,
    target: sanitizeTargetForReport(step.target),
    expectedResult: step.expected_result,
    status: 'skipped',
    startedAt: now,
    endedAt: now,
    durationMs: 0,
    message: reason,
  };
}

function sanitizeTargetForReport(target: string): string {
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(target.trim())) {
    return sanitizeUrlForLog(target);
  }
  return target;
}

function explainUnsupportedAction(action: string): string {
  switch (action) {
    case 'verify_auth_flow':
      return "Action 'verify_auth_flow' was skipped: Milestone 4 does not invent login credentials or submit authentication forms.";
    case 'verify_search_flow':
      return "Action 'verify_search_flow' was skipped: interactive search query submission is not supported in Milestone 4.";
    case 'verify_form_validation':
      return "Action 'verify_form_validation' was skipped: automated form interaction and submission are not supported in Milestone 4.";
    case 'inspect_navigation':
      return "Action 'inspect_navigation' was skipped: interactive navigation link and accessible label auditing is not supported in Milestone 4.";
    case 'capture_layout_snapshot':
      return "Action 'capture_layout_snapshot' was skipped: viewport overflow and broken-asset stability assertions are not supported in Milestone 4 (a desktop screenshot is captured separately at run level).";
    default:
      return `Action '${action}' is unsupported in Milestone 4 and was not executed.`;
  }
}

export interface PlaywrightRunnerOptions {
  browserLauncher?: BrowserLauncher;
  fetchFn?: FetchLike;
}

export class PlaywrightJobRunner {
  private readonly browserLauncher: BrowserLauncher;
  private readonly fetchFn?: FetchLike;

  constructor(
    private readonly config: WorkerConfig,
    private readonly urlSecurityService: WorkerUrlSecurityService,
    options: PlaywrightRunnerOptions = {},
  ) {
    this.browserLauncher = options.browserLauncher ?? defaultBrowserLauncher;
    this.fetchFn = options.fetchFn;
  }

  async executeJob(job: ExecutionJobRequest): Promise<ExecutionResult> {
    const runStartedAtMs = Date.now();
    const runStartedAt = new Date(runStartedAtMs).toISOString();

    const stepResults: ExecutionStepResult[] = [];
    const pageErrors: ExecutionPageError[] = [];
    const http5xxResponses: ExecutionHttp5xxResponse[] = [];
    const consoleErrors: ExecutionConsoleError[] = [];
    const blockedRequests: ExecutionBlockedRequest[] = [];

    let browser: Browser | null = null;
    let context: BrowserContext | null = null;
    let page: Page | null = null;
    let cdpSession: CDPSession | null = null;

    let finalUrl: string | null = null;
    let resolvedNavigationUrl: string | null = null;
    const navState: { mainHttpStatus: number | null } = {
      mainHttpStatus: null,
    };
    let pageTitle: string | null = null;
    let screenshot: ExecutionScreenshotInfo | null = null;
    const runtimeState: { securityBlockedMessage: string | null } = {
      securityBlockedMessage: null,
    };
    let mutatingFormGuard: MutatingRequestGuardState =
      createInactiveMutatingGuard();
    let navigationLock: SameOriginNavigationLockState = {
      active: false,
      authorizedOrigin: '',
      blockedReason: null,
      blockedUrl: null,
      resolvedFinalUrl: null,
    };
    let navigationTransportFailed = false;
    let navigationErrorMessage: string | null = null;
    let timedOut = false;
    let navigated = false;
    let authorizedOrigin: string | null = null;
    let discoveryDurationMs = 0;
    let domInventory: DomInventorySummary | null = null;
    let interactiveTesting: InteractiveTestingSummary | null = null;
    let interactiveScreenshotCount = 0;
    let findings: BugFinding[] = [];
    const skippedChecks: SkippedCheck[] = [];
    let webWorkerUnsupportedRecorded = false;

    const recordMainSecurityBlock = (
      reason: string,
      targetUrl: string,
      isMainFrameNavigation: boolean,
    ) => {
      if (!isMainFrameNavigation) {
        return;
      }
      const safeReason = sanitizeSensitiveTextForLog(reason);
      if (navigationLock.active) {
        if (!navigationLock.blockedReason) {
          navigationLock.blockedReason = safeReason;
          navigationLock.blockedUrl = sanitizeUrlForLog(targetUrl);
        }
        return;
      }
      if (!runtimeState.securityBlockedMessage) {
        runtimeState.securityBlockedMessage = safeReason;
      }
    };

    const recordBlocked = (
      rawUrl: string,
      resourceType: string,
      reason: string,
      category: BlockedRequestCategory,
    ) => {
      blockedRequests.push({
        url: sanitizeUrlForLog(rawUrl),
        resourceType,
        reason: sanitizeSensitiveTextForLog(reason),
        category,
        timestamp: new Date().toISOString(),
      });
    };

    const recordWorkerUnsupportedCheck = (rawTarget: string) => {
      if (webWorkerUnsupportedRecorded) {
        return;
      }
      webWorkerUnsupportedRecorded = true;
      skippedChecks.push({
        checkType: 'rule',
        target: sanitizeUrlForLog(rawTarget),
        reasonCode: 'WEB_WORKER_UNSUPPORTED',
        reason:
          'Dedicated Workers and SharedWorkers are blocked in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.',
      });
    };

    const runWorkflow = async (): Promise<void> => {
      browser = await this.browserLauncher.launch({
        headless: this.config.headless,
        args: [
          '--disable-background-networking',
          '--disable-dev-shm-usage',
          '--no-first-run',
        ],
      });

      context = await browser.newContext({
        acceptDownloads: false,
        serviceWorkers: 'block',
        ignoreHTTPSErrors: false,
        viewport: { width: 1280, height: 800 },
      });

      if (this.config.localTestFixtureOrigin) {
        // route.fulfill() responses omit socket IPAddressSpace metadata, causing
        // Chromium Local Network Access checks to block loopback WebSockets even
        // on explicit local test fixtures unless scoped solely to that fixture origin.
        await context.grantPermissions(['local-network-access'], {
          origin: this.config.localTestFixtureOrigin,
        });
      }

      const recordBlockedWithActiveFormGuard = (
        rawUrl: string,
        resourceType: string,
        reason: string,
        category: BlockedRequestCategory,
        method = 'GET',
      ) => {
        const safeReason = sanitizeSensitiveTextForLog(reason);
        recordBlocked(rawUrl, resourceType, safeReason, category);
        if (mutatingFormGuard.active) {
          mutatingFormGuard.blockedRequests.push({
            method: method.toUpperCase(),
            resourceType,
            reason: safeReason,
          });
        }
      };

      const recordWorkerBlockedHostSide = (
        kind: 'worker' | 'sharedworker',
        rawTarget: string,
        reason: string,
      ) => {
        recordBlocked(rawTarget, kind, reason, 'safety_guard');
        recordWorkerUnsupportedCheck(rawTarget);
        if (mutatingFormGuard.active) {
          mutatingFormGuard.blockedRequests.push({
            method: 'WORKER',
            resourceType: kind,
            reason: sanitizeSensitiveTextForLog(reason),
          });
        }
      };

      let primaryPageCreated = false;
      context.on('page', (newPage) => {
        if (!primaryPageCreated) {
          return;
        }
        const popupUrl = newPage.url() || 'about:blank';
        recordBlocked(popupUrl, 'popup', 'PAGE_LIMIT_EXCEEDED', 'safety_guard');
        if (mutatingFormGuard.active) {
          mutatingFormGuard.blockedRequests.push({
            method: 'GET',
            resourceType: 'popup',
            reason:
              'Form validation safety guard blocked popup page creation (PAGE_LIMIT_EXCEEDED).',
          });
        }
        if (navigationLock.active && !navigationLock.blockedReason) {
          navigationLock.blockedReason =
            'Interactive navigation blocked popup page creation (PAGE_LIMIT_EXCEEDED).';
          navigationLock.blockedUrl = sanitizeUrlForLog(popupUrl);
        }
        void newPage.close().catch(() => undefined);
      });

      let requestCount = 0;
      let mainFrameBudgetAborted = false;
      let currentFrameId: string | null = null;
      
      await context.route('**/*', async (route, request) => {
        const reqUrl = request.url();
        const resourceType = request.resourceType();

        let requestFrame: Frame | null = null;
        let isUnattachedFrame = false;
        try {
          requestFrame = request.frame();
        } catch {
          // Playwright throws when a navigation belongs to a newly opened popup whose frame is not yet attached.
          isUnattachedFrame = true;
        }

        const isMainFrameNavigation =
          !isUnattachedFrame &&
          request.isNavigationRequest() &&
          page !== null &&
          requestFrame === page.mainFrame();
        if (isMainFrameNavigation) {
          mainFrameBudgetAborted = false;
        }

        const reqMethod = request.method().toUpperCase();
        const reqHeaders = request.headers();
        const secFetchDest = (reqHeaders['sec-fetch-dest'] ?? '').toLowerCase();
        if (secFetchDest === 'worker' || secFetchDest === 'sharedworker') {
          const workerKind =
            secFetchDest === 'sharedworker' ? 'sharedworker' : 'worker';
          recordWorkerBlockedHostSide(
            workerKind,
            reqUrl,
            `Blocked ${workerKind} script request (${sanitizeUrlForLog(reqUrl)}) in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.`,
          );
          await route.abort('blockedbyclient').catch(() => undefined);
          return;
        }

        // Block AudioWorklet and PaintWorklet module requests as defense in depth
        if (secFetchDest === 'audioworklet' || secFetchDest === 'paintworklet') {
          const workletKind = secFetchDest;
          recordBlocked(
            reqUrl,
            workletKind,
            `Blocked ${workletKind} module request (${sanitizeUrlForLog(reqUrl)}) in AutoQA secure execution mode; Worklet module loading bypasses Playwright route interception.`,
            'safety_guard',
          );
          if (mutatingFormGuard.active) {
            mutatingFormGuard.blockedRequests.push({
              method: reqMethod,
              resourceType: workletKind,
              reason: `Form validation safety guard blocked ${workletKind} module request.`,
            });
          }
          await route.abort('blockedbyclient').catch(() => undefined);
          return;
        }

        // Determine if navigation is page-initiated using Sec-Fetch-Site and Referer headers
        // (do NOT use CDP initiator FIFO correlation for security decisions)
        const secFetchSite = (reqHeaders['sec-fetch-site'] ?? '').toLowerCase();
        const isPageInitiatedNavigation =
          isMainFrameNavigation &&
          (Boolean(reqHeaders['referer']) ||
            (secFetchSite !== '' && secFetchSite !== 'none'));

        // Get source URL for secure restoration verification
        let sourceUrl: string | undefined;
        try {
          sourceUrl = page?.url();
        } catch {
          sourceUrl = undefined;
        }

        const effectiveResourceType = isUnattachedFrame ? 'popup' : resourceType;
        const guardDecision = evaluateFormRequestGuard({
          guard: mutatingFormGuard,
          reqUrl,
          reqMethod,
          resourceType: effectiveResourceType,
          isNavigationRequest: request.isNavigationRequest(),
          isMainFrameNavigation,
          isPageInitiatedNavigation,
          frameId: currentFrameId ?? undefined,
          sourceUrl,
        });
        if (
          guardDecision.isAuthorizedRestore &&
          mutatingFormGuard.restoreAuthorization
        ) {
          mutatingFormGuard.restoreAuthorization.consumed = true;
        }
        if (guardDecision.blocked) {
          const baseReason = sanitizeSensitiveTextForLog(
            guardDecision.reason ??
              `Form validation safety guard blocked ${reqMethod} request.`,
          );
          const reason = isUnattachedFrame
            ? `${baseReason} (PAGE_LIMIT_EXCEEDED)`
            : baseReason;
          if (guardDecision.isMethodMutation) {
            mutatingFormGuard.blockedMethods.push(reqMethod);
          }
          mutatingFormGuard.blockedRequests.push({
            method: reqMethod,
            resourceType: effectiveResourceType,
            reason,
          });
          recordBlocked(
            reqUrl,
            effectiveResourceType,
            reason,
            'safety_guard',
          );
          await route
            .abort(guardDecision.abortCode ?? 'blockedbyclient')
            .catch(() => undefined);
          return;
        }

        if (isUnattachedFrame) {
          recordBlocked(reqUrl, 'popup', 'PAGE_LIMIT_EXCEEDED', 'safety_guard');
          await route.abort('blockedbyclient').catch(() => undefined);
          return;
        }

        if (navigationLock.active && isMainFrameNavigation) {
          let reqOrigin = '';
          try {
            reqOrigin = new URL(reqUrl).origin;
          } catch {
            reqOrigin = '';
          }
          if (reqOrigin !== navigationLock.authorizedOrigin) {
            const reason = `Interactive navigation blocked cross-origin request to ${sanitizeUrlForLog(reqUrl)}.`;
            recordMainSecurityBlock(reason, reqUrl, true);
            recordBlocked(reqUrl, resourceType, reason, 'security_policy');
            await route.abort('accessdenied').catch(() => undefined);
            return;
          }
        }

        requestCount += 1;
        if (requestCount > this.config.maxRequestsPerJob) {
          const reason = `Request limit of ${this.config.maxRequestsPerJob} exceeded.`;
          if (isMainFrameNavigation) {
            mainFrameBudgetAborted = true;
          }
          recordBlocked(reqUrl, resourceType, reason, 'execution_budget');
          await route.abort('blockedbyclient').catch(() => undefined);
          return;
        }

        const redirectHops = countRedirectHops(request);
        if (redirectHops > this.config.maxRedirects) {
          const reason = `Redirect limit of ${this.config.maxRedirects} hops exceeded.`;
          recordBlockedWithActiveFormGuard(
            reqUrl,
            resourceType,
            reason,
            'security_policy',
            reqMethod,
          );
          recordMainSecurityBlock(reason, reqUrl, isMainFrameNavigation);
          await route.abort('blockedbyclient');
          return;
        }

        const redirectedFrom = request.redirectedFrom();
        if (redirectedFrom !== null) {
          try {
            await this.urlSecurityService.revalidateRedirectDestination(
              redirectedFrom.url(),
              reqUrl,
              false,
            );
          } catch (error) {
            const reason =
              error instanceof UrlSecurityError
                ? error.message
                : 'Redirect destination failed security policy.';
            recordBlockedWithActiveFormGuard(
              reqUrl,
              resourceType,
              reason,
              'security_policy',
              reqMethod,
            );
            recordMainSecurityBlock(reason, reqUrl, isMainFrameNavigation);
            await route.abort('accessdenied').catch(() => undefined);
            return;
          }
        } else {
          try {
            await this.urlSecurityService.validatePublicTargetUrl(reqUrl);
          } catch (error) {
            const reason =
              error instanceof UrlSecurityError
                ? error.message
                : 'Request destination failed security policy.';
            recordBlockedWithActiveFormGuard(
              reqUrl,
              resourceType,
              reason,
              'security_policy',
              reqMethod,
            );
            recordMainSecurityBlock(reason, reqUrl, isMainFrameNavigation);
            await route.abort('accessdenied').catch(() => undefined);
            return;
          }
        }

        // Fetch manually with maxRedirects: 0 so Chromium never follows HTTP 3xx
        // redirects internally without passing every hop through SSRF & DNS checks.
        try {
          let currentHopUrl = reqUrl;
          let currentMethod = request.method();
          let response = await route.fetch({
            maxRedirects: 0,
            timeout: this.config.navigationTimeoutMs,
          });

          let hopCount = 0;
          while (
            response.status() >= 300 &&
            response.status() < 400 &&
            response.headers().location
          ) {
            const locationHeader = response.headers().location!;
            hopCount += 1;
            if (hopCount > this.config.maxRedirects) {
              const reason = `Redirect limit of ${this.config.maxRedirects} hops exceeded.`;
              recordBlockedWithActiveFormGuard(
                locationHeader,
                resourceType,
                reason,
                'security_policy',
                currentMethod,
              );
              recordMainSecurityBlock(
                reason,
                locationHeader,
                isMainFrameNavigation,
              );
              await route.abort('blockedbyclient').catch(() => undefined);
              return;
            }

            let validatedNext;
            try {
              validatedNext =
                await this.urlSecurityService.revalidateRedirectDestination(
                  currentHopUrl,
                  locationHeader,
                  false,
                );
            } catch (error) {
              const reason =
                error instanceof UrlSecurityError
                  ? error.message
                  : 'Redirect destination failed security policy.';
              let resolvedForLog = locationHeader;
              try {
                resolvedForLog = new URL(
                  locationHeader,
                  currentHopUrl,
                ).toString();
              } catch {
                // Keep raw location string for sanitizer if unparseable.
              }
              recordBlockedWithActiveFormGuard(
                resolvedForLog,
                resourceType,
                reason,
                'security_policy',
                currentMethod,
              );
              recordMainSecurityBlock(
                reason,
                resolvedForLog,
                isMainFrameNavigation,
              );
              await route.abort('accessdenied').catch(() => undefined);
              return;
            }

            const status = response.status();
            const nextMethod =
              status === 307 || status === 308 ? currentMethod : 'GET';

            if (mutatingFormGuard.active) {
              const redirectGuardDecision = evaluateFormRequestGuard({
                guard: mutatingFormGuard,
                reqUrl: validatedNext.normalizedUrl,
                reqMethod: nextMethod,
                resourceType,
                isNavigationRequest: request.isNavigationRequest(),
                isMainFrameNavigation,
              });
              if (redirectGuardDecision.blocked) {
                const reason =
                  redirectGuardDecision.reason ??
                  `Form validation safety guard blocked redirect to ${sanitizeUrlForLog(validatedNext.normalizedUrl)}.`;
                if (redirectGuardDecision.isMethodMutation) {
                  mutatingFormGuard.blockedMethods.push(
                    nextMethod.toUpperCase(),
                  );
                }
                mutatingFormGuard.blockedRequests.push({
                  method: nextMethod.toUpperCase(),
                  resourceType,
                  reason,
                });
                recordBlocked(
                  validatedNext.normalizedUrl,
                  resourceType,
                  reason,
                  'safety_guard',
                );
                await route
                  .abort(redirectGuardDecision.abortCode ?? 'accessdenied')
                  .catch(() => undefined);
                return;
              }
            }

            if (navigationLock.active && isMainFrameNavigation) {
              const nextOrigin = new URL(validatedNext.normalizedUrl).origin;
              if (nextOrigin !== navigationLock.authorizedOrigin) {
                const reason = `Interactive navigation blocked external-origin redirect to ${sanitizeUrlForLog(validatedNext.normalizedUrl)}.`;
                recordBlocked(
                  validatedNext.normalizedUrl,
                  resourceType,
                  reason,
                  'security_policy',
                );
                recordMainSecurityBlock(
                  reason,
                  validatedNext.normalizedUrl,
                  true,
                );
                await route.abort('accessdenied').catch(() => undefined);
                return;
              }
            }

            requestCount += 1;
            if (requestCount > this.config.maxRequestsPerJob) {
              const reason = `Request limit of ${this.config.maxRequestsPerJob} exceeded.`;
              if (isMainFrameNavigation) {
                mainFrameBudgetAborted = true;
              }
              recordBlocked(
                validatedNext.normalizedUrl,
                resourceType,
                reason,
                'execution_budget',
              );
              await route.abort('blockedbyclient').catch(() => undefined);
              return;
            }

            currentMethod = nextMethod;
            currentHopUrl = validatedNext.normalizedUrl;
            response = await route.fetch({
              url: currentHopUrl,
              method: currentMethod,
              maxRedirects: 0,
              timeout: this.config.navigationTimeoutMs,
            });
          }

          if (isMainFrameNavigation) {
            resolvedNavigationUrl = sanitizeUrlForLog(currentHopUrl);
            if (navigationLock.active) {
              navigationLock.resolvedFinalUrl = resolvedNavigationUrl;
            }
          }

          await route.fulfill({ response });
        } catch {
          await route.abort('failed').catch(() => undefined);
        }
      });

      await context.routeWebSocket(/.*/, async (wsRoute: WebSocketRoute) => {
        try {
          const wsUrl = wsRoute.url();
          const guardDecision = evaluateFormRequestGuard({
            guard: mutatingFormGuard,
            reqUrl: wsUrl,
            reqMethod: 'GET',
            resourceType: 'websocket',
            isNavigationRequest: false,
            isMainFrameNavigation: false,
          });

          if (guardDecision.blocked) {
            const reason = sanitizeSensitiveTextForLog(
              guardDecision.reason ??
                `Form validation safety guard blocked WebSocket connection to ${sanitizeUrlForLog(wsUrl)}.`,
            );
            mutatingFormGuard.blockedRequests.push({
              method: 'GET',
              resourceType: 'websocket',
              reason,
            });
            recordBlocked(wsUrl, 'websocket', reason, 'safety_guard');
            await wsRoute
              .close({
                code: 1008,
                reason: 'Blocked by AutoQA form validation safety guard.',
              })
              .catch(() => undefined);
            return;
          }

          if (navigationLock.active) {
            let mappedHttpOrigin = '';
            try {
              const parsedWs = new URL(wsUrl);
              if (parsedWs.protocol === 'ws:' || parsedWs.protocol === 'wss:') {
                mappedHttpOrigin = `${parsedWs.protocol === 'wss:' ? 'https:' : 'http:'}//${parsedWs.host}`;
              }
            } catch {
              mappedHttpOrigin = '';
            }
            if (mappedHttpOrigin !== navigationLock.authorizedOrigin) {
              const reason = `Interactive navigation blocked cross-origin WebSocket request to ${sanitizeUrlForLog(wsUrl)}.`;
              recordBlocked(wsUrl, 'websocket', reason, 'security_policy');
              await wsRoute
                .close({
                  code: 1008,
                  reason: 'Blocked by AutoQA origin boundary.',
                })
                .catch(() => undefined);
              return;
            }
          }

          requestCount += 1;
          if (requestCount > this.config.maxRequestsPerJob) {
            const reason = `Request limit of ${this.config.maxRequestsPerJob} exceeded.`;
            recordBlocked(wsUrl, 'websocket', reason, 'execution_budget');
            await wsRoute
              .close({
                code: 1008,
                reason: 'Request limit exceeded.',
              })
              .catch(() => undefined);
            return;
          }

          try {
            await this.urlSecurityService.validatePublicWebSocketUrl(wsUrl);
          } catch (error) {
            const reason =
              error instanceof UrlSecurityError
                ? error.message
                : 'WebSocket destination failed security policy.';
            recordBlocked(wsUrl, 'websocket', reason, 'security_policy');
            await wsRoute
              .close({
                code: 1008,
                reason: 'Blocked by AutoQA SSRF security policy.',
              })
              .catch(() => undefined);
            return;
          }

          // Re-check after async DNS validation in case form guard activated concurrently.
          if (mutatingFormGuard.active) {
            const reason = `Form validation safety guard blocked WebSocket connection to ${sanitizeUrlForLog(wsUrl)}.`;
            mutatingFormGuard.blockedRequests.push({
              method: 'GET',
              resourceType: 'websocket',
              reason,
            });
            recordBlocked(wsUrl, 'websocket', reason, 'safety_guard');
            await wsRoute
              .close({
                code: 1008,
                reason: 'Blocked by AutoQA form validation safety guard.',
              })
              .catch(() => undefined);
            return;
          }

          const server = wsRoute.connectToServer();
          let routeClosed = false;
          wsRoute.onMessage((message) => {
            if (mutatingFormGuard.active) {
              if (!routeClosed) {
                routeClosed = true;
                const reason = `Form validation safety guard blocked outgoing WebSocket message to ${sanitizeUrlForLog(wsUrl)}.`;
                mutatingFormGuard.blockedRequests.push({
                  method: 'WS_SEND',
                  resourceType: 'websocket',
                  reason,
                });
                recordBlocked(wsUrl, 'websocket', reason, 'safety_guard');
              }
              void wsRoute
                .close({
                  code: 1008,
                  reason: 'Blocked by AutoQA form validation safety guard.',
                })
                .catch(() => undefined);
              void server
                .close({
                  code: 1008,
                  reason: 'Blocked by AutoQA form validation safety guard.',
                })
                .catch(() => undefined);
              return;
            }
            if (!routeClosed) {
              server.send(message);
            }
          });
        } catch {
          await wsRoute
            .close({
              code: 1008,
              reason: 'Blocked by AutoQA WebSocket security guard.',
            })
            .catch(() => undefined);
        }
      });

      const workerLockInitScript = (bindingName: string) => {
        const g = globalThis as unknown as Record<string, unknown>;
        const notifyFn =
          typeof g[bindingName] === 'function'
            ? (g[bindingName] as (payload: string) => unknown)
            : null;
        try {
          Reflect.deleteProperty(g, bindingName);
        } catch {
          try {
            delete g[bindingName];
          } catch {
            g[bindingName] = undefined;
          }
        }

        const SafeURL = g.URL as typeof URL | undefined;
        const SafeString = g.String as typeof String;
        const SafeDOMException =
          (g.DOMException as typeof DOMException | undefined) ?? Error;
        const SafeTypeError = g.TypeError as typeof TypeError;
        const SafeDefineProperty = Object.defineProperty;
        const SafeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;

        const resolveWorkerUrl = (scriptUrl: unknown): string => {
          try {
            const raw = SafeString(scriptUrl);
            const baseHref =
              typeof g.location === 'object' &&
              g.location !== null &&
              'href' in g.location
                ? SafeString((g.location as { href: unknown }).href)
                : 'about:blank';
            return SafeURL ? new SafeURL(raw, baseHref).toString() : raw;
          } catch {
            return 'about:blank';
          }
        };

        const reportAttempt = (
          kind: 'worker' | 'sharedworker',
          rawUrlArg: unknown,
        ): void => {
          if (!notifyFn) {
            return;
          }
          try {
            const resolved = resolveWorkerUrl(rawUrlArg);
            notifyFn(`${kind}:${resolved}`);
          } catch {
            // Blocking throw below still prevents Worker instantiation.
          }
        };

        const installLockedConstructor = (
          ctorName: 'Worker' | 'SharedWorker',
          kind: 'worker' | 'sharedworker',
          message: string,
        ): void => {
          const existingDesc = SafeGetOwnPropertyDescriptor(g, ctorName);
          if (
            existingDesc &&
            existingDesc.configurable === false &&
            existingDesc.writable === false
          ) {
            return;
          }

          const NativeCtor = g[ctorName];
          if (typeof NativeCtor !== 'function') {
            return;
          }

          const blockedProxy = new Proxy(
            NativeCtor as new (...args: unknown[]) => unknown,
            {
              construct(_target, args) {
                reportAttempt(kind, args[0]);
                throw new SafeDOMException(message, 'SecurityError');
              },
              apply() {
                reportAttempt(kind, undefined);
                throw new SafeTypeError(
                  `Failed to construct '${ctorName}': Please use the 'new' operator, this DOM object constructor cannot be called as a function.`,
                );
              },
            },
          );

          SafeDefineProperty(g, ctorName, {
            value: blockedProxy,
            writable: false,
            enumerable: false,
            configurable: false,
          });
        };

        installLockedConstructor(
          'SharedWorker',
          'sharedworker',
          'SharedWorker is disabled in AutoQA secure execution mode because SharedWorker requests bypass route interception.',
        );
        installLockedConstructor(
          'Worker',
          'worker',
          'Dedicated Worker creation is disabled in AutoQA secure execution mode because Worker WebSockets bypass Playwright WebSocket route interception; Worker-dependent website functionality is unsupported.',
        );

        // Block AudioWorklet.addModule and CSS.paintWorklet.addModule to prevent
        // bypass of Playwright request interception through Worklet module loading.
        const installWorkletProtection = (): void => {
          try {
            const audioCtx =
              (g.AudioContext as typeof AudioContext | undefined) ??
              (g.webkitAudioContext as typeof AudioContext | undefined);

            if (audioCtx && typeof audioCtx === 'function') {
              const OriginalAudioContext = audioCtx;
              const AudioContextProxy = new Proxy(OriginalAudioContext, {
                construct(target, args) {
                  const instance = Reflect.construct(
                    target,
                    args,
                    AudioContextProxy,
                  ) as AudioContext;

                  if (instance.audioWorklet && instance.audioWorklet.addModule) {
                    instance.audioWorklet.addModule = (
                      moduleURL: string | URL,
                      _options?: WorkletOptions,
                    ): Promise<void> => {
                      if (notifyFn) {
                        try {
                          const resolvedUrl = resolveWorkerUrl(moduleURL);
                          notifyFn(`audioworklet:${resolvedUrl}`);
                        } catch {
                          // Blocking rejection below still prevents module load.
                        }
                      }
                      return Promise.reject(
                        new SafeDOMException(
                          'AudioWorklet module loading is disabled in AutoQA secure execution mode because AudioWorklet requests bypass Playwright route interception.',
                          'NotSupportedError',
                        ),
                      );
                    };

                    // Prevent tampering with the blocked addModule method
                    try {
                      SafeDefineProperty(
                        instance.audioWorklet,
                        'addModule',
                        {
                          value: instance.audioWorklet.addModule,
                          writable: false,
                          enumerable: true,
                          configurable: false,
                        },
                      );
                    } catch {
                      // If defineProperty fails, the rejection above still provides protection
                    }
                  }

                  return instance;
                },
              });

              SafeDefineProperty(g, 'AudioContext', {
                value: AudioContextProxy,
                writable: false,
                enumerable: false,
                configurable: false,
              });

              if (g.webkitAudioContext) {
                SafeDefineProperty(g, 'webkitAudioContext', {
                  value: AudioContextProxy,
                  writable: false,
                  enumerable: false,
                  configurable: false,
                });
              }
            }
          } catch {
            // If AudioContext protection fails, fail closed by throwing
            throw new SafeDOMException(
              'Failed to install AudioWorklet security protection.',
              'SecurityError',
            );
          }

          try {
            const CSS = g.CSS as
              | {
                  paintWorklet?: { addModule?: unknown };
                  [key: string]: unknown;
                }
              | undefined;

            if (
              CSS &&
              typeof CSS === 'object' &&
              CSS.paintWorklet &&
              typeof CSS.paintWorklet === 'object'
            ) {
              const paintWorklet = CSS.paintWorklet as {
                addModule?: (
                  moduleURL: string | URL,
                  options?: WorkletOptions,
                ) => Promise<void>;
              };

              if (paintWorklet.addModule) {
                paintWorklet.addModule = (
                  moduleURL: string | URL,
                  _options?: WorkletOptions,
                ): Promise<void> => {
                  if (notifyFn) {
                    try {
                      const resolvedUrl = resolveWorkerUrl(moduleURL);
                      notifyFn(`paintworklet:${resolvedUrl}`);
                    } catch {
                      // Blocking rejection below still prevents module load.
                    }
                  }
                  return Promise.reject(
                    new SafeDOMException(
                      'CSS.paintWorklet module loading is disabled in AutoQA secure execution mode because PaintWorklet requests bypass Playwright route interception.',
                      'NotSupportedError',
                    ),
                  );
                };

                // Prevent tampering with the blocked addModule method
                try {
                  SafeDefineProperty(paintWorklet, 'addModule', {
                    value: paintWorklet.addModule,
                    writable: false,
                    enumerable: true,
                    configurable: false,
                  });
                } catch {
                  // If defineProperty fails, the rejection above still provides protection
                }
              }
            }
          } catch {
            // If PaintWorklet protection fails, fail closed by throwing
            throw new SafeDOMException(
              'Failed to install CSS.paintWorklet security protection.',
              'SecurityError',
            );
          }
        };

        installWorkletProtection();
      };

      page = await context.newPage();
      primaryPageCreated = true;
      page.setDefaultNavigationTimeout(this.config.navigationTimeoutMs);
      page.setDefaultTimeout(this.config.navigationTimeoutMs);

      // Install host-side CDP hooks before registering page/frame init scripts or navigating.
      // Never swallow failures here: if required security hooks fail to install, fail closed.
      const workerBlockBindingName = `__autoqa_worker_block_${randomUUID().replace(/-/g, '')}`;
      cdpSession = await context.newCDPSession(page);
      await cdpSession.send('Page.enable');
      await cdpSession.send('Runtime.enable');
      await cdpSession.send('Network.enable');
      await cdpSession.send('Audits.enable');
      const initialFrameTree = await cdpSession.send('Page.getFrameTree');
      let mainFrameId = initialFrameTree.frameTree.frame.id;
      
      // Update currentFrameId for secure restoration authorization
      currentFrameId = mainFrameId;
      
      cdpSession.on('Page.frameNavigated', (event) => {
        if (!event.frame.parentId) {
          mainFrameId = event.frame.id;
          currentFrameId = event.frame.id;
        }
      });
      await cdpSession.send('Runtime.addBinding', {
        name: workerBlockBindingName,
      });

      cdpSession.on('Runtime.bindingCalled', (event) => {
        if (event.name !== workerBlockBindingName) {
          return;
        }
        const payload = typeof event.payload === 'string' ? event.payload : '';
        const sepIdx = payload.indexOf(':');
        
        if (sepIdx <= 0) {
          return;
        }
        
        const kindPrefix = payload.slice(0, sepIdx);
        const rawTarget = payload.slice(sepIdx + 1).trim().slice(0, 2048) || 'about:blank';

        if (kindPrefix === 'audioworklet') {
          recordBlocked(
            rawTarget,
            'audioworklet',
            'Blocked AudioWorklet module loading in AutoQA secure execution mode; AudioWorklet requests bypass Playwright route interception.',
            'safety_guard',
          );
          if (mutatingFormGuard.active) {
            mutatingFormGuard.blockedRequests.push({
              method: 'AUDIOWORKLET',
              resourceType: 'audioworklet',
              reason: 'Form validation safety guard blocked AudioWorklet module loading.',
            });
          }
          return;
        }

        if (kindPrefix === 'paintworklet') {
          recordBlocked(
            rawTarget,
            'paintworklet',
            'Blocked CSS.paintWorklet module loading in AutoQA secure execution mode; PaintWorklet requests bypass Playwright route interception.',
            'safety_guard',
          );
          if (mutatingFormGuard.active) {
            mutatingFormGuard.blockedRequests.push({
              method: 'PAINTWORKLET',
              resourceType: 'paintworklet',
              reason: 'Form validation safety guard blocked CSS.paintWorklet module loading.',
            });
          }
          return;
        }

        const kind: 'worker' | 'sharedworker' =
          kindPrefix === 'sharedworker' ? 'sharedworker' : 'worker';
        const reason =
          kind === 'sharedworker'
            ? 'Blocked SharedWorker creation in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.'
            : 'Blocked Dedicated Worker creation in AutoQA secure execution mode because Worker WebSockets bypass Playwright WebSocket route interception; Worker-dependent website functionality is unsupported.';
        recordWorkerBlockedHostSide(kind, rawTarget, reason);
      });

      cdpSession.on('Audits.issueAdded', (event) => {
        if (event.issue?.code !== 'ContentSecurityPolicyIssue') {
          return;
        }
        const details = event.issue.details?.contentSecurityPolicyIssueDetails;
        if (!details || details.violatedDirective !== 'worker-src') {
          return;
        }
        const target = details.blockedURL || 'about:blank';
        recordWorkerBlockedHostSide(
          'worker',
          target,
          'Blocked Worker creation via Content-Security-Policy worker-src policy; Worker-dependent website functionality is unsupported.',
        );
      });

      await addBrowserInitScript(
        context,
        workerLockInitScript,
        workerBlockBindingName,
      );
      await evaluateInPage(
        page,
        workerLockInitScript,
        workerBlockBindingName,
      );

      // Host-side defense-in-depth tripwire if any Worker were ever created.
      page.on('worker', (worker) => {
        const workerUrl = worker.url() || 'about:blank';
        recordWorkerBlockedHostSide(
          'worker',
          workerUrl,
          'Blocked unexpected Dedicated Worker creation in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.',
        );
        void evaluateInWorker(worker, () => {
          self.close();
        }).catch(() => undefined);
      });

      page.on('dialog', (dialog) => {
        void dialog.dismiss().catch(() => undefined);
      });

      page.on('pageerror', (error) => {
        pageErrors.push({
          name: error.name || 'Error',
          message: sanitizeSensitiveTextForLog(error.message || String(error)),
          timestamp: new Date().toISOString(),
        });
      });

      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push({
            text: sanitizeSensitiveTextForLog(msg.text()),
            timestamp: new Date().toISOString(),
          });
        }
      });

      page.on('response', (response: Response) => {
        if (response.status() >= 500 && !navigationLock.active) {
          http5xxResponses.push({
            url: sanitizeUrlForLog(response.url()),
            status: response.status(),
            resourceType: response.request().resourceType(),
            timestamp: new Date().toISOString(),
          });
        }
      });

      page.on('framenavigated', (frame) => {
        const frameUrl = frame.url();
        if (
          frameUrl === 'about:blank' ||
          ((mutatingFormGuard.active ||
            (mainFrameBudgetAborted && frame === page?.mainFrame())) &&
            frameUrl.startsWith('chrome-error://'))
        ) {
          if (
            mainFrameBudgetAborted &&
            frame === page?.mainFrame() &&
            frameUrl.startsWith('chrome-error://')
          ) {
            mainFrameBudgetAborted = false;
          }
          return;
        }
        try {
          this.urlSecurityService.parseAndValidateSyntax(frameUrl);
        } catch (error) {
          const reason =
            error instanceof UrlSecurityError
              ? error.message
              : 'Unsafe frame navigation detected.';
          recordBlocked(frameUrl, 'frame', reason, 'security_policy');
          recordMainSecurityBlock(reason, frameUrl, frame === page?.mainFrame());
        }
      });

      const remainingBudget = (): number =>
        this.config.executionTimeoutMs - (Date.now() - runStartedAtMs);

      for (const step of job.plan.steps) {
        const remainingBudgetMs = remainingBudget();
        if (remainingBudgetMs <= 0) {
          throw new ExecutionTimeoutError(this.config.executionTimeoutMs);
        }

        const stepStartMs = Date.now();
        const stepStartedAt = new Date(stepStartMs).toISOString();

        if (step.action === 'navigate') {
          navigated = true;
          try {
            const validatedJobUrl =
              await this.urlSecurityService.validatePublicTargetUrl(
                job.websiteUrl,
              );
            authorizedOrigin = new URL(validatedJobUrl.normalizedUrl).origin;
          } catch {
            // Execute step below to produce standard security/navigation error result.
          }
          const result = await this.executeNavigateStep(
            page,
            step,
            job.websiteUrl,
            remainingBudgetMs,
            () => runtimeState.securityBlockedMessage,
          );
          if (result.httpStatus !== undefined && result.httpStatus !== null) {
            navState.mainHttpStatus = result.httpStatus;
          }
          if (result.finalUrl) {
            finalUrl = resolvedNavigationUrl ?? result.finalUrl;
          } else if (resolvedNavigationUrl) {
            finalUrl = resolvedNavigationUrl;
          }
          if (result.status === 'failed' && result.httpStatus === null) {
            navigationTransportFailed = true;
            navigationErrorMessage = result.message;
          }
          stepResults.push(result);
          continue;
        }

        if (step.action === 'assert_page_ready') {
          if (!navigated || navigationTransportFailed || runtimeState.securityBlockedMessage) {
            stepResults.push(
              buildSkippedStep(
                step,
                'Skipped because initial page navigation did not complete.',
              ),
            );
            continue;
          }

          const readyResult = await this.executeAssertPageReadyStep(page, step);
          pageTitle = readyResult.observedTitle;
          stepResults.push(readyResult.stepResult);
          continue;
        }

        if (step.action === 'check_runtime_errors') {
          if (!navigated || navigationTransportFailed) {
            stepResults.push(
              buildSkippedStep(
                step,
                'Skipped because initial page navigation did not complete.',
              ),
            );
            continue;
          }

          const endedMs = Date.now();
          const hasRuntimeErrors =
            pageErrors.length > 0 || http5xxResponses.length > 0;
          stepResults.push({
            stepNumber: step.step_number,
            action: step.action,
            description: step.description,
            target: sanitizeTargetForReport(step.target),
            expectedResult: step.expected_result,
            status: hasRuntimeErrors ? 'failed' : 'passed',
            startedAt: stepStartedAt,
            endedAt: new Date(endedMs).toISOString(),
            durationMs: Math.max(0, endedMs - stepStartMs),
            message: hasRuntimeErrors
              ? `Detected ${pageErrors.length} uncaught page error(s) and ${http5xxResponses.length} HTTP 5xx response(s).`
              : `Verified 0 uncaught page errors and 0 HTTP 5xx responses (${consoleErrors.length} console error message(s) recorded).`,
          });
          continue;
        }

        stepResults.push(
          buildSkippedStep(step, explainUnsupportedAction(step.action)),
        );
      }

      if (navigated && !navigationTransportFailed && !runtimeState.securityBlockedMessage) {
        if (pageTitle === null) {
          try {
            pageTitle = (await page.title()).trim();
          } catch {
            pageTitle = null;
          }
        }
        const rawPageUrl = page.url();
        finalUrl = resolvedNavigationUrl ?? sanitizeUrlForLog(rawPageUrl);
        screenshot = await this.captureScreenshotSafe(page, job.testRunId);

        if (navState.mainHttpStatus !== null && navState.mainHttpStatus < 400) {
          const discoveryStartMs = Date.now();
          if (remainingBudget() < 250) {
            const skipReason =
              'DOM discovery was skipped because remaining execution timeout budget was insufficient.';
            domInventory = createSkippedDomInventory(skipReason, finalUrl);
            skippedChecks.push({
              checkType: 'dom-discovery',
              target: finalUrl,
              reasonCode: 'EXECUTION_BUDGET_EXHAUSTED',
              reason: skipReason,
            });
          } else {
            try {
              const snapshot = await collectDomSnapshot(page, {
                pageUrl: rawPageUrl,
                maxStoredElements: this.config.maxDiscoveredElements,
              });

              const effectiveOrigin =
                authorizedOrigin ?? new URL(job.websiteUrl).origin;
              const linkVerification = await verifyInternalLinks({
                candidates: snapshot.allLinkTargets,
                pageUrl: rawPageUrl,
                authorizedOrigin: effectiveOrigin,
                urlSecurityService: this.urlSecurityService,
                maxLinksToCheck: this.config.maxInternalLinksToCheck,
                linkTimeoutMs: this.config.linkCheckTimeoutMs,
                maxRedirects: this.config.maxRedirects,
                remainingBudgetMs: remainingBudget,
                fetchFn: this.fetchFn,
              });

              if (linkVerification.blockedRequests.length > 0) {
                blockedRequests.push(...linkVerification.blockedRequests);
              }
              if (linkVerification.skippedChecks.length > 0) {
                skippedChecks.push(...linkVerification.skippedChecks);
              }

              domInventory = buildDomInventorySummary(
                snapshot,
                linkVerification.summary,
                this.config.maxDiscoveredElements,
              );

              const captureActionScreenshot = async (
                actionId: string,
              ): Promise<string | null> => {
                if (
                  interactiveScreenshotCount >=
                    this.config.maxInteractiveScreenshots ||
                  !page ||
                  remainingBudget() < 400
                ) {
                  return null;
                }
                try {
                  const { fileName, absolutePath } =
                    resolveSafeActionScreenshotPath(
                      this.config.screenshotsDir,
                      job.testRunId,
                      actionId,
                    );
                  await page.screenshot({
                    path: absolutePath,
                    fullPage: false,
                    type: 'png',
                    timeout: 3000,
                  });
                  interactiveScreenshotCount += 1;
                  return fileName;
                } catch {
                  return null;
                }
              };

              try {
                const interactiveOutcome = await runInteractiveTestingSuite({
                  page,
                  initialRawPageUrl: rawPageUrl,
                  authorizedOrigin: effectiveOrigin,
                  urlSecurityService: this.urlSecurityService,
                  maxFormsToTest: this.config.maxFormsToTest,
                  maxNavigationActions: this.config.maxNavigationActions,
                  actionTimeoutMs: this.config.actionTimeoutMs,
                  remainingBudgetMs: remainingBudget,
                  setMutatingGuard: (guard) => {
                    mutatingFormGuard = guard;
                  },
                  setNavigationLock: (lock) => {
                    navigationLock = lock;
                  },
                  captureActionScreenshot,
                  getMainFrameId: async () => {
                    return currentFrameId;
                  },
                });
                interactiveTesting = interactiveOutcome.interactiveTesting;
                if (interactiveOutcome.skippedChecks.length > 0) {
                  skippedChecks.push(...interactiveOutcome.skippedChecks);
                }
              } catch (interactiveError) {
                if (interactiveError instanceof ExecutionTimeoutError || timedOut) {
                  throw interactiveError;
                }
                const interactiveSkipReason =
                  'Interactive testing was skipped due to an internal execution error.';
                interactiveTesting = createSkippedInteractiveTesting(
                  interactiveSkipReason,
                );
                skippedChecks.push({
                  checkType: 'interactive-form',
                  target: finalUrl,
                  reasonCode: 'INTERACTIVE_EXECUTION_ERROR',
                  reason: interactiveSkipReason,
                });
              }

              const detection = detectDeterministicFindings({
                pageUrl: finalUrl,
                snapshot,
                brokenLinks: linkVerification.brokenLinks,
                pageErrors,
                blockedRequests,
                interactiveActions: interactiveTesting?.actions ?? [],
              });
              findings = detection.findings;
            } catch (error) {
              if (error instanceof ExecutionTimeoutError || timedOut) {
                throw error;
              }
              const skipReason =
                'DOM discovery was skipped due to an internal inspection error.';
              domInventory = createSkippedDomInventory(skipReason, finalUrl);
              skippedChecks.push({
                checkType: 'dom-discovery',
                target: finalUrl,
                reasonCode: 'DISCOVERY_ERROR',
                reason: skipReason,
              });
            }
          }
          discoveryDurationMs = Math.max(0, Date.now() - discoveryStartMs);
        } else {
          const skipReason =
            navState.mainHttpStatus === null
              ? 'DOM discovery was skipped because navigation did not return an HTTP status.'
              : `DOM discovery was skipped because navigation returned HTTP ${navState.mainHttpStatus}.`;
          domInventory = createSkippedDomInventory(skipReason, finalUrl);
          skippedChecks.push({
            checkType: 'dom-discovery',
            target: finalUrl,
            reasonCode: 'NAVIGATION_HTTP_ERROR',
            reason: skipReason,
          });
        }
      }
    };

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const workflowPromise = runWorkflow();
    // Prevent unhandled rejection if timeout triggers before workflowPromise settles.
    workflowPromise.catch(() => undefined);

    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          if (browser !== null) {
            void (browser as Browser).close().catch(() => undefined);
          }
          reject(new ExecutionTimeoutError(this.config.executionTimeoutMs));
        }, this.config.executionTimeoutMs);
      });

      await Promise.race([workflowPromise, timeoutPromise]);
    } catch (error) {
      if (error instanceof ExecutionTimeoutError || timedOut) {
        timedOut = true;
      } else if (!navigationErrorMessage) {
        navigationTransportFailed = true;
        navigationErrorMessage = sanitizeSensitiveTextForLog(
          error instanceof Error ? error.message : 'Unexpected worker error.',
        );
      }
    } finally {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
      }
      if (cdpSession !== null) {
        await (cdpSession as CDPSession).detach().catch(() => undefined);
      }
      if (context !== null) {
        await (context as BrowserContext).close().catch(() => undefined);
      }
      if (browser !== null) {
        await (browser as Browser).close().catch(() => undefined);
      }
    }

    // Fill any unexecuted steps as skipped if execution terminated early (e.g. timeout).
    if (stepResults.length < job.plan.steps.length) {
      for (const unexecuted of job.plan.steps.slice(stepResults.length)) {
        stepResults.push(
          buildSkippedStep(
            unexecuted,
            timedOut
              ? 'Skipped because execution exceeded overall timeout.'
              : 'Skipped because execution halted prematurely.',
          ),
        );
      }
    }

    if (domInventory === null) {
      const currentSecurityBlockedReason = runtimeState.securityBlockedMessage;
      const skipReason = timedOut
        ? 'DOM discovery was skipped because browser execution timed out.'
        : currentSecurityBlockedReason !== null
          ? 'DOM discovery was skipped due to security policy.'
          : navigationTransportFailed
            ? 'DOM discovery was skipped because page navigation failed.'
            : !navigated
              ? 'DOM discovery was skipped because the plan did not execute a navigate step.'
              : 'DOM discovery was skipped because navigation did not complete.';
      const fallbackTarget = finalUrl ?? sanitizeUrlForLog(job.websiteUrl);
      domInventory = createSkippedDomInventory(skipReason, fallbackTarget);
      skippedChecks.push({
        checkType: 'dom-discovery',
        target: fallbackTarget,
        reasonCode: timedOut
          ? 'EXECUTION_TIMEOUT'
          : currentSecurityBlockedReason !== null
            ? 'EXECUTION_SECURITY_BLOCKED'
            : !navigated
              ? 'NO_NAVIGATION_STEP'
              : 'NAVIGATION_FAILED',
        reason: skipReason,
      });

      if (pageErrors.length > 0) {
        const runtimeOnly = detectRuntimeOnlyFindings(
          fallbackTarget,
          pageErrors,
        );
        findings = runtimeOnly.findings;
      }
    }

    if (interactiveTesting === null) {
      const skipReason = timedOut
        ? 'Interactive testing was skipped because browser execution timed out.'
        : runtimeState.securityBlockedMessage !== null
          ? 'Interactive testing was skipped due to security policy.'
          : navigationTransportFailed
            ? 'Interactive testing was skipped because page navigation failed.'
            : navState.mainHttpStatus !== null && navState.mainHttpStatus >= 400
              ? `Interactive testing was skipped because entry navigation returned HTTP ${navState.mainHttpStatus}.`
              : !navigated
                ? 'Interactive testing was skipped because the plan did not execute a navigate step.'
                : 'Interactive testing was skipped because discovery or navigation did not complete.';
      interactiveTesting = createSkippedInteractiveTesting(skipReason);
    }

    const findingSummary = buildFindingSummary(findings);

    const endedAtMs = Date.now();
    const endedAt = new Date(endedAtMs).toISOString();

    const passedSteps = stepResults.filter((s) => s.status === 'passed').length;
    const failedSteps = stepResults.filter((s) => s.status === 'failed').length;
    const skippedSteps = stepResults.filter((s) => s.status === 'skipped').length;

    const classification = this.classifyOutcome({
      timedOut,
      securityBlockedMessage: runtimeState.securityBlockedMessage,
      navigationTransportFailed,
      navigationErrorMessage,
      stepResults,
      passedSteps,
      failedSteps,
      pageErrors,
      http5xxResponses,
    });

    // Sanitize all sensitive data before returning execution result
    const sanitizedSteps = stepResults.map((step) => ({
      ...step,
      message: sanitizeSensitiveTextForLog(step.message),
      finalUrl: step.finalUrl ? sanitizeUrlForLog(step.finalUrl) : step.finalUrl,
    }));

    const sanitizedPageErrors = pageErrors.map((err) => ({
      ...err,
      message: sanitizeSensitiveTextForLog(err.message),
      name: err.name ? sanitizeSensitiveTextForLog(err.name) : err.name,
    }));

    const sanitizedConsoleErrors = consoleErrors.map((err) => ({
      ...err,
      text: sanitizeSensitiveTextForLog(err.text),
    }));

    const sanitizedFindings = findings.map((finding) => ({
      ...finding,
      affectedUrl: sanitizeUrlForLog(finding.affectedUrl),
      description: sanitizeSensitiveTextForLog(finding.description),
      title: sanitizeSensitiveTextForLog(finding.title),
      remediationSuggestion: finding.remediationSuggestion
        ? sanitizeSensitiveTextForLog(finding.remediationSuggestion)
        : finding.remediationSuggestion,
      evidence: sanitizeObjectForLog(finding.evidence),
    }));

    const sanitizedDomInventory = domInventory
      ? {
          ...domInventory,
          pageUrl: domInventory.pageUrl
            ? sanitizeUrlForLog(domInventory.pageUrl)
            : domInventory.pageUrl,
          elements: domInventory.elements.map((el) => ({
            ...el,
            href: el.href ? sanitizeUrlForLog(el.href) : el.href,
            src: el.src ? sanitizeUrlForLog(el.src) : el.src,
            accessibleName: el.accessibleName
              ? sanitizeSensitiveTextForLog(el.accessibleName)
              : el.accessibleName,
            visibleText: el.visibleText
              ? sanitizeSensitiveTextForLog(el.visibleText)
              : el.visibleText,
            placeholder: el.placeholder
              ? sanitizeSensitiveTextForLog(el.placeholder)
              : el.placeholder,
            accessibleLabel: el.accessibleLabel
              ? sanitizeSensitiveTextForLog(el.accessibleLabel)
              : el.accessibleLabel,
            alt: el.alt ? sanitizeSensitiveTextForLog(el.alt) : el.alt,
          })),
        }
      : domInventory;

    const sanitizedInteractiveTesting = interactiveTesting
      ? {
          ...interactiveTesting,
          skipReason: interactiveTesting.skipReason
            ? sanitizeSensitiveTextForLog(interactiveTesting.skipReason)
            : interactiveTesting.skipReason,
          actions: interactiveTesting.actions.map((action) => {
            // Only sanitize target as URL if it looks like a URL (starts with http/https/ws/wss)
            const sanitizedTarget =
              action.target && /^(https?|wss?):\/\//i.test(action.target)
                ? sanitizeUrlForLog(action.target)
                : action.target;

            return {
              ...action,
              target: sanitizedTarget,
              message: sanitizeSensitiveTextForLog(action.message),
              failureReason: action.failureReason
                ? sanitizeSensitiveTextForLog(action.failureReason)
                : action.failureReason,
              reason: sanitizeSensitiveTextForLog(action.reason),
              expectedOutcome: sanitizeSensitiveTextForLog(action.expectedOutcome),
              targetDescription: action.targetDescription
                ? sanitizeSensitiveTextForLog(action.targetDescription)
                : action.targetDescription,
              evidence: sanitizeObjectForLog(action.evidence),
            };
          }),
        }
      : interactiveTesting;

    const sanitizedError = classification.error
      ? {
          ...classification.error,
          message: sanitizeSensitiveTextForLog(classification.error.message),
        }
      : classification.error;

    return sanitizeExecutionResultReasons({
      workerId: this.config.workerId || WORKER_ID,
      status: classification.status,
      startedAt: runStartedAt,
      endedAt,
      durationMs: Math.max(0, endedAtMs - runStartedAtMs),
      finalUrl: finalUrl ? sanitizeUrlForLog(finalUrl) : finalUrl,
      httpStatus: navState.mainHttpStatus,
      pageTitle,
      summary: {
        totalSteps: sanitizedSteps.length,
        passedSteps,
        failedSteps,
        skippedSteps,
        pageErrorCount: sanitizedPageErrors.length,
        http5xxCount: http5xxResponses.length,
        consoleErrorCount: sanitizedConsoleErrors.length,
        blockedRequestCount: blockedRequests.length,
      },
      steps: sanitizedSteps,
      pageErrors: sanitizedPageErrors,
      http5xxResponses,
      consoleErrors: sanitizedConsoleErrors,
      blockedRequests,
      screenshot,
      error: sanitizedError,
      discoveryDurationMs,
      domInventory: sanitizedDomInventory,
      findings: sanitizedFindings,
      findingSummary,
      skippedChecks: skippedChecks.slice(0, 200),
      interactiveTesting: sanitizedInteractiveTesting,
      coverage: calculateCoverageReport({
        steps: sanitizedSteps,
        domInventory: sanitizedDomInventory,
        interactiveTesting: sanitizedInteractiveTesting,
      }),
    });
  }

  private async executeNavigateStep(
    page: Page,
    step: PlannerStep,
    jobWebsiteUrl: string,
    remainingBudgetMs: number,
    getSecurityBlockedReason: () => string | null,
  ): Promise<ExecutionStepResult> {
    const startMs = Date.now();
    const startedAt = new Date(startMs).toISOString();

    try {
      const validatedJobUrl =
        await this.urlSecurityService.validatePublicTargetUrl(jobWebsiteUrl);
      const validatedStepUrl =
        await this.urlSecurityService.validatePublicTargetUrl(step.target);

      const jobParsed = new URL(validatedJobUrl.normalizedUrl);
      const stepParsed = new URL(validatedStepUrl.normalizedUrl);
      if (jobParsed.origin !== stepParsed.origin) {
        throw new UrlSecurityError(
          'Navigate step target origin must match the approved test run websiteUrl.',
        );
      }

      const navTimeout = Math.max(
        100,
        Math.min(this.config.navigationTimeoutMs, remainingBudgetMs),
      );
      
      // const response = await page.goto(validatedStepUrl.normalizedUrl, {
      //   waitUntil: 'load',
      //   timeout: navTimeout,
      // });

      const response = await page.goto(validatedStepUrl.normalizedUrl, {
  waitUntil: 'domcontentloaded',
  timeout: navTimeout,
});

      const securityReason = getSecurityBlockedReason();
      if (securityReason) {
        const endMs = Date.now();
        return {
          stepNumber: step.step_number,
          action: step.action,
          description: step.description,
          target: sanitizeUrlForLog(step.target),
          expectedResult: step.expected_result,
          status: 'failed',
          startedAt,
          endedAt: new Date(endMs).toISOString(),
          durationMs: Math.max(0, endMs - startMs),
          message: `Navigation blocked by security policy: ${securityReason}`,
          httpStatus: response ? response.status() : null,
          finalUrl: sanitizeUrlForLog(page.url()),
        };
      }

      if (!response) {
        const endMs = Date.now();
        return {
          stepNumber: step.step_number,
          action: step.action,
          description: step.description,
          target: sanitizeUrlForLog(step.target),
          expectedResult: step.expected_result,
          status: 'failed',
          startedAt,
          endedAt: new Date(endMs).toISOString(),
          durationMs: Math.max(0, endMs - startMs),
          message: 'Navigation did not produce an HTTP response.',
          httpStatus: null,
          finalUrl: sanitizeUrlForLog(page.url()),
        };
      }

      const httpStatus = response.status();
      const sanitizedFinalUrl = sanitizeUrlForLog(page.url());
      const endMs = Date.now();

      if (httpStatus >= 400) {
        return {
          stepNumber: step.step_number,
          action: step.action,
          description: step.description,
          target: sanitizeUrlForLog(step.target),
          expectedResult: step.expected_result,
          status: 'failed',
          startedAt,
          endedAt: new Date(endMs).toISOString(),
          durationMs: Math.max(0, endMs - startMs),
          message: `Expected HTTP status < 400, received HTTP ${httpStatus}.`,
          httpStatus,
          finalUrl: sanitizedFinalUrl,
        };
      }

      return {
        stepNumber: step.step_number,
        action: step.action,
        description: step.description,
        target: sanitizeUrlForLog(step.target),
        expectedResult: step.expected_result,
        status: 'passed',
        startedAt,
        endedAt: new Date(endMs).toISOString(),
        durationMs: Math.max(0, endMs - startMs),
        message: `Navigated successfully (HTTP ${httpStatus}).`,
        httpStatus,
        finalUrl: sanitizedFinalUrl,
      };
    } catch (error) {
      const endMs = Date.now();
      const securityReason = getSecurityBlockedReason();
      const message = securityReason
        ? `Navigation blocked by security policy: ${securityReason}`
        : sanitizeSensitiveTextForLog(
            error instanceof Error ? error.message : 'Navigation failed.',
          );
      return {
        stepNumber: step.step_number,
        action: step.action,
        description: step.description,
        target: sanitizeUrlForLog(step.target),
        expectedResult: step.expected_result,
        status: 'failed',
        startedAt,
        endedAt: new Date(endMs).toISOString(),
        durationMs: Math.max(0, endMs - startMs),
        message,
        httpStatus: null,
        finalUrl: null,
      };
    }
  }

  private async executeAssertPageReadyStep(
    page: Page,
    step: PlannerStep,
  ): Promise<{
    stepResult: ExecutionStepResult;
    observedTitle: string | null;
  }> {
    const startMs = Date.now();
    const startedAt = new Date(startMs).toISOString();
    const maxWaitMs = 5000;
    const pollIntervalMs = 250;

    try {
      const rawTitle = await page.title();
      const trimmedTitle = rawTitle.trim();

      // Helper function to check readiness conditions
      const checkReadiness = async (): Promise<{
        landmarkVisible: boolean;
        visibleTextLength: number;
      }> => {
        const landmarkVisible = await page
          .locator(SAFE_PRIMARY_LANDMARK_SELECTOR)
          .first()
          .isVisible()
          .catch(() => false);

        const visibleTextLength = await evaluateInPage(page, () => {
          const body = document.body;
          if (!body) {
            return 0;
          }
          return (body.innerText ?? '').trim().length;
        });

        return { landmarkVisible, visibleTextLength };
      };

      // Initial check
      let { landmarkVisible, visibleTextLength } = await checkReadiness();

      // If content is not immediately ready, poll with timeout
      if ((!landmarkVisible || visibleTextLength === 0) && maxWaitMs > 0) {
        const deadline = startMs + maxWaitMs;
        
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
          
          const recheckResult = await checkReadiness();
          landmarkVisible = recheckResult.landmarkVisible;
          visibleTextLength = recheckResult.visibleTextLength;

          // Break early if content becomes ready
          if (landmarkVisible && visibleTextLength > 0) {
            break;
          }
        }
      }

      const endMs = Date.now();
      const baseStep = {
        stepNumber: step.step_number,
        action: step.action,
        description: step.description,
        target: sanitizeTargetForReport(step.target),
        expectedResult: step.expected_result,
        startedAt,
        endedAt: new Date(endMs).toISOString(),
        durationMs: Math.max(0, endMs - startMs),
      };

      if (trimmedTitle.length === 0) {
        return {
          observedTitle: trimmedTitle,
          stepResult: {
            ...baseStep,
            status: 'failed',
            message: 'Document title is empty.',
          },
        };
      }

      if (!landmarkVisible || visibleTextLength === 0) {
        return {
          observedTitle: trimmedTitle,
          stepResult: {
            ...baseStep,
            status: 'failed',
            message: `Primary landmark or visible text content is missing (visible=${landmarkVisible}, textLength=${visibleTextLength}) after waiting up to ${maxWaitMs}ms.`,
          },
        };
      }

      return {
        observedTitle: trimmedTitle,
        stepResult: {
          ...baseStep,
          status: 'passed',
          message: `Verified non-empty title "${trimmedTitle}" and visible primary content (${visibleTextLength} characters).`,
        },
      };
    } catch (error) {
      const endMs = Date.now();
      return {
        observedTitle: null,
        stepResult: {
          stepNumber: step.step_number,
          action: step.action,
          description: step.description,
          target: sanitizeTargetForReport(step.target),
          expectedResult: step.expected_result,
          status: 'failed',
          startedAt,
          endedAt: new Date(endMs).toISOString(),
          durationMs: Math.max(0, endMs - startMs),
          message:
            error instanceof Error
              ? error.message
              : 'Failed to inspect document readiness.',
        },
      };
    }
  }

  private async captureScreenshotSafe(
    page: Page,
    testRunId: string,
  ): Promise<ExecutionScreenshotInfo | null> {
    try {
      const { fileName, absolutePath } = resolveSafeScreenshotPath(
        this.config.screenshotsDir,
        testRunId,
      );
      await page.screenshot({
        path: absolutePath,
        fullPage: false,
        type: 'png',
        timeout: 5000,
      });
      const fileStats = await stat(absolutePath);
      const viewport = page.viewportSize() ?? { width: 1280, height: 800 };

      return {
        fileName,
        mimeType: 'image/png',
        sizeBytes: fileStats.size,
        width: viewport.width,
        height: viewport.height,
        capturedAt: new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }

  private classifyOutcome(input: {
    timedOut: boolean;
    securityBlockedMessage: string | null;
    navigationTransportFailed: boolean;
    navigationErrorMessage: string | null;
    stepResults: ExecutionStepResult[];
    passedSteps: number;
    failedSteps: number;
    pageErrors: ExecutionPageError[];
    http5xxResponses: ExecutionHttp5xxResponse[];
  }): {
    status: 'passed' | 'failed';
    error: { code: ExecutionErrorCode; message: string } | null;
  } {
    if (input.timedOut) {
      return {
        status: 'failed',
        error: {
          code: 'EXECUTION_TIMEOUT',
          message: `Browser execution timed out after ${this.config.executionTimeoutMs}ms.`,
        },
      };
    }

    if (input.securityBlockedMessage) {
      return {
        status: 'failed',
        error: {
          code: 'EXECUTION_SECURITY_BLOCKED',
          message: input.securityBlockedMessage,
        },
      };
    }

    const failedNavigate = input.stepResults.find(
      (step) => step.action === 'navigate' && step.status === 'failed',
    );
    if (input.navigationTransportFailed || failedNavigate) {
      return {
        status: 'failed',
        error: {
          code: 'EXECUTION_NAVIGATION_FAILED',
          message:
            failedNavigate?.message ??
            input.navigationErrorMessage ??
            'Target page navigation failed.',
        },
      };
    }

    if (input.pageErrors.length > 0 || input.http5xxResponses.length > 0) {
      return {
        status: 'failed',
        error: {
          code: 'EXECUTION_RUNTIME_ERRORS',
          message: `Detected ${input.pageErrors.length} uncaught page error(s) and ${input.http5xxResponses.length} HTTP 5xx response(s).`,
        },
      };
    }

    if (input.failedSteps > 0) {
      const firstFailed = input.stepResults.find((s) => s.status === 'failed');
      return {
        status: 'failed',
        error: {
          code: 'EXECUTION_ASSERTION_FAILED',
          message: firstFailed?.message ?? 'One or more execution checks failed.',
        },
      };
    }

    if (input.passedSteps === 0) {
      return {
        status: 'failed',
        error: {
          code: 'NO_EXECUTABLE_STEPS',
          message: 'No supported planner steps were executed and passed.',
        },
      };
    }

    return {
      status: 'passed',
      error: null,
    };
  }
}
