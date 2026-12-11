import type { Page } from 'playwright';
import { evaluateInPage } from '../execution/browser-evaluate.js';
import { sanitizeUrlForLog } from '../security/url-security.utils.js';
import type { InteractiveActionResult } from '../types/contracts.js';
import {
  type FormActionPlanEntry,
  isDestructiveFormActionUrl,
  isSameWindowFormTarget,
  normalizeValidHttpOrigin,
} from './action-planner.js';

export interface BlockedFormRequestRecord {
  method: string;
  resourceType: string;
  reason: string;
}

export interface RestoreNavigationAuthorization {
  normalizedHttpUrl: string;
  sourceUrl: string;
  frameId: string;
  inFlight: boolean;
  consumed: boolean;
}

export interface MutatingRequestGuardState {
  active: boolean;
  authorizedOrigin: string;
  blockedMethods: string[];
  blockedRequests: BlockedFormRequestRecord[];
  restoreAuthorization?: RestoreNavigationAuthorization | null;
}

export function createInactiveMutatingGuard(
  authorizedOrigin = '',
): MutatingRequestGuardState {
  return {
    active: false,
    authorizedOrigin,
    blockedMethods: [],
    blockedRequests: [],
    restoreAuthorization: null,
  };
}

export interface FormRequestGuardDecision {
  blocked: boolean;
  abortCode?: 'blockedbyclient' | 'accessdenied';
  reason?: string;
  isMethodMutation?: boolean;
  isAuthorizedRestore?: boolean;
}

export interface FormRequestGuardParams {
  guard: MutatingRequestGuardState;
  reqUrl: string;
  reqMethod: string;
  resourceType: string;
  isNavigationRequest: boolean;
  isMainFrameNavigation?: boolean;
  isPageInitiatedNavigation?: boolean;
  frameId?: string;
  sourceUrl?: string;
}

/**
 * Evaluates whether a request triggered while a form validation test is active
 * must be blocked. Blocking only POST/PUT/PATCH/DELETE is insufficient because
 * GET navigations, GET fetch/XHR calls, cross-origin requests, WebSockets,
 * popups, and action-style GET URLs can still cause server-side state changes
 * or external side effects. Fails closed if authorizedOrigin is empty/invalid.
 */
export function evaluateFormRequestGuard(
  params: FormRequestGuardParams,
): FormRequestGuardDecision {
  const { guard, reqUrl, reqMethod, resourceType, isNavigationRequest } = params;
  if (!guard.active) {
    return { blocked: false };
  }

  const validAuthorizedOrigin = normalizeValidHttpOrigin(guard.authorizedOrigin);
  if (!validAuthorizedOrigin) {
    return {
      blocked: true,
      abortCode: 'accessdenied',
      isMethodMutation: false,
      reason:
        'Form validation safety guard blocked request because authorized origin is missing or invalid.',
    };
  }

  const method = reqMethod.toUpperCase();
  const isReadOnlyMethod =
    method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

  if (!isReadOnlyMethod) {
    return {
      blocked: true,
      abortCode: 'blockedbyclient',
      isMethodMutation: true,
      reason: `Form validation safety guard blocked mutating ${method} request.`,
    };
  }

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(reqUrl);
  } catch {
    parsedUrl = null;
  }

  if (!parsedUrl) {
    return {
      blocked: true,
      abortCode: 'accessdenied',
      isMethodMutation: false,
      reason:
        'Form validation safety guard blocked request with an unparseable target URL.',
    };
  }

  if (parsedUrl.protocol === 'ws:' || parsedUrl.protocol === 'wss:') {
    const mappedHttpOrigin = `${parsedUrl.protocol === 'wss:' ? 'https:' : 'http:'}//${parsedUrl.host}`;
    if (mappedHttpOrigin !== validAuthorizedOrigin) {
      return {
        blocked: true,
        abortCode: 'accessdenied',
        isMethodMutation: false,
        reason: `Form validation safety guard blocked cross-origin WebSocket request to ${sanitizeUrlForLog(reqUrl)}.`,
      };
    }
    return {
      blocked: true,
      abortCode: 'blockedbyclient',
      isMethodMutation: false,
      reason: `Form validation safety guard blocked WebSocket connection to ${sanitizeUrlForLog(reqUrl)}.`,
    };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return {
      blocked: true,
      abortCode: 'accessdenied',
      isMethodMutation: false,
      reason: `Form validation safety guard blocked non-HTTP(S) request (${sanitizeUrlForLog(reqUrl)}).`,
    };
  }

  if (parsedUrl.origin !== validAuthorizedOrigin) {
    return {
      blocked: true,
      abortCode: 'accessdenied',
      isMethodMutation: false,
      reason: `Form validation safety guard blocked cross-origin ${method} request to ${sanitizeUrlForLog(reqUrl)}.`,
    };
  }

  const restoreAuth = guard.restoreAuthorization;
  if (
    restoreAuth &&
    restoreAuth.inFlight &&
    !restoreAuth.consumed &&
    method === 'GET' &&
    isNavigationRequest &&
    params.isMainFrameNavigation === true &&
    params.isPageInitiatedNavigation !== true &&
    parsedUrl.toString() === restoreAuth.normalizedHttpUrl &&
    !isDestructiveFormActionUrl(parsedUrl)
  ) {
    // Verify exact frame identity
    if (params.frameId && params.frameId !== restoreAuth.frameId) {
      return {
        blocked: true,
        abortCode: 'accessdenied',
        isMethodMutation: false,
        reason: `Form validation safety guard blocked navigation from unexpected frame (expected frame ${restoreAuth.frameId}, got ${params.frameId}).`,
      };
    }

    // Verify source URL is about:blank
    if (params.sourceUrl && params.sourceUrl !== 'about:blank') {
      return {
        blocked: true,
        abortCode: 'accessdenied',
        isMethodMutation: false,
        reason: `Form validation safety guard blocked navigation from unexpected source (expected about:blank, got ${sanitizeUrlForLog(params.sourceUrl)}).`,
      };
    }

    return { blocked: false, isAuthorizedRestore: true };
  }

  if (
    isNavigationRequest ||
    resourceType === 'document' ||
    resourceType === 'popup'
  ) {
    return {
      blocked: true,
      abortCode: 'blockedbyclient',
      isMethodMutation: false,
      reason: `Form validation safety guard blocked ${method} ${resourceType === 'popup' ? 'popup' : 'navigation'} request (${sanitizeUrlForLog(reqUrl)}) during non-submitting validation test.`,
    };
  }

  if (
    resourceType === 'xhr' ||
    resourceType === 'fetch' ||
    resourceType === 'eventsource' ||
    resourceType === 'websocket' ||
    resourceType === 'beacon' ||
    resourceType === 'ping' ||
    resourceType === 'cspreport' ||
    resourceType === 'cspviolationreport' ||
    (resourceType === 'other' && parsedUrl.pathname !== '/favicon.ico')
  ) {
    return {
      blocked: true,
      abortCode: 'blockedbyclient',
      isMethodMutation: false,
      reason: `Form validation safety guard blocked ${method} ${resourceType} request (${sanitizeUrlForLog(reqUrl)}) because GET requests during form validation can cause server-side state changes.`,
    };
  }

  if (isDestructiveFormActionUrl(parsedUrl)) {
    return {
      blocked: true,
      abortCode: 'blockedbyclient',
      isMethodMutation: false,
      reason: `Form validation safety guard blocked potentially state-changing ${method} request (${sanitizeUrlForLog(reqUrl)}).`,
    };
  }

  return { blocked: false };
}

export interface FormRestorationResult {
  attempted: boolean;
  restored: boolean;
  restoredFieldCount: number;
  error: string | null;
}

export interface EntryUrlRestorationResult {
  urlChanged: boolean;
  urlRestored: boolean;
  error: string | null;
}

export interface CleanupOutcome {
  attempted: boolean;
  restored: boolean;
  error: string | null;
}

export interface ExecuteFormValidationOptions {
  page: Page;
  entry: FormActionPlanEntry;
  initialRawPageUrl: string;
  sanitizedPageUrl: string;
  authorizedOrigin?: string;
  remainingBudgetMs: () => number;
  setMutatingGuard: (guard: MutatingRequestGuardState) => void | Promise<void>;
  captureActionScreenshot?: (actionId: string) => Promise<string | null>;
  getMainFrameId?: () => Promise<string | null>;
}

const MAX_VALIDATION_MESSAGE_LENGTH = 160;

function truncateMessage(raw: string | null | undefined): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_VALIDATION_MESSAGE_LENGTH
    ? `${collapsed.slice(0, MAX_VALIDATION_MESSAGE_LENGTH - 3)}...`
    : collapsed;
}

function isTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'TimeoutError' || /timeout/i.test(error.message))
  );
}

export function resolveAuthorizedOrigin(
  explicitOrigin: string | undefined,
  fallbackPageUrl: string,
): string {
  if (explicitOrigin !== undefined) {
    return normalizeValidHttpOrigin(explicitOrigin);
  }
  try {
    return normalizeValidHttpOrigin(new URL(fallbackPageUrl).origin);
  } catch {
    return '';
  }
}

export function isSafeSameOriginFormTarget(
  rawAction: string | null | undefined,
  pageUrl: string,
  authorizedOrigin: string,
): boolean {
  const validOrigin = normalizeValidHttpOrigin(authorizedOrigin);
  if (!validOrigin) {
    return false;
  }
  const trimmed = rawAction?.trim() ?? '';
  try {
    const resolved = trimmed ? new URL(trimmed, pageUrl) : new URL(pageUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return false;
    }
    if (resolved.username !== '' || resolved.password !== '') {
      return false;
    }
    return resolved.origin === validOrigin;
  } catch {
    return false;
  }
}

function assessLiveFormActionSafety(params: {
  rawAction: string | null | undefined;
  pageUrl: string;
  authorizedOrigin: string;
}):
  | { safe: true }
  | { safe: false; reasonCode: string; reason: string } {
  const validOrigin = normalizeValidHttpOrigin(params.authorizedOrigin);
  if (!validOrigin) {
    return {
      safe: false,
      reasonCode: 'INVALID_AUTHORIZED_ORIGIN',
      reason:
        'Skipped form interaction because authorized origin is missing or invalid.',
    };
  }

  if (
    !isSafeSameOriginFormTarget(params.rawAction, params.pageUrl, validOrigin)
  ) {
    return {
      safe: false,
      reasonCode: 'EXTERNAL_FORM_ACTION',
      reason:
        'Skipped form interaction because live form action or formaction targets a non-same-origin or unsafe URL.',
    };
  }

  try {
    const trimmed = params.rawAction?.trim() ?? '';
    const resolved = trimmed
      ? new URL(trimmed, params.pageUrl)
      : new URL(params.pageUrl);
    if (isDestructiveFormActionUrl(resolved)) {
      return {
        safe: false,
        reasonCode: 'IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED',
        reason: `Skipped form interaction because live form action or formaction targets a destructive or account-mutating route (${sanitizeUrlForLog(resolved.toString())}).`,
      };
    }
  } catch {
    return {
      safe: false,
      reasonCode: 'EXTERNAL_FORM_ACTION',
      reason:
        'Skipped form interaction because live form action URL could not be resolved safely.',
    };
  }

  return { safe: true };
}

/**
 * Captures the live DOM state of non-sensitive controls in the target form
 * inside an in-page WeakMap so original values are preserved without ever
 * transferring field values, passwords, or user data across to Node.js.
 */
export async function snapshotFormFields(
  page: Page,
  formSelector: string | null,
): Promise<{
  found: boolean;
  snapshottedFieldCount: number;
  liveSafety?: {
    actionRaw: string | null;
    submitFormActions: Array<string | null>;
    hasSensitiveControlInjected: boolean;
  };
}> {
  if (!formSelector) {
    return { found: false, snapshottedFieldCount: 0 };
  }
  return evaluateInPage(
    page,
    (selector) => {
    const formEl = document.querySelector(selector);
    if (!(formEl instanceof HTMLFormElement)) {
      return { found: false, snapshottedFieldCount: 0 };
    }

    const storeKey = Symbol.for('autoqa.m5b.formFieldSnapshots');
    const globalObj = globalThis as unknown as Record<
      symbol,
      WeakMap<HTMLFormElement, Map<Element, unknown>> | undefined
    >;
    let store = globalObj[storeKey];
    if (!(store instanceof WeakMap)) {
      store = new WeakMap<HTMLFormElement, Map<Element, unknown>>();
      globalObj[storeKey] = store;
    }

    const isSensitiveControl = (el: Element): boolean => {
      if (el instanceof HTMLInputElement) {
        const inputType = (el.getAttribute('type') ?? el.type ?? 'text')
          .trim()
          .toLowerCase();
        if (
          inputType === 'password' ||
          inputType === 'hidden' ||
          inputType === 'file' ||
          inputType === 'submit' ||
          inputType === 'button' ||
          inputType === 'reset' ||
          inputType === 'image'
        ) {
          return true;
        }
      }
      const ac = (el.getAttribute('autocomplete') ?? '').trim().toLowerCase();
      if (ac) {
        for (const token of ac.split(/\s+/)) {
          if (
            token === 'current-password' ||
            token === 'new-password' ||
            token === 'one-time-code' ||
            token.startsWith('cc-')
          ) {
            return true;
          }
        }
      }
      return false;
    };

    const submitFormActions: Array<string | null> = [];
    let hasSensitiveControlInjected =
      formEl.getAttribute('enctype')?.trim().toLowerCase() ===
      'multipart/form-data';

    for (const ctrl of Array.from(formEl.elements)) {
      if (ctrl instanceof HTMLButtonElement) {
        if (ctrl.type.toLowerCase() === 'submit' && ctrl.hasAttribute('formaction')) {
          submitFormActions.push(ctrl.getAttribute('formaction')?.trim() ?? '');
        }
      } else if (ctrl instanceof HTMLInputElement) {
        const rawType = (ctrl.getAttribute('type') ?? 'text')
          .trim()
          .toLowerCase();
        if (
          (rawType === 'submit' || rawType === 'image') &&
          ctrl.hasAttribute('formaction')
        ) {
          submitFormActions.push(ctrl.getAttribute('formaction')?.trim() ?? '');
        }
        const ac = (ctrl.getAttribute('autocomplete') ?? '').trim().toLowerCase();
        if (
          rawType === 'password' ||
          rawType === 'file' ||
          ac.includes('current-password') ||
          ac.includes('new-password')
        ) {
          hasSensitiveControlInjected = true;
        }
      }
    }

    const liveSafety = {
      actionRaw: formEl.getAttribute('action')?.trim() ?? null,
      submitFormActions,
      hasSensitiveControlInjected,
    };

    const existing = store.get(formEl);
    if (existing) {
      return {
        found: true,
        snapshottedFieldCount: existing.size,
        liveSafety,
      };
    }

    const snapshot = new Map<Element, unknown>();
    for (const ctrl of Array.from(formEl.elements)) {
      if (isSensitiveControl(ctrl)) {
        continue;
      }
      if (ctrl instanceof HTMLInputElement) {
        const inputType = (ctrl.getAttribute('type') ?? ctrl.type ?? 'text')
          .trim()
          .toLowerCase();
        if (inputType === 'checkbox' || inputType === 'radio') {
          snapshot.set(ctrl, {
            kind: 'checkable',
            checked: ctrl.checked,
            indeterminate: ctrl.indeterminate,
          });
        } else {
          snapshot.set(ctrl, {
            kind: 'value',
            value: ctrl.value,
          });
        }
      } else if (ctrl instanceof HTMLTextAreaElement) {
        snapshot.set(ctrl, {
          kind: 'value',
          value: ctrl.value,
        });
      } else if (ctrl instanceof HTMLSelectElement) {
        snapshot.set(ctrl, {
          kind: 'select',
          multiple: ctrl.multiple,
          selectedIndex: ctrl.selectedIndex,
          selectedOptions: Array.from(ctrl.options).map((opt) => opt.selected),
        });
      }
    }

    store.set(formEl, snapshot);
    return {
      found: true,
      snapshottedFieldCount: snapshot.size,
      liveSafety,
    };
  }, formSelector);
}

/**
 * Restores non-sensitive form fields back to their captured live pre-test
 * states (rather than calling `form.reset()`, which would discard live values
 * in favor of HTML default attributes) and verifies restoration completed.
 */
export async function restoreFormFields(
  page: Page,
  formSelector: string | null,
): Promise<FormRestorationResult> {
  if (!formSelector) {
    return {
      attempted: false,
      restored: false,
      restoredFieldCount: 0,
      error: 'Target form selector was unavailable for restoration.',
    };
  }

  try {
    const outcome = await evaluateInPage(
      page,
      (selector) => {
      const formEl = document.querySelector(selector);
      if (!(formEl instanceof HTMLFormElement)) {
        return {
          formFound: false,
          hasSnapshot: false,
          restoredFieldCount: 0,
          mismatchCount: 0,
        };
      }

      const storeKey = Symbol.for('autoqa.m5b.formFieldSnapshots');
      const globalObj = globalThis as unknown as Record<
        symbol,
        WeakMap<HTMLFormElement, Map<Element, unknown>> | undefined
      >;
      const store = globalObj[storeKey];
      const snapshot = store instanceof WeakMap ? store.get(formEl) : undefined;
      if (!snapshot) {
        return {
          formFound: true,
          hasSnapshot: false,
          restoredFieldCount: 0,
          mismatchCount: 0,
        };
      }

      type CapturedState =
        | { kind: 'value'; value: string }
        | { kind: 'checkable'; checked: boolean; indeterminate: boolean }
        | {
            kind: 'select';
            multiple: boolean;
            selectedIndex: number;
            selectedOptions: boolean[];
          };

      const setNativeValue = (
        el: HTMLInputElement | HTMLTextAreaElement,
        val: string,
      ) => {
        const proto =
          el instanceof HTMLInputElement
            ? HTMLInputElement.prototype
            : HTMLTextAreaElement.prototype;
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        if (descriptor?.set) {
          descriptor.set.call(el, val);
        } else {
          el.value = val;
        }
      };

      const setNativeChecked = (el: HTMLInputElement, checked: boolean) => {
        const descriptor = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'checked',
        );
        if (descriptor?.set) {
          descriptor.set.call(el, checked);
        } else {
          el.checked = checked;
        }
      };

      let restoredFieldCount = 0;
      let mismatchCount = 0;

      for (const [ctrl, rawState] of snapshot.entries()) {
        const saved = rawState as CapturedState;
        if (!ctrl.isConnected) {
          mismatchCount += 1;
          continue;
        }

        if (
          saved.kind === 'value' &&
          (ctrl instanceof HTMLInputElement ||
            ctrl instanceof HTMLTextAreaElement)
        ) {
          if (ctrl.value !== saved.value) {
            setNativeValue(ctrl, saved.value);
            ctrl.dispatchEvent(new Event('input', { bubbles: true }));
            ctrl.dispatchEvent(new Event('change', { bubbles: true }));
            restoredFieldCount += 1;
          }
          if (ctrl.value !== saved.value) {
            mismatchCount += 1;
          }
        } else if (
          saved.kind === 'checkable' &&
          ctrl instanceof HTMLInputElement
        ) {
          if (
            ctrl.checked !== saved.checked ||
            ctrl.indeterminate !== saved.indeterminate
          ) {
            setNativeChecked(ctrl, saved.checked);
            ctrl.indeterminate = saved.indeterminate;
            ctrl.dispatchEvent(new Event('input', { bubbles: true }));
            ctrl.dispatchEvent(new Event('change', { bubbles: true }));
            restoredFieldCount += 1;
          }
          if (
            ctrl.checked !== saved.checked ||
            ctrl.indeterminate !== saved.indeterminate
          ) {
            mismatchCount += 1;
          }
        } else if (
          saved.kind === 'select' &&
          ctrl instanceof HTMLSelectElement
        ) {
          const currentOpts = Array.from(ctrl.options);
          const optionsChanged =
            ctrl.selectedIndex !== saved.selectedIndex ||
            currentOpts.some(
              (opt, idx) => opt.selected !== (saved.selectedOptions[idx] ?? false),
            );
          if (optionsChanged) {
            if (ctrl.multiple) {
              currentOpts.forEach((opt, idx) => {
                opt.selected = saved.selectedOptions[idx] ?? false;
              });
            } else {
              ctrl.selectedIndex = saved.selectedIndex;
              if (
                saved.selectedIndex >= 0 &&
                ctrl.options[saved.selectedIndex]
              ) {
                ctrl.options[saved.selectedIndex]!.selected = true;
              }
            }
            ctrl.dispatchEvent(new Event('change', { bubbles: true }));
            restoredFieldCount += 1;
          }
          const postOpts = Array.from(ctrl.options);
          const stillMismatched = ctrl.multiple
            ? postOpts.some(
                (opt, idx) => opt.selected !== (saved.selectedOptions[idx] ?? false),
              )
            : ctrl.selectedIndex !== saved.selectedIndex;
          if (stillMismatched) {
            mismatchCount += 1;
          }
        }
      }

      store?.delete(formEl);

      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }

      return {
        formFound: true,
        hasSnapshot: true,
        restoredFieldCount,
        mismatchCount,
      };
    }, formSelector);

    if (!outcome.formFound) {
      return {
        attempted: true,
        restored: false,
        restoredFieldCount: 0,
        error: 'Target form was detached before state restoration completed.',
      };
    }
    if (!outcome.hasSnapshot) {
      return {
        attempted: true,
        restored: false,
        restoredFieldCount: 0,
        error: 'Original live form-state snapshot was unavailable during cleanup.',
      };
    }
    if (outcome.mismatchCount > 0) {
      return {
        attempted: true,
        restored: false,
        restoredFieldCount: outcome.restoredFieldCount,
        error: `${outcome.mismatchCount} form field(s) did not match their original state after restoration.`,
      };
    }

    return {
      attempted: true,
      restored: true,
      restoredFieldCount: outcome.restoredFieldCount,
      error: null,
    };
  } catch (error) {
    return {
      attempted: true,
      restored: false,
      restoredFieldCount: 0,
      error:
        error instanceof Error
          ? truncateMessage(error.message) || 'Form state restoration failed.'
          : 'Form state restoration failed unexpectedly.',
    };
  }
}

async function restoreEntryUrlIfChanged(
  page: Page,
  initialRawPageUrl: string,
  remainingBudgetMs: () => number,
): Promise<EntryUrlRestorationResult> {
  if (page.url() === initialRawPageUrl) {
    return {
      urlChanged: false,
      urlRestored: true,
      error: null,
    };
  }
  const budget = Math.max(500, Math.min(5000, remainingBudgetMs()));
  try {
    const response = await page.goto(initialRawPageUrl, {
      waitUntil: 'load',
      timeout: budget,
    });
    if (page.url() !== initialRawPageUrl) {
      return {
        urlChanged: true,
        urlRestored: false,
        error: 'Browser URL did not return to the entry page.',
      };
    }
    if (response && response.status() >= 400) {
      return {
        urlChanged: true,
        urlRestored: false,
        error: `Restoring entry page returned HTTP ${response.status()}.`,
      };
    }
    return {
      urlChanged: true,
      urlRestored: true,
      error: null,
    };
  } catch (error) {
    return {
      urlChanged: true,
      urlRestored: false,
      error:
        error instanceof Error
          ? truncateMessage(error.message) || 'Failed to restore entry page URL.'
          : 'Failed to restore entry page URL.',
    };
  }
}

async function settleGuardedActivity(
  page: Page,
  remainingBudgetMs: () => number,
  maxWaitMs = 80,
  minFloorMs = 0,
): Promise<void> {
  const remaining = remainingBudgetMs();
  const boundedWait = Math.min(maxWaitMs, Math.max(0, remaining));
  const waitMs =
    minFloorMs > 0 && typeof page.isClosed === 'function' && !page.isClosed()
      ? Math.max(minFloorMs, boundedWait)
      : boundedWait;
  if (waitMs < 10 || typeof page.waitForTimeout !== 'function') {
    return;
  }
  await page.waitForTimeout(waitMs).catch(() => undefined);
}

function normalizeRestoreHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username !== '' || parsed.password !== '' || !parsed.hostname) {
      return null;
    }
    parsed.hash = '';
    if (isDestructiveFormActionUrl(parsed)) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function hasGuardBlockedActivity(guard: MutatingRequestGuardState): boolean {
  return guard.blockedMethods.length > 0 || guard.blockedRequests.length > 0;
}

async function runCleanupInFinally(params: {
  page: Page;
  formSelector: string;
  mutatedFields: boolean;
  guardActivated: boolean;
  guardState: MutatingRequestGuardState;
  initialRawPageUrl: string;
  authorizedOrigin: string;
  remainingBudgetMs: () => number;
  setMutatingGuard: (guard: MutatingRequestGuardState) => void | Promise<void>;
  getMainFrameId?: () => Promise<string | null>;
}): Promise<CleanupOutcome> {
  let fieldResult: FormRestorationResult | null = null;
  let urlResult: EntryUrlRestorationResult = {
    urlChanged: false,
    urlRestored: true,
    error: null,
  };

  try {
    let currentUrl = '';
    try {
      currentUrl = params.page.url();
    } catch {
      currentUrl = '';
    }

    if (params.mutatedFields && currentUrl === params.initialRawPageUrl) {
      // Keep request protection active while dispatching input/change/blur restoration events.
      fieldResult = await restoreFormFields(params.page, params.formSelector);
    } else if (params.mutatedFields && currentUrl !== params.initialRawPageUrl) {
      fieldResult = {
        attempted: true,
        restored: false,
        restoredFieldCount: 0,
        error: 'Page URL changed before live form field restoration ran.',
      };
    }

    if (params.guardActivated) {
      // Allow bounded time for async requests triggered by restoration input/change/blur
      // handlers or post-interaction timers to hit the active guard before deactivation.
      await settleGuardedActivity(params.page, params.remainingBudgetMs, 80, 20);
    }

    let urlBeforeRestore = '';
    try {
      urlBeforeRestore = params.page.url();
    } catch {
      urlBeforeRestore = '';
    }

    if (urlBeforeRestore && urlBeforeRestore !== params.initialRawPageUrl) {
      const normalizedRestoreHttpUrl = normalizeRestoreHttpUrl(
        params.initialRawPageUrl,
      );
      if (!normalizedRestoreHttpUrl) {
        urlResult = {
          urlChanged: true,
          urlRestored: false,
          error: 'Entry URL is not eligible for guarded restoration.',
        };
      } else {
        // Secure restoration flow:
        // 1. Navigate to about:blank first to establish known source
        // 2. Get exact frame ID
        // 3. Create single-use authorization with frame and source verification
        // 4. Navigate to target URL (authorization will be consumed and verified in route handler)
        
        // Only use secure restoration flow if getMainFrameId is available
        const useSecureRestoration = params.getMainFrameId !== undefined;
        
        try {
          if (useSecureRestoration) {
            // Step 1: Navigate to about:blank (disarms any page-initiated navigation)
            const aboutBlankBudget = Math.max(200, Math.min(1000, params.remainingBudgetMs()));
            await params.page.goto('about:blank', {
              waitUntil: 'load',
              timeout: aboutBlankBudget,
            });

            // Step 2: Confirm we're at about:blank
            const intermediateUrl = params.page.url();
            if (intermediateUrl !== 'about:blank') {
              urlResult = {
                urlChanged: true,
                urlRestored: false,
                error: `Failed to navigate to about:blank (ended at ${sanitizeUrlForLog(intermediateUrl)}).`,
              };
            } else {
              // Step 3: Get exact frame ID and create single-use authorization
              const frameId = params.getMainFrameId ? await params.getMainFrameId() : null;

              if (!frameId) {
                urlResult = {
                  urlChanged: true,
                  urlRestored: false,
                  error: 'Main frame ID unavailable for secure restoration authorization.',
                };
              } else if (params.guardActivated) {
                // Create single-use authorization bound to exact frame, source, and URL
                params.guardState.restoreAuthorization = {
                  normalizedHttpUrl: normalizedRestoreHttpUrl,
                  sourceUrl: 'about:blank',
                  frameId,
                  inFlight: true,
                  consumed: false,
                };

                try {
                  // Step 4: Navigate to target (route handler will verify and consume authorization)
                  urlResult = await restoreEntryUrlIfChanged(
                    params.page,
                    params.initialRawPageUrl,
                    params.remainingBudgetMs,
                  );
                } finally {
                  if (params.guardState.restoreAuthorization) {
                    params.guardState.restoreAuthorization.inFlight = false;
                  }
                  params.guardState.restoreAuthorization = null;
                }
              } else {
                // Guard not active, perform direct restoration without authorization
                urlResult = await restoreEntryUrlIfChanged(
                  params.page,
                  params.initialRawPageUrl,
                  params.remainingBudgetMs,
                );
              }
            }
          } else {
            // Fallback: If getMainFrameId is not available, use legacy restoration
            // This maintains backward compatibility with tests that don't provide the callback
            if (params.guardActivated) {
              params.guardState.restoreAuthorization = {
                normalizedHttpUrl: normalizedRestoreHttpUrl,
                sourceUrl: urlBeforeRestore,
                frameId: 'legacy-no-verification',
                inFlight: true,
                consumed: false,
              };
            }
            try {
              urlResult = await restoreEntryUrlIfChanged(
                params.page,
                params.initialRawPageUrl,
                params.remainingBudgetMs,
              );
            } finally {
              if (params.guardState.restoreAuthorization) {
                params.guardState.restoreAuthorization.inFlight = false;
              }
              params.guardState.restoreAuthorization = null;
            }
          }
        } catch (error) {
          urlResult = {
            urlChanged: true,
            urlRestored: false,
            error:
              error instanceof Error
                ? truncateMessage(error.message) || 'Secure restoration navigation failed.'
                : 'Secure restoration navigation failed.',
          };
        }
      }
    } else if (!urlBeforeRestore && params.mutatedFields) {
      urlResult = {
        urlChanged: true,
        urlRestored: false,
        error: 'Page URL was unavailable during cleanup restoration.',
      };
    }
  } finally {
    params.guardState.restoreAuthorization = null;
    params.guardState.active = false;
    if (params.guardActivated) {
      try {
        await params.setMutatingGuard(
          createInactiveMutatingGuard(params.authorizedOrigin),
        );
      } catch {
        // Ensure cleanup never throws and leaves caller blocked.
      }
    }
  }

  if (!params.mutatedFields && !urlResult.urlChanged) {
    return {
      attempted: false,
      restored: false,
      error: null,
    };
  }

  if (urlResult.urlChanged) {
    return {
      attempted: true,
      restored: urlResult.urlRestored,
      error: urlResult.error,
    };
  }

  return {
    attempted: true,
    restored: fieldResult?.restored ?? false,
    error: fieldResult?.error ?? 'Form state restoration did not execute.',
  };
}

function finalizeResultWithCleanup(
  pendingResult: InteractiveActionResult,
  cleanup: CleanupOutcome,
  restoredSuccessMessage?: string,
): InteractiveActionResult {
  if (!cleanup.attempted) {
    return pendingResult;
  }

  if (pendingResult.status === 'skipped' && cleanup.restored) {
    return pendingResult;
  }

  const evidence: Record<string, string | number | boolean | null> = {
    ...pendingResult.evidence,
    stateRestored: cleanup.restored,
  };

  if (cleanup.restored) {
    return {
      ...pendingResult,
      message: restoredSuccessMessage ?? pendingResult.message,
      evidence,
    };
  }

  const errorText = truncateMessage(
    cleanup.error ?? 'Cleanup did not confirm original state restoration.',
  );
  if (errorText) {
    evidence.restorationError = errorText;
  }

  return {
    ...pendingResult,
    message: errorText
      ? `${pendingResult.message} Warning: original form state could not be verified as restored (${errorText}).`
      : `${pendingResult.message} Warning: original form state could not be verified as restored.`,
    evidence,
  };
}

function summarizeBlockedRequestFailure(
  guardState: MutatingRequestGuardState,
): {
  isMethodMutation: boolean;
  failureReason: string;
  blockedMethod: string;
} {
  if (guardState.blockedMethods.length > 0) {
    const blockedMethod = guardState.blockedMethods[0] ?? 'POST';
    return {
      isMethodMutation: true,
      blockedMethod,
      failureReason: `Form initiated mutating ${guardState.blockedMethods.join(', ')} request; aborted by worker safety guard.`,
    };
  }
  const firstBlocked = guardState.blockedRequests[0];
  return {
    isMethodMutation: false,
    blockedMethod: firstBlocked?.method ?? 'GET',
    failureReason:
      firstBlocked?.reason ??
      'Form initiated an unexpected navigation or network request; aborted by worker safety guard.',
  };
}

function buildGuardedRequiredFailure(params: {
  action: FormActionPlanEntry['action'];
  startedAt: string;
  startedAtMs: number;
  guardState: MutatingRequestGuardState;
  effectiveMethod: string;
  requiredFieldCount: number;
  urlUnchanged: boolean;
  screenshotFileName: string | null;
}): InteractiveActionResult {
  const blockedSummary = summarizeBlockedRequestFailure(params.guardState);
  const endedMs = Date.now();
  return {
    ...params.action,
    status: 'failed',
    startedAt: params.startedAt,
    endedAt: new Date(endedMs).toISOString(),
    durationMs: Math.max(0, endedMs - params.startedAtMs),
    message: blockedSummary.isMethodMutation
      ? 'Empty required-field submission attempted a mutating HTTP request instead of blocking submission.'
      : 'Empty required-field submission attempted a network, WebSocket, Worker, popup, or navigation request instead of blocking submission.',
    failureReason: blockedSummary.failureReason,
    skipReasonCode: null,
    evidence: {
      ruleHint: 'FORM_VALIDATION_MUTATION_ATTEMPTED',
      effectiveMethod: params.effectiveMethod,
      requiredFieldCount: params.requiredFieldCount,
      blockedMethod: blockedSummary.blockedMethod,
      urlUnchanged: params.urlUnchanged,
    },
    screenshotFileName: params.screenshotFileName,
  };
}

function buildGuardedEmailFailure(params: {
  action: FormActionPlanEntry['action'];
  startedAt: string;
  startedAtMs: number;
  guardState: MutatingRequestGuardState;
  testedEmailFields: number;
  effectiveMethod: string;
  screenshotFileName: string | null;
}): InteractiveActionResult {
  const blockedSummary = summarizeBlockedRequestFailure(params.guardState);
  const endedMs = Date.now();
  return {
    ...params.action,
    status: 'failed',
    startedAt: params.startedAt,
    endedAt: new Date(endedMs).toISOString(),
    durationMs: Math.max(0, endedMs - params.startedAtMs),
    message:
      'Non-submitting invalid-email check triggered an unexpected form submission, WebSocket, Worker, popup, or network request.',
    failureReason: blockedSummary.failureReason,
    skipReasonCode: null,
    evidence: {
      ruleHint: 'FORM_VALIDATION_MUTATION_ATTEMPTED',
      testedEmailFields: params.testedEmailFields,
      blockedMethod: blockedSummary.blockedMethod,
      effectiveMethod: params.effectiveMethod,
    },
    screenshotFileName: params.screenshotFileName,
  };
}

export async function executeFormValidationAction(
  options: ExecuteFormValidationOptions,
): Promise<InteractiveActionResult> {
  const { entry, page, initialRawPageUrl } = options;
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();

  if (entry.action.actionType === 'skip_form_interaction') {
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt: startedAt,
      durationMs: 0,
      message: entry.action.reason,
      failureReason: null,
      skipReasonCode: entry.skipReasonCode ?? 'FORM_SKIPPED',
      evidence: {
        formMethod: entry.form.method,
        effectiveMethod: entry.effectiveMethod ?? entry.form.method,
        fieldCount: entry.form.fields.length,
        hasNovalidate: entry.form.hasNovalidate,
        reasonCode: entry.skipReasonCode ?? 'FORM_SKIPPED',
      },
      screenshotFileName: null,
    };
  }

  const budgetMs = Math.min(entry.action.timeoutMs, options.remainingBudgetMs());
  if (budgetMs < 200) {
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt: startedAt,
      durationMs: 0,
      message:
        'Skipped form validation test because remaining execution timeout budget was insufficient.',
      failureReason: null,
      skipReasonCode: 'EXECUTION_BUDGET_EXHAUSTED',
      evidence: {
        remainingBudgetMs: Math.max(0, options.remainingBudgetMs()),
      },
      screenshotFileName: null,
    };
  }

  if (entry.action.actionType === 'test_form_required_fields') {
    return runEmptyRequiredFieldCheck(options, startedAtMs, startedAt, budgetMs);
  }

  return runInvalidEmailCheck(
    page,
    entry,
    initialRawPageUrl,
    options,
    startedAtMs,
    startedAt,
    budgetMs,
  );
}

interface LiveRequiredFormRevalidation {
  found: boolean;
  eligible: boolean;
  skipReasonCode: string;
  skipReason: string;
  effectiveMethod: string;
}

async function revalidateLiveRequiredForm(params: {
  page: Page;
  formSelector: string;
  submitSelector: string;
  authorizedOrigin: string;
}): Promise<LiveRequiredFormRevalidation> {
  const live = await evaluateInPage(
    params.page,
    ({ selector, submitSel }) => {
      const formEl = document.querySelector(selector);
      if (!(formEl instanceof HTMLFormElement)) {
        return {
          found: false,
          eligible: false,
          skipReasonCode: 'ELEMENT_DETACHED',
          skipReason: 'Form was no longer attached on the page.',
          actionRaw: null as string | null,
          hasFormAction: false,
          formActionRaw: null as string | null,
          effectiveMethod: 'unknown',
          effectiveTarget: '',
          hasSensitiveRuntimeControl: false,
        };
      }

      const submitEl = document.querySelector(submitSel);
      const isSubmitControl =
        submitEl instanceof HTMLButtonElement
          ? submitEl.type.toLowerCase() === 'submit'
          : submitEl instanceof HTMLInputElement
            ? (() => {
                const t = (submitEl.getAttribute('type') ?? 'text')
                  .trim()
                  .toLowerCase();
                return t === 'submit' || t === 'image';
              })()
            : false;

      if (
        !(
          submitEl instanceof HTMLButtonElement ||
          submitEl instanceof HTMLInputElement
        ) ||
        !isSubmitControl ||
        submitEl.disabled ||
        submitEl.form !== formEl
      ) {
        return {
          found: false,
          eligible: false,
          skipReasonCode: 'ELEMENT_DETACHED',
          skipReason:
            'Submit control was detached, disabled, or no longer a submit control.',
          actionRaw: null as string | null,
          hasFormAction: false,
          formActionRaw: null as string | null,
          effectiveMethod: 'unknown',
          effectiveTarget: '',
          hasSensitiveRuntimeControl: false,
        };
      }

      const rawSubmitMethod = submitEl.getAttribute('formmethod');
      const effectiveMethod =
        rawSubmitMethod !== null
          ? rawSubmitMethod.trim().toLowerCase() || 'unknown'
          : (formEl.getAttribute('method') ?? 'get').trim().toLowerCase() ||
            'unknown';

      const rawSubmitTarget = submitEl.getAttribute('formtarget');
      const effectiveTarget =
        rawSubmitTarget !== null
          ? rawSubmitTarget.trim().toLowerCase()
          : (formEl.getAttribute('target') ?? '').trim().toLowerCase();

      let hasSensitiveRuntimeControl =
        formEl.getAttribute('enctype')?.trim().toLowerCase() ===
        'multipart/form-data';
      if (!hasSensitiveRuntimeControl) {
        for (const ctrl of Array.from(formEl.elements)) {
          if (ctrl instanceof HTMLInputElement) {
            const t = (ctrl.getAttribute('type') ?? 'text').trim().toLowerCase();
            const ac = (ctrl.getAttribute('autocomplete') ?? '')
              .trim()
              .toLowerCase();
            if (
              t === 'password' ||
              t === 'file' ||
              ac.includes('current-password') ||
              ac.includes('new-password')
            ) {
              hasSensitiveRuntimeControl = true;
              break;
            }
          }
        }
      }

      const actionRaw = formEl.getAttribute('action')?.trim() ?? null;
      const hasFormAction = submitEl.hasAttribute('formaction');
      const formActionRaw = submitEl.getAttribute('formaction')?.trim() ?? null;

      if (effectiveMethod !== 'post') {
        return {
          found: true,
          eligible: false,
          skipReasonCode:
            effectiveMethod === 'get'
              ? 'GET_FORM_SUBMISSION_SKIPPED'
              : effectiveMethod === 'dialog'
                ? 'DIALOG_FORM_SUBMISSION_SKIPPED'
                : 'UNSUPPORTED_FORM_METHOD_SKIPPED',
          skipReason:
            effectiveMethod === 'get'
              ? 'Skipped required-field submission for GET form because AutoQA does not automatically submit GET forms.'
              : effectiveMethod === 'dialog'
                ? 'Skipped required-field submission for dialog form.'
                : 'Skipped required-field submission because the form method is unsupported; only guarded POST forms are eligible.',
          actionRaw,
          hasFormAction,
          formActionRaw,
          effectiveMethod,
          effectiveTarget,
          hasSensitiveRuntimeControl,
        };
      }

      if (formEl.noValidate || submitEl.formNoValidate) {
        return {
          found: true,
          eligible: false,
          skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
          skipReason:
            'Skipped required-field submission because live form or submit control has novalidate/formnovalidate.',
          actionRaw,
          hasFormAction,
          formActionRaw,
          effectiveMethod,
          effectiveTarget,
          hasSensitiveRuntimeControl,
        };
      }

      return {
        found: true,
        eligible: true,
        skipReasonCode: '',
        skipReason: '',
        actionRaw,
        hasFormAction,
        formActionRaw,
        effectiveMethod,
        effectiveTarget,
        hasSensitiveRuntimeControl,
      };
    },
    { selector: params.formSelector, submitSel: params.submitSelector },
  );

  if (!live.found || !live.eligible) {
    return live;
  }

  if (!isSameWindowFormTarget(live.effectiveTarget)) {
    return {
      found: true,
      eligible: false,
      skipReasonCode: 'POPUP_TARGET_SKIPPED',
      skipReason:
        'Skipped target configured to open a popup or separate browsing context.',
      effectiveMethod: live.effectiveMethod,
    };
  }

  if (live.hasSensitiveRuntimeControl) {
    return {
      found: true,
      eligible: false,
      skipReasonCode: 'SENSITIVE_OR_UPLOAD_CONTROL_DETECTED',
      skipReason:
        'Skipped required-field submission because live form contains password or file-upload controls.',
      effectiveMethod: live.effectiveMethod,
    };
  }

  const effectiveTargetRaw = live.hasFormAction
    ? live.formActionRaw
    : live.actionRaw;
  const pageUrl = params.page.url();
  const actionSafety = assessLiveFormActionSafety({
    rawAction: effectiveTargetRaw,
    pageUrl,
    authorizedOrigin: params.authorizedOrigin,
  });
  if (!actionSafety.safe) {
    return {
      found: true,
      eligible: false,
      skipReasonCode: actionSafety.reasonCode,
      skipReason: actionSafety.reason,
      effectiveMethod: live.effectiveMethod,
    };
  }

  if (live.actionRaw !== null && live.hasFormAction) {
    const baseActionSafety = assessLiveFormActionSafety({
      rawAction: live.actionRaw,
      pageUrl,
      authorizedOrigin: params.authorizedOrigin,
    });
    if (!baseActionSafety.safe) {
      return {
        found: true,
        eligible: false,
        skipReasonCode: baseActionSafety.reasonCode,
        skipReason: baseActionSafety.reason,
        effectiveMethod: live.effectiveMethod,
      };
    }
  }

  return {
    found: true,
    eligible: true,
    skipReasonCode: '',
    skipReason: '',
    effectiveMethod: live.effectiveMethod,
  };
}

async function runEmptyRequiredFieldCheck(
  options: ExecuteFormValidationOptions,
  startedAtMs: number,
  startedAt: string,
  budgetMs: number,
): Promise<InteractiveActionResult> {
  const { page, entry, initialRawPageUrl } = options;
  const formSelector = entry.form.selector;
  const submitSelector = entry.submitSelector ?? null;
  const authorizedOrigin = resolveAuthorizedOrigin(
    options.authorizedOrigin,
    initialRawPageUrl,
  );

  if (!authorizedOrigin) {
    const endedAt = new Date().toISOString();
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      message:
        'Skipped empty required-field check because authorized origin is missing or invalid.',
      failureReason: null,
      skipReasonCode: 'INVALID_AUTHORIZED_ORIGIN',
      evidence: {},
      screenshotFileName: null,
    };
  }

  if (!formSelector || !submitSelector) {
    const endedAt = new Date().toISOString();
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      message:
        'Skipped empty required-field check because form or submit control selector was unavailable.',
      failureReason: null,
      skipReasonCode: 'SELECTOR_UNAVAILABLE',
      evidence: {},
      screenshotFileName: null,
    };
  }

  const guardState: MutatingRequestGuardState = {
    active: true,
    authorizedOrigin,
    blockedMethods: [],
    blockedRequests: [],
    restoreAuthorization: null,
  };

  let guardActivated = false;
  let mutatedFields = false;
  let requiredFieldCount = 0;
  let effectiveMethodForFailure = entry.effectiveMethod ?? entry.form.method;
  let urlBeforeAction = initialRawPageUrl;
  let pendingResult: InteractiveActionResult | null = null;
  let cleanupOutcome: CleanupOutcome = {
    attempted: false,
    restored: false,
    error: null,
  };

  try {
    const initialRestore = await restoreEntryUrlIfChanged(
      page,
      initialRawPageUrl,
      options.remainingBudgetMs,
    );
    if (!initialRestore.urlRestored) {
      const endedMs = Date.now();
      pendingResult = {
        ...entry.action,
        status: 'skipped',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: 'Skipped check because entry page URL could not be restored.',
        failureReason: null,
        skipReasonCode: 'ENTRY_URL_RESTORE_FAILED',
        evidence: {},
        screenshotFileName: null,
      };
    } else {
      // Activate request guard BEFORE inspecting live mutations or mutating any DOM controls.
      guardActivated = true;
      await options.setMutatingGuard(guardState);

      const initialLiveCheck = await revalidateLiveRequiredForm({
        page,
        formSelector,
        submitSelector,
        authorizedOrigin,
      });
      effectiveMethodForFailure = initialLiveCheck.effectiveMethod;

      if (!initialLiveCheck.found || !initialLiveCheck.eligible) {
        const endedMs = Date.now();
        pendingResult = {
          ...entry.action,
          status: 'skipped',
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          durationMs: Math.max(0, endedMs - startedAtMs),
          message: initialLiveCheck.skipReason,
          failureReason: null,
          skipReasonCode: initialLiveCheck.skipReasonCode || 'ELEMENT_DETACHED',
          evidence: {
            effectiveMethod: initialLiveCheck.effectiveMethod,
          },
          screenshotFileName: null,
        };
      } else {
        const snapResult = await snapshotFormFields(page, formSelector);
        if (!snapResult.found) {
          const endedMs = Date.now();
          pendingResult = {
            ...entry.action,
            status: 'skipped',
            startedAt,
            endedAt: new Date(endedMs).toISOString(),
            durationMs: Math.max(0, endedMs - startedAtMs),
            message: 'Form was no longer attached on the page.',
            failureReason: null,
            skipReasonCode: 'ELEMENT_DETACHED',
            evidence: {},
            screenshotFileName: null,
          };
        } else {
          mutatedFields = true;

          const prepared = await evaluateInPage(
            page,
            (selector) => {
            const formEl = document.querySelector(selector);
            if (!(formEl instanceof HTMLFormElement)) {
              return {
                found: false,
                requiredCount: 0,
                nativeRequiredCount: 0,
                wouldBlockNatively: false,
              };
            }

            const isSensitiveControl = (el: HTMLInputElement): boolean => {
              const t = (el.getAttribute('type') ?? el.type ?? 'text')
                .trim()
                .toLowerCase();
              if (
                t === 'hidden' ||
                t === 'submit' ||
                t === 'button' ||
                t === 'reset' ||
                t === 'image' ||
                t === 'password' ||
                t === 'file'
              ) {
                return true;
              }
              const ac = (el.getAttribute('autocomplete') ?? '')
                .trim()
                .toLowerCase();
              if (ac) {
                for (const token of ac.split(/\s+/)) {
                  if (
                    token === 'current-password' ||
                    token === 'new-password' ||
                    token === 'one-time-code' ||
                    token.startsWith('cc-')
                  ) {
                    return true;
                  }
                }
              }
              return false;
            };

            const setNativeValue = (
              el: HTMLInputElement | HTMLTextAreaElement,
              val: string,
            ) => {
              const proto =
                el instanceof HTMLInputElement
                  ? HTMLInputElement.prototype
                  : HTMLTextAreaElement.prototype;
              const descriptor = Object.getOwnPropertyDescriptor(
                proto,
                'value',
              );
              if (descriptor?.set) {
                descriptor.set.call(el, val);
              } else {
                el.value = val;
              }
            };

            let requiredCount = 0;
            let nativeRequiredCount = 0;

            for (const ctrl of Array.from(formEl.elements)) {
              if (ctrl instanceof HTMLInputElement) {
                if (isSensitiveControl(ctrl)) {
                  continue;
                }
                const t = (ctrl.getAttribute('type') ?? ctrl.type ?? 'text')
                  .trim()
                  .toLowerCase();
                if (
                  ctrl.required ||
                  ctrl.getAttribute('aria-required') === 'true'
                ) {
                  requiredCount += 1;
                }
                if (
                  ctrl.required &&
                  ctrl.willValidate &&
                  !ctrl.disabled &&
                  !ctrl.readOnly
                ) {
                  nativeRequiredCount += 1;
                }
                if (t === 'checkbox' || t === 'radio') {
                  if (ctrl.required && ctrl.checked) {
                    ctrl.checked = false;
                    ctrl.dispatchEvent(new Event('input', { bubbles: true }));
                    ctrl.dispatchEvent(new Event('change', { bubbles: true }));
                  }
                } else if (ctrl.value !== '') {
                  setNativeValue(ctrl, '');
                  ctrl.dispatchEvent(new Event('input', { bubbles: true }));
                  ctrl.dispatchEvent(new Event('change', { bubbles: true }));
                }
              } else if (ctrl instanceof HTMLTextAreaElement) {
                if (
                  ctrl.required ||
                  ctrl.getAttribute('aria-required') === 'true'
                ) {
                  requiredCount += 1;
                }
                if (
                  ctrl.required &&
                  ctrl.willValidate &&
                  !ctrl.disabled &&
                  !ctrl.readOnly
                ) {
                  nativeRequiredCount += 1;
                }
                if (ctrl.value !== '') {
                  setNativeValue(ctrl, '');
                  ctrl.dispatchEvent(new Event('input', { bubbles: true }));
                  ctrl.dispatchEvent(new Event('change', { bubbles: true }));
                }
              } else if (ctrl instanceof HTMLSelectElement) {
                if (
                  ctrl.required ||
                  ctrl.getAttribute('aria-required') === 'true'
                ) {
                  requiredCount += 1;
                  if (ctrl.required && ctrl.willValidate && !ctrl.disabled) {
                    nativeRequiredCount += 1;
                  }
                  if (
                    !ctrl.multiple &&
                    ctrl.options.length > 0 &&
                    ctrl.options[0]?.value === ''
                  ) {
                    if (ctrl.selectedIndex !== 0) {
                      ctrl.selectedIndex = 0;
                      ctrl.dispatchEvent(
                        new Event('change', { bubbles: true }),
                      );
                    }
                  } else if (ctrl.selectedIndex !== -1) {
                    ctrl.selectedIndex = -1;
                    ctrl.dispatchEvent(new Event('change', { bubbles: true }));
                  }
                }
              }
            }

            return {
              found: true,
              requiredCount,
              nativeRequiredCount,
              wouldBlockNatively: !formEl.checkValidity(),
            };
          }, formSelector);

          requiredFieldCount = prepared.requiredCount;
          await settleGuardedActivity(page, options.remainingBudgetMs, 50);

          if (hasGuardBlockedActivity(guardState)) {
            const screenshotFileName = options.captureActionScreenshot
              ? await options.captureActionScreenshot(entry.action.actionId)
              : null;
            pendingResult = buildGuardedRequiredFailure({
              action: entry.action,
              startedAt,
              startedAtMs,
              guardState,
              effectiveMethod: effectiveMethodForFailure,
              requiredFieldCount,
              urlUnchanged: page.url() === initialRawPageUrl,
              screenshotFileName,
            });
          } else if (!prepared.found || prepared.requiredCount === 0) {
            const endedMs = Date.now();
            pendingResult = {
              ...entry.action,
              status: 'skipped',
              startedAt,
              endedAt: new Date(endedMs).toISOString(),
              durationMs: Math.max(0, endedMs - startedAtMs),
              message:
                'Form or required fields were no longer attached on the page.',
              failureReason: null,
              skipReasonCode: 'ELEMENT_DETACHED',
              evidence: {},
              screenshotFileName: null,
            };
          } else if (
            prepared.nativeRequiredCount === 0 ||
            !prepared.wouldBlockNatively
          ) {
            const endedMs = Date.now();
            pendingResult = {
              ...entry.action,
              status: 'skipped',
              startedAt,
              endedAt: new Date(endedMs).toISOString(),
              durationMs: Math.max(0, endedMs - startedAtMs),
              message:
                'Skipped POST required-field submission because live form fields do not trigger native HTML5 constraint validation when emptied.',
              failureReason: null,
              skipReasonCode: 'NON_NATIVE_REQUIRED_VALIDATION_SKIPPED',
              evidence: {
                effectiveMethod: effectiveMethodForFailure,
                requiredFieldCount: prepared.requiredCount,
                nativeRequiredCount: prepared.nativeRequiredCount,
              },
              screenshotFileName: null,
            };
          } else {
            // Revalidate immediately before click in case preparation input/change
            // listeners mutated method, formaction, formtarget, or novalidate.
            const preClickLiveCheck = await revalidateLiveRequiredForm({
              page,
              formSelector,
              submitSelector,
              authorizedOrigin,
            });
            effectiveMethodForFailure = preClickLiveCheck.effectiveMethod;

            if (!preClickLiveCheck.found || !preClickLiveCheck.eligible) {
              const endedMs = Date.now();
              pendingResult = {
                ...entry.action,
                status: 'skipped',
                startedAt,
                endedAt: new Date(endedMs).toISOString(),
                durationMs: Math.max(0, endedMs - startedAtMs),
                message: preClickLiveCheck.skipReason,
                failureReason: null,
                skipReasonCode:
                  preClickLiveCheck.skipReasonCode || 'ELEMENT_DETACHED',
                evidence: {
                  effectiveMethod: preClickLiveCheck.effectiveMethod,
                },
                screenshotFileName: null,
              };
            } else {
              urlBeforeAction = page.url();
              const clickBudgetMs = Math.max(
                100,
                Math.min(budgetMs, options.remainingBudgetMs()),
              );

              await page
                .locator(submitSelector)
                .first()
                .click({ timeout: clickBudgetMs });
              await page
                .waitForLoadState('domcontentloaded', {
                  timeout: Math.min(350, clickBudgetMs),
                })
                .catch(() => undefined);
              await settleGuardedActivity(page, options.remainingBudgetMs, 80);

              if (hasGuardBlockedActivity(guardState)) {
                const screenshotFileName = options.captureActionScreenshot
                  ? await options.captureActionScreenshot(entry.action.actionId)
                  : null;
                pendingResult = buildGuardedRequiredFailure({
                  action: entry.action,
                  startedAt,
                  startedAtMs,
                  guardState,
                  effectiveMethod: effectiveMethodForFailure,
                  requiredFieldCount: prepared.requiredCount,
                  urlUnchanged: page.url() === urlBeforeAction,
                  screenshotFileName,
                });
              } else if (page.url() !== urlBeforeAction) {
                const screenshotFileName = options.captureActionScreenshot
                  ? await options.captureActionScreenshot(entry.action.actionId)
                  : null;
                const endedMs = Date.now();
                pendingResult = {
                  ...entry.action,
                  status: 'failed',
                  startedAt,
                  endedAt: new Date(endedMs).toISOString(),
                  durationMs: Math.max(0, endedMs - startedAtMs),
                  message:
                    'Empty required-field submission navigated away without blocking missing required fields.',
                  failureReason:
                    'Clicking submit with empty required fields caused page navigation instead of presenting validation errors.',
                  skipReasonCode: null,
                  evidence: {
                    ruleHint: 'FORM_REQUIRED_VALIDATION_MISSING',
                    effectiveMethod: effectiveMethodForFailure,
                    requiredFieldCount: prepared.requiredCount,
                    urlUnchanged: false,
                  },
                  screenshotFileName,
                };
              } else {
                const validationState = await evaluateInPage(
                  page,
                  (selector) => {
                  const formEl = document.querySelector(selector);
                  if (!(formEl instanceof HTMLFormElement)) {
                    return {
                      formPresent: false,
                      invalidCount: 0,
                      valueMissingCount: 0,
                      ariaInvalidCount: 0,
                      inlineErrorCount: 0,
                      firstValidationMessage: '',
                      firstInlineError: '',
                    };
                  }

                  let invalidCount = 0;
                  let valueMissingCount = 0;
                  let ariaInvalidCount = 0;
                  let firstValidationMessage = '';

                  for (const ctrl of Array.from(formEl.elements)) {
                    if (
                      ctrl instanceof HTMLInputElement ||
                      ctrl instanceof HTMLTextAreaElement ||
                      ctrl instanceof HTMLSelectElement
                    ) {
                      const isRequired =
                        ctrl.required ||
                        ctrl.getAttribute('aria-required') === 'true';
                      if (!isRequired) {
                        continue;
                      }
                      if (ctrl.getAttribute('aria-invalid') === 'true') {
                        ariaInvalidCount += 1;
                      }
                      if (!ctrl.validity.valid) {
                        invalidCount += 1;
                        if (ctrl.validity.valueMissing) {
                          valueMissingCount += 1;
                        }
                        if (!firstValidationMessage && ctrl.validationMessage) {
                          firstValidationMessage = ctrl.validationMessage.trim();
                        }
                      }
                    }
                  }

                  const errorNodes = Array.from(
                    formEl.querySelectorAll(
                      '[role="alert"], .error, .invalid-feedback, .field-error, .validation-error, [aria-live="polite"], [aria-live="assertive"]',
                    ),
                  );
                  const visibleErrorTexts: string[] = [];
                  for (const node of errorNodes) {
                    const style = window.getComputedStyle(node);
                    if (
                      style.display === 'none' ||
                      style.visibility === 'hidden' ||
                      Number.parseFloat(style.opacity) === 0
                    ) {
                      continue;
                    }
                    const text = (node.textContent ?? '')
                      .replace(/\s+/g, ' ')
                      .trim();
                    if (text.length > 0) {
                      visibleErrorTexts.push(text);
                    }
                  }

                  return {
                    formPresent: true,
                    invalidCount,
                    valueMissingCount,
                    ariaInvalidCount,
                    inlineErrorCount: visibleErrorTexts.length,
                    firstValidationMessage,
                    firstInlineError: visibleErrorTexts[0] ?? '',
                  };
                }, formSelector);

                const validationObserved =
                  validationState.invalidCount > 0 ||
                  validationState.ariaInvalidCount > 0 ||
                  validationState.inlineErrorCount > 0;

                const sampleMessage = truncateMessage(
                  validationState.firstValidationMessage ||
                    validationState.firstInlineError,
                );

                const screenshotFileName = options.captureActionScreenshot
                  ? await options.captureActionScreenshot(entry.action.actionId)
                  : null;
                await settleGuardedActivity(
                  page,
                  options.remainingBudgetMs,
                  40,
                );
                const endedMs = Date.now();

                if (hasGuardBlockedActivity(guardState)) {
                  pendingResult = buildGuardedRequiredFailure({
                    action: entry.action,
                    startedAt,
                    startedAtMs,
                    guardState,
                    effectiveMethod: effectiveMethodForFailure,
                    requiredFieldCount: prepared.requiredCount,
                    urlUnchanged: page.url() === urlBeforeAction,
                    screenshotFileName,
                  });
                } else if (!validationObserved) {
                  pendingResult = {
                    ...entry.action,
                    status: 'failed',
                    startedAt,
                    endedAt: new Date(endedMs).toISOString(),
                    durationMs: Math.max(0, endedMs - startedAtMs),
                    message:
                      'Form did not report constraint validation failure or visible validation errors on empty required submission.',
                    failureReason:
                      'No invalid field state, aria-invalid attribute, or visible validation message was observed after submitting empty required fields.',
                    skipReasonCode: null,
                    evidence: {
                      ruleHint: 'FORM_REQUIRED_VALIDATION_MISSING',
                      effectiveMethod: effectiveMethodForFailure,
                      requiredFieldCount: prepared.requiredCount,
                      invalidFieldCount: 0,
                      ariaInvalidCount: 0,
                      inlineErrorCount: 0,
                      urlUnchanged: true,
                    },
                    screenshotFileName,
                  };
                } else {
                  pendingResult = {
                    ...entry.action,
                    status: 'passed',
                    startedAt,
                    endedAt: new Date(endedMs).toISOString(),
                    durationMs: Math.max(0, endedMs - startedAtMs),
                    message: `Verified required-field validation blocked empty submission (${validationState.invalidCount} invalid field(s), ${validationState.inlineErrorCount} inline message(s)).`,
                    failureReason: null,
                    skipReasonCode: null,
                    evidence: {
                      effectiveMethod: effectiveMethodForFailure,
                      requiredFieldCount: prepared.requiredCount,
                      invalidFieldCount: validationState.invalidCount,
                      valueMissingCount: validationState.valueMissingCount,
                      ariaInvalidCount: validationState.ariaInvalidCount,
                      inlineErrorCount: validationState.inlineErrorCount,
                      sampleValidationMessage: sampleMessage || null,
                      urlUnchanged: true,
                    },
                    screenshotFileName,
                  };
                }
              }
            }
          }
        }
      }
    }
  } catch (error) {
    const endedMs = Date.now();
    const timedOut = isTimeoutError(error);
    pendingResult = {
      ...entry.action,
      status: 'failed',
      startedAt,
      endedAt: new Date(endedMs).toISOString(),
      durationMs: Math.max(0, endedMs - startedAtMs),
      message: timedOut
        ? `Required-field validation test timed out after ${budgetMs}ms.`
        : 'Required-field validation test failed due to an unexpected interaction error.',
      failureReason: timedOut
        ? `Action exceeded timeout of ${budgetMs}ms.`
        : 'Form validation check failed due to an unexpected interaction error.',
      skipReasonCode: null,
      evidence: {
        ruleHint: timedOut
          ? 'FORM_INTERACTION_TIMEOUT'
          : 'FORM_REQUIRED_VALIDATION_MISSING',
        timedOut,
      },
      screenshotFileName: null,
    };
  } finally {
    cleanupOutcome = await runCleanupInFinally({
      page,
      formSelector,
      mutatedFields,
      guardActivated,
      guardState,
      initialRawPageUrl,
      authorizedOrigin,
      remainingBudgetMs: options.remainingBudgetMs,
      setMutatingGuard: options.setMutatingGuard,
      getMainFrameId: options.getMainFrameId,
    });
  }

  if (
    hasGuardBlockedActivity(guardState) &&
    pendingResult.status !== 'failed'
  ) {
    let urlUnchanged = false;
    try {
      urlUnchanged = page.url() === urlBeforeAction;
    } catch {
      urlUnchanged = false;
    }
    pendingResult = buildGuardedRequiredFailure({
      action: entry.action,
      startedAt,
      startedAtMs,
      guardState,
      effectiveMethod: effectiveMethodForFailure,
      requiredFieldCount,
      urlUnchanged,
      screenshotFileName: pendingResult.screenshotFileName ?? null,
    });
  }

  return finalizeResultWithCleanup(pendingResult, cleanupOutcome);
}

async function runInvalidEmailCheck(
  page: Page,
  entry: FormActionPlanEntry,
  initialRawPageUrl: string,
  options: ExecuteFormValidationOptions,
  startedAtMs: number,
  startedAt: string,
  budgetMs: number,
): Promise<InteractiveActionResult> {
  const emailSelectors = (entry.emailFieldSelectors ?? []).slice(0, 3);
  const formSelector = entry.form.selector;
  const authorizedOrigin = resolveAuthorizedOrigin(
    options.authorizedOrigin,
    initialRawPageUrl,
  );

  if (!authorizedOrigin) {
    const endedAt = new Date().toISOString();
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      message:
        'Skipped invalid-email check because authorized origin is missing or invalid.',
      failureReason: null,
      skipReasonCode: 'INVALID_AUTHORIZED_ORIGIN',
      evidence: {},
      screenshotFileName: null,
    };
  }

  if (emailSelectors.length === 0 || !formSelector) {
    const endedAt = new Date().toISOString();
    return {
      ...entry.action,
      status: 'skipped',
      startedAt,
      endedAt,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      message:
        'No visible email input selectors available for invalid-email check.',
      failureReason: null,
      skipReasonCode: 'SELECTOR_UNAVAILABLE',
      evidence: {},
      screenshotFileName: null,
    };
  }

  const guardState: MutatingRequestGuardState = {
    active: true,
    authorizedOrigin,
    blockedMethods: [],
    blockedRequests: [],
    restoreAuthorization: null,
  };

  let guardActivated = false;
  let mutatedFields = false;
  let testedFields = 0;
  let pendingResult: InteractiveActionResult | null = null;
  let cleanupOutcome: CleanupOutcome = {
    attempted: false,
    restored: false,
    error: null,
  };

  try {
    const initialRestore = await restoreEntryUrlIfChanged(
      page,
      initialRawPageUrl,
      options.remainingBudgetMs,
    );
    if (!initialRestore.urlRestored) {
      const endedMs = Date.now();
      pendingResult = {
        ...entry.action,
        status: 'skipped',
        startedAt,
        endedAt: new Date(endedMs).toISOString(),
        durationMs: Math.max(0, endedMs - startedAtMs),
        message: 'Skipped check because entry page URL could not be restored.',
        failureReason: null,
        skipReasonCode: 'ENTRY_URL_RESTORE_FAILED',
        evidence: {},
        screenshotFileName: null,
      };
    } else {
      guardActivated = true;
      await options.setMutatingGuard(guardState);

      let rejectedFields = 0;
      let firstMissingSelector: string | null = null;
      let sampleMessage = '';
      let unexpectedSubmissionDetected = false;
      let unexpectedUrlChanged = false;
      let liveSafetySkip: { reasonCode: string; reason: string } | null = null;

      for (const emailSelector of emailSelectors) {
        const locator = page.locator(emailSelector).first();
        const isVisible = await locator.isVisible().catch(() => false);
        if (!isVisible) {
          continue;
        }

        if (!mutatedFields) {
          const snapResult = await snapshotFormFields(page, formSelector);
          if (!snapResult.found) {
            break;
          }
          if (snapResult.liveSafety) {
            if (snapResult.liveSafety.hasSensitiveControlInjected) {
              liveSafetySkip = {
                reasonCode: 'SENSITIVE_OR_UPLOAD_CONTROL_DETECTED',
                reason:
                  'Skipped invalid-email check because live form contains password or file-upload controls.',
              };
              break;
            }
            const currentUrl = page.url();
            const baseCheck = assessLiveFormActionSafety({
              rawAction: snapResult.liveSafety.actionRaw,
              pageUrl: currentUrl,
              authorizedOrigin,
            });
            if (!baseCheck.safe) {
              liveSafetySkip = {
                reasonCode: baseCheck.reasonCode,
                reason: baseCheck.reason,
              };
              break;
            }
            for (const submitFormAction of snapResult.liveSafety
              .submitFormActions) {
              const submitCheck = assessLiveFormActionSafety({
                rawAction: submitFormAction,
                pageUrl: currentUrl,
                authorizedOrigin,
              });
              if (!submitCheck.safe) {
                liveSafetySkip = {
                  reasonCode: submitCheck.reasonCode,
                  reason: submitCheck.reason,
                };
                break;
              }
            }
            if (liveSafetySkip) {
              break;
            }
          }
          mutatedFields = true;
        }

        const urlBefore = page.url();
        const fieldBudgetMs = Math.max(
          100,
          Math.min(budgetMs, options.remainingBudgetMs()),
        );
        testedFields += 1;
        await locator.fill('autoqa-invalid-email', { timeout: fieldBudgetMs });
        await locator.blur({ timeout: fieldBudgetMs }).catch(() => undefined);
        await settleGuardedActivity(page, options.remainingBudgetMs, 60);

        if (hasGuardBlockedActivity(guardState)) {
          unexpectedSubmissionDetected = true;
          break;
        }
        if (page.url() !== urlBefore) {
          unexpectedUrlChanged = true;
          break;
        }

        const check = await evaluateInPage(
          page,
          ({ fieldSel, parentFormSel }) => {
            const inputEl = document.querySelector(fieldSel);
            const formEl = document.querySelector(parentFormSel);
            if (!(inputEl instanceof HTMLInputElement)) {
              return {
                found: false,
                nativeValid: true,
                typeMismatch: false,
                validationMessage: '',
                hasNovalidate: false,
                ariaInvalid: false,
                inlineErrorText: '',
              };
            }

            const hasNovalidate =
              formEl instanceof HTMLFormElement &&
              formEl.hasAttribute('novalidate');
            const ariaInvalid = inputEl.getAttribute('aria-invalid') === 'true';
            let inlineErrorText = '';
            if (formEl) {
              const errorNodes = Array.from(
                formEl.querySelectorAll(
                  '[role="alert"], .error, .invalid-feedback, .field-error, .validation-error, [aria-live="polite"], [aria-live="assertive"]',
                ),
              );
              for (const node of errorNodes) {
                const style = window.getComputedStyle(node);
                if (
                  style.display === 'none' ||
                  style.visibility === 'hidden' ||
                  Number.parseFloat(style.opacity) === 0
                ) {
                  continue;
                }
                const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
                if (text.length > 0) {
                  inlineErrorText = text;
                  break;
                }
              }
            }

            return {
              found: true,
              nativeValid: inputEl.validity.valid,
              typeMismatch: inputEl.validity.typeMismatch,
              validationMessage: (inputEl.validationMessage ?? '').trim(),
              hasNovalidate,
              ariaInvalid,
              inlineErrorText,
            };
          },
          { fieldSel: emailSelector, parentFormSel: formSelector },
        );

        if (!check.found) {
          continue;
        }

        const nativeRejected =
          !check.hasNovalidate &&
          !check.nativeValid &&
          check.typeMismatch &&
          check.validationMessage.length > 0;
        const customRejected =
          check.ariaInvalid || check.inlineErrorText.length > 0;

        if (nativeRejected || customRejected) {
          rejectedFields += 1;
          if (!sampleMessage) {
            sampleMessage = truncateMessage(
              check.validationMessage || check.inlineErrorText,
            );
          }
        } else if (!firstMissingSelector) {
          firstMissingSelector = emailSelector;
        }
      }

      if (liveSafetySkip) {
        const endedMs = Date.now();
        pendingResult = {
          ...entry.action,
          status: 'skipped',
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          durationMs: Math.max(0, endedMs - startedAtMs),
          message: liveSafetySkip.reason,
          failureReason: null,
          skipReasonCode: liveSafetySkip.reasonCode,
          evidence: {
            effectiveMethod: entry.effectiveMethod ?? entry.form.method,
          },
          screenshotFileName: null,
        };
      } else if (
        unexpectedSubmissionDetected ||
        hasGuardBlockedActivity(guardState)
      ) {
        const screenshotFileName = options.captureActionScreenshot
          ? await options.captureActionScreenshot(entry.action.actionId)
          : null;
        pendingResult = buildGuardedEmailFailure({
          action: entry.action,
          startedAt,
          startedAtMs,
          guardState,
          testedEmailFields: testedFields,
          effectiveMethod: entry.effectiveMethod ?? entry.form.method,
          screenshotFileName,
        });
      } else if (unexpectedUrlChanged) {
        const screenshotFileName = options.captureActionScreenshot
          ? await options.captureActionScreenshot(entry.action.actionId)
          : null;
        const endedMs = Date.now();
        pendingResult = {
          ...entry.action,
          status: 'failed',
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          durationMs: Math.max(0, endedMs - startedAtMs),
          message:
            'Non-submitting invalid-email check unexpectedly changed the page URL.',
          failureReason:
            'Filling and blurring an email input triggered a page URL transition instead of local field validation.',
          skipReasonCode: null,
          evidence: {
            ruleHint: 'FORM_VALIDATION_MUTATION_ATTEMPTED',
            testedEmailFields: testedFields,
            effectiveMethod: entry.effectiveMethod ?? entry.form.method,
            urlUnchanged: false,
          },
          screenshotFileName,
        };
      } else if (testedFields === 0) {
        const endedMs = Date.now();
        pendingResult = {
          ...entry.action,
          status: 'skipped',
          startedAt,
          endedAt: new Date(endedMs).toISOString(),
          durationMs: Math.max(0, endedMs - startedAtMs),
          message: 'Email fields were not visible at interaction time.',
          failureReason: null,
          skipReasonCode: 'ELEMENT_NOT_VISIBLE',
          evidence: {},
          screenshotFileName: null,
        };
      } else if (rejectedFields < testedFields) {
        const screenshotFileName = options.captureActionScreenshot
          ? await options.captureActionScreenshot(entry.action.actionId)
          : null;
        await settleGuardedActivity(page, options.remainingBudgetMs, 40);
        const endedMs = Date.now();
        pendingResult = hasGuardBlockedActivity(guardState)
          ? buildGuardedEmailFailure({
              action: entry.action,
              startedAt,
              startedAtMs,
              guardState,
              testedEmailFields: testedFields,
              effectiveMethod: entry.effectiveMethod ?? entry.form.method,
              screenshotFileName,
            })
          : {
              ...entry.action,
              status: 'failed',
              startedAt,
              endedAt: new Date(endedMs).toISOString(),
              durationMs: Math.max(0, endedMs - startedAtMs),
              message: `Email validation failed on ${testedFields - rejectedFields} of ${testedFields} field(s) for invalid email format.`,
              failureReason: entry.form.hasNovalidate
                ? `Form disables native validation (novalidate) and email field ${firstMissingSelector ?? ''} showed no aria-invalid or inline validation error for "autoqa-invalid-email".`
                : `Email field ${firstMissingSelector ?? ''} failed to report invalid typeMismatch/validationMessage for "autoqa-invalid-email".`,
              skipReasonCode: null,
              evidence: {
                ruleHint: 'FORM_EMAIL_VALIDATION_MISSING',
                testedEmailFields: testedFields,
                rejectedEmailFields: rejectedFields,
                hasNovalidate: entry.form.hasNovalidate,
                effectiveMethod: entry.effectiveMethod ?? entry.form.method,
                failingSelector: firstMissingSelector,
              },
              screenshotFileName,
            };
      } else {
        const screenshotFileName = options.captureActionScreenshot
          ? await options.captureActionScreenshot(entry.action.actionId)
          : null;
        await settleGuardedActivity(page, options.remainingBudgetMs, 40);
        const endedMs = Date.now();
        pendingResult = hasGuardBlockedActivity(guardState)
          ? buildGuardedEmailFailure({
              action: entry.action,
              startedAt,
              startedAtMs,
              guardState,
              testedEmailFields: testedFields,
              effectiveMethod: entry.effectiveMethod ?? entry.form.method,
              screenshotFileName,
            })
          : {
              ...entry.action,
              status: 'passed',
              startedAt,
              endedAt: new Date(endedMs).toISOString(),
              durationMs: Math.max(0, endedMs - startedAtMs),
              message: `Verified invalid email rejection across ${testedFields} email field(s).`,
              failureReason: null,
              skipReasonCode: null,
              evidence: {
                testedEmailFields: testedFields,
                rejectedEmailFields: rejectedFields,
                hasNovalidate: entry.form.hasNovalidate,
                effectiveMethod: entry.effectiveMethod ?? entry.form.method,
                sampleValidationMessage: sampleMessage || null,
              },
              screenshotFileName,
            };
      }
    }
  } catch (error) {
    const endedMs = Date.now();
    const timedOut = isTimeoutError(error);
    pendingResult = {
      ...entry.action,
      status: 'failed',
      startedAt,
      endedAt: new Date(endedMs).toISOString(),
      durationMs: Math.max(0, endedMs - startedAtMs),
      message: timedOut
        ? `Invalid email validation check timed out after ${budgetMs}ms.`
        : 'Invalid email validation check failed due to an unexpected interaction error.',
      failureReason: timedOut
        ? `Action exceeded timeout of ${budgetMs}ms.`
        : 'Form validation check failed due to an unexpected interaction error.',
      skipReasonCode: null,
      evidence: {
        ruleHint: timedOut
          ? 'FORM_INTERACTION_TIMEOUT'
          : 'FORM_EMAIL_VALIDATION_MISSING',
        timedOut,
      },
      screenshotFileName: null,
    };
  } finally {
    cleanupOutcome = await runCleanupInFinally({
      page,
      formSelector,
      mutatedFields,
      guardActivated,
      guardState,
      initialRawPageUrl,
      authorizedOrigin,
      remainingBudgetMs: options.remainingBudgetMs,
      setMutatingGuard: options.setMutatingGuard,
      getMainFrameId: options.getMainFrameId,
    });
  }

  if (
    hasGuardBlockedActivity(guardState) &&
    pendingResult.status !== 'failed'
  ) {
    pendingResult = buildGuardedEmailFailure({
      action: entry.action,
      startedAt,
      startedAtMs,
      guardState,
      testedEmailFields: testedFields,
      effectiveMethod: entry.effectiveMethod ?? entry.form.method,
      screenshotFileName: pendingResult.screenshotFileName ?? null,
    });
  }

  const successMessageAfterRestore =
    pendingResult.status === 'passed'
      ? `Verified invalid email rejection across ${testedFields} email field(s) and restored original state.`
      : undefined;

  return finalizeResultWithCleanup(
    pendingResult,
    cleanupOutcome,
    successMessageAfterRestore,
  );
}
