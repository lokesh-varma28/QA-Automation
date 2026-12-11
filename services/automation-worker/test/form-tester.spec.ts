import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { FormActionPlanEntry } from '../src/interactive/action-planner.js';
import {
  createInactiveMutatingGuard,
  evaluateFormRequestGuard,
  executeFormValidationAction,
  isSafeSameOriginFormTarget,
  resolveAuthorizedOrigin,
  restoreFormFields,
  type MutatingRequestGuardState,
} from '../src/interactive/form-tester.js';

function makeEmailActionEntry(): FormActionPlanEntry {
  return {
    action: {
      actionId: 'act-form-1',
      actionType: 'test_form_invalid_email',
      category: 'form',
      target: '#email',
      selector: '#email',
      targetDescription: '<form#demo> email validation',
      riskLevel: 'REVERSIBLE',
      reason: 'Non-submitting invalid email check',
      expectedOutcome: 'Email field rejects invalid input',
      timeoutMs: 3000,
    },
    effectiveMethod: 'post',
    emailFieldSelectors: ['#email'],
    form: {
      formIndex: 0,
      selector: '#demo',
      visible: true,
      actionRaw: '/submit',
      method: 'post',
      enctype: null,
      hasNovalidate: false,
      hasOnsubmitAttribute: false,
      idAttr: 'demo',
      nameAttr: null,
      classAttr: null,
      ariaLabel: null,
      dataTestId: null,
      headingContext: null,
      fields: [
        {
          selector: '#email',
          tagName: 'input',
          inputType: 'email',
          nameAttr: 'email',
          idAttr: 'email',
          autocomplete: null,
          accessibleLabel: 'Email',
          placeholder: null,
          required: true,
          nativeRequired: true,
          willValidate: true,
          visible: true,
          enabled: true,
          readOnly: false,
        },
      ],
      submitControls: [],
    },
  };
}

describe('Form Tester Request Guard & Cleanup Honesty (unit tests)', () => {
  it('blocks mutating methods, cross-origin requests, navigations, fetch/xhr, and state-changing GET patterns during active form checks', () => {
    const inactive = createInactiveMutatingGuard('https://example.com');
    expect(
      evaluateFormRequestGuard({
        guard: inactive,
        reqUrl: 'https://example.com/api/save',
        reqMethod: 'POST',
        resourceType: 'fetch',
        isNavigationRequest: false,
      }).blocked,
    ).toBe(false);

    const active: MutatingRequestGuardState = {
      active: true,
      authorizedOrigin: 'https://example.com',
      blockedMethods: [],
      blockedRequests: [],
    };

    // Mutating HTTP methods blocked
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const decision = evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://example.com/api/save',
        reqMethod: method,
        resourceType: 'fetch',
        isNavigationRequest: false,
      });
      expect(decision.blocked).toBe(true);
      expect(decision.isMethodMutation).toBe(true);
    }

    // Cross-origin GET blocked
    expect(
      evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://tracker.other.example/pixel.png',
        reqMethod: 'GET',
        resourceType: 'image',
        isNavigationRequest: false,
      }),
    ).toMatchObject({
      blocked: true,
      abortCode: 'accessdenied',
    });

    // Same-origin GET navigation blocked (GET form submissions / window.location redirects)
    expect(
      evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://example.com/search?q=1',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
      }).blocked,
    ).toBe(true);

    // Same-origin GET xhr/fetch/beacon/websocket blocked
    for (const resourceType of [
      'fetch',
      'xhr',
      'eventsource',
      'websocket',
      'ping',
      'other',
    ]) {
      expect(
        evaluateFormRequestGuard({
          guard: active,
          reqUrl: 'https://example.com/api/mutate?step=1',
          reqMethod: 'GET',
          resourceType,
          isNavigationRequest: false,
        }).blocked,
      ).toBe(true);
    }

    // Potentially mutating GET routes/query actions blocked even on image/script
    expect(
      evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://example.com/logout',
        reqMethod: 'GET',
        resourceType: 'image',
        isNavigationRequest: false,
      }).blocked,
    ).toBe(true);
    expect(
      evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://example.com/item?action=delete',
        reqMethod: 'GET',
        resourceType: 'image',
        isNavigationRequest: false,
      }).blocked,
    ).toBe(true);

    // Benign same-origin passive assets remain permitted
    expect(
      evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://example.com/assets/app.css',
        reqMethod: 'GET',
        resourceType: 'stylesheet',
        isNavigationRequest: false,
      }).blocked,
    ).toBe(false);
    expect(
      evaluateFormRequestGuard({
        guard: active,
        reqUrl: 'https://example.com/favicon.ico',
        reqMethod: 'GET',
        resourceType: 'other',
        isNavigationRequest: false,
      }).blocked,
    ).toBe(false);
  });

  it('never silently claims restoration succeeded when restoreFormFields fails in finally', async () => {
    let evaluateCall = 0;
    let guardTransitions: boolean[] = [];

    const mockPage = {
      url: () => 'https://example.com/form',
      waitForTimeout: async () => undefined,
      locator: () => ({
        first: () => ({
          isVisible: async () => true,
          fill: async () => undefined,
          blur: async () => undefined,
        }),
      }),
      evaluate: async () => {
        evaluateCall += 1;
        if (evaluateCall === 1) {
          // snapshotFormFields
          return { found: true, snapshottedFieldCount: 1 };
        }
        if (evaluateCall === 2) {
          // email validation evaluation
          return {
            found: true,
            nativeValid: false,
            typeMismatch: true,
            validationMessage: 'Please enter an email address.',
            hasNovalidate: false,
            ariaInvalid: false,
            inlineErrorText: '',
          };
        }
        // restoreFormFields in finally -> simulate target form detached before cleanup
        return {
          formFound: false,
          hasSnapshot: false,
          restoredFieldCount: 0,
          mismatchCount: 0,
        };
      },
    } as unknown as Page;

    const result = await executeFormValidationAction({
      page: mockPage,
      entry: makeEmailActionEntry(),
      initialRawPageUrl: 'https://example.com/form',
      sanitizedPageUrl: 'https://example.com/form',
      authorizedOrigin: 'https://example.com',
      remainingBudgetMs: () => 4000,
      setMutatingGuard: (guard) => {
        guardTransitions.push(guard.active);
      },
    });

    expect(guardTransitions).toEqual([true, false]);
    expect(result.status).toBe('passed');
    expect(result.evidence.stateRestored).toBe(false);
    expect(result.evidence.restorationError).toMatch(/detached/i);
    expect(result.message).not.toContain('and restored original state');
    expect(result.message).toMatch(/could not be verified as restored/i);
  });

  it('reports restoration failure when restoreFormFields throws during cleanup', async () => {
    const failingPage = {
      evaluate: async () => {
        throw new Error('Execution context was destroyed');
      },
    } as unknown as Page;

    const result = await restoreFormFields(failingPage, '#demo');
    expect(result.attempted).toBe(true);
    expect(result.restored).toBe(false);
    expect(result.error).toContain('Execution context was destroyed');
  });

  it('fails closed in evaluateFormRequestGuard, resolveAuthorizedOrigin, and isSafeSameOriginFormTarget when authorizedOrigin is empty or invalid', () => {
    expect(resolveAuthorizedOrigin('', 'https://example.com/form')).toBe('');
    expect(resolveAuthorizedOrigin('   ', 'https://example.com/form')).toBe('');
    expect(
      resolveAuthorizedOrigin('not-a-origin', 'https://example.com/form'),
    ).toBe('');
    expect(
      resolveAuthorizedOrigin('https://example.com/extra-path', 'https://example.com/form'),
    ).toBe('');
    expect(resolveAuthorizedOrigin(undefined, 'about:blank')).toBe('');
    expect(
      resolveAuthorizedOrigin(undefined, 'https://example.com/form'),
    ).toBe('https://example.com');

    for (const badOrigin of ['', '   ', 'null', 'not-an-origin', 'ftp://example.com']) {
      expect(
        evaluateFormRequestGuard({
          guard: {
            active: true,
            authorizedOrigin: badOrigin,
            blockedMethods: [],
            blockedRequests: [],
          },
          reqUrl: 'https://example.com/assets/app.css',
          reqMethod: 'GET',
          resourceType: 'stylesheet',
          isNavigationRequest: false,
        }),
      ).toMatchObject({
        blocked: true,
        abortCode: 'accessdenied',
      });

      expect(
        isSafeSameOriginFormTarget('', 'https://example.com/form', badOrigin),
      ).toBe(false);
      expect(
        isSafeSameOriginFormTarget('#local', 'https://example.com/form', badOrigin),
      ).toBe(false);
    }

    // Blocks ws://, wss://, beacon, and popup even on same host
    for (const [reqUrl, resourceType] of [
      ['ws://example.com/ws', 'websocket'],
      ['wss://example.com/ws', 'websocket'],
      ['https://example.com/beacon', 'beacon'],
      ['https://example.com/popup', 'popup'],
    ] as const) {
      expect(
        evaluateFormRequestGuard({
          guard: {
            active: true,
            authorizedOrigin: 'https://example.com',
            blockedMethods: [],
            blockedRequests: [],
          },
          reqUrl,
          reqMethod: 'GET',
          resourceType,
          isNavigationRequest: false,
        }).blocked,
      ).toBe(true);
    }
  });

  it('skips without mutating when authorizedOrigin is missing or invalid in executeFormValidationAction', async () => {
    let evaluateCalls = 0;
    const mockPage = {
      url: () => 'https://example.com/form',
      evaluate: async () => {
        evaluateCalls += 1;
        return null;
      },
    } as unknown as Page;

    const result = await executeFormValidationAction({
      page: mockPage,
      entry: makeEmailActionEntry(),
      initialRawPageUrl: 'https://example.com/form',
      sanitizedPageUrl: 'https://example.com/form',
      authorizedOrigin: '',
      remainingBudgetMs: () => 4000,
      setMutatingGuard: () => undefined,
    });

    expect(result.status).toBe('skipped');
    expect(result.skipReasonCode).toBe('INVALID_AUTHORIZED_ORIGIN');
    expect(evaluateCalls).toBe(0);
  });

  it('never reports passed if a blocked request occurs during cleanup and always deactivates guard', async () => {
    let evaluateCall = 0;
    let activeGuard: MutatingRequestGuardState | null = null;
    const guardTransitions: boolean[] = [];

    const mockPage = {
      url: () => 'https://example.com/form',
      waitForTimeout: async () => undefined,
      locator: () => ({
        first: () => ({
          isVisible: async () => true,
          fill: async () => undefined,
          blur: async () => undefined,
        }),
      }),
      evaluate: async () => {
        evaluateCall += 1;
        if (evaluateCall === 1) {
          return { found: true, snapshottedFieldCount: 1 };
        }
        if (evaluateCall === 2) {
          return {
            found: true,
            nativeValid: false,
            typeMismatch: true,
            validationMessage: 'Please enter an email address.',
            hasNovalidate: false,
            ariaInvalid: false,
            inlineErrorText: '',
          };
        }
        // Simulate cleanup restoration event firing an unsafe request while guard is still active!
        if (activeGuard?.active) {
          activeGuard.blockedRequests.push({
            method: 'POST',
            resourceType: 'fetch',
            reason: 'Blocked async request triggered during cleanup restoration.',
          });
        }
        return {
          formFound: true,
          hasSnapshot: true,
          restoredFieldCount: 1,
          mismatchCount: 0,
        };
      },
    } as unknown as Page;

    const result = await executeFormValidationAction({
      page: mockPage,
      entry: makeEmailActionEntry(),
      initialRawPageUrl: 'https://example.com/form',
      sanitizedPageUrl: 'https://example.com/form',
      authorizedOrigin: 'https://example.com',
      remainingBudgetMs: () => 4000,
      setMutatingGuard: (guard) => {
        activeGuard = guard;
        guardTransitions.push(guard.active);
      },
    });

    expect(guardTransitions).toEqual([true, false]);
    expect(result.status).toBe('failed');
    expect(result.evidence.ruleHint).toBe('FORM_VALIDATION_MUTATION_ATTEMPTED');
    expect(result.evidence.stateRestored).toBe(true);
  });

  it('enforces single-use, main-frame-only, non-page-initiated checks on restoreAuthorization', () => {
    const baseGuard: MutatingRequestGuardState = {
      active: true,
      authorizedOrigin: 'https://example.com',
      blockedMethods: [],
      blockedRequests: [],
      restoreAuthorization: {
        normalizedHttpUrl: 'https://example.com/form',
        sourceUrl: 'about:blank',
        frameId: 'test-frame-id',
        inFlight: true,
        consumed: false,
      },
    };

    // Allows worker-initiated main-frame GET restoration when inFlight && !consumed
    expect(
      evaluateFormRequestGuard({
        guard: baseGuard,
        reqUrl: 'https://example.com/form',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
        isMainFrameNavigation: true,
        isPageInitiatedNavigation: false,
      }),
    ).toMatchObject({ blocked: false, isAuthorizedRestore: true });

    // Rejects when isMainFrameNavigation is omitted (undefined) or false
    expect(
      evaluateFormRequestGuard({
        guard: baseGuard,
        reqUrl: 'https://example.com/form',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
      }).blocked,
    ).toBe(true);
    expect(
      evaluateFormRequestGuard({
        guard: baseGuard,
        reqUrl: 'https://example.com/form',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
        isMainFrameNavigation: false,
        isPageInitiatedNavigation: false,
      }).blocked,
    ).toBe(true);

    // Rejects page-initiated navigation to the exact same URL
    expect(
      evaluateFormRequestGuard({
        guard: baseGuard,
        reqUrl: 'https://example.com/form',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
        isMainFrameNavigation: true,
        isPageInitiatedNavigation: true,
      }).blocked,
    ).toBe(true);

    // Rejects when already consumed or not in flight
    expect(
      evaluateFormRequestGuard({
        guard: {
          ...baseGuard,
          restoreAuthorization: {
            normalizedHttpUrl: 'https://example.com/form',
            sourceUrl: 'about:blank',
            frameId: 'test-frame-id',
            inFlight: true,
            consumed: true,
          },
        },
        reqUrl: 'https://example.com/form',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
        isMainFrameNavigation: true,
        isPageInitiatedNavigation: false,
      }).blocked,
    ).toBe(true);
    expect(
      evaluateFormRequestGuard({
        guard: {
          ...baseGuard,
          restoreAuthorization: {
            normalizedHttpUrl: 'https://example.com/form',
            sourceUrl: 'about:blank',
            frameId: 'test-frame-id',
            inFlight: false,
            consumed: false,
          },
        },
        reqUrl: 'https://example.com/form',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
        isMainFrameNavigation: true,
        isPageInitiatedNavigation: false,
      }).blocked,
    ).toBe(true);

    // Rejects destructive restoration URLs
    expect(
      evaluateFormRequestGuard({
        guard: {
          ...baseGuard,
          restoreAuthorization: {
            normalizedHttpUrl: 'https://example.com/logout',
            sourceUrl: 'about:blank',
            frameId: 'test-frame-id',
            inFlight: true,
            consumed: false,
          },
        },
        reqUrl: 'https://example.com/logout',
        reqMethod: 'GET',
        resourceType: 'document',
        isNavigationRequest: true,
        isMainFrameNavigation: true,
        isPageInitiatedNavigation: false,
      }).blocked,
    ).toBe(true);
  });
});
