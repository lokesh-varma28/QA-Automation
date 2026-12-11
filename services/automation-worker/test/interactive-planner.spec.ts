import { describe, expect, it } from 'vitest';
import {
  planInteractiveActions,
  resolveEffectiveFormMethod,
  resolveEffectiveFormTarget,
} from '../src/interactive/action-planner.js';
import type {
  InspectedForm,
  InspectedNavigationLink,
  InteractivePageInspection,
} from '../src/interactive/page-inspector.js';

function makeForm(overrides: Partial<InspectedForm> = {}): InspectedForm {
  return {
    formIndex: 0,
    selector: '#demo-form',
    visible: true,
    actionRaw: null,
    method: 'get',
    enctype: null,
    hasNovalidate: false,
    hasOnsubmitAttribute: false,
    idAttr: 'demo-form',
    nameAttr: null,
    classAttr: null,
    ariaLabel: null,
    dataTestId: null,
    headingContext: null,
    fields: [],
    submitControls: [
      {
        selector: '#submit-btn',
        tagName: 'button',
        accessibleName: 'Submit',
        visible: true,
        enabled: true,
        formActionRaw: null,
        formMethod: null,
        formNoValidate: false,
      },
    ],
    ...overrides,
  };
}

function makeField(
  overrides: Partial<InspectedForm['fields'][number]> = {},
): InspectedForm['fields'][number] {
  return {
    selector: '#field-1',
    tagName: 'input',
    inputType: 'text',
    nameAttr: 'field1',
    idAttr: 'field-1',
    autocomplete: null,
    accessibleLabel: 'Field 1',
    placeholder: null,
    required: true,
    nativeRequired: true,
    willValidate: true,
    visible: true,
    enabled: true,
    readOnly: false,
    ...overrides,
  };
}

function makeLink(
  overrides: Partial<InspectedNavigationLink> = {},
): InspectedNavigationLink {
  return {
    linkIndex: 0,
    selector: 'a[href="/about"]',
    rawHref: '/about',
    accessibleName: 'About',
    visible: true,
    targetAttr: null,
    hasDownloadAttr: false,
    relAttr: null,
    dataMethodAttr: null,
    hasOnclickAttr: false,
    ...overrides,
  };
}

describe('Structured Action Planner (unit tests)', () => {
  it('plans guarded POST form validation checks with full typed metadata and skips destructive/external forms even with innocent button labels', () => {
    const inspection: InteractivePageInspection = {
      forms: [
        makeForm({
          formIndex: 0,
          selector: '#safe-newsletter-prefs',
          idAttr: 'prefs-form',
          method: 'post',
          fields: [
            makeField({
              selector: '#pref-name',
              nameAttr: 'displayName',
              idAttr: 'pref-name',
              accessibleLabel: 'Display Name',
            }),
            makeField({
              selector: '#pref-email',
              inputType: 'email',
              nameAttr: 'notifyEmail',
              idAttr: 'pref-email',
              accessibleLabel: 'Notification Email',
            }),
          ],
          submitControls: [
            {
              selector: '#pref-submit',
              tagName: 'button',
              accessibleName: 'Check Preferences',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: null,
              formNoValidate: false,
            },
          ],
        }),
        // Payment form with innocent "Continue" button label -> MUST NOT trust label alone!
        makeForm({
          formIndex: 1,
          selector: '#card-form',
          idAttr: 'step-2',
          method: 'post',
          fields: [
            makeField({
              selector: '#cc',
              nameAttr: 'cardNumber',
              idAttr: 'cc',
              autocomplete: 'cc-number',
              accessibleLabel: 'Card Number',
            }),
          ],
          submitControls: [
            {
              selector: '#continue-btn',
              tagName: 'button',
              accessibleName: 'Continue',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: null,
              formNoValidate: false,
            },
          ],
        }),
        // Password form
        makeForm({
          formIndex: 2,
          selector: '#pw-form',
          idAttr: 'pw-form',
          method: 'post',
          fields: [
            makeField({
              selector: '#pwd',
              inputType: 'password',
              nameAttr: 'password',
              idAttr: 'pwd',
              autocomplete: 'current-password',
              accessibleLabel: 'Password',
            }),
          ],
        }),
        // Contact email form
        makeForm({
          formIndex: 3,
          selector: '#contact-us-form',
          idAttr: 'contact-us-form',
          method: 'post',
          fields: [
            makeField({
              selector: '#msg',
              tagName: 'textarea',
              inputType: 'textarea',
              nameAttr: 'message',
              idAttr: 'msg',
              accessibleLabel: 'Message',
            }),
          ],
        }),
        // Account deletion form with innocent "Confirm" button
        makeForm({
          formIndex: 4,
          selector: '#delete-account-form',
          idAttr: 'delete-account-form',
          method: 'post',
          fields: [
            makeField({
              selector: '#confirm-text',
              nameAttr: 'confirm',
              idAttr: 'confirm-text',
              accessibleLabel: 'Type CONFIRM',
            }),
          ],
          submitControls: [
            {
              selector: '#confirm-btn',
              tagName: 'button',
              accessibleName: 'Confirm',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: null,
              formNoValidate: false,
            },
          ],
        }),
        // Uncertain POST form with novalidate and no constraints
        makeForm({
          formIndex: 5,
          selector: '#uncertain-post',
          idAttr: 'uncertain-post',
          method: 'post',
          hasNovalidate: true,
          fields: [
            makeField({
              selector: '#note',
              nameAttr: 'note',
              idAttr: 'note',
              accessibleLabel: 'Note',
              required: false,
              nativeRequired: false,
            }),
          ],
        }),
      ],
      navigationLinks: [],
      standaloneControls: [
        {
          controlIndex: 0,
          selector: '#standalone-btn',
          tagName: 'button',
          accessibleName: 'Safe Looking Button',
          idAttr: 'standalone-btn',
          classAttr: null,
          dataTestId: null,
          visible: true,
          enabled: true,
        },
      ],
    };

    const plan = planInteractiveActions({
      inspection,
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      maxFormsToTest: 5,
      maxNavigationActions: 5,
      actionTimeoutMs: 4000,
    });

    // Safe POST form with native validation produces required + invalid-email REVERSIBLE actions
    expect(plan.formActions[0]?.action).toMatchObject({
      actionType: 'test_form_required_fields',
      riskLevel: 'REVERSIBLE',
      target: '#safe-newsletter-prefs',
      timeoutMs: 4000,
    });
    expect(plan.formActions[1]?.action).toMatchObject({
      actionType: 'test_form_invalid_email',
      riskLevel: 'REVERSIBLE',
      target: '#pref-email',
      timeoutMs: 4000,
    });

    // All required metadata fields exist on every planned action
    for (const action of plan.allActions) {
      expect(action.actionId).toBeTruthy();
      expect(action.actionType).toBeTruthy();
      expect(action.target).toBeTruthy();
      expect(['READ_ONLY', 'REVERSIBLE', 'DESTRUCTIVE_OR_EXTERNAL']).toContain(
        action.riskLevel,
      );
      expect(action.reason.length).toBeGreaterThan(10);
      expect(action.expectedOutcome.length).toBeGreaterThan(10);
      expect(action.timeoutMs).toBe(4000);
    }

    // Payment, password, contact, deletion forms classified DESTRUCTIVE_OR_EXTERNAL and skipped
    const skippedForms = plan.formActions.filter(
      (f) => f.action.actionType === 'skip_form_interaction',
    );
    expect(skippedForms.map((f) => f.skipReasonCode)).toEqual([
      'PAYMENT_OR_ORDER_FORM_SKIPPED',
      'PASSWORD_FORM_SKIPPED',
      'CONTACT_OR_EMAIL_FORM_SKIPPED',
      'IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED',
      'FORM_BEHAVIOR_UNCERTAIN',
    ]);
    expect(skippedForms[0]?.action.riskLevel).toBe('DESTRUCTIVE_OR_EXTERNAL');
    expect(skippedForms[1]?.action.riskLevel).toBe('DESTRUCTIVE_OR_EXTERNAL');
    expect(skippedForms[2]?.action.riskLevel).toBe('DESTRUCTIVE_OR_EXTERNAL');
    expect(skippedForms[3]?.action.riskLevel).toBe('DESTRUCTIVE_OR_EXTERNAL');

    // Standalone unknown control is skipped, never assumed safe by label
    expect(plan.controlActions).toHaveLength(1);
    expect(plan.controlActions[0]?.action.actionType).toBe(
      'skip_unknown_control',
    );
    expect(plan.controlActions[0]?.skipReasonCode).toBe(
      'UNKNOWN_CONTROL_SKIPPED',
    );
  });

  it('resolves effective form method accurately and enforces GET, dialog, unsupported, novalidate, formnovalidate, and formmethod safety rules', () => {
    expect(
      resolveEffectiveFormMethod(
        { method: 'get' },
        { formMethod: null },
      ),
    ).toBe('get');
    expect(
      resolveEffectiveFormMethod(
        { method: 'post' },
        { formMethod: 'get' },
      ),
    ).toBe('get');
    expect(
      resolveEffectiveFormMethod(
        { method: 'get' },
        { formMethod: 'post' },
      ),
    ).toBe('post');
    expect(
      resolveEffectiveFormMethod(
        { method: 'post' },
        { formMethod: '' },
      ),
    ).toBe('unknown');

    const inspection: InteractivePageInspection = {
      forms: [
        // 1. GET form with required field + email field -> required submission skipped, invalid-email non-submitting check kept
        makeForm({
          formIndex: 0,
          selector: '#get-form',
          idAttr: 'get-form',
          method: 'get',
          fields: [
            makeField({ selector: '#get-name', idAttr: 'get-name' }),
            makeField({
              selector: '#get-email',
              idAttr: 'get-email',
              inputType: 'email',
              nameAttr: 'email',
            }),
          ],
        }),
        // 2. POST form with native validation -> eligible for guarded validation
        makeForm({
          formIndex: 1,
          selector: '#post-native',
          idAttr: 'post-native',
          method: 'post',
          fields: [makeField({ selector: '#post-name', idAttr: 'post-name' })],
        }),
        // 3. POST form with novalidate -> submission skipped
        makeForm({
          formIndex: 2,
          selector: '#post-novalidate',
          idAttr: 'post-novalidate',
          method: 'post',
          hasNovalidate: true,
          fields: [makeField({ selector: '#nv-name', idAttr: 'nv-name' })],
        }),
        // 4. POST form with formnovalidate -> submission skipped
        makeForm({
          formIndex: 3,
          selector: '#post-formnovalidate',
          idAttr: 'post-formnovalidate',
          method: 'post',
          fields: [makeField({ selector: '#fnv-name', idAttr: 'fnv-name' })],
          submitControls: [
            {
              selector: '#fnv-btn',
              tagName: 'button',
              accessibleName: 'Save',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: null,
              formNoValidate: true,
            },
          ],
        }),
        // 5. POST form with submit button formmethod="get" -> submission skipped
        makeForm({
          formIndex: 4,
          selector: '#post-formmethod-get',
          idAttr: 'post-formmethod-get',
          method: 'post',
          fields: [makeField({ selector: '#pmg-name', idAttr: 'pmg-name' })],
          submitControls: [
            {
              selector: '#pmg-btn',
              tagName: 'button',
              accessibleName: 'Save',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: 'get',
              formNoValidate: false,
            },
          ],
        }),
        // 6a. GET form with safe submit button formmethod="post" -> eligible for guarded validation
        makeForm({
          formIndex: 5,
          selector: '#get-formmethod-post-safe',
          idAttr: 'get-formmethod-post-safe',
          method: 'get',
          fields: [makeField({ selector: '#gmp-name', idAttr: 'gmp-name' })],
          submitControls: [
            {
              selector: '#gmp-btn',
              tagName: 'button',
              accessibleName: 'Apply Preferences',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: 'post',
              formNoValidate: false,
            },
          ],
        }),
        // 6b. GET form with formmethod="post" + external formaction -> still skipped by safety checks
        makeForm({
          formIndex: 6,
          selector: '#get-formmethod-post-ext',
          idAttr: 'get-formmethod-post-ext',
          method: 'get',
          fields: [makeField({ selector: '#gmp-ext', idAttr: 'gmp-ext' })],
          submitControls: [
            {
              selector: '#gmp-ext-btn',
              tagName: 'button',
              accessibleName: 'Continue',
              visible: true,
              enabled: true,
              formActionRaw: 'https://external.example.org/collect',
              formMethod: 'post',
              formNoValidate: false,
            },
          ],
        }),
        // 6c. GET form with formmethod="post" + formnovalidate -> skipped
        makeForm({
          formIndex: 7,
          selector: '#get-formmethod-post-fnv',
          idAttr: 'get-formmethod-post-fnv',
          method: 'get',
          fields: [makeField({ selector: '#gmp-fnv', idAttr: 'gmp-fnv' })],
          submitControls: [
            {
              selector: '#gmp-fnv-btn',
              tagName: 'button',
              accessibleName: 'Continue',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: 'post',
              formNoValidate: true,
            },
          ],
        }),
        // 7a. Dialog form -> submission skipped
        makeForm({
          formIndex: 8,
          selector: '#dialog-form',
          idAttr: 'dialog-form',
          method: 'dialog',
          fields: [makeField({ selector: '#dlg-name', idAttr: 'dlg-name' })],
        }),
        // 7b. Unknown/unsupported effective method -> submission skipped
        makeForm({
          formIndex: 9,
          selector: '#put-form',
          idAttr: 'put-form',
          method: 'put',
          fields: [makeField({ selector: '#put-name', idAttr: 'put-name' })],
        }),
        // 8. POST form with aria-required only (no native required) -> submission skipped
        makeForm({
          formIndex: 10,
          selector: '#aria-only-post',
          idAttr: 'aria-only-post',
          method: 'post',
          fields: [
            makeField({
              selector: '#aria-name',
              idAttr: 'aria-name',
              required: true,
              nativeRequired: false,
              willValidate: true,
            }),
          ],
        }),
      ],
      navigationLinks: [],
      standaloneControls: [],
    };

    const plan = planInteractiveActions({
      inspection,
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      maxFormsToTest: 10,
      maxNavigationActions: 5,
      actionTimeoutMs: 4000,
    });

    const byTarget = new Map<string, typeof plan.formActions>();
    for (const entry of plan.formActions) {
      const key = entry.form.selector ?? '';
      const existing = byTarget.get(key) ?? [];
      existing.push(entry);
      byTarget.set(key, existing);
    }

    // 1. GET form skips submission, keeps non-submitting email validation
    expect(byTarget.get('#get-form')?.map((e) => e.action.actionType)).toEqual([
      'skip_form_interaction',
      'test_form_invalid_email',
    ]);
    expect(byTarget.get('#get-form')?.[0]?.skipReasonCode).toBe(
      'GET_FORM_SUBMISSION_SKIPPED',
    );

    // 2. POST native validation -> eligible
    expect(byTarget.get('#post-native')?.[0]?.action.actionType).toBe(
      'test_form_required_fields',
    );
    expect(byTarget.get('#post-native')?.[0]?.effectiveMethod).toBe('post');

    // 3. POST novalidate -> skipped
    expect(byTarget.get('#post-novalidate')?.[0]).toMatchObject({
      skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
      action: { actionType: 'skip_form_interaction' },
    });

    // 4. POST formnovalidate -> skipped
    expect(byTarget.get('#post-formnovalidate')?.[0]).toMatchObject({
      skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
      action: { actionType: 'skip_form_interaction' },
    });

    // 5. POST + formmethod="get" -> skipped
    expect(byTarget.get('#post-formmethod-get')?.[0]).toMatchObject({
      skipReasonCode: 'GET_FORM_SUBMISSION_SKIPPED',
      effectiveMethod: 'get',
      action: { actionType: 'skip_form_interaction' },
    });

    // 6a. GET + formmethod="post" (safe + native) -> eligible
    expect(byTarget.get('#get-formmethod-post-safe')?.[0]).toMatchObject({
      effectiveMethod: 'post',
      submitSelector: '#gmp-btn',
      action: { actionType: 'test_form_required_fields' },
    });

    // 6b & 6c. GET + formmethod="post" retains external formaction & formnovalidate restrictions
    expect(byTarget.get('#get-formmethod-post-ext')?.[0]).toMatchObject({
      skipReasonCode: 'EXTERNAL_FORM_ACTION',
      action: {
        actionType: 'skip_form_interaction',
        riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      },
    });
    expect(byTarget.get('#get-formmethod-post-fnv')?.[0]).toMatchObject({
      skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
      action: { actionType: 'skip_form_interaction' },
    });

    // 7a. Dialog form -> skipped
    expect(byTarget.get('#dialog-form')?.[0]).toMatchObject({
      skipReasonCode: 'DIALOG_FORM_SUBMISSION_SKIPPED',
      action: { actionType: 'skip_form_interaction' },
    });

    // 7b. Unsupported method -> skipped
    expect(byTarget.get('#put-form')?.[0]).toMatchObject({
      skipReasonCode: 'UNSUPPORTED_FORM_METHOD_SKIPPED',
      action: { actionType: 'skip_form_interaction' },
    });

    // 8. aria-required only -> skipped
    expect(byTarget.get('#aria-only-post')?.[0]).toMatchObject({
      skipReasonCode: 'NON_NATIVE_REQUIRED_VALIDATION_SKIPPED',
      action: { actionType: 'skip_form_interaction' },
    });
  });

  it('plans READ_ONLY same-origin links and skips external, localhost, private IP, metadata, unsafe, destructive, and over-limit links', () => {
    const inspection: InteractivePageInspection = {
      forms: [],
      standaloneControls: [],
      navigationLinks: [
        makeLink({ linkIndex: 0, rawHref: '/docs', selector: 'a[href="/docs"]', accessibleName: 'Docs' }),
        makeLink({ linkIndex: 1, rawHref: '/pricing', selector: 'a[href="/pricing"]', accessibleName: 'Pricing' }),
        makeLink({ linkIndex: 2, rawHref: '/extra', selector: 'a[href="/extra"]', accessibleName: 'Extra' }),
        makeLink({ linkIndex: 3, rawHref: 'https://external.example.org/out', selector: 'a.ext' }),
        makeLink({ linkIndex: 4, rawHref: 'http://localhost:4000/admin', selector: 'a.loc' }),
        makeLink({ linkIndex: 5, rawHref: 'http://169.254.169.254/latest/meta-data/', selector: 'a.imds' }),
        makeLink({ linkIndex: 6, rawHref: 'http://10.0.0.5/internal', selector: 'a.priv' }),
        makeLink({ linkIndex: 7, rawHref: 'javascript:alert(1)', selector: 'a.js' }),
        makeLink({ linkIndex: 8, rawHref: '/logout', selector: 'a.logout', accessibleName: 'Log out' }),
        makeLink({ linkIndex: 9, rawHref: '/guide', selector: 'a.blank', targetAttr: '_blank' }),
        makeLink({ linkIndex: 10, rawHref: '/report.pdf', selector: 'a.dl', hasDownloadAttr: true }),
      ],
    };

    const plan = planInteractiveActions({
      inspection,
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      maxFormsToTest: 5,
      maxNavigationActions: 2,
      actionTimeoutMs: 3000,
    });

    const executableNavs = plan.navigationActions.filter(
      (n) => n.action.actionType === 'navigate_internal_link',
    );
    expect(executableNavs).toHaveLength(2);
    expect(executableNavs.map((n) => n.action.target)).toEqual([
      'https://example.com/docs',
      'https://example.com/pricing',
    ]);
    expect(executableNavs.every((n) => n.action.riskLevel === 'READ_ONLY')).toBe(
      true,
    );

    const skippedCodes = plan.navigationActions
      .filter((n) => n.action.actionType === 'skip_navigation_link')
      .map((n) => n.skipReasonCode);

    expect(skippedCodes).toEqual([
      'MAX_NAVIGATION_LIMIT_REACHED',
      'EXTERNAL_ORIGIN',
      'SECURITY_BLOCKED',
      'SECURITY_BLOCKED',
      'SECURITY_BLOCKED',
      'UNSAFE_OR_NON_HTTP_SCHEME',
      'DESTRUCTIVE_LINK_SKIPPED',
      'POPUP_TARGET_SKIPPED',
      'DOWNLOAD_LINK_SKIPPED',
    ]);
  });

  it('handles <form target> and submit formtarget conservatively and fails closed when authorizedOrigin is empty or invalid', () => {
    expect(
      resolveEffectiveFormTarget({ targetAttr: '_blank' }, { formTarget: null }),
    ).toBe('_blank');
    expect(
      resolveEffectiveFormTarget(
        { targetAttr: '_blank' },
        { formTarget: '_self' },
      ),
    ).toBe('_self');
    expect(
      resolveEffectiveFormTarget(
        { targetAttr: null },
        { formTarget: '_blank' },
      ),
    ).toBe('_blank');

    const inspection: InteractivePageInspection = {
      forms: [
        makeForm({
          formIndex: 0,
          selector: '#blank-form',
          idAttr: 'blank-form',
          method: 'post',
          targetAttr: '_blank',
          fields: [makeField({ selector: '#bf-name', idAttr: 'bf-name' })],
        }),
        makeForm({
          formIndex: 1,
          selector: '#formtarget-blank-form',
          idAttr: 'formtarget-blank-form',
          method: 'post',
          fields: [makeField({ selector: '#ftb-name', idAttr: 'ftb-name' })],
          submitControls: [
            {
              selector: '#ftb-btn',
              tagName: 'button',
              accessibleName: 'Save',
              visible: true,
              enabled: true,
              formActionRaw: null,
              formMethod: null,
              formTarget: '_blank',
              formNoValidate: false,
            },
          ],
        }),
        makeForm({
          formIndex: 2,
          selector: '#destructive-query-form',
          idAttr: 'destructive-query-form',
          method: 'post',
          actionRaw: '/account?action=delete',
          fields: [makeField({ selector: '#dq-name', idAttr: 'dq-name' })],
        }),
      ],
      navigationLinks: [],
      standaloneControls: [],
    };

    const plan = planInteractiveActions({
      inspection,
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      maxFormsToTest: 5,
      maxNavigationActions: 5,
      actionTimeoutMs: 4000,
    });

    expect(plan.formActions.map((f) => f.skipReasonCode)).toEqual([
      'POPUP_TARGET_SKIPPED',
      'POPUP_TARGET_SKIPPED',
      'IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED',
    ]);

    const invalidOriginPlan = planInteractiveActions({
      inspection: {
        forms: [
          makeForm({
            formIndex: 0,
            selector: '#safe-looking-form',
            method: 'post',
            actionRaw: null,
            fields: [makeField()],
          }),
        ],
        navigationLinks: [],
        standaloneControls: [],
      },
      pageUrl: 'https://example.com/',
      authorizedOrigin: '',
      maxFormsToTest: 5,
      maxNavigationActions: 5,
      actionTimeoutMs: 4000,
    });

    expect(invalidOriginPlan.formActions[0]?.skipReasonCode).toBe(
      'INVALID_AUTHORIZED_ORIGIN',
    );
  });
});
