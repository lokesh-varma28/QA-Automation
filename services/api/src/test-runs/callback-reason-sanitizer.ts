import {
  BLOCKED_REQUEST_CATEGORIES,
  type BlockedRequestCategory,
  type CoverageReport,
  type DomInventorySummary,
  type ExecutionBlockedRequest,
  type ExecutionResult,
  type InteractiveActionResult,
  type InteractiveTestingSummary,
  type SkippedCheck,
} from './test-runs.types.js';

export const GENERIC_SKIP_REASON_CODE = 'UNKNOWN_SKIP_REASON';
export const GENERIC_SKIP_REASON_MESSAGE =
  'Check was skipped for an unspecified reason.';
export const GENERIC_DOM_INVENTORY_SKIP_REASON =
  'DOM discovery was skipped.';
export const GENERIC_INTERACTIVE_SKIP_REASON =
  'Interactive testing was skipped.';
export const GENERIC_BLOCKED_REQUEST_REASON =
  'Request blocked by AutoQA security policy.';
export const GENERIC_ACTION_FAILURE_REASON =
  'Interactive action failed due to an internal error.';
export const GENERIC_ACTION_REASON =
  'Interactive action executed under worker safety constraints.';

export const GENERIC_COVERAGE_REASON_CODE =
  'UNKNOWN_COVERAGE_REASON';

export const ALLOWED_COVERAGE_REASON_CODES: ReadonlySet<string> =
  new Set([
    'NO_RELEVANT_STEPS',
    'SOME_STEPS_SKIPPED',
    'DOM_DISCOVERY_UNAVAILABLE',
    'DOM_DISCOVERY_SKIPPED',
    'DOM_DISCOVERY_PARTIAL',
    'LINK_CHECK_UNAVAILABLE',
    'SOME_LINKS_SKIPPED',
    'PERFORMANCE_NOT_IMPLEMENTED',
    'RESPONSIVENESS_NOT_IMPLEMENTED',
    'INTERACTIVE_TESTING_UNAVAILABLE',
    'INTERACTIVE_TESTING_SKIPPED',
    'SOME_ACTIONS_SKIPPED',
    'INTERACTIVE_TESTING_PARTIAL',
    'CHECKOUT_FLOW_NOT_IMPLEMENTED',
  ]);

export const SKIP_REASON_MESSAGES: Readonly<Record<string, string>> = {
  WEB_WORKER_UNSUPPORTED:
    'Dedicated Workers and SharedWorkers are blocked in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.',
  EXECUTION_BUDGET_EXHAUSTED:
    'Check was skipped because remaining execution timeout budget was insufficient.',
  INTERACTIVE_EXECUTION_ERROR:
    'Interactive testing was skipped due to an internal execution error.',
  DISCOVERY_ERROR:
    'DOM discovery was skipped due to an internal inspection error.',
  NAVIGATION_HTTP_ERROR:
    'DOM discovery was skipped because navigation returned an HTTP error status or no status.',
  EXECUTION_TIMEOUT:
    'Check was skipped because browser execution timed out.',
  EXECUTION_SECURITY_BLOCKED:
    'Check was skipped due to security policy.',
  NO_NAVIGATION_STEP:
    'DOM discovery was skipped because the plan did not execute a navigate step.',
  NAVIGATION_FAILED:
    'DOM discovery was skipped because page navigation failed or did not complete.',
  INVALID_BASE_URL:
    'Could not parse base page URL for internal link verification.',
  EMPTY_HREF: 'Skipped link with an empty href attribute.',
  FRAGMENT_ONLY: 'Skipped same-document hash fragment link.',
  UNSAFE_OR_NON_HTTP_SCHEME:
    'Skipped link or target with an unsupported non-HTTP(S) scheme.',
  INVALID_URL: 'Target URL could not be parsed as a valid URL.',
  SECURITY_BLOCKED: 'Blocked target due to URL security policy.',
  EXTERNAL_ORIGIN:
    'Excluded external-origin target from same-origin verification.',
  EXTERNAL_DOMAIN: 'Excluded external-domain target from verification.',
  MAX_LINKS_LIMIT_REACHED:
    'Skipped because the internal link verification limit was reached.',
  REDIRECT_LIMIT_EXCEEDED:
    'Skipped because the internal link redirect limit was exceeded.',
  UNSAFE_REDIRECT_BLOCKED:
    'Blocked redirect destination due to security policy.',
  EXTERNAL_REDIRECT:
    'Internal link redirected to an external origin and was not followed.',
  LINK_CHECK_TIMEOUT: 'Internal link verification timed out.',
  LINK_CHECK_NETWORK_ERROR:
    'Internal link verification failed due to a network transport error.',
  INVALID_AUTHORIZED_ORIGIN:
    'Skipped check because authorized origin is missing or invalid.',
  EXTERNAL_FORM_ACTION:
    'Skipped form because its action URL targets an external or unsafe origin.',
  IRREVERSIBLE_OR_ACCOUNT_FORM_SKIPPED:
    'Skipped form classified as logout, account deletion, or irreversible state mutation.',
  PASSWORD_FORM_SKIPPED:
    'Skipped form containing a password or credential input.',
  PAYMENT_OR_ORDER_FORM_SKIPPED:
    'Skipped form classified as payment, billing, checkout, or order submission.',
  PASSWORD_CHANGE_FORM_SKIPPED:
    'Skipped form classified as a password-change or credential-mutation flow.',
  CONTACT_OR_EMAIL_FORM_SKIPPED:
    'Skipped contact or email-sending form to avoid unintended external messages.',
  FILE_UPLOAD_FORM_SKIPPED:
    'Skipped multipart or file-upload form because file upload side effects cannot be safely verified.',
  ELEMENT_NOT_VISIBLE: 'Skipped hidden or non-visible element.',
  MAX_FORMS_LIMIT_REACHED:
    'Skipped because the form testing limit was reached.',
  FORM_BEHAVIOR_UNCERTAIN:
    'Skipped form with no required or email constraints because submission behavior is uncertain.',
  NO_VALIDATABLE_FIELDS:
    'Skipped form because it contains no visible enabled required or email fields to validate.',
  NO_SUBMIT_CONTROL:
    'Skipped required-field submission because no visible enabled submit control was found.',
  GET_FORM_SUBMISSION_SKIPPED:
    'Skipped required-field submission for GET form because AutoQA does not automatically submit GET forms.',
  DIALOG_FORM_SUBMISSION_SKIPPED:
    'Skipped required-field submission for dialog form.',
  UNSUPPORTED_FORM_METHOD_SKIPPED:
    'Skipped required-field submission because the form method is unsupported; only guarded POST forms are eligible.',
  POPUP_TARGET_SKIPPED:
    'Skipped target configured to open a popup or separate browsing context.',
  NOVALIDATE_FORM_SUBMISSION_SKIPPED:
    'Skipped required-field submission because native browser constraint validation is disabled.',
  NON_NATIVE_REQUIRED_VALIDATION_SKIPPED:
    'Skipped POST required-field submission because fields do not enforce native HTML5 constraint validation.',
  SAME_PAGE_SELF_LINK:
    'Skipped redundant navigation targeting the current entry page.',
  DESTRUCTIVE_LINK_SKIPPED:
    'Skipped link whose route or semantic pattern indicates logout, deletion, or state mutation.',
  DOWNLOAD_LINK_SKIPPED:
    'Skipped download link because worker disables browser downloads for safety.',
  MAX_NAVIGATION_LIMIT_REACHED:
    'Skipped because the interactive navigation action limit was reached.',
  UNKNOWN_CONTROL_SKIPPED:
    'Skipped standalone control because its runtime behavior is unknown and cannot be assumed safe.',
  FORM_SKIPPED: 'Form interaction check was skipped.',
  NAVIGATION_SKIPPED: 'Navigation check was skipped.',
  SELECTOR_UNAVAILABLE:
    'Skipped check because target selector or URL was unavailable.',
  ENTRY_URL_RESTORE_FAILED:
    'Skipped check because entry page URL could not be restored.',
  ELEMENT_DETACHED:
    'Skipped check because target element was detached or disabled.',
  SENSITIVE_OR_UPLOAD_CONTROL_DETECTED:
    'Skipped form because live form contains password or file-upload controls.',
  [GENERIC_SKIP_REASON_CODE]: GENERIC_SKIP_REASON_MESSAGE,
};

export const ALLOWED_SKIP_REASON_CODES: ReadonlySet<string> = new Set(
  Object.keys(SKIP_REASON_MESSAGES),
);

const ALLOWED_DOM_SKIP_REASONS: ReadonlySet<string> = new Set([
  'DOM discovery was skipped because remaining execution timeout budget was insufficient.',
  'DOM discovery was skipped due to an internal inspection error.',
  'DOM discovery was skipped because navigation did not return an HTTP status.',
  'DOM discovery was skipped because browser execution timed out.',
  'DOM discovery was skipped due to security policy.',
  'DOM discovery was skipped because page navigation failed.',
  'DOM discovery was skipped because the plan did not execute a navigate step.',
  'DOM discovery was skipped because navigation did not complete.',
  GENERIC_DOM_INVENTORY_SKIP_REASON,
]);

const DOM_HTTP_ERROR_SKIP_REASON_REGEX =
  /^DOM discovery was skipped because navigation returned HTTP [45]\d{2}\.$/;

const NAVIGATION_HTTP_ERROR_CHECK_REASON_REGEX =
  /^DOM discovery was skipped because navigation (?:did not return an HTTP status|returned HTTP [45]\d{2})\.$/;

const ALLOWED_INTERACTIVE_SKIP_REASONS: ReadonlySet<string> = new Set([
  'Interactive testing was skipped because remaining execution timeout budget was insufficient.',
  'Interactive testing was skipped due to an internal execution error.',
  'Interactive testing was skipped because browser execution timed out.',
  'Interactive testing was skipped due to security policy.',
  'Interactive testing was skipped because page navigation failed.',
  'Interactive testing was skipped because the plan did not execute a navigate step.',
  'Interactive testing was skipped because discovery or navigation did not complete.',
  GENERIC_INTERACTIVE_SKIP_REASON,
]);

const INTERACTIVE_HTTP_ERROR_SKIP_REASON_REGEX =
  /^Interactive testing was skipped because entry navigation returned HTTP [45]\d{2}\.$/;

const ALLOWED_BLOCKED_REQUEST_STATIC_REASONS: ReadonlySet<string> = new Set([
  'PAGE_LIMIT_EXCEEDED',
  'Target URL must not contain an IPv6 zone identifier.',
  'Target URL must not target localhost, internal, or metadata hostnames.',
  'Target URL must not target loopback, private network, link-local, or reserved IP addresses.',
  'Target URL must contain a valid public domain name or public IP address.',
  'Target hostname could not be resolved to a public IP address.',
  'Target hostname did not resolve to any IP address.',
  'Target hostname resolved to a disallowed private, loopback, link-local, or reserved IP address.',
  'Redirect destination must be a string.',
  'Redirect destination is empty or exceeds maximum URL length.',
  'Redirect destination contains invalid characters.',
  'Redirect destination is not a valid URL.',
  'Redirect destination must use the http:// or https:// protocol.',
  'Redirect downgrade from https:// to http:// is not allowed.',
  'Target URL must be a string.',
  'Target URL is required.',
  'Target URL contains invalid whitespace, control characters, or backslashes.',
  'Target URL must include an explicit protocol scheme.',
  'Target URL must not contain embedded credentials.',
  'Target URL must include a valid host.',
  'Redirect destination failed security policy.',
  'Request destination failed security policy.',
  'Internal link failed URL security policy.',
  'WebSocket destination failed security policy.',
  'Destination failed URL security policy.',
  'Destination URL failed security policy.',
  'Unsafe frame navigation detected.',
  'Blocked AudioWorklet module loading in AutoQA secure execution mode; AudioWorklet requests bypass Playwright route interception.',
  'Blocked CSS.paintWorklet module loading in AutoQA secure execution mode; PaintWorklet requests bypass Playwright route interception.',
  'Blocked SharedWorker creation in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.',
  'Blocked Dedicated Worker creation in AutoQA secure execution mode because Worker WebSockets bypass Playwright WebSocket route interception; Worker-dependent website functionality is unsupported.',
  'Blocked Worker creation via Content-Security-Policy worker-src policy; Worker-dependent website functionality is unsupported.',
  'Blocked unexpected Dedicated Worker creation in AutoQA secure execution mode; Worker-dependent website functionality is unsupported.',
  'Form validation safety guard blocked request because authorized origin is missing or invalid.',
  'Form validation safety guard blocked request with an unparseable target URL.',
  'Form validation safety guard blocked AudioWorklet module loading.',
  'Form validation safety guard blocked CSS.paintWorklet module loading.',
  'Form validation safety guard blocked popup page creation (PAGE_LIMIT_EXCEEDED).',
  'Form validation safety guard blocked audioworklet module request.',
  'Form validation safety guard blocked paintworklet module request.',
  GENERIC_BLOCKED_REQUEST_REASON,
]);

const ALLOWED_BLOCKED_REQUEST_PATTERNS: ReadonlyArray<RegExp> = [
  /^Request limit of \d{1,6} exceeded\.$/,
  /^(?:Internal link )?[Rr]edirect limit of \d{1,4} hops exceeded\.$/,
  /^Target URL must be at most \d{1,6} characters\.$/,
  /^Only (?:http:|https:|ws:|wss:)(?: and (?:http:|https:|ws:|wss:))* URLs are supported\.$/,
  /^Target URL must be a valid (?:http:|https:|ws:|wss:)(?: or (?:http:|https:|ws:|wss:))* URL\.$/,
  /^Blocked (?:worker|sharedworker) script request \([^)\s]+\) in AutoQA secure execution mode; Worker-dependent website functionality is unsupported\.$/,
  /^Blocked (?:audioworklet|paintworklet) module request \([^)\s]+\) in AutoQA secure execution mode; Worklet module loading bypasses Playwright route interception\.$/,
  /^Form validation safety guard blocked mutating [A-Z_]{1,20} request\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked [A-Z_]{1,20} request(?: \(PAGE_LIMIT_EXCEEDED\))?\.?(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked (?:cross-origin |outgoing )?WebSocket (?:connection|message|request) to [^\s()<>'"]{1,320}\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked non-HTTP\(S\) request \([^)\s]{1,320}\)\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked cross-origin [A-Z]{1,16} request to [^\s()<>'"]{1,320}\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked navigation from unexpected frame \(expected frame [a-zA-Z0-9._:-]{1,128}, got [a-zA-Z0-9._:-]{1,128}\)\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked navigation from unexpected source \(expected about:blank, got [^\s()<>'"]{1,320}\)\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked [A-Z]{1,16} (?:popup|navigation) request \([^)\s]{1,320}\) during non-submitting validation test\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked [A-Z]{1,16} [a-z]{1,24} request \([^)\s]{1,320}\) because GET requests during form validation can cause server-side state changes\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked potentially state-changing [A-Z]{1,16} request \([^)\s]{1,320}\)\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Form validation safety guard blocked redirect to [^\s()<>'"]{1,320}\.(?: \(PAGE_LIMIT_EXCEEDED\))?$/,
  /^Interactive navigation blocked (?:cross-origin request|external-origin redirect|cross-origin WebSocket request) to [^\s()<>'"]{1,320}\.$/,
  /^Interactive navigation blocked popup page creation \(PAGE_LIMIT_EXCEEDED\)\.$/,
];

const UNSAFE_REASON_PATTERNS: ReadonlyArray<RegExp> = [
  /\bat\s+[^\s]+\s*\([^)]*:\d+(?::\d+)?\)/,
  /\bat\s+(?:Object|Module|Function|async)\./,
  /\bTraceback\b/i,
  /\bstack\s*trace\b/i,
  /[A-Za-z]:\\[^\s]+/,
  /(?:^|[\s('"`:])\/(?:Users|home|etc|var|srv|opt|app|root|tmp|proc|sys|dev|usr)\/[^\s'")]*/,
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|mssql|sqlserver|oracle|sqlite|cockroachdb):\/\//i,
  /[a-zA-Z][a-zA-Z\d+\-.]*:\/\/[^\s/@:]+:[^\s/@]*@/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/i,
  /\b(?:x-api-key|x-auth-token|x-autoqa-worker-secret|authorization|cookie|set-cookie|DATABASE_URL|DIRECT_URL|SUPABASE_[A-Z0-9_]+|NVIDIA_API_KEY|WORKER_SHARED_SECRET|SECRET_KEY|API_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PASSWORD)\b\s*[:=]/i,
  /[?&](?:token|access_token|id_token|refresh_token|api_key|apikey|secret|password|passwd|pwd|auth_key|access_key|private_key|session|session_id|sid|jwt|bearer|signature|sig|credential|credentials)=(?!REDACTED(?:&|$|\s|\)|\.))[^\s&'")]*/i,
  /\b[A-Za-z0-9_]*Error\s*:/,
  /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EACCES|ENOENT|EPERM|ETIMEDOUT|EAI_AGAIN)\b/,
  /"(?:stack|trace|password|secret|token|connectionString)"\s*:/i,
  /<\s*(?:!doctype|html|body|script)\b/i,
];

function hasControlOrNewlineCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}

function hasUnsafeReasonContent(value: string, maxLength = 500): boolean {
  if (value.length > maxLength || hasControlOrNewlineCharacters(value)) {
    return true;
  }
  return UNSAFE_REASON_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Normalizes a skip reason code against the worker/API allowlist without
 * logging or retaining arbitrary unknown codes.
 */
export function sanitizeSkipReasonCode(rawCode: unknown): string {
  if (typeof rawCode !== 'string') {
    return GENERIC_SKIP_REASON_CODE;
  }
  const trimmed = rawCode.trim();
  if (ALLOWED_SKIP_REASON_CODES.has(trimmed)) {
    return trimmed;
  }
  return GENERIC_SKIP_REASON_CODE;
}

/**
 * Resolves a safe predefined skip reason for a known or fallback skip reason code.
 */
export function getSafeSkipReasonMessage(
  reasonCode: string,
  rawReason?: unknown,
): string {
  const safeCode = sanitizeSkipReasonCode(reasonCode);
  if (
    safeCode === 'NAVIGATION_HTTP_ERROR' &&
    typeof rawReason === 'string' &&
    NAVIGATION_HTTP_ERROR_CHECK_REASON_REGEX.test(rawReason.trim())
  ) {
    return rawReason.trim();
  }
  return SKIP_REASON_MESSAGES[safeCode] ?? GENERIC_SKIP_REASON_MESSAGE;
}

/**
 * Sanitizes `domInventory.skipReason` to allowlisted predefined strings.
 */
export function sanitizeDomInventorySkipReason(
  status: DomInventorySummary['status'],
  rawSkipReason: unknown,
): string | null {
  if (status !== 'skipped') {
    return null;
  }
  if (typeof rawSkipReason !== 'string') {
    return GENERIC_DOM_INVENTORY_SKIP_REASON;
  }
  const trimmed = rawSkipReason.trim();
  if (!trimmed) {
    return GENERIC_DOM_INVENTORY_SKIP_REASON;
  }
  if (
    ALLOWED_DOM_SKIP_REASONS.has(trimmed) ||
    DOM_HTTP_ERROR_SKIP_REASON_REGEX.test(trimmed)
  ) {
    return trimmed;
  }
  if (
    trimmed.startsWith('DOM discovery skipped due to inspection error:') ||
    trimmed.startsWith('DOM discovery was skipped due to inspection error:')
  ) {
    return SKIP_REASON_MESSAGES.DISCOVERY_ERROR;
  }
  if (trimmed.startsWith('DOM discovery was skipped due to security policy:')) {
    return 'DOM discovery was skipped due to security policy.';
  }
  return GENERIC_DOM_INVENTORY_SKIP_REASON;
}

/**
 * Sanitizes `interactiveTesting.skipReason` to allowlisted predefined strings.
 */
export function sanitizeInteractiveTestingSkipReason(
  status: InteractiveTestingSummary['status'],
  rawSkipReason: unknown,
): string | null {
  if (status !== 'skipped') {
    return null;
  }
  if (typeof rawSkipReason !== 'string') {
    return GENERIC_INTERACTIVE_SKIP_REASON;
  }
  const trimmed = rawSkipReason.trim();
  if (!trimmed) {
    return GENERIC_INTERACTIVE_SKIP_REASON;
  }
  if (
    ALLOWED_INTERACTIVE_SKIP_REASONS.has(trimmed) ||
    INTERACTIVE_HTTP_ERROR_SKIP_REASON_REGEX.test(trimmed)
  ) {
    return trimmed;
  }
  if (
    trimmed.startsWith('Interactive testing skipped due to execution error:') ||
    trimmed.startsWith('Interactive testing was skipped due to execution error:')
  ) {
    return SKIP_REASON_MESSAGES.INTERACTIVE_EXECUTION_ERROR;
  }
  if (
    trimmed.startsWith('Interactive testing was skipped due to security policy:')
  ) {
    return 'Interactive testing was skipped due to security policy.';
  }
  return GENERIC_INTERACTIVE_SKIP_REASON;
}

/**
 * Sanitizes a single `skippedChecks` entry while preserving checkType and target.
 */
export function sanitizeSkippedCheck(check: SkippedCheck): SkippedCheck {
  const safeReasonCode = sanitizeSkipReasonCode(check.reasonCode);
  const safeReason = getSafeSkipReasonMessage(safeReasonCode, check.reason);
  return {
    ...check,
    reasonCode: safeReasonCode,
    reason: safeReason,
  };
}

/**
 * Sanitizes `blockedRequests[].reason` against allowlisted static strings and
 * strict single-line security policy templates.
 */
export function sanitizeBlockedRequestReason(rawReason: unknown): string {
  if (typeof rawReason !== 'string') {
    return GENERIC_BLOCKED_REQUEST_REASON;
  }
  const trimmed = rawReason.trim();
  if (!trimmed || hasUnsafeReasonContent(trimmed, 500)) {
    return GENERIC_BLOCKED_REQUEST_REASON;
  }
  if (ALLOWED_BLOCKED_REQUEST_STATIC_REASONS.has(trimmed)) {
    return trimmed;
  }
  if (ALLOWED_BLOCKED_REQUEST_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return trimmed;
  }
  return GENERIC_BLOCKED_REQUEST_REASON;
}

function sanitizeActionFailureReason(rawFailureReason: unknown): string | null {
  if (rawFailureReason === null || rawFailureReason === undefined) {
    return null;
  }
  if (typeof rawFailureReason !== 'string') {
    return GENERIC_ACTION_FAILURE_REASON;
  }
  const trimmed = rawFailureReason.trim();
  if (!trimmed) {
    return null;
  }
  if (hasUnsafeReasonContent(trimmed, 500)) {
    return GENERIC_ACTION_FAILURE_REASON;
  }
  return trimmed;
}

function sanitizeInteractiveAction(
  action: InteractiveActionResult,
): InteractiveActionResult {
  const normalizedSkipCode =
    action.skipReasonCode === null
      ? null
      : sanitizeSkipReasonCode(action.skipReasonCode);

  if (action.status === 'skipped') {
    const effectiveCode = normalizedSkipCode ?? GENERIC_SKIP_REASON_CODE;
    const safeSkipMessage = getSafeSkipReasonMessage(
      effectiveCode,
      action.message,
    );
    return {
      ...action,
      skipReasonCode: effectiveCode,
      reason: safeSkipMessage,
      message: safeSkipMessage,
      failureReason: null,
    };
  }

  const safeActionReason =
    typeof action.reason === 'string' &&
    action.reason.trim().length > 0 &&
    !hasUnsafeReasonContent(action.reason.trim(), 500)
      ? action.reason.trim()
      : GENERIC_ACTION_REASON;

  const safeActionMessage =
    typeof action.message === 'string' &&
    action.message.trim().length > 0 &&
    !hasUnsafeReasonContent(action.message.trim(), 500)
      ? action.message.trim()
      : action.status === 'failed'
        ? GENERIC_ACTION_FAILURE_REASON
        : 'Interactive action completed.';

  return {
    ...action,
    skipReasonCode: normalizedSkipCode,
    reason: safeActionReason,
    message: safeActionMessage,
    failureReason: sanitizeActionFailureReason(action.failureReason),
  };
}

const ALLOWED_BLOCKED_REQUEST_CATEGORIES: ReadonlySet<string> = new Set(
  BLOCKED_REQUEST_CATEGORIES,
);

function sanitizeBlockedRequestCategory(
  rawCategory: unknown,
): BlockedRequestCategory | undefined {
  if (
    typeof rawCategory === 'string' &&
    ALLOWED_BLOCKED_REQUEST_CATEGORIES.has(rawCategory)
  ) {
    return rawCategory as BlockedRequestCategory;
  }
  return undefined;
}

/**
 * Replaces unknown worker-provided coverage reason codes with a safe constant.
 */
export function sanitizeCoverageReasonCode(rawCode: unknown): string {
  if (
    typeof rawCode === 'string' &&
    ALLOWED_COVERAGE_REASON_CODES.has(rawCode.trim())
  ) {
    return rawCode.trim();
  }

  return GENERIC_COVERAGE_REASON_CODE;
}

/**
 * Sanitizes every coverage reason code while preserving measured counts and statuses.
 */
export function sanitizeCoverageReport(
  report: CoverageReport,
): CoverageReport {
  const checks = Object.fromEntries(
    Object.entries(report.checks).map(([category, check]) => [
      category,
      {
        ...check,
        reasonCodes: check.reasonCodes.map(sanitizeCoverageReasonCode),
      },
    ]),
  ) as CoverageReport['checks'];

  return {
    ...report,
    checks,
  };
}

/**
 * Deterministically sanitizes all worker callback reason fields in an ExecutionResult
 * before persistence or response mapping.
 */
export function sanitizeExecutionResultReasons(
  result: ExecutionResult,
): ExecutionResult {
  return {
    ...result,
    blockedRequests: result.blockedRequests.map(
      (item: ExecutionBlockedRequest) => {
        const category = sanitizeBlockedRequestCategory(item.category);
        return {
          url: item.url,
          resourceType: item.resourceType,
          reason: sanitizeBlockedRequestReason(item.reason),
          ...(category !== undefined ? { category } : {}),
          timestamp: item.timestamp,
        };
      },
    ),
    ...(result.domInventory !== undefined
      ? {
          domInventory: result.domInventory
            ? {
                ...result.domInventory,
                skipReason: sanitizeDomInventorySkipReason(
                  result.domInventory.status,
                  result.domInventory.skipReason,
                ),
              }
            : null,
        }
      : {}),
    ...(result.skippedChecks !== undefined
      ? {
          skippedChecks: result.skippedChecks.map(sanitizeSkippedCheck),
        }
      : {}),
    ...(result.coverage !== undefined
      ? {
          coverage: result.coverage
            ? sanitizeCoverageReport(result.coverage)
            : undefined,
        }
      : {}),
    ...(result.interactiveTesting !== undefined
      ? {
          interactiveTesting: result.interactiveTesting
            ? {
                ...result.interactiveTesting,
                skipReason: sanitizeInteractiveTestingSkipReason(
                  result.interactiveTesting.status,
                  result.interactiveTesting.skipReason,
                ),
                actions: result.interactiveTesting.actions.map(
                  sanitizeInteractiveAction,
                ),
              }
            : null,
        }
      : {}),
  };
}
