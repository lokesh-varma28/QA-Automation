import { createHash } from 'node:crypto';
import type {
  BugFinding,
  ExecutionBlockedRequest,
  ExecutionPageError,
  FindingCategory,
  FindingClassification,
  FindingSeverity,
  FindingSummary,
  InteractiveActionResult,
} from '../types/contracts.js';
import type {
  DiscoveredSnapshotElement,
  RawDomSnapshot,
} from './dom-discovery.js';
import type { BrokenInternalLinkDetail } from './link-checker.js';

export const MAX_FINDINGS_PER_JOB = 100;

export interface BugDetectionInput {
  pageUrl: string;
  snapshot: RawDomSnapshot;
  brokenLinks: readonly BrokenInternalLinkDetail[];
  pageErrors: readonly ExecutionPageError[];
  blockedRequests?: readonly ExecutionBlockedRequest[];
  blockedRequestUrls?: ReadonlySet<string>;
  interactiveActions?: readonly InteractiveActionResult[];
  detectedAt?: string;
}

const LEGACY_EXECUTION_BUDGET_REASON_PATTERNS: ReadonlyArray<RegExp> = [
  /^Request limit of \d{1,6} exceeded\.$/i,
  /^Request limit exceeded\.$/i,
];

const LEGACY_SAFETY_GUARD_REASON_PATTERNS: ReadonlyArray<RegExp> = [
  /^Form validation safety guard blocked /i,
  /^PAGE_LIMIT_EXCEEDED$/i,
  /^Blocked (?:worker|sharedworker|audioworklet|paintworklet|Dedicated Worker|SharedWorker|AudioWorklet|CSS\.paintWorklet|unexpected Dedicated Worker) /i,
];

function isSecurityPolicyBlockedRequest(
  item: ExecutionBlockedRequest,
): boolean {
  if (item.category === 'security_policy') {
    return true;
  }
  if (
    item.category === 'execution_budget' ||
    item.category === 'safety_guard'
  ) {
    return false;
  }

  // Legacy records without category: inspect existing evidence before deciding,
  // and preserve previous security detection behavior where classification is unknown.
  const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
  if (
    LEGACY_EXECUTION_BUDGET_REASON_PATTERNS.some((pattern) =>
      pattern.test(reason),
    )
  ) {
    return false;
  }
  if (
    LEGACY_SAFETY_GUARD_REASON_PATTERNS.some((pattern) =>
      pattern.test(reason),
    )
  ) {
    return false;
  }
  return true;
}

function buildSecurityBlockedUrlSet(
  input: Pick<BugDetectionInput, 'blockedRequests' | 'blockedRequestUrls'>,
): Set<string> {
  const securityBlockedUrls = new Set<string>();
  const classifiedUrls = new Set<string>();

  if (input.blockedRequests) {
    for (const blocked of input.blockedRequests) {
      classifiedUrls.add(blocked.url);
      if (isSecurityPolicyBlockedRequest(blocked)) {
        securityBlockedUrls.add(blocked.url);
      }
    }
  }

  if (input.blockedRequestUrls) {
    for (const url of input.blockedRequestUrls) {
      if (!classifiedUrls.has(url)) {
        securityBlockedUrls.add(url);
      }
    }
  }

  return securityBlockedUrls;
}

export interface BugDetectionResult {
  findings: BugFinding[];
  findingSummary: FindingSummary;
}

const MEANINGFUL_TEXT_REGEX = /[\p{L}\p{N}]/u;

export function hasMeaningfulAccessibleName(
  value: string | null | undefined,
): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  return MEANINGFUL_TEXT_REGEX.test(trimmed);
}

export function createEmptyFindingSummary(): FindingSummary {
  return {
    total: 0,
    bySeverity: {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      info: 0,
    },
    byCategory: {
      accessibility: 0,
      'broken-resource': 0,
      navigation: 0,
      validation: 0,
      content: 0,
      runtime: 0,
    },
    byClassification: {
      'confirmed-defect': 0,
      'accessibility-warning': 0,
      'navigation-failure': 0,
      'validation-failure': 0,
    },
  };
}

export function buildFindingSummary(
  findings: readonly BugFinding[],
): FindingSummary {
  const summary = createEmptyFindingSummary();
  summary.total = findings.length;
  for (const finding of findings) {
    summary.bySeverity[finding.severity] += 1;
    if (finding.category === 'validation') {
      summary.byCategory.validation = (summary.byCategory.validation ?? 0) + 1;
    } else {
      summary.byCategory[finding.category] += 1;
    }
    if (summary.byClassification) {
      summary.byClassification[finding.classification] += 1;
    }
  }
  return summary;
}

function buildStableFindingId(
  ruleId: string,
  affectedUrl: string,
  dedupTargetKey: string,
): string {
  const digest = createHash('sha256')
    .update(`${ruleId}|${affectedUrl}|${dedupTargetKey}`)
    .digest('hex')
    .slice(0, 12);
  return `${ruleId.toLowerCase()}-${digest}`;
}

function describeElement(el: DiscoveredSnapshotElement): string {
  const label = el.accessibleName ?? el.visibleText ?? el.placeholder;
  if (label) {
    return `<${el.tagName}> "${label}"`;
  }
  if (el.inputType) {
    return `<${el.tagName} type="${el.inputType}">`;
  }
  return `<${el.tagName}>`;
}

export function detectDeterministicFindings(
  input: BugDetectionInput,
): BugDetectionResult {
  const detectedAt = input.detectedAt ?? new Date().toISOString();
  const findings: BugFinding[] = [];
  const dedupKeys = new Set<string>();
  const securityBlockedUrls = buildSecurityBlockedUrlSet(input);

    const pushFinding = (params: {
    ruleId: string;
    dedupKey: string;
    category: FindingCategory;
    severity: FindingSeverity;
    classification: FindingClassification;
    title: string;
    description: string;
    selector: string | null;
    elementDescription: string | null;
    remediationSuggestion: string;
    evidence: Record<string, string | number | boolean | null>;
  }): void => {
    if (findings.length >= MAX_FINDINGS_PER_JOB) {
      return;
    }
    const uniqueKey = `${params.ruleId}|${params.dedupKey}`;
    if (dedupKeys.has(uniqueKey)) {
      return;
    }
    dedupKeys.add(uniqueKey);

    findings.push({
      id: buildStableFindingId(params.ruleId, input.pageUrl, params.dedupKey),
      ruleId: params.ruleId,
      category: params.category,
      severity: params.severity,
      classification: params.classification,
      title: params.title,
      description: params.description,
      affectedUrl: input.pageUrl,
      selector: params.selector,
      elementDescription: params.elementDescription,
      detectedAt,
      remediationSuggestion: params.remediationSuggestion,
      evidence: params.evidence,
    });
  };

  // Rule 1 & Rule 5: Images missing alt attributes & broken images
  for (const el of input.snapshot.elements) {
    if (el.elementType !== 'image') {
      continue;
    }

    if (!el.isHiddenInDom && !el.isPresentation && el.hasAltAttribute === false) {
      pushFinding({
        ruleId: 'IMG_MISSING_ALT',
        dedupKey: el.elementKey,
        category: 'accessibility',
        severity: 'medium',
        classification: 'accessibility-warning',
        title: 'Image missing alt attribute',
        description:
          'An image element has no alt attribute. Add descriptive alt text for informative images or alt="" for decorative images.',
        selector: el.selector,
        elementDescription: el.src ? `<img> (${el.src})` : '<img>',
        remediationSuggestion:
          'Add a meaningful alt="..." attribute describing the image, or alt="" for purely decorative images.',
        evidence: {
          src: el.src,
          visible: el.visible,
          hasAltAttribute: false,
        },
      });
    }

    const normalizedAlt =
      typeof el.alt === 'string'
        ? el.alt.trim().toLowerCase().replace(/\s+/g, ' ')
        : '';

    const hasSuspiciousAlt =
      /^(?:image|img|photo|picture|graphic)(?:\s+\d+)?$/.test(
        normalizedAlt,
      );

    if (
      !el.isHiddenInDom &&
      !el.isPresentation &&
      el.hasAltAttribute === true &&
      normalizedAlt.length > 0 &&
      hasSuspiciousAlt
    ) {
      pushFinding({
        ruleId: 'IMG_SUSPICIOUS_ALT',
        dedupKey: el.elementKey,
        category: 'accessibility',
        severity: 'low',
        classification: 'accessibility-warning',
        title: 'Image has generic alt text',
        description:
          'An image uses generic placeholder text as its alternative text, which may not communicate its relevant content to screen reader users.',
        selector: el.selector,
        elementDescription: el.src ? `<img> (${el.src})` : '<img>',
        remediationSuggestion:
          'Replace generic alt text with a concise description of the image, or use alt="" if the image is decorative.',
        evidence: {
          src: el.src,
          altLength: normalizedAlt.length,
          reason: 'generic-placeholder-text',
        },
      });
    }

    if (!el.isHiddenInDom) {
      const missingSrc = el.hasSrc === false;
      const failedLoad =
        el.hasSrc !== false &&
        el.imageComplete === true &&
        (el.imageNaturalWidth ?? 0) === 0;

      if (missingSrc || failedLoad) {
        const wasSecurityBlocked =
          el.src !== null && securityBlockedUrls.has(el.src);
        pushFinding({
          ruleId: 'BROKEN_IMAGE',
          dedupKey: el.elementKey,
          category: 'broken-resource',
          severity: 'high',
          classification: 'confirmed-defect',
          title: missingSrc
            ? 'Image missing src attribute'
            : 'Image failed to load',
          description: missingSrc
            ? 'An <img> element has no src or srcset attribute and cannot render an image.'
            : wasSecurityBlocked
              ? 'An <img> element failed to load because its source URL was blocked by worker security policy.'
              : 'An <img> element finished loading with naturalWidth=0, indicating a broken image asset or invalid response.',
          selector: el.selector,
          elementDescription: el.src ? `<img> (${el.src})` : '<img>',
          remediationSuggestion: missingSrc
            ? 'Provide a valid image URL in the src or srcset attribute.'
            : 'Verify the image URL returns HTTP 200 with a valid image Content-Type and does not point to an internal/blocked host.',
          evidence: {
            src: el.src,
            hasSrc: !missingSrc,
            naturalWidth: el.imageNaturalWidth ?? 0,
            blockedBySecurityPolicy: wasSecurityBlocked,
          },
        });
      }
    }
  }

  // Rule 2: Visible form inputs without accessible names
  for (const el of input.snapshot.elements) {
    if (
      el.elementType !== 'text-input' &&
      el.elementType !== 'password-input' &&
      el.elementType !== 'email-input' &&
      el.elementType !== 'textarea' &&
      el.elementType !== 'select'
    ) {
      continue;
    }

    if (!el.visible) {
      continue;
    }

    if (!el.accessibleName || el.accessibleName.trim().length === 0) {
      const hasPlaceholder = Boolean(el.placeholder);
      pushFinding({
        ruleId: 'FORM_INPUT_MISSING_ACCESSIBLE_NAME',
        dedupKey: el.elementKey,
        category: 'accessibility',
        severity: 'medium',
        classification: 'accessibility-warning',
        title: 'Visible form input missing accessible name',
        description: hasPlaceholder
          ? 'A visible form field has a placeholder attribute but lacks an associated <label>, aria-label, aria-labelledby, or title.'
          : 'A visible form field has no associated <label>, aria-label, aria-labelledby, or title.',
        selector: el.selector,
        elementDescription: describeElement(el),
        remediationSuggestion:
          'Associate a visible <label for="..."> element with this input or provide aria-label / aria-labelledby.',
        evidence: {
          elementType: el.elementType,
          inputType: el.inputType,
          hasPlaceholder,
          enabled: el.enabled,
        },
      });
    }
  }

  // Rule 3: Links without meaningful accessible names
  for (const el of input.snapshot.elements) {
    if (el.elementType !== 'link' || !el.visible) {
      continue;
    }

    if (!hasMeaningfulAccessibleName(el.accessibleName)) {
      pushFinding({
        ruleId: 'LINK_MISSING_ACCESSIBLE_NAME',
        dedupKey: el.elementKey,
        category: 'accessibility',
        severity: 'medium',
        classification: 'accessibility-warning',
        title: 'Link missing meaningful accessible name',
        description:
          'A visible link has no meaningful text, aria-label, aria-labelledby, or image alt text describing its destination.',
        selector: el.selector,
        elementDescription: el.href ? `<a> (${el.href})` : '<a>',
        remediationSuggestion:
          'Add descriptive link text, aria-label, or non-empty alt text on any child icon image.',
        evidence: {
          href: el.href,
          visibleText: el.visibleText,
          accessibleName: el.accessibleName,
        },
      });
    }
  }

  // Rule 4: Buttons without meaningful accessible names
  for (const el of input.snapshot.elements) {
    if (el.elementType !== 'button' || !el.visible) {
      continue;
    }

    if (!hasMeaningfulAccessibleName(el.accessibleName)) {
      pushFinding({
        ruleId: 'BUTTON_MISSING_ACCESSIBLE_NAME',
        dedupKey: el.elementKey,
        category: 'accessibility',
        severity: 'medium',
        classification: 'accessibility-warning',
        title: 'Button missing meaningful accessible name',
        description:
          'A visible button control has no meaningful text content, aria-label, aria-labelledby, title, or nested image alt text.',
        selector: el.selector,
        elementDescription: describeElement(el),
        remediationSuggestion:
          'Provide visible text content, aria-label, or title describing the button action.',
        evidence: {
          tagName: el.tagName,
          inputType: el.inputType,
          visibleText: el.visibleText,
          enabled: el.enabled,
        },
      });
    }
  }

  // Rule 6: Broken internal links
  for (const broken of input.brokenLinks) {
    const isAccessRestricted =
      broken.statusCode === 401 || broken.statusCode === 403;

    pushFinding({
      ruleId: 'BROKEN_INTERNAL_LINK',
      dedupKey: broken.sanitizedUrl,
      category: 'navigation',
      severity: isAccessRestricted ? 'low' : 'high',
      classification: isAccessRestricted
        ? 'accessibility-warning'
        : 'confirmed-defect',
      title: isAccessRestricted
        ? `Internal link returned HTTP ${broken.statusCode}`
        : `Broken internal link (HTTP ${broken.statusCode})`,
      description: isAccessRestricted
        ? `Internal link ${broken.sanitizedUrl} responded with HTTP ${broken.statusCode}, indicating authentication or authorization is required.`
        : `Internal link ${broken.sanitizedUrl} returned HTTP ${broken.statusCode} during bounded link verification.`,
      selector: broken.selector,
      elementDescription: broken.elementDescription,
      remediationSuggestion: isAccessRestricted
        ? 'Verify whether this link should be hidden from unauthenticated users or prompt for authentication gracefully.'
        : 'Fix the target route or update the link href so same-origin navigation returns a valid HTTP 2xx/3xx response.',
      evidence: {
        targetUrl: broken.sanitizedUrl,
        finalUrl: broken.finalSanitizedUrl,
        httpStatus: broken.statusCode,
        occurrenceCount: broken.occurrenceCount,
      },
    });
  }

  // Rule 7: Missing or empty document title
  if (input.snapshot.pageTitle.trim().length === 0) {
    pushFinding({
      ruleId: 'DOCUMENT_MISSING_TITLE',
      dedupKey: 'document-title',
      category: 'content',
      severity: 'medium',
      classification: 'confirmed-defect',
      title: 'Missing or empty document title',
      description:
        'The document <title> element is missing or contains only whitespace, hurting navigation, browser tabs, and screen-reader context.',
      selector: 'head > title',
      elementDescription: '<title>',
      remediationSuggestion:
        'Provide a unique, descriptive <title> inside <head> for every page.',
      evidence: {
        titleLength: 0,
      },
    });
  }

  // Rule 8: Missing document language
  const documentLanguage = input.snapshot.documentLanguage?.trim() ?? '';

  if (documentLanguage.length === 0) {
    pushFinding({
      ruleId: 'DOCUMENT_MISSING_LANGUAGE',
      dedupKey: 'document-language',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      title: 'Missing document language',
      description:
        'The root <html> element does not specify a language. Screen readers may use the wrong pronunciation rules when reading the page.',
      selector: 'html',
      elementDescription: '<html>',
      remediationSuggestion:
        'Add a valid lang attribute to the root <html> element, such as lang="en" or lang="te".',
      evidence: {
        documentLanguage: documentLanguage || null,
      },
    });
  }

  // Rule 9: Duplicate HTML IDs
  const duplicateIdGroupCount =
    input.snapshot.duplicateIdGroupCount ?? 0;
  const duplicateIdElementCount =
    input.snapshot.duplicateIdElementCount ?? 0;

  if (duplicateIdGroupCount > 0) {
    pushFinding({
      ruleId: 'DUPLICATE_HTML_ID',
      dedupKey: 'duplicate-html-ids',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      title: 'Duplicate HTML IDs',
      description:
        `The page contains ${duplicateIdGroupCount} duplicated ID value(s), affecting ${duplicateIdElementCount} elements. Duplicate IDs can break label associations, ARIA references, and in-page navigation.`,
      selector: null,
      elementDescription: null,
      remediationSuggestion:
        'Give every element a unique id. Update any label, aria-labelledby, aria-describedby, or fragment references that point to changed IDs.',
      evidence: {
        duplicateIdGroupCount,
        duplicateIdElementCount,
      },
    });
  }

  // Rule 10: Broken ARIA ID references
  const ariaLabelledByBrokenElementCount =
    input.snapshot.ariaLabelledByBrokenElementCount ?? 0;
  const ariaDescribedByBrokenElementCount =
    input.snapshot.ariaDescribedByBrokenElementCount ?? 0;
  const ariaBrokenReferenceCount =
    input.snapshot.ariaBrokenReferenceCount ?? 0;

  if (ariaBrokenReferenceCount > 0) {
    pushFinding({
      ruleId: 'ARIA_BROKEN_REFERENCE',
      dedupKey: 'aria-broken-references',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      title: 'Broken ARIA references',
      description:
        `The page contains ${ariaBrokenReferenceCount} broken ARIA ID reference(s), affecting ${ariaLabelledByBrokenElementCount} element(s) using aria-labelledby and ${ariaDescribedByBrokenElementCount} element(s) using aria-describedby. These references may prevent assistive technologies from announcing accessible names or descriptions correctly.`,
      selector: null,
      elementDescription: null,
      remediationSuggestion:
        'Ensure every ID referenced by aria-labelledby and aria-describedby matches an existing element ID in the document.',
      evidence: {
        ariaLabelledByBrokenElementCount,
        ariaDescribedByBrokenElementCount,
        ariaBrokenReferenceCount,
      },
    });
  }

  // Rule 11: Missing main landmark
  const mainLandmarks = input.snapshot.elements.filter(
    (el) => el.elementType === 'main-landmark',
  );
  const visibleMainLandmarks = mainLandmarks.filter((el) => el.visible);
  if (visibleMainLandmarks.length === 0) {
    pushFinding({
      ruleId: 'DOCUMENT_MISSING_MAIN_LANDMARK',
      dedupKey: 'main-landmark',
      category: 'accessibility',
      severity: 'low',
      classification: 'accessibility-warning',
      title: 'Missing visible main landmark',
      description:
        mainLandmarks.length > 0
          ? 'A <main> or [role="main"] landmark exists in the DOM but is not visible.'
          : 'The page does not contain a <main> element or role="main" landmark for primary content navigation.',
      selector: 'body',
      elementDescription: '<main> / [role="main"]',
      remediationSuggestion:
        'Wrap primary page content in a single visible <main> landmark element.',
      evidence: {
        totalMainLandmarks: mainLandmarks.length,
        visibleMainLandmarks: 0,
      },
    });
  }

  // Rule 12: Missing heading structure or empty primary heading
  const visibleHeadings = input.snapshot.elements.filter(
    (el) => el.elementType === 'heading' && el.visible,
  );
  const primaryHeadings = visibleHeadings.filter(
    (el) => el.headingLevel === 1,
  );
  const emptyPrimaryHeadings = primaryHeadings.filter(
    (el) => !hasMeaningfulAccessibleName(el.accessibleName),
  );

  for (const emptyHeading of emptyPrimaryHeadings) {
    pushFinding({
      ruleId: 'DOCUMENT_EMPTY_PRIMARY_HEADING',
      dedupKey: emptyHeading.elementKey,
      category: 'content',
      severity: 'medium',
      classification: 'confirmed-defect',
      title: 'Empty primary heading (h1)',
      description:
        'A visible primary heading (<h1> or role="heading" aria-level="1") has no meaningful text content.',
      selector: emptyHeading.selector,
      elementDescription: `<${emptyHeading.tagName}>`,
      remediationSuggestion:
        'Add concise, descriptive text content to the primary <h1> heading.',
      evidence: {
        headingLevel: 1,
        visibleText: emptyHeading.visibleText,
      },
    });
  }

  if (visibleHeadings.length === 0 && input.snapshot.visibleTextLength > 0) {
    pushFinding({
      ruleId: 'DOCUMENT_MISSING_HEADING_STRUCTURE',
      dedupKey: 'document-headings',
      category: 'content',
      severity: 'low',
      classification: 'accessibility-warning',
      title: 'Missing heading structure',
      description:
        'The page renders visible text content without any semantic heading elements (<h1>-<h6> or role="heading").',
      selector: 'body',
      elementDescription: 'Document headings',
      remediationSuggestion:
        'Structure page sections using semantic <h1>-<h6> headings.',
      evidence: {
        visibleHeadingCount: 0,
        visibleTextLength: input.snapshot.visibleTextLength,
      },
    });
  } else if (visibleHeadings.length > 0 && primaryHeadings.length === 0) {
    pushFinding({
      ruleId: 'DOCUMENT_MISSING_PRIMARY_HEADING',
      dedupKey: 'document-primary-heading',
      category: 'content',
      severity: 'low',
      classification: 'accessibility-warning',
      title: 'Missing primary heading (h1)',
      description:
        'The page includes subheadings without a visible primary <h1> heading.',
      selector: 'body',
      elementDescription: 'Primary <h1> heading',
      remediationSuggestion:
        'Include a visible top-level <h1> heading before subheadings.',
      evidence: {
        visibleHeadingCount: visibleHeadings.length,
        primaryHeadingCount: 0,
      },
    });
  }

  // Rule 13: Runtime JavaScript errors already collected by the worker
  const groupedRuntimeErrors = new Map<
    string,
    {
      name: string;
      message: string;
      firstTimestamp: string;
      count: number;
    }
  >();

  for (const pageErr of input.pageErrors) {
    const errName = (pageErr.name || 'Error').slice(0, 80);
    const errMessage = (pageErr.message || 'Unknown error').slice(0, 400);
    const groupKey = `${errName}:${errMessage}`;
    const existing = groupedRuntimeErrors.get(groupKey);
    if (existing) {
      existing.count += 1;
    } else {
      groupedRuntimeErrors.set(groupKey, {
        name: errName,
        message: errMessage,
        firstTimestamp: pageErr.timestamp,
        count: 1,
      });
    }
  }

  for (const [groupKey, err] of groupedRuntimeErrors.entries()) {
    pushFinding({
      ruleId: 'RUNTIME_JS_ERROR',
      dedupKey: groupKey,
      category: 'runtime',
      severity: 'high',
      classification: 'confirmed-defect',
      title: `Uncaught JavaScript error (${err.name})`,
      description: `${err.name}: ${err.message}`,
      selector: null,
      elementDescription: 'Window runtime execution',
      remediationSuggestion:
        'Inspect browser stack traces and add defensive guards or error handling around the failing script.',
      evidence: {
        errorName: err.name,
        occurrenceCount: err.count,
        firstTimestamp: err.firstTimestamp,
      },
    });
  }

  // Milestone 5B Interactive Rules: Validation & Navigation Failures
  for (const action of input.interactiveActions ?? []) {
    if (action.status !== 'failed') {
      continue;
    }

    const ruleHint =
      typeof action.evidence.ruleHint === 'string'
        ? action.evidence.ruleHint
        : null;

    if (action.category === 'form') {
      const ruleId =
        ruleHint ??
        (action.actionType === 'test_form_invalid_email'
          ? 'FORM_EMAIL_VALIDATION_MISSING'
          : 'FORM_REQUIRED_VALIDATION_MISSING');

      const title =
        ruleId === 'FORM_VALIDATION_MUTATION_ATTEMPTED'
          ? 'Form attempted mutating submission with empty required fields'
          : ruleId === 'FORM_EMAIL_VALIDATION_MISSING'
            ? 'Form failed to reject invalid email format'
            : ruleId === 'FORM_INTERACTION_TIMEOUT'
              ? 'Form validation check timed out'
              : 'Form failed to validate empty required fields';

      const remediation =
        ruleId === 'FORM_VALIDATION_MUTATION_ATTEMPTED'
          ? 'Enforce client-side required-field validation before sending form submissions or network requests (POST or GET), and validate all inputs server-side.'
          : ruleId === 'FORM_EMAIL_VALIDATION_MISSING'
            ? 'Remove unnecessary novalidate attributes or implement explicit email format validation with aria-invalid="true" and visible error feedback.'
            : 'Ensure required fields include valid HTML5 required constraints or deterministic client-side validation errors that prevent empty submission.';

      pushFinding({
        ruleId,
        dedupKey: action.actionId,
        category: 'validation',
        severity: ruleId === 'FORM_EMAIL_VALIDATION_MISSING' ? 'medium' : 'high',
        classification: 'validation-failure',
        title,
        description: action.failureReason ?? action.message,
        selector: action.selector,
        elementDescription: action.targetDescription,
        remediationSuggestion: remediation,
        evidence: {
          actionId: action.actionId,
          actionType: action.actionType,
          riskLevel: action.riskLevel,
          durationMs: action.durationMs,
          ...action.evidence,
        },
      });
      continue;
    }

    if (action.category === 'navigation') {
      const httpStatus =
        typeof action.evidence.httpStatus === 'number'
          ? action.evidence.httpStatus
          : null;
      const isHttpAuthStatus = httpStatus === 401 || httpStatus === 403;
      const isAuthRelated =
        isHttpAuthStatus ||
        action.evidence.authRelated === true ||
        action.evidence.accessRestricted === true;
      const ruleId = ruleHint ?? 'INTERACTIVE_NAV_FAILURE';

      const hasCorroboratingEvidence =
        ruleId === 'INTERACTIVE_NAV_BLOCKED' ||
        (ruleId === 'INTERACTIVE_NAV_BROKEN_DESTINATION' &&
          httpStatus !== null &&
          httpStatus >= 400) ||
        action.evidence.timedOut === true ||
        (typeof action.evidence.errorText === 'string' &&
          action.evidence.errorText.trim().length > 0) ||
        action.evidence.emptyDocument === true ||
        action.evidence.runtimeErrorObserved === true ||
        (typeof action.evidence.bodyTextLength === 'number' &&
          action.evidence.bodyTextLength === 0 &&
          (action.evidence.urlChanged === true ||
            action.evidence.navRequestStarted === true)) ||
        (httpStatus !== null && httpStatus >= 400);

      const severity: FindingSeverity = isAuthRelated
        ? 'low'
        : hasCorroboratingEvidence
          ? 'high'
          : 'low';

      const title =
        ruleId === 'INTERACTIVE_NAV_BLOCKED'
          ? 'Internal navigation blocked by SSRF or origin boundary'
          : ruleId === 'INTERACTIVE_NAV_BROKEN_DESTINATION'
            ? `Interactive navigation destination returned HTTP ${httpStatus ?? 'error'}`
            : isAuthRelated
              ? 'Interactive navigation requires authentication'
              : 'Interactive navigation failure';

      const remediation =
        ruleId === 'INTERACTIVE_NAV_BLOCKED'
          ? 'Ensure internal navigation links and server redirects stay strictly within the authorized public origin without targeting private or external hosts.'
          : isAuthRelated
            ? 'Confirm protected routes enforce authentication gracefully and avoid exposing broken links to unauthenticated sessions.'
            : !hasCorroboratingEvidence
              ? 'Verify whether this link is an intentional client-side UI trigger (such as a modal or tab) or ensure it performs a valid same-origin route transition.'
              : 'Verify the target route responds with HTTP 2xx/3xx and renders visible primary content within navigation timeouts.';

      const expectedUrl =
        typeof action.evidence.expectedUrl === 'string'
          ? action.evidence.expectedUrl
          : action.target;
      const finalUrl =
        typeof action.evidence.finalUrl === 'string'
          ? action.evidence.finalUrl
          : typeof action.evidence.resultingUrl === 'string'
            ? action.evidence.resultingUrl
            : null;
      const urlChanged =
        typeof action.evidence.urlChanged === 'boolean'
          ? action.evidence.urlChanged
          : null;
      const observedUrlTransitions =
        typeof action.evidence.observedUrlTransitions === 'string'
          ? action.evidence.observedUrlTransitions
          : null;
      const domChanged =
        typeof action.evidence.domChanged === 'boolean'
          ? action.evidence.domChanged
          : null;

      pushFinding({
        ruleId,
        dedupKey: action.actionId,
        category: 'navigation',
        severity,
        classification: 'navigation-failure',
        title,
        description: action.failureReason ?? action.message,
        selector: action.selector,
        elementDescription: action.targetDescription,
        remediationSuggestion: remediation,
        evidence: {
          actionId: action.actionId,
          actionType: action.actionType,
          target: action.target,
          durationMs: action.durationMs,
          ...action.evidence,
          expectedUrl,
          finalUrl,
          urlChanged,
          observedUrlTransitions,
          domChanged,
          authRelated: isAuthRelated,
          screenshotFileName: action.screenshotFileName ?? null,
        },
      });
    }
  }

  return {
    findings,
    findingSummary: buildFindingSummary(findings),
  };
}

export function detectRuntimeOnlyFindings(
  pageUrl: string,
  pageErrors: readonly ExecutionPageError[],
  detectedAt = new Date().toISOString(),
): BugDetectionResult {
  const findings: BugFinding[] = [];
  const grouped = new Map<
    string,
    { name: string; message: string; firstTimestamp: string; count: number }
  >();

  for (const pageErr of pageErrors) {
    const errName = (pageErr.name || 'Error').slice(0, 80);
    const errMessage = (pageErr.message || 'Unknown error').slice(0, 400);
    const key = `${errName}:${errMessage}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(key, {
        name: errName,
        message: errMessage,
        firstTimestamp: pageErr.timestamp,
        count: 1,
      });
    }
  }

  for (const [key, err] of grouped.entries()) {
    if (findings.length >= MAX_FINDINGS_PER_JOB) {
      break;
    }
    findings.push({
      id: buildStableFindingId('RUNTIME_JS_ERROR', pageUrl, key),
      ruleId: 'RUNTIME_JS_ERROR',
      category: 'runtime',
      severity: 'high',
      classification: 'confirmed-defect',
      title: `Uncaught JavaScript error (${err.name})`,
      description: `${err.name}: ${err.message}`,
      affectedUrl: pageUrl,
      selector: null,
      elementDescription: 'Window runtime execution',
      detectedAt,
      remediationSuggestion:
        'Inspect browser stack traces and add defensive guards or error handling around the failing script.',
      evidence: {
        errorName: err.name,
        occurrenceCount: err.count,
        firstTimestamp: err.firstTimestamp,
      },
    });
  }

  return {
    findings,
    findingSummary: buildFindingSummary(findings),
  };
}


