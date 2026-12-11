import net from 'node:net';
import {
  isBlockedHostname,
  isPublicRoutableIp,
  sanitizeUrlForLog,
  stripIpv6Brackets,
} from '../security/url-security.utils.js';
import type {
  ActionRiskLevel,
  InteractiveActionType,
  PlannedInteractiveAction,
} from '../types/contracts.js';
import type {
  InspectedForm,
  InspectedNavigationLink,
  InspectedStandaloneControl,
  InspectedSubmitControl,
  InteractivePageInspection,
} from './page-inspector.js';

export interface FormActionPlanEntry {
  action: PlannedInteractiveAction;
  form: InspectedForm;
  effectiveMethod?: string;
  skipReasonCode?: string;
  submitSelector?: string | null;
  emailFieldSelectors?: string[];
}

export interface NavigationActionPlanEntry {
  action: PlannedInteractiveAction;
  link: InspectedNavigationLink;
  resolvedUrl?: string;
  skipReasonCode?: string;
}

export interface ControlActionPlanEntry {
  action: PlannedInteractiveAction;
  control: InspectedStandaloneControl;
  skipReasonCode: string;
}

export interface InteractiveActionPlan {
  formActions: FormActionPlanEntry[];
  navigationActions: NavigationActionPlanEntry[];
  controlActions: ControlActionPlanEntry[];
  allActions: PlannedInteractiveAction[];
}

export interface PlanInteractiveActionsOptions {
  inspection: InteractivePageInspection;
  pageUrl: string;
  authorizedOrigin: string;
  maxFormsToTest: number;
  maxNavigationActions: number;
  actionTimeoutMs: number;
}

const PAYMENT_OR_ORDER_PATTERN =
  /\b(payment|pay[-_ ]?now|checkout|billing|credit[-_ ]?card|card[-_ ]?number|cvv|cvc|iban|stripe|paypal|place[-_ ]?order|submit[-_ ]?order|confirm[-_ ]?order|purchase|buy[-_ ]?now|order[-_ ]?total|wallet)\b/i;

const PAYMENT_AUTOCOMPLETE_TOKENS = new Set([
  'cc-name',
  'cc-given-name',
  'cc-additional-name',
  'cc-family-name',
  'cc-number',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'cc-csc',
  'cc-type',
  'transaction-currency',
  'transaction-amount',
]);

const ACCOUNT_DELETION_OR_IRREVERSIBLE_PATTERN =
  /\b(delete[-_ ]?account|remove[-_ ]?account|close[-_ ]?account|deactivate|terminate[-_ ]?account|delete[-_ ]?profile|erase[-_ ]?data|purge|cancel[-_ ]?subscription|unsubscribe|transfer[-_ ]?ownership|revoke[-_ ]?access|irreversible|destroy)\b/i;

const PASSWORD_CHANGE_OR_AUTH_PATTERN =
  /\b(change[-_ ]?password|update[-_ ]?password|reset[-_ ]?password|forgot[-_ ]?password|password[-_ ]?reset|current[-_ ]?password|new[-_ ]?password)\b/i;

const CONTACT_OR_EMAIL_SEND_PATTERN =
  /\b(contact|contact[-_ ]?us|send[-_ ]?email|send[-_ ]?message|enquiry|inquiry|support[-_ ]?request|email[-_ ]?us|reach[-_ ]?out|invite[-_ ]?team|invite[-_ ]?user|report[-_ ]?abuse)\b/i;

const DESTRUCTIVE_LINK_PATTERN =
  /(?:^|\/)(logout|log-out|signout|sign-out|delete|delete-account|remove-account|unsubscribe)(?:$|[/?#])/i;

export const FORM_DESTRUCTIVE_ROUTE_PATTERN =
  /(?:^|\/)(logout|log-out|signout|sign-out|delete|delete-account|remove-account|unsubscribe|destroy|purge|revoke|cancel-subscription)(?:$|[/?#])/i;

export const FORM_DESTRUCTIVE_QUERY_PATTERN =
  /[?&](?:action|cmd|command|op|operation|method|_method)=(?:delete|remove|logout|signout|destroy|purge|revoke|update|create|submit|save|approve|confirm|pay|checkout)(?:&|$)/i;

export function normalizeValidHttpOrigin(
  rawOrigin: string | null | undefined,
): string {
  if (typeof rawOrigin !== 'string') {
    return '';
  }
  const trimmed = rawOrigin.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    if (parsed.username !== '' || parsed.password !== '' || !parsed.hostname) {
      return '';
    }
    if (parsed.origin === 'null') {
      return '';
    }
    // Reject values that carry extra paths/query/hash when an origin string is expected.
    if (
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return '';
    }
    return parsed.origin;
  } catch {
    return '';
  }
}

export function isDestructiveFormActionUrl(parsedUrl: URL): boolean {
  return (
    FORM_DESTRUCTIVE_ROUTE_PATTERN.test(parsedUrl.pathname) ||
    FORM_DESTRUCTIVE_QUERY_PATTERN.test(parsedUrl.search)
  );
}

/**
 * Resolves the effective submission target for a form, applying the selected
 * submit control's `formtarget` override when present.
 */
export function resolveEffectiveFormTarget(
  form: Pick<InspectedForm, 'targetAttr'>,
  submitControl?: Pick<InspectedSubmitControl, 'formTarget'> | null,
): string {
  const rawSubmitTarget = submitControl?.formTarget;
  if (typeof rawSubmitTarget === 'string') {
    return rawSubmitTarget.trim().toLowerCase();
  }
  return typeof form.targetAttr === 'string'
    ? form.targetAttr.trim().toLowerCase()
    : '';
}

export function isSameWindowFormTarget(effectiveTarget: string): boolean {
  const normalized = effectiveTarget.trim().toLowerCase();
  return normalized === '' || normalized === '_self';
}

/**
 * Resolves the effective submission method for a form, applying the selected
 * submit control's `formmethod` override when present. Unknown or blank
 * attributes normalize to `'unknown'` rather than defaulting to `'post'`.
 */
export function resolveEffectiveFormMethod(
  form: Pick<InspectedForm, 'method'>,
  submitControl?: Pick<InspectedSubmitControl, 'formMethod'> | null,
): string {
  const rawSubmitMethod = submitControl?.formMethod;
  if (typeof rawSubmitMethod === 'string') {
    const normalizedSubmitMethod = rawSubmitMethod.trim().toLowerCase();
    return normalizedSubmitMethod.length > 0
      ? normalizedSubmitMethod
      : 'unknown';
  }

  const normalizedFormMethod =
    typeof form.method === 'string' ? form.method.trim().toLowerCase() : '';
  return normalizedFormMethod.length > 0 ? normalizedFormMethod : 'unknown';
}

function isPrivateOrBlockedUrl(parsed: URL): boolean {
  const host = stripIpv6Brackets(parsed.hostname);
  if (host.includes('%')) {
    return true;
  }
  if (isBlockedHostname(parsed.hostname)) {
    return true;
  }
  if (net.isIP(host) !== 0) {
    return !isPublicRoutableIp(host);
  }
  return false;
}

function classifyUrlAgainstOrigin(
  rawTarget: string,
  pageUrl: string,
  authorizedOrigin: string,
):
  | { kind: 'same-origin'; normalizedUrl: string; sanitizedUrl: string }
  | {
      kind: 'blocked' | 'external' | 'unsafe' | 'invalid';
      sanitizedUrl: string;
      reason: string;
      reasonCode: string;
    } {
  const trimmed = rawTarget.trim();
  const explicitScheme = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(trimmed);
  if (explicitScheme) {
    const scheme = explicitScheme[1]!.toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return {
        kind: 'unsafe',
        sanitizedUrl: `${scheme}:[REDACTED]`,
        reasonCode: 'UNSAFE_OR_NON_HTTP_SCHEME',
        reason: 'Skipped link or target with an unsupported non-HTTP(S) scheme.',
      };
    }
  }

  let resolved: URL;
  try {
    resolved = new URL(trimmed, pageUrl);
  } catch {
    return {
      kind: 'invalid',
      sanitizedUrl: sanitizeUrlForLog(trimmed),
      reasonCode: 'INVALID_URL',
      reason: 'Target URL could not be parsed as a valid URL.',
    };
  }

  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
    return {
      kind: 'unsafe',
      sanitizedUrl: sanitizeUrlForLog(resolved.toString()),
      reasonCode: 'UNSAFE_OR_NON_HTTP_SCHEME',
      reason: 'Skipped link or target with an unsupported non-HTTP(S) scheme.',
    };
  }

  if (resolved.username !== '' || resolved.password !== '') {
    return {
      kind: 'blocked',
      sanitizedUrl: sanitizeUrlForLog(resolved.toString()),
      reasonCode: 'SECURITY_BLOCKED',
      reason: 'Blocked target containing embedded credentials.',
    };
  }

  if (resolved.origin !== authorizedOrigin) {
    const sanitized = sanitizeUrlForLog(resolved.toString());
    if (isPrivateOrBlockedUrl(resolved)) {
      return {
        kind: 'blocked',
        sanitizedUrl: sanitized,
        reasonCode: 'SECURITY_BLOCKED',
        reason:
          'Blocked target pointing to localhost, private IP, loopback, or metadata address.',
      };
    }
    return {
      kind: 'external',
      sanitizedUrl: sanitized,
      reasonCode: 'EXTERNAL_ORIGIN',
      reason: 'Excluded external-origin target from interactive execution.',
    };
  }

  return {
    kind: 'same-origin',
    normalizedUrl: resolved.toString(),
    sanitizedUrl: sanitizeUrlForLog(resolved.toString()),
  };
}

function describeForm(form: InspectedForm): string {
  if (form.ariaLabel) {
    return `<form> "${form.ariaLabel}"`;
  }
  if (form.headingContext) {
    return `<form> (${form.headingContext})`;
  }
  if (form.idAttr) {
    return `<form#${form.idAttr}>`;
  }
  if (form.nameAttr) {
    return `<form[name="${form.nameAttr}"]>`;
  }
  return `<form#${form.formIndex + 1}>`;
}

function collectFormSemanticText(form: InspectedForm): string {
  const parts: Array<string | null | undefined> = [
    form.idAttr,
    form.nameAttr,
    form.classAttr,
    form.ariaLabel,
    form.dataTestId,
    form.headingContext,
    form.actionRaw,
  ];
  for (const field of form.fields) {
    parts.push(
      field.nameAttr,
      field.idAttr,
      field.accessibleLabel,
      field.placeholder,
      field.autocomplete,
    );
  }
  for (const submit of form.submitControls) {
    parts.push(submit.accessibleName, submit.formActionRaw);
  }
  return parts.filter(Boolean).join(' ');
}

function assessFormSafety(
  form: InspectedForm,
  pageUrl: string,
  authorizedOrigin: string,
):
  | { safe: true }
  | {
      safe: false;
      riskLevel: ActionRiskLevel;
      reasonCode: string;
      reason: string;
    } {
  const validOrigin = normalizeValidHttpOrigin(authorizedOrigin);
  if (!validOrigin) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'INVALID_AUTHORIZED_ORIGIN',
      reason:
        'Skipped form because authorized origin is missing or invalid.',
    };
  }

  const trimmedFormAction = form.actionRaw?.trim() ?? '';
  if (trimmedFormAction && !trimmedFormAction.startsWith('#')) {
    const actionCheck = classifyUrlAgainstOrigin(
      trimmedFormAction,
      pageUrl,
      validOrigin,
    );
    if (actionCheck.kind !== 'same-origin') {
      return {
        safe: false,
        riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
        reasonCode:
          actionCheck.kind === 'external'
            ? 'EXTERNAL_FORM_ACTION'
            : actionCheck.reasonCode,
        reason: `Skipped form because its action URL targets ${actionCheck.kind === 'external' ? 'an external origin' : 'an unsafe or non-same-origin destination'} (${actionCheck.sanitizedUrl}).`,
      };
    }
    const actionUrl = new URL(actionCheck.normalizedUrl);
    if (isDestructiveFormActionUrl(actionUrl)) {
      return {
        safe: false,
        riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
        reasonCode: 'IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED',
        reason: `Skipped form because its action route (${actionCheck.sanitizedUrl}) indicates logout, deletion, or state destruction.`,
      };
    }
  }

  for (const submit of form.submitControls) {
    const trimmedSubmitAction = submit.formActionRaw?.trim() ?? '';
    if (trimmedSubmitAction && !trimmedSubmitAction.startsWith('#')) {
      const submitActionCheck = classifyUrlAgainstOrigin(
        trimmedSubmitAction,
        pageUrl,
        validOrigin,
      );
      if (submitActionCheck.kind !== 'same-origin') {
        return {
          safe: false,
          riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
          reasonCode: 'EXTERNAL_FORM_ACTION',
          reason: `Skipped form because submit button formaction targets a non-same-origin or unsafe destination (${submitActionCheck.sanitizedUrl}).`,
        };
      }
      const submitActionUrl = new URL(submitActionCheck.normalizedUrl);
      if (isDestructiveFormActionUrl(submitActionUrl)) {
        return {
          safe: false,
          riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
          reasonCode: 'IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED',
          reason: `Skipped form because submit button formaction route (${submitActionCheck.sanitizedUrl}) indicates logout, deletion, or state destruction.`,
        };
      }
    }
  }

  const hasPasswordField = form.fields.some((field) => {
    const ac = (field.autocomplete ?? '').toLowerCase();
    return (
      field.inputType === 'password' ||
      ac.includes('current-password') ||
      ac.includes('new-password')
    );
  });
  if (hasPasswordField) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'PASSWORD_FORM_SKIPPED',
      reason:
        'Skipped form containing a password or credential input: AutoQA never collects passwords or submits authentication/password-change forms.',
    };
  }

  const hasPaymentAutocomplete = form.fields.some((field) => {
    if (!field.autocomplete) {
      return false;
    }
    return field.autocomplete
      .toLowerCase()
      .split(/\s+/)
      .some((token) => PAYMENT_AUTOCOMPLETE_TOKENS.has(token));
  });

  const semanticText = collectFormSemanticText(form);
  if (hasPaymentAutocomplete || PAYMENT_OR_ORDER_PATTERN.test(semanticText)) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'PAYMENT_OR_ORDER_FORM_SKIPPED',
      reason:
        'Skipped form classified as payment, billing, checkout, or order submission to prevent financial or transactional side effects.',
    };
  }

  if (ACCOUNT_DELETION_OR_IRREVERSIBLE_PATTERN.test(semanticText)) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED',
      reason:
        'Skipped form classified as account deletion or an irreversible account action.',
    };
  }

  if (PASSWORD_CHANGE_OR_AUTH_PATTERN.test(semanticText)) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'PASSWORD_CHANGE_FORM_SKIPPED',
      reason:
        'Skipped form classified as a password-change or credential-mutation flow.',
    };
  }

  if (CONTACT_OR_EMAIL_SEND_PATTERN.test(semanticText)) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'CONTACT_OR_EMAIL_FORM_SKIPPED',
      reason:
        'Skipped contact/email-sending form to avoid sending messages or external emails.',
    };
  }

  const hasFileInput =
    form.enctype === 'multipart/form-data' ||
    form.fields.some((field) => field.inputType === 'file');
  if (hasFileInput) {
    return {
      safe: false,
      riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
      reasonCode: 'FILE_UPLOAD_FORM_SKIPPED',
      reason:
        'Skipped multipart/file-upload form because file upload side effects cannot be safely verified.',
    };
  }

  if (!form.visible) {
    return {
      safe: false,
      riskLevel: 'READ_ONLY',
      reasonCode: 'ELEMENT_NOT_VISIBLE',
      reason: 'Skipped hidden form that is not visible to end users.',
    };
  }

  return { safe: true };
}

function buildAction(params: {
  actionId: string;
  actionType: InteractiveActionType;
  category: 'form' | 'navigation' | 'control';
  target: string;
  selector: string | null;
  targetDescription: string | null;
  riskLevel: ActionRiskLevel;
  reason: string;
  expectedOutcome: string;
  timeoutMs: number;
}): PlannedInteractiveAction {
  return {
    actionId: params.actionId,
    actionType: params.actionType,
    category: params.category,
    target: params.target,
    selector: params.selector,
    targetDescription: params.targetDescription,
    riskLevel: params.riskLevel,
    reason: params.reason,
    expectedOutcome: params.expectedOutcome,
    timeoutMs: params.timeoutMs,
  };
}

/**
 * Deterministically plans bounded, risk-classified interactive actions
 * for forms, internal navigation links, and unknown standalone controls.
 */
export function planInteractiveActions(
  options: PlanInteractiveActionsOptions,
): InteractiveActionPlan {
  const formActions: FormActionPlanEntry[] = [];
  const navigationActions: NavigationActionPlanEntry[] = [];
  const controlActions: ControlActionPlanEntry[] = [];

  let formActionSeq = 0;
  let formsTestedCount = 0;
  const testedSubmitSelectors = new Set<string>();

  for (const form of options.inspection.forms) {
    const formTarget = form.selector ?? `form#${form.formIndex + 1}`;
    const formDesc = describeForm(form);
    const safety = assessFormSafety(
      form,
      options.pageUrl,
      options.authorizedOrigin,
    );

    if (!safety.safe) {
      formActionSeq += 1;
      formActions.push({
        form,
        skipReasonCode: safety.reasonCode,
        action: buildAction({
          actionId: `act-form-${formActionSeq}`,
          actionType: 'skip_form_interaction',
          category: 'form',
          target: formTarget,
          selector: form.selector,
          targetDescription: formDesc,
          riskLevel: safety.riskLevel,
          reason: safety.reason,
          expectedOutcome:
            'Form interaction skipped safely without submitting sensitive or external state.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (formsTestedCount >= options.maxFormsToTest) {
      formActionSeq += 1;
      formActions.push({
        form,
        skipReasonCode: 'MAX_FORMS_LIMIT_REACHED',
        action: buildAction({
          actionId: `act-form-${formActionSeq}`,
          actionType: 'skip_form_interaction',
          category: 'form',
          target: formTarget,
          selector: form.selector,
          targetDescription: formDesc,
          riskLevel: 'READ_ONLY',
          reason: `Skipped because form testing limit (${options.maxFormsToTest}) was reached.`,
          expectedOutcome: 'Form testing stays bounded within configured limits.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    const visibleRequiredFields = form.fields.filter(
      (field) => field.visible && field.enabled && !field.readOnly && field.required,
    );
    const nativeValidatableRequiredFields = visibleRequiredFields.filter(
      (field) =>
        (field.nativeRequired ?? field.required) &&
        (field.willValidate ?? true),
    );
    const visibleEmailFields = form.fields.filter(
      (field) =>
        field.visible &&
        field.enabled &&
        !field.readOnly &&
        field.inputType === 'email' &&
        field.selector !== null,
    );
    const enabledSubmit = form.submitControls.find(
      (ctrl) => ctrl.visible && ctrl.enabled && ctrl.selector !== null,
    );
    const effectiveMethod = resolveEffectiveFormMethod(form, enabledSubmit);
    const effectiveTarget = resolveEffectiveFormTarget(form, enabledSubmit);

    if (visibleRequiredFields.length === 0 && visibleEmailFields.length === 0) {
      formActionSeq += 1;
      formActions.push({
        form,
        effectiveMethod,
        skipReasonCode:
          effectiveMethod !== 'get'
            ? 'FORM_BEHAVIOR_UNCERTAIN'
            : 'NO_VALIDATABLE_FIELDS',
        action: buildAction({
          actionId: `act-form-${formActionSeq}`,
          actionType: 'skip_form_interaction',
          category: 'form',
          target: formTarget,
          selector: form.selector,
          targetDescription: formDesc,
          riskLevel: effectiveMethod !== 'get' ? 'REVERSIBLE' : 'READ_ONLY',
          reason:
            effectiveMethod !== 'get'
              ? `Skipped ${effectiveMethod.toUpperCase()} form with no required or email constraints because submission behavior is uncertain.`
              : 'Skipped form because it contains no visible enabled required or email fields to validate.',
          expectedOutcome:
            'Uncertain or unannotated form is skipped rather than submitted blindly.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    let plannedForThisForm = false;

    if (visibleRequiredFields.length > 0) {
      const hasFormOrControlNoValidate =
        form.hasNovalidate || (enabledSubmit?.formNoValidate ?? false);

      if (!enabledSubmit) {
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'NO_SUBMIT_CONTROL',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'READ_ONLY',
            reason:
              'Skipped empty required-field submission because no visible enabled submit control was found.',
            expectedOutcome: 'Form skipped safely without unverified submit trigger.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else if (effectiveMethod === 'get') {
        const overriddenByControl =
          typeof enabledSubmit.formMethod === 'string' &&
          enabledSubmit.formMethod.trim().toLowerCase() === 'get' &&
          form.method.trim().toLowerCase() !== 'get';
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'GET_FORM_SUBMISSION_SKIPPED',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'REVERSIBLE',
            reason: overriddenByControl
              ? 'Skipped required-field submission because the selected submit control overrides the method to GET via formmethod="get", and GET submissions can trigger navigation or server-side side effects.'
              : 'Skipped required-field submission for GET form because AutoQA never automatically submits GET forms (GET endpoints can still trigger server-side state changes or navigation).',
            expectedOutcome:
              'GET form is not automatically submitted during required-field testing.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else if (effectiveMethod === 'dialog') {
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'DIALOG_FORM_SUBMISSION_SKIPPED',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'READ_ONLY',
            reason:
              'Skipped required-field submission for dialog form (effective method "dialog") because dialog forms close dialogs rather than performing standard HTTP validation flows.',
            expectedOutcome: 'Dialog form is skipped without altering modal state.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else if (effectiveMethod !== 'post') {
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'UNSUPPORTED_FORM_METHOD_SKIPPED',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'REVERSIBLE',
            reason:
              'Skipped required-field submission because the form method is unsupported; only guarded POST forms are eligible.',
            expectedOutcome:
              'Form with unknown or unsupported method is skipped safely.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else if (!isSameWindowFormTarget(effectiveTarget)) {
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'POPUP_TARGET_SKIPPED',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'READ_ONLY',
            reason:
              'Skipped target configured to open a popup or separate browsing context.',
            expectedOutcome: 'Form with popup/external target does not open additional windows.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else if (hasFormOrControlNoValidate) {
        const reasonDetail =
          form.hasNovalidate && enabledSubmit.formNoValidate
            ? 'novalidate and formnovalidate'
            : form.hasNovalidate
              ? 'novalidate'
              : 'formnovalidate';
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'REVERSIBLE',
            reason: `Skipped required-field submission on POST form with ${reasonDetail} because native browser constraint validation is disabled and server side effects are uncertain.`,
            expectedOutcome:
              'Unvalidated POST form submission is skipped to prevent unintended side effects.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else if (nativeValidatableRequiredFields.length === 0) {
        formActionSeq += 1;
        formActions.push({
          form,
          effectiveMethod,
          skipReasonCode: 'NON_NATIVE_REQUIRED_VALIDATION_SKIPPED',
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'skip_form_interaction',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'REVERSIBLE',
            reason:
              'Skipped POST required-field submission because required indicators (such as aria-required without HTML required, or non-validating controls) do not enforce native browser constraint validation.',
            expectedOutcome:
              'POST form without native HTML5 required enforcement is skipped safely.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      } else {
        plannedForThisForm = true;
        formActionSeq += 1;
        if (enabledSubmit.selector) {
          testedSubmitSelectors.add(enabledSubmit.selector);
        }
        formActions.push({
          form,
          effectiveMethod,
          submitSelector: enabledSubmit.selector,
          action: buildAction({
            actionId: `act-form-${formActionSeq}`,
            actionType: 'test_form_required_fields',
            category: 'form',
            target: formTarget,
            selector: form.selector,
            targetDescription: formDesc,
            riskLevel: 'REVERSIBLE',
            reason: `Guarded POST required-field validation check (${nativeValidatableRequiredFields.length} native required field(s), native validation active, same-origin, no destructive/external indicators, network submission guard active).`,
            expectedOutcome:
              'Submitting with empty required fields is blocked by browser native validation and exposes validation state/message without sending network requests.',
            timeoutMs: options.actionTimeoutMs,
          }),
        });
      }
    }

    if (visibleEmailFields.length > 0) {
      plannedForThisForm = true;
      formActionSeq += 1;
      const emailSelectors = visibleEmailFields
        .map((f) => f.selector)
        .filter((s): s is string => s !== null);
      formActions.push({
        form,
        effectiveMethod,
        emailFieldSelectors: emailSelectors,
        action: buildAction({
          actionId: `act-form-${formActionSeq}`,
          actionType: 'test_form_invalid_email',
          category: 'form',
          target: emailSelectors[0] ?? formTarget,
          selector: emailSelectors[0] ?? form.selector,
          targetDescription: `${formDesc} email validation`,
          riskLevel: 'REVERSIBLE',
          reason:
            'Controlled non-submitting invalid-email validation check using synthetic non-PII value under active request protection; original field state restored afterward.',
          expectedOutcome:
            'Email field reports invalid constraint state (typeMismatch/validationMessage or inline validation feedback) without submitting the form.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
    }

    if (plannedForThisForm) {
      formsTestedCount += 1;
    }
  }

  let parsedPageUrl: URL | null = null;
  try {
    parsedPageUrl = new URL(options.pageUrl);
  } catch {
    parsedPageUrl = null;
  }

  const seenCanonicalNavTargets = new Set<string>();
  let navActionSeq = 0;
  let plannedNavExecutions = 0;

  for (const link of options.inspection.navigationLinks) {
    const trimmedHref = link.rawHref.trim();
    const linkDesc = link.accessibleName
      ? `<a> "${link.accessibleName}"`
      : link.selector ?? `<a>`;

    if (!trimmedHref) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'EMPTY_HREF',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: link.selector ?? 'a[href=""]',
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason: 'Skipped link with an empty href attribute.',
          expectedOutcome: 'Empty link is excluded from navigation clicks.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (trimmedHref.startsWith('#')) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'FRAGMENT_ONLY',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: trimmedHref.slice(0, 120),
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason: 'Skipped same-document hash fragment link.',
          expectedOutcome: 'Fragment anchor link does not trigger page navigation.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    const urlCheck = classifyUrlAgainstOrigin(
      trimmedHref,
      options.pageUrl,
      options.authorizedOrigin,
    );
    if (urlCheck.kind !== 'same-origin') {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: urlCheck.reasonCode,
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: urlCheck.sanitizedUrl,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
          reason: urlCheck.reason,
          expectedOutcome:
            'External, private/localhost, or unsafe link is blocked from browser navigation.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    const resolvedUrlObj = new URL(urlCheck.normalizedUrl);
    if (
      parsedPageUrl &&
      resolvedUrlObj.origin === parsedPageUrl.origin &&
      resolvedUrlObj.pathname === parsedPageUrl.pathname &&
      resolvedUrlObj.search === parsedPageUrl.search &&
      resolvedUrlObj.hash !== ''
    ) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'FRAGMENT_ONLY',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: urlCheck.sanitizedUrl,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason: 'Skipped same-document hash fragment link.',
          expectedOutcome: 'Fragment anchor link does not trigger page navigation.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    resolvedUrlObj.hash = '';
    const canonicalUrl = resolvedUrlObj.toString();
    const sanitizedCanonical = sanitizeUrlForLog(canonicalUrl);

    if (
      parsedPageUrl &&
      resolvedUrlObj.origin === parsedPageUrl.origin &&
      resolvedUrlObj.pathname === parsedPageUrl.pathname &&
      resolvedUrlObj.search === parsedPageUrl.search
    ) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'SAME_PAGE_SELF_LINK',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: sanitizedCanonical,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason:
            'Target URL matches the current entry page; skipped redundant self-navigation.',
          expectedOutcome: 'Entry page stays loaded without redundant reload.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (
      (link.dataMethodAttr && link.dataMethodAttr !== 'get') ||
      DESTRUCTIVE_LINK_PATTERN.test(resolvedUrlObj.pathname) ||
      DESTRUCTIVE_LINK_PATTERN.test(link.accessibleName ?? '')
    ) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'DESTRUCTIVE_LINK_SKIPPED',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: sanitizedCanonical,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
          reason:
            'Skipped link whose route, data-method, or semantic pattern indicates logout, deletion, or state mutation.',
          expectedOutcome: 'Potentially mutating link is never clicked.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (link.hasDownloadAttr) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'DOWNLOAD_LINK_SKIPPED',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: sanitizedCanonical,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'REVERSIBLE',
          reason:
            'Skipped download link because worker disables browser downloads for safety.',
          expectedOutcome: 'No file download initiated.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (link.targetAttr === '_blank' || link.targetAttr === '_new') {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'POPUP_TARGET_SKIPPED',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: sanitizedCanonical,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason:
            'Skipped link with target="_blank" to honor single-page execution limit (WORKER_MAX_PAGES=1).',
          expectedOutcome: 'No popup window spawned.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (!link.visible || !link.selector) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'ELEMENT_NOT_VISIBLE',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: sanitizedCanonical,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason:
            'Skipped link because element is hidden or lacks a unique visible click selector.',
          expectedOutcome: 'Only visible user-clickable links are navigated.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    if (seenCanonicalNavTargets.has(canonicalUrl)) {
      continue;
    }
    seenCanonicalNavTargets.add(canonicalUrl);

    if (plannedNavExecutions >= options.maxNavigationActions) {
      navActionSeq += 1;
      navigationActions.push({
        link,
        skipReasonCode: 'MAX_NAVIGATION_LIMIT_REACHED',
        action: buildAction({
          actionId: `act-nav-${navActionSeq}`,
          actionType: 'skip_navigation_link',
          category: 'navigation',
          target: sanitizedCanonical,
          selector: link.selector,
          targetDescription: linkDesc,
          riskLevel: 'READ_ONLY',
          reason: `Skipped because interactive navigation action limit (${options.maxNavigationActions}) was reached.`,
          expectedOutcome: 'Navigation actions remain strictly bounded.',
          timeoutMs: options.actionTimeoutMs,
        }),
      });
      continue;
    }

    plannedNavExecutions += 1;
    navActionSeq += 1;
    navigationActions.push({
      link,
      resolvedUrl: canonicalUrl,
      action: buildAction({
        actionId: `act-nav-${navActionSeq}`,
        actionType: 'navigate_internal_link',
        category: 'navigation',
        target: sanitizedCanonical,
        selector: link.selector,
        targetDescription: linkDesc,
        riskLevel: 'READ_ONLY',
        reason:
          'Safe visible same-origin link verified against URL security policy and single-page limits.',
        expectedOutcome:
          'Clicking link loads a same-origin destination with HTTP status < 400 and visible page content.',
        timeoutMs: options.actionTimeoutMs,
      }),
    });
  }

  let controlSeq = 0;
  for (const control of options.inspection.standaloneControls) {
    if (control.selector && testedSubmitSelectors.has(control.selector)) {
      continue;
    }

    const controlText = [
      control.accessibleName,
      control.idAttr,
      control.classAttr,
      control.dataTestId,
    ]
      .filter(Boolean)
      .join(' ');
    const isDestructive =
      PAYMENT_OR_ORDER_PATTERN.test(controlText) ||
      ACCOUNT_DELETION_OR_IRREVERSIBLE_PATTERN.test(controlText) ||
      PASSWORD_CHANGE_OR_AUTH_PATTERN.test(controlText);

    controlSeq += 1;
    const desc = control.accessibleName
      ? `<${control.tagName}> "${control.accessibleName}"`
      : control.selector ?? `<${control.tagName}>`;
    controlActions.push({
      control,
      skipReasonCode: 'UNKNOWN_CONTROL_SKIPPED',
      action: buildAction({
        actionId: `act-ctrl-${controlSeq}`,
        actionType: 'skip_unknown_control',
        category: 'control',
        target: control.selector ?? `<${control.tagName}>`,
        selector: control.selector,
        targetDescription: desc,
        riskLevel: isDestructive ? 'DESTRUCTIVE_OR_EXTERNAL' : 'REVERSIBLE',
        reason:
          'Skipped standalone button control because its runtime behavior is unknown and never assumed safe based solely on its label.',
        expectedOutcome:
          'Unknown interactive controls are skipped without triggering unintended mutations.',
        timeoutMs: options.actionTimeoutMs,
      }),
    });
  }

  const allActions: PlannedInteractiveAction[] = [
    ...formActions.map((entry) => entry.action),
    ...navigationActions.map((entry) => entry.action),
    ...controlActions.map((entry) => entry.action),
  ];

  return {
    formActions,
    navigationActions,
    controlActions,
    allActions,
  };
}
