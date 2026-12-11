import { describe, expect, it } from 'vitest';
import {
  detectDeterministicFindings,
  detectRuntimeOnlyFindings,
  hasMeaningfulAccessibleName,
} from '../src/discovery/bug-detector.js';
import {
  createEmptyCountsByType,
  type DiscoveredSnapshotElement,
  type RawDomSnapshot,
} from '../src/discovery/dom-discovery.js';

function makeSnapshot(
  elements: DiscoveredSnapshotElement[],
  overrides: Partial<RawDomSnapshot> = {},
): RawDomSnapshot {
  const counts = createEmptyCountsByType();
  for (const el of elements) {
    counts[el.elementType] += 1;
  }
  return {
    pageUrl: 'https://example.com/app',
    pageTitle: 'Example App',
    documentLanguage: 'en',
    visibleTextLength: 120,
    countsByType: counts,
    totalElementsDiscovered: elements.length,
    truncated: false,
    elements,
    allLinkTargets: [],
    ...overrides,
  };
}

function makeMainAndH1(): DiscoveredSnapshotElement[] {
  return [
    {
      elementType: 'main-landmark',
      tagName: 'main',
      accessibleName: null,
      visibleText: null,
      inputType: null,
      placeholder: null,
      accessibleLabel: null,
      href: null,
      src: null,
      alt: null,
      visible: true,
      enabled: true,
      selector: 'main',
      elementKey: 'main-landmark#0',
    },
    {
      elementType: 'heading',
      tagName: 'h1',
      accessibleName: 'Dashboard',
      visibleText: 'Dashboard',
      inputType: null,
      placeholder: null,
      accessibleLabel: null,
      href: null,
      src: null,
      alt: null,
      visible: true,
      enabled: true,
      selector: 'h1',
      elementKey: 'heading#0',
      headingLevel: 1,
    },
  ];
}

describe('Deterministic Bug Detection Rules (unit tests)', () => {
  it('Rule 1: detects images missing alt attributes while ignoring decorative alt="" and hidden images', () => {
    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      {
        elementType: 'image',
        tagName: 'img',
        accessibleName: null,
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: 'https://example.com/hero.png',
        alt: null,
        visible: true,
        enabled: true,
        selector: '#hero-img',
        elementKey: 'image#0',
        hasAltAttribute: false,
        isPresentation: false,
        isHiddenInDom: false,
        hasSrc: true,
        imageComplete: true,
        imageNaturalWidth: 200,
      },
      {
        elementType: 'image',
        tagName: 'img',
        accessibleName: null,
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: 'https://example.com/spacer.png',
        alt: '',
        visible: true,
        enabled: true,
        selector: '#spacer-img',
        elementKey: 'image#1',
        hasAltAttribute: true,
        isPresentation: false,
        isHiddenInDom: false,
        hasSrc: true,
        imageComplete: true,
        imageNaturalWidth: 1,
      },
      {
        elementType: 'image',
        tagName: 'img',
        accessibleName: null,
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: 'https://example.com/hidden.png',
        alt: null,
        visible: false,
        enabled: true,
        selector: '#hidden-img',
        elementKey: 'image#2',
        hasAltAttribute: false,
        isPresentation: false,
        isHiddenInDom: true,
        hasSrc: true,
        imageComplete: true,
        imageNaturalWidth: 10,
      },
    ]);

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
      detectedAt: '2026-11-28T05:00:00.000Z',
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      ruleId: 'IMG_MISSING_ALT',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      selector: '#hero-img',
    });
  });

  it('Rule 1A: detects generic image alt text without flagging meaningful or decorative alt text', () => {
    const makeImage = (
      elementKey: string,
      selector: string,
      alt: string | null,
      hasAltAttribute: boolean,
      overrides: {
        isHiddenInDom?: boolean;
        isPresentation?: boolean;
      } = {},
    ) => ({
      elementType: 'image' as const,
      tagName: 'img',
      accessibleName: alt,
      visibleText: null,
      inputType: null,
      placeholder: null,
      accessibleLabel: null,
      href: null,
      src: 'https://example.com/test-image.png',
      alt,
      visible: !overrides.isHiddenInDom,
      enabled: true,
      selector,
      elementKey,
      hasAltAttribute,
      isPresentation: overrides.isPresentation ?? false,
      isHiddenInDom: overrides.isHiddenInDom ?? false,
      hasSrc: true,
      imageComplete: true,
      imageNaturalWidth: 100,
    });

    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      makeImage('image#0', '#generic-image', 'image', true),
      makeImage('image#1', '#generic-photo', 'Photo 2', true),
      makeImage('image#2', '#meaningful-cat', 'Cat', true),
      makeImage('image#3', '#meaningful-logo', 'Logo', true),
      makeImage('image#4', '#decorative', '', true),
      makeImage('image#5', '#hidden-generic', 'picture', true, {
        isHiddenInDom: true,
      }),
      makeImage('image#6', '#presentation-generic', 'graphic', true, {
        isPresentation: true,
      }),
      makeImage('image#7', '#missing-alt', null, false),
    ]);

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
      detectedAt: '2026-11-28T05:00:00.000Z',
    });

    const suspiciousAltFindings = result.findings.filter(
      (finding) => finding.ruleId === 'IMG_SUSPICIOUS_ALT',
    );

    expect(suspiciousAltFindings).toHaveLength(2);
    expect(suspiciousAltFindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ruleId: 'IMG_SUSPICIOUS_ALT',
          severity: 'low',
          selector: '#generic-image',
        }),
        expect.objectContaining({
          ruleId: 'IMG_SUSPICIOUS_ALT',
          severity: 'low',
          selector: '#generic-photo',
        }),
      ]),
    );

    expect(
      result.findings.some((finding) => finding.ruleId === 'IMG_MISSING_ALT'),
    ).toBe(true);
  });

  it('Rule 2: detects visible form inputs without accessible names including placeholder-only inputs, and skips hidden inputs', () => {
    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      {
        elementType: 'email-input',
        tagName: 'input',
        accessibleName: 'Email address',
        visibleText: null,
        inputType: 'email',
        placeholder: 'you@example.com',
        accessibleLabel: 'Email address',
        href: null,
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: '#email',
        elementKey: 'email-input#0',
      },
      {
        elementType: 'password-input',
        tagName: 'input',
        accessibleName: null,
        visibleText: null,
        inputType: 'password',
        placeholder: 'Enter password',
        accessibleLabel: null,
        href: null,
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: '#password',
        elementKey: 'password-input#0',
      },
      {
        elementType: 'text-input',
        tagName: 'input',
        accessibleName: null,
        visibleText: null,
        inputType: 'text',
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: null,
        alt: null,
        visible: false,
        enabled: true,
        selector: '#hidden-input',
        elementKey: 'text-input#0',
      },
    ]);

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      ruleId: 'FORM_INPUT_MISSING_ACCESSIBLE_NAME',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      selector: '#password',
      evidence: {
        elementType: 'password-input',
        inputType: 'password',
        hasPlaceholder: true,
      },
    });
  });

  it('Rule 3: detects visible links without meaningful accessible names', () => {
    expect(hasMeaningfulAccessibleName('Home')).toBe(true);
    expect(hasMeaningfulAccessibleName('   ')).toBe(false);
    expect(hasMeaningfulAccessibleName('...')).toBe(false);
    expect(hasMeaningfulAccessibleName('\u00D7')).toBe(false);

    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      {
        elementType: 'link',
        tagName: 'a',
        accessibleName: 'Pricing',
        visibleText: 'Pricing',
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: 'https://example.com/pricing',
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: 'a[href="/pricing"]',
        elementKey: 'link#0',
      },
      {
        elementType: 'link',
        tagName: 'a',
        accessibleName: '\u2192',
        visibleText: '\u2192',
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: 'https://example.com/next',
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: 'a[href="/next"]',
        elementKey: 'link#1',
      },
    ]);

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      ruleId: 'LINK_MISSING_ACCESSIBLE_NAME',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      selector: 'a[href="/next"]',
    });
  });

  it('Rule 4: detects visible buttons without meaningful accessible names', () => {
    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      {
        elementType: 'button',
        tagName: 'button',
        accessibleName: 'Submit',
        visibleText: 'Submit',
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: '#submit-btn',
        elementKey: 'button#0',
      },
      {
        elementType: 'button',
        tagName: 'button',
        accessibleName: null,
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: '#icon-btn',
        elementKey: 'button#1',
      },
    ]);

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      ruleId: 'BUTTON_MISSING_ACCESSIBLE_NAME',
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      selector: '#icon-btn',
    });
  });

  it('Rule 5: detects broken images (naturalWidth=0 or missing src) as confirmed defects', () => {
    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      {
        elementType: 'image',
        tagName: 'img',
        accessibleName: 'Broken logo',
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: 'https://example.com/missing.png',
        alt: 'Broken logo',
        visible: true,
        enabled: true,
        selector: '#broken-logo',
        elementKey: 'image#0',
        hasAltAttribute: true,
        isPresentation: false,
        isHiddenInDom: false,
        hasSrc: true,
        imageComplete: true,
        imageNaturalWidth: 0,
      },
      {
        elementType: 'image',
        tagName: 'img',
        accessibleName: 'No src',
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: null,
        alt: 'No src',
        visible: true,
        enabled: true,
        selector: '#empty-src',
        elementKey: 'image#1',
        hasAltAttribute: true,
        isPresentation: false,
        isHiddenInDom: false,
        hasSrc: false,
        imageComplete: true,
        imageNaturalWidth: 0,
      },
    ]);

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(result.findings).toHaveLength(2);
    expect(result.findings.every((f) => f.ruleId === 'BROKEN_IMAGE')).toBe(true);
    expect(result.findings.every((f) => f.severity === 'high')).toBe(true);
    expect(result.findings.every((f) => f.classification === 'confirmed-defect')).toBe(true);
  });

  it('Rule 6: detects broken internal links (404/500 as high defect, 401/403 as low warning)', () => {
    const snapshot = makeSnapshot(makeMainAndH1());

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [
        {
          sanitizedUrl: 'https://example.com/missing',
          finalSanitizedUrl: 'https://example.com/missing',
          statusCode: 404,
          selector: 'a[href="/missing"]',
          elementDescription: '<a> "Missing"',
          occurrenceCount: 2,
        },
        {
          sanitizedUrl: 'https://example.com/admin',
          finalSanitizedUrl: 'https://example.com/admin',
          statusCode: 403,
          selector: 'a[href="/admin"]',
          elementDescription: '<a> "Admin"',
          occurrenceCount: 1,
        },
      ],
      pageErrors: [],
    });

    expect(result.findings).toHaveLength(2);
    expect(result.findings[0]).toMatchObject({
      ruleId: 'BROKEN_INTERNAL_LINK',
      category: 'navigation',
      severity: 'high',
      classification: 'confirmed-defect',
      evidence: {
        httpStatus: 404,
        occurrenceCount: 2,
      },
    });
    expect(result.findings[1]).toMatchObject({
      ruleId: 'BROKEN_INTERNAL_LINK',
      category: 'navigation',
      severity: 'low',
      classification: 'accessibility-warning',
    });
  });

  it('Rules 7, 8, 9: detects empty title, missing main landmark, missing heading structure, and empty h1', () => {
    const missingAllSnapshot = makeSnapshot([], {
      pageTitle: '   ',
      documentLanguage: undefined,
      visibleTextLength: 80,
    });

    const res1 = detectDeterministicFindings({
      pageUrl: missingAllSnapshot.pageUrl,
      snapshot: missingAllSnapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(res1.findings.map((f) => f.ruleId).sort()).toEqual([
      'DOCUMENT_MISSING_HEADING_STRUCTURE',
      'DOCUMENT_MISSING_LANGUAGE',
      'DOCUMENT_MISSING_MAIN_LANDMARK',
      'DOCUMENT_MISSING_TITLE',
    ]);

    const emptyH1Snapshot = makeSnapshot([
      makeMainAndH1()[0]!,
      {
        elementType: 'heading',
        tagName: 'h1',
        accessibleName: null,
        visibleText: null,
        inputType: null,
        placeholder: null,
        accessibleLabel: null,
        href: null,
        src: null,
        alt: null,
        visible: true,
        enabled: true,
        selector: 'h1',
        elementKey: 'heading#0',
        headingLevel: 1,
      },
    ]);

    const res2 = detectDeterministicFindings({
      pageUrl: emptyH1Snapshot.pageUrl,
      snapshot: emptyH1Snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(res2.findings).toHaveLength(1);
    expect(res2.findings[0]).toMatchObject({
      ruleId: 'DOCUMENT_EMPTY_PRIMARY_HEADING',
      category: 'content',
      severity: 'medium',
      classification: 'confirmed-defect',
    });
  });

  it('detects missing or invalid document language', () => {
    const missingLanguageSnapshot = makeSnapshot(makeMainAndH1(), {
      documentLanguage: undefined,
    });

    const missingLanguageResult = detectDeterministicFindings({
      pageUrl: missingLanguageSnapshot.pageUrl,
      snapshot: missingLanguageSnapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(
      missingLanguageResult.findings.map((finding) => finding.ruleId),
    ).toContain('DOCUMENT_MISSING_LANGUAGE');

    const whitespaceLanguageSnapshot = makeSnapshot(makeMainAndH1(), {
      documentLanguage: '   ',
    });

    const whitespaceLanguageResult = detectDeterministicFindings({
      pageUrl: whitespaceLanguageSnapshot.pageUrl,
      snapshot: whitespaceLanguageSnapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(
      whitespaceLanguageResult.findings.map((finding) => finding.ruleId),
    ).toContain('DOCUMENT_MISSING_LANGUAGE');
  });

  it.each(['en', 'te-IN'])(
    'does not report a missing document language when lang is %s',
    (documentLanguage) => {
      const snapshot = makeSnapshot(makeMainAndH1(), {
        documentLanguage,
      });

      const result = detectDeterministicFindings({
        pageUrl: snapshot.pageUrl,
        snapshot,
        brokenLinks: [],
        pageErrors: [],
      });

      expect(
        result.findings.map((finding) => finding.ruleId),
      ).not.toContain('DOCUMENT_MISSING_LANGUAGE');
    },
  );

  it('detects duplicate HTML IDs as one aggregated accessibility finding', () => {
    const snapshot = makeSnapshot(makeMainAndH1(), {
      duplicateIdGroupCount: 2,
      duplicateIdElementCount: 5,
    });

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    const duplicateIdFindings = result.findings.filter(
      (finding) => finding.ruleId === 'DUPLICATE_HTML_ID',
    );

    expect(duplicateIdFindings).toHaveLength(1);
    expect(duplicateIdFindings[0]).toMatchObject({
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      title: 'Duplicate HTML IDs',
      evidence: {
        duplicateIdGroupCount: 2,
        duplicateIdElementCount: 5,
      },
    });
    expect(duplicateIdFindings[0]?.remediationSuggestion).toBeTruthy();
  });

  it('does not report duplicate HTML IDs when the document has no duplicates', () => {
    const snapshot = makeSnapshot(makeMainAndH1(), {
      duplicateIdGroupCount: 0,
      duplicateIdElementCount: 0,
    });

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(
      result.findings.some(
        (finding) => finding.ruleId === 'DUPLICATE_HTML_ID',
      ),
    ).toBe(false);
  });

  it('detects broken ARIA references as one aggregated accessibility finding', () => {
    const snapshot = makeSnapshot(makeMainAndH1(), {
      ariaLabelledByBrokenElementCount: 2,
      ariaDescribedByBrokenElementCount: 1,
      ariaBrokenReferenceCount: 4,
    });

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    const ariaFindings = result.findings.filter(
      (finding) => finding.ruleId === 'ARIA_BROKEN_REFERENCE',
    );

    expect(ariaFindings).toHaveLength(1);
    expect(ariaFindings[0]).toMatchObject({
      category: 'accessibility',
      severity: 'medium',
      classification: 'accessibility-warning',
      title: 'Broken ARIA references',
      evidence: {
        ariaLabelledByBrokenElementCount: 2,
        ariaDescribedByBrokenElementCount: 1,
        ariaBrokenReferenceCount: 4,
      },
    });
    expect(ariaFindings[0]?.remediationSuggestion).toBeTruthy();
  });

  it('does not report broken ARIA references when all counters are zero', () => {
    const snapshot = makeSnapshot(makeMainAndH1(), {
      ariaLabelledByBrokenElementCount: 0,
      ariaDescribedByBrokenElementCount: 0,
      ariaBrokenReferenceCount: 0,
    });

    const result = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(
      result.findings.some(
        (finding) => finding.ruleId === 'ARIA_BROKEN_REFERENCE',
      ),
    ).toBe(false);
  });

  it('Rule 13: detects and deduplicates runtime JavaScript errors with occurrence count', () => {
    const snapshot = makeSnapshot(makeMainAndH1());
    const pageErrors = [
      {
        name: 'TypeError',
        message: 'Cannot read properties of undefined',
        timestamp: '2026-11-28T05:00:01.000Z',
      },
      {
        name: 'TypeError',
        message: 'Cannot read properties of undefined',
        timestamp: '2026-11-28T05:00:02.000Z',
      },
    ];

    const res = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors,
    });

    expect(res.findings).toHaveLength(1);
    expect(res.findings[0]).toMatchObject({
      ruleId: 'RUNTIME_JS_ERROR',
      category: 'runtime',
      severity: 'high',
      classification: 'confirmed-defect',
      evidence: {
        errorName: 'TypeError',
        occurrenceCount: 2,
      },
    });

    const runtimeOnly = detectRuntimeOnlyFindings(snapshot.pageUrl, pageErrors);
    expect(runtimeOnly.findings).toHaveLength(1);
    expect(runtimeOnly.findingSummary.total).toBe(1);
  });

  it('avoids duplicate findings for the same rule and element and summarizes counts accurately', () => {
    const duplicateElement: DiscoveredSnapshotElement = {
      elementType: 'button',
      tagName: 'button',
      accessibleName: null,
      visibleText: null,
      inputType: null,
      placeholder: null,
      accessibleLabel: null,
      href: null,
      src: null,
      alt: null,
      visible: true,
      enabled: true,
      selector: '#dup-btn',
      elementKey: 'button#0',
    };

    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      duplicateElement,
      duplicateElement,
    ]);

    const res = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
    });

    expect(res.findings).toHaveLength(1);
    expect(res.findingSummary.total).toBe(1);
    expect(res.findingSummary.bySeverity.medium).toBe(1);
    expect(res.findingSummary.byCategory.accessibility).toBe(1);
    expect(res.findings[0]?.remediationSuggestion).toBeTruthy();
  });

  it('Milestone 5B: generates distinct validation-failure and navigation-failure findings with remediation suggestions', () => {
    const snapshot = makeSnapshot(makeMainAndH1());
    const now = '2026-11-28T05:00:00.000Z';

    const res = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
      interactiveActions: [
        {
          actionId: 'act-form-1',
          actionType: 'test_form_required_fields',
          category: 'form',
          target: '#demo-form',
          selector: '#demo-form',
          targetDescription: '<form#demo-form>',
          riskLevel: 'REVERSIBLE',
          reason: 'Safe required test',
          expectedOutcome: 'Blocks empty submit',
          timeoutMs: 4000,
          status: 'failed',
          startedAt: now,
          endedAt: now,
          durationMs: 45,
          message: 'Empty submission did not block.',
          failureReason: 'Missing required validation.',
          skipReasonCode: null,
          evidence: {
            ruleHint: 'FORM_REQUIRED_VALIDATION_MISSING',
            requiredFieldCount: 2,
          },
          screenshotFileName: null,
        },
        {
          actionId: 'act-nav-1',
          actionType: 'navigate_internal_link',
          category: 'navigation',
          target: 'https://example.com/broken',
          selector: 'a[href="/broken"]',
          targetDescription: '<a> "Broken"',
          riskLevel: 'READ_ONLY',
          reason: 'Safe internal link',
          expectedOutcome: 'HTTP < 400',
          timeoutMs: 4000,
          status: 'failed',
          startedAt: now,
          endedAt: now,
          durationMs: 30,
          message: 'HTTP 404 returned.',
          failureReason: 'Destination returned HTTP 404.',
          skipReasonCode: null,
          evidence: {
            ruleHint: 'INTERACTIVE_NAV_BROKEN_DESTINATION',
            httpStatus: 404,
          },
          screenshotFileName: null,
        },
        {
          actionId: 'act-form-2',
          actionType: 'skip_form_interaction',
          category: 'form',
          target: '#payment-form',
          selector: '#payment-form',
          targetDescription: '<form#payment-form>',
          riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
          reason: 'Payment form skipped',
          expectedOutcome: 'Skipped',
          timeoutMs: 4000,
          status: 'skipped',
          startedAt: now,
          endedAt: now,
          durationMs: 0,
          message: 'Payment form skipped.',
          failureReason: null,
          skipReasonCode: 'PAYMENT_OR_ORDER_FORM_SKIPPED',
          evidence: {},
          screenshotFileName: null,
        },
      ],
    });

    expect(res.findings).toHaveLength(2);
    expect(res.findings[0]).toMatchObject({
      ruleId: 'FORM_REQUIRED_VALIDATION_MISSING',
      category: 'validation',
      classification: 'validation-failure',
    });
    expect(res.findings[0]?.remediationSuggestion).toBeTruthy();

    expect(res.findings[1]).toMatchObject({
      ruleId: 'INTERACTIVE_NAV_BROKEN_DESTINATION',
      category: 'navigation',
      classification: 'navigation-failure',
    });
    expect(res.findings[1]?.remediationSuggestion).toBeTruthy();
    expect(res.findingSummary.byCategory.validation).toBe(1);
    expect(res.findingSummary.byClassification).toEqual({
      'confirmed-defect': 0,
      'accessibility-warning': 0,
      'navigation-failure': 1,
      'validation-failure': 1,
    });
  });

  it('does not assign High severity to navigation failures lacking corroborating evidence or auth-related outcomes, and preserves structured evidence', () => {
    const snapshot = makeSnapshot(makeMainAndH1());
    const now = '2026-12-05T10:00:00.000Z';

    const res = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
      interactiveActions: [
        {
          actionId: 'act-nav-uncorroborated',
          actionType: 'navigate_internal_link',
          category: 'navigation',
          target: 'https://example.com/ambiguous',
          selector: 'a[href="/ambiguous"]',
          targetDescription: '<a> "Ambiguous"',
          riskLevel: 'READ_ONLY',
          reason: 'Safe internal link',
          expectedOutcome: 'Navigates safely',
          timeoutMs: 4000,
          status: 'failed',
          startedAt: now,
          endedAt: now,
          durationMs: 120,
          message: 'No URL transition observed.',
          failureReason: 'Link click did not change URL.',
          skipReasonCode: null,
          evidence: {
            ruleHint: 'INTERACTIVE_NAV_FAILURE',
            expectedUrl: 'https://example.com/ambiguous',
            finalUrl: 'https://example.com/app',
            urlChanged: false,
            domChanged: false,
            authRelated: false,
          },
          screenshotFileName: null,
        },
        {
          actionId: 'act-nav-auth',
          actionType: 'navigate_internal_link',
          category: 'navigation',
          target: 'https://example.com/admin',
          selector: 'a[href="/admin"]',
          targetDescription: '<a> "Admin"',
          riskLevel: 'READ_ONLY',
          reason: 'Safe internal link',
          expectedOutcome: 'Navigates safely',
          timeoutMs: 4000,
          status: 'failed',
          startedAt: now,
          endedAt: now,
          durationMs: 90,
          message: 'Redirected to login.',
          failureReason: 'Authentication required.',
          skipReasonCode: null,
          evidence: {
            ruleHint: 'INTERACTIVE_NAV_FAILURE',
            expectedUrl: 'https://example.com/admin',
            finalUrl: 'https://example.com/login',
            urlChanged: true,
            observedUrlTransitions:
              'https://example.com/admin -> https://example.com/login',
            domChanged: true,
            authRelated: true,
          },
          screenshotFileName: 'run-act-nav-auth.png',
        },
        {
          actionId: 'act-nav-timeout',
          actionType: 'navigate_internal_link',
          category: 'navigation',
          target: 'https://example.com/slow',
          selector: 'a[href="/slow"]',
          targetDescription: '<a> "Slow"',
          riskLevel: 'READ_ONLY',
          reason: 'Safe internal link',
          expectedOutcome: 'Navigates safely',
          timeoutMs: 4000,
          status: 'failed',
          startedAt: now,
          endedAt: now,
          durationMs: 4000,
          message: 'Navigation timed out.',
          failureReason: 'Navigation exceeded timeout of 4000ms.',
          skipReasonCode: null,
          evidence: {
            ruleHint: 'INTERACTIVE_NAV_FAILURE',
            expectedUrl: 'https://example.com/slow',
            finalUrl: 'https://example.com/app',
            urlChanged: false,
            domChanged: false,
            authRelated: false,
            timedOut: true,
          },
          screenshotFileName: 'run-act-nav-timeout.png',
        },
      ],
    });

    expect(res.findings).toHaveLength(3);
    expect(res.findings[0]).toMatchObject({
      ruleId: 'INTERACTIVE_NAV_FAILURE',
      severity: 'low',
      evidence: {
        expectedUrl: 'https://example.com/ambiguous',
        finalUrl: 'https://example.com/app',
        urlChanged: false,
        domChanged: false,
        authRelated: false,
        screenshotFileName: null,
      },
    });
    expect(res.findings[1]).toMatchObject({
      ruleId: 'INTERACTIVE_NAV_FAILURE',
      severity: 'low',
      evidence: {
        expectedUrl: 'https://example.com/admin',
        finalUrl: 'https://example.com/login',
        urlChanged: true,
        observedUrlTransitions:
          'https://example.com/admin -> https://example.com/login',
        domChanged: true,
        authRelated: true,
        screenshotFileName: 'run-act-nav-auth.png',
      },
    });
    expect(res.findings[2]).toMatchObject({
      ruleId: 'INTERACTIVE_NAV_FAILURE',
      severity: 'high',
      evidence: {
        timedOut: true,
        screenshotFileName: 'run-act-nav-timeout.png',
      },
    });
  });

  it('distinguishes security_policy, execution_budget, safety_guard, and legacy uncategorized blocked requests in BROKEN_IMAGE detection', () => {
    const now = '2026-12-05T10:00:00.000Z';
    const makeImage = (
      selector: string,
      elementKey: string,
      src: string,
    ): DiscoveredSnapshotElement => ({
      elementType: 'image',
      tagName: 'img',
      accessibleName: 'Test asset',
      visibleText: null,
      inputType: null,
      placeholder: null,
      accessibleLabel: null,
      href: null,
      src,
      alt: 'Test asset',
      visible: true,
      enabled: true,
      selector,
      elementKey,
      hasAltAttribute: true,
      isPresentation: false,
      isHiddenInDom: false,
      hasSrc: true,
      imageComplete: true,
      imageNaturalWidth: 0,
    });

    const snapshot = makeSnapshot([
      ...makeMainAndH1(),
      makeImage('#img-budget', 'image#0', 'https://cdn.example.com/chunk.png'),
      makeImage('#img-guard', 'image#1', 'https://example.com/guarded.png'),
      makeImage('#img-policy', 'image#2', 'http://127.0.0.1:8080/internal.png'),
      makeImage('#img-legacy-unknown', 'image#3', 'https://legacy.example.com/a.png'),
      makeImage('#img-legacy-budget', 'image#4', 'https://legacy.example.com/b.png'),
    ]);

    const res = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot,
      brokenLinks: [],
      pageErrors: [],
      blockedRequests: [
        {
          url: 'https://cdn.example.com/chunk.png',
          resourceType: 'image',
          reason: 'Request limit of 100 exceeded.',
          category: 'execution_budget',
          timestamp: now,
        },
        {
          url: 'https://example.com/guarded.png',
          resourceType: 'image',
          reason:
            'Form validation safety guard blocked potentially state-changing GET request (https://example.com/guarded.png).',
          category: 'safety_guard',
          timestamp: now,
        },
        {
          url: 'http://127.0.0.1:8080/internal.png',
          resourceType: 'image',
          reason:
            'Target URL must not target loopback, private network, link-local, or reserved IP addresses.',
          category: 'security_policy',
          timestamp: now,
        },
        {
          url: 'https://legacy.example.com/a.png',
          resourceType: 'image',
          reason: 'Blocked by legacy rule without category.',
          timestamp: now,
        },
        {
          url: 'https://legacy.example.com/b.png',
          resourceType: 'image',
          reason: 'Request limit of 100 exceeded.',
          timestamp: now,
        },
      ],
    });

    const bySelector = new Map(res.findings.map((f) => [f.selector, f]));
    expect(bySelector.get('#img-budget')?.evidence.blockedBySecurityPolicy).toBe(
      false,
    );
    expect(bySelector.get('#img-budget')?.description).not.toMatch(
      /security policy/i,
    );
    expect(bySelector.get('#img-guard')?.evidence.blockedBySecurityPolicy).toBe(
      false,
    );
    expect(bySelector.get('#img-policy')?.evidence.blockedBySecurityPolicy).toBe(
      true,
    );
    expect(bySelector.get('#img-policy')?.description).toMatch(
      /blocked by worker security policy/i,
    );
    expect(
      bySelector.get('#img-legacy-unknown')?.evidence.blockedBySecurityPolicy,
    ).toBe(true);
    expect(
      bySelector.get('#img-legacy-budget')?.evidence.blockedBySecurityPolicy,
    ).toBe(false);

    // Backward-compatibility: legacy callers passing only blockedRequestUrls
    const legacyUrlsRes = detectDeterministicFindings({
      pageUrl: snapshot.pageUrl,
      snapshot: makeSnapshot([
        ...makeMainAndH1(),
        makeImage('#img-only-url', 'image#0', 'http://169.254.169.254/imds.png'),
      ]),
      brokenLinks: [],
      pageErrors: [],
      blockedRequestUrls: new Set(['http://169.254.169.254/imds.png']),
    });
    expect(legacyUrlsRes.findings[0]?.evidence.blockedBySecurityPolicy).toBe(
      true,
    );
  });
});


