import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { InteractiveTestingSummary } from '../src/types/qa.ts';

describe('Dashboard Milestone 5B UI rendering (InteractiveTestingSection & StatusBadges)', () => {
  let viteServer: ViteDevServer;

  before(async () => {
    viteServer = await createServer({
      root: path.resolve(import.meta.dirname, '..'),
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
  });

  after(async () => {
    await viteServer.close();
  });

  it('renders interactive testing summary, form/nav breakdowns, risk badges, failure explanations, evidence, and action screenshots', async () => {
    const sectionMod = await viteServer.ssrLoadModule(
      '/src/components/InteractiveTestingSection.tsx',
    );
    const badgeMod = await viteServer.ssrLoadModule(
      '/src/components/StatusBadge.tsx',
    );

    const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
      runId: string;
      interactiveTesting: InteractiveTestingSummary;
    }>;
    const FindingClassificationBadge = badgeMod.FindingClassificationBadge as React.ComponentType<{
      classification:
        | 'confirmed-defect'
        | 'accessibility-warning'
        | 'navigation-failure'
        | 'validation-failure';
    }>;

    const summary: InteractiveTestingSummary = {
      status: 'completed',
      skipReason: null,
      durationMs: 425,
      summary: {
        totalPlannedActions: 4,
        executedActions: 2,
        passedActions: 1,
        failedActions: 1,
        skippedActions: 2,
        formsDiscovered: 2,
        formTestsExecuted: 1,
        formTestsPassed: 1,
        formTestsFailed: 0,
        formTestsSkipped: 1,
        navigationCandidates: 1,
        navigationTestsExecuted: 1,
        navigationTestsPassed: 0,
        navigationTestsFailed: 1,
        navigationTestsSkipped: 0,
        unknownControlsSkipped: 1,
      },
      actions: [
        {
          actionId: 'act-form-1',
          actionType: 'test_form_required_fields',
          category: 'form',
          target: '#prefs-form',
          selector: '#prefs-form',
          targetDescription: '<form#prefs-form>',
          riskLevel: 'REVERSIBLE',
          reason: 'Safe required-field constraint check',
          expectedOutcome: 'Blocks empty submission',
          timeoutMs: 4000,
          status: 'passed',
          startedAt: '2026-11-28T04:00:01.000Z',
          endedAt: '2026-11-28T04:00:01.100Z',
          durationMs: 100,
          message: 'Verified required-field validation blocked empty submission.',
          failureReason: null,
          skipReasonCode: null,
          evidence: { requiredFieldCount: 2, urlUnchanged: true },
          screenshotFileName: 'run-5b-act-form-1.png',
        },
        {
          actionId: 'act-nav-1',
          actionType: 'navigate_internal_link',
          category: 'navigation',
          target: 'https://example.com/missing',
          selector: 'a[href="/missing"]',
          targetDescription: '<a> "Missing"',
          riskLevel: 'READ_ONLY',
          reason: 'Safe internal navigation link',
          expectedOutcome: 'HTTP < 400',
          timeoutMs: 4000,
          status: 'failed',
          startedAt: '2026-11-28T04:00:01.100Z',
          endedAt: '2026-11-28T04:00:01.200Z',
          durationMs: 100,
          message: 'Broken destination: HTTP 404.',
          failureReason: 'Clicked link navigated to /missing returning HTTP 404.',
          skipReasonCode: null,
          evidence: { httpStatus: 404 },
          screenshotFileName: null,
        },
        {
          actionId: 'act-form-2',
          actionType: 'skip_form_interaction',
          category: 'form',
          target: '#checkout-form',
          selector: '#checkout-form',
          targetDescription: '<form#checkout-form>',
          riskLevel: 'DESTRUCTIVE_OR_EXTERNAL',
          reason: 'Skipped payment form to prevent charges.',
          expectedOutcome: 'Skipped safely',
          timeoutMs: 4000,
          status: 'skipped',
          startedAt: '2026-11-28T04:00:01.200Z',
          endedAt: '2026-11-28T04:00:01.200Z',
          durationMs: 0,
          message: 'Skipped payment form to prevent charges.',
          failureReason: null,
          skipReasonCode: 'PAYMENT_OR_ORDER_FORM_SKIPPED',
          evidence: { formMethod: 'post' },
          screenshotFileName: null,
        },
        {
          actionId: 'act-ctrl-1',
          actionType: 'skip_unknown_control',
          category: 'control',
          target: '#mystery-btn',
          selector: '#mystery-btn',
          targetDescription: '<button> "Mystery"',
          riskLevel: 'REVERSIBLE',
          reason: 'Skipped unknown control.',
          expectedOutcome: 'Skipped safely',
          timeoutMs: 4000,
          status: 'skipped',
          startedAt: '2026-11-28T04:00:01.200Z',
          endedAt: '2026-11-28T04:00:01.200Z',
          durationMs: 0,
          message: 'Skipped unknown control.',
          failureReason: null,
          skipReasonCode: 'UNKNOWN_CONTROL_SKIPPED',
          evidence: {},
          screenshotFileName: null,
        },
      ],
    };

    const html = renderToStaticMarkup(
      createElement(InteractiveTestingSection, {
        runId: 'run-5b',
        interactiveTesting: summary,
      }),
    );

    assert.match(html, /Interactive Testing Summary/);
    assert.match(html, /Form Tests Executed/);
    assert.match(html, /Nav Tests Executed/);
    assert.match(html, /Actions Passed/);
    assert.match(html, /Actions Failed/);
    assert.match(html, /Actions Skipped/);
    assert.match(html, /act-form-1/);
    assert.match(html, /act-nav-1/);
    assert.match(html, /REVERSIBLE/);
    assert.match(html, /READ_ONLY/);
    assert.match(html, /DESTRUCTIVE_OR_EXTERNAL/);
    assert.match(html, /Failure Explanation:/);
    assert.match(html, /Clicked link navigated to \/missing returning HTTP 404\./);
    assert.match(html, /requiredFieldCount: 2/);
    assert.match(html, /\/test-runs\/run-5b\/screenshots\/run-5b-act-form-1\.png/);

    const badgesHtml = renderToStaticMarkup(
      createElement(
        'div',
        null,
        createElement(FindingClassificationBadge, {
          classification: 'confirmed-defect',
        }),
        createElement(FindingClassificationBadge, {
          classification: 'accessibility-warning',
        }),
        createElement(FindingClassificationBadge, {
          classification: 'navigation-failure',
        }),
        createElement(FindingClassificationBadge, {
          classification: 'validation-failure',
        }),
      ),
    );
    assert.match(badgesHtml, /Confirmed Defect/);
    assert.match(badgesHtml, /Accessibility Warning/);
    assert.match(badgesHtml, /Navigation Failure/);
    assert.match(badgesHtml, /Validation Failure/);
  });
});
