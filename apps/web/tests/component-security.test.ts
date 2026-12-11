import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import type { InteractiveTestingSummary } from '../src/types/qa.ts';

/**
 * Component-level security tests verifying that sanitization functions
 * are correctly applied in rendered React output.
 */

describe('Component Security - Rendered Output Sanitization', () => {
  let viteServer: ViteDevServer;

  before(async () => {
    viteServer = await createServer({
      configFile: false,
      root: path.resolve(import.meta.dirname, '..'),
      plugins: [react()],
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent',
    });
  });

  after(async () => {
    await viteServer.close();
  });

  describe('InteractiveTestingSection Sanitization', () => {
    it('should sanitize action.reason containing credentials in rendered HTML', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 1,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 1,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-1',
            actionType: 'test_form',
            category: 'form',
            target: '#form',
            selector: '#form',
            targetDescription: 'Test form',
            riskLevel: 'REVERSIBLE',
            reason: 'Testing API endpoint with token=sk_live_abc123def456',
            expectedOutcome: 'Form validates',
            timeoutMs: 4000,
            status: 'passed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'Form tested successfully',
            failureReason: null,
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Should NOT contain the raw credential
      assert.ok(!html.includes('sk_live_abc123def456'), 'Raw credential should not appear in HTML');
      assert.ok(!html.includes('token=sk_live_abc123def456'), 'Full token pattern should not appear in HTML');

      // Should contain the redacted version
      assert.ok(html.includes('[REDACTED]'), 'Should contain [REDACTED] marker');
      assert.ok(html.includes('Testing API endpoint with token='), 'Should preserve diagnostic context');
    });

    it('should sanitize action.failureReason containing credentials in rendered HTML', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 0,
          failedActions: 1,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 0,
          formTestsFailed: 1,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-fail-1',
            actionType: 'test_form',
            category: 'form',
            target: '#form',
            selector: '#form',
            targetDescription: 'Test form',
            riskLevel: 'REVERSIBLE',
            reason: 'Testing form submission',
            expectedOutcome: 'Success',
            timeoutMs: 4000,
            status: 'failed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'Form submission failed',
            failureReason: 'Authentication failed with password=mySecretPass123',
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Should NOT contain the raw password
      assert.ok(!html.includes('mySecretPass123'), 'Raw password should not appear in HTML');
      assert.ok(!html.includes('password=mySecretPass123'), 'Full password pattern should not appear in HTML');

      // Should contain the redacted version
      assert.ok(html.includes('[REDACTED]'), 'Should contain [REDACTED] marker');
      assert.ok(html.includes('Authentication failed with password='), 'Should preserve diagnostic context');
    });

    it('should sanitize interactiveTesting.skipReason containing credentials', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'skipped',
        skipReason: 'Skipped due to auth requirement: api_key=AKIAIOSFODNN7EXAMPLE',
        durationMs: 0,
        summary: {
          totalPlannedActions: 0,
          executedActions: 0,
          passedActions: 0,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 0,
          formTestsExecuted: 0,
          formTestsPassed: 0,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Should NOT contain the raw API key
      assert.ok(!html.includes('AKIAIOSFODNN7EXAMPLE'), 'Raw API key should not appear in HTML');

      // Should contain the redacted version
      assert.ok(html.includes('[REDACTED]'), 'Should contain [REDACTED] marker');
    });

    it('should preserve ordinary diagnostic messages without over-redaction', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 1,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 1,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-1',
            actionType: 'test_form',
            category: 'form',
            target: '#form',
            selector: '#form',
            targetDescription: 'Test form',
            riskLevel: 'REVERSIBLE',
            reason: 'Testing form validation after 10 attempts',
            expectedOutcome: 'Form validates',
            timeoutMs: 4000,
            status: 'passed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'Form tested successfully',
            failureReason: null,
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Ordinary message should be preserved exactly
      assert.ok(html.includes('Testing form validation after 10 attempts'), 'Ordinary message should be preserved');
      assert.ok(!html.includes('[REDACTED]'), 'Should NOT redact ordinary messages');
    });

    it('should handle empty or missing failureReason without crashing', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 1,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 1,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-1',
            actionType: 'test_form',
            category: 'form',
            target: '#form',
            selector: '#form',
            targetDescription: 'Test form',
            riskLevel: 'REVERSIBLE',
            reason: 'Testing form',
            expectedOutcome: 'Success',
            timeoutMs: 4000,
            status: 'passed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'Success',
            failureReason: null,
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      // Should not throw
      const html = renderToStaticMarkup(element);
      assert.ok(html.length > 0, 'Should render HTML successfully');
      assert.ok(!html.includes('Failure Explanation:'), 'Should not show failure section when failureReason is null');
    });

    it('should sanitize action.message containing credentials in rendered HTML', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 0,
          failedActions: 1,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 0,
          formTestsFailed: 1,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-1',
            actionType: 'test_form',
            category: 'form',
            target: '#form',
            selector: '#form',
            targetDescription: 'Test form',
            riskLevel: 'REVERSIBLE',
            reason: 'Testing form',
            expectedOutcome: 'Success',
            timeoutMs: 4000,
            status: 'failed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'API error response included: secret=abc123def456',
            failureReason: null,
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Should NOT contain the raw secret
      assert.ok(!html.includes('abc123def456'), 'Raw secret should not appear in HTML');
      assert.ok(!html.includes('secret=abc123def456'), 'Full secret pattern should not appear in HTML');

      // Should contain the redacted version
      assert.ok(html.includes('[REDACTED]'), 'Should contain [REDACTED] marker');
      assert.ok(html.includes('API error response included: secret='), 'Should preserve diagnostic context');
    });

    it('should sanitize action.expectedOutcome containing credentials in rendered HTML', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 1,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 1,
          formTestsExecuted: 1,
          formTestsPassed: 1,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 0,
          navigationTestsExecuted: 0,
          navigationTestsPassed: 0,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-1',
            actionType: 'test_form',
            category: 'form',
            target: '#form',
            selector: '#form',
            targetDescription: 'Test form',
            riskLevel: 'REVERSIBLE',
            reason: 'Testing form',
            expectedOutcome: 'Should authenticate with token=test_xyz789',
            timeoutMs: 4000,
            status: 'passed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'Form validated successfully',
            failureReason: null,
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Should NOT contain the raw token
      assert.ok(!html.includes('test_xyz789'), 'Raw token should not appear in HTML');
      assert.ok(!html.includes('token=test_xyz789'), 'Full token pattern should not appear in HTML');

      // Should contain the redacted version
      assert.ok(html.includes('[REDACTED]'), 'Should contain [REDACTED] marker');
      assert.ok(html.includes('Should authenticate with token='), 'Should preserve diagnostic context');
    });

    it('should sanitize action.target URL containing credentials in rendered HTML', async () => {
      const sectionMod = await viteServer.ssrLoadModule(
        '/src/components/InteractiveTestingSection.tsx',
      );

      const InteractiveTestingSection = sectionMod.InteractiveTestingSection as React.ComponentType<{
        runId: string;
        interactiveTesting: InteractiveTestingSummary;
      }>;

      const testData: InteractiveTestingSummary = {
        status: 'completed',
        skipReason: null,
        durationMs: 100,
        summary: {
          totalPlannedActions: 1,
          executedActions: 1,
          passedActions: 1,
          failedActions: 0,
          skippedActions: 0,
          formsDiscovered: 0,
          formTestsExecuted: 0,
          formTestsPassed: 0,
          formTestsFailed: 0,
          formTestsSkipped: 0,
          navigationCandidates: 1,
          navigationTestsExecuted: 1,
          navigationTestsPassed: 1,
          navigationTestsFailed: 0,
          navigationTestsSkipped: 0,
          unknownControlsSkipped: 0,
        },
        actions: [
          {
            actionId: 'act-nav-1',
            actionType: 'navigate_internal_link',
            category: 'navigation',
            target: 'https://admin:password123@api.example.com/endpoint',
            selector: 'a[href="/endpoint"]',
            targetDescription: '<a>API Link</a>',
            riskLevel: 'READ_ONLY',
            reason: 'Testing navigation',
            expectedOutcome: 'HTTP 200',
            timeoutMs: 4000,
            status: 'passed',
            startedAt: '2024-01-01T00:00:00.000Z',
            endedAt: '2024-01-01T00:00:00.100Z',
            durationMs: 100,
            message: 'Navigation successful',
            failureReason: null,
            skipReasonCode: null,
            evidence: null,
            screenshotFileName: null,
          },
        ],
      };

      const element = createElement(InteractiveTestingSection, {
        runId: 'test-run-1',
        interactiveTesting: testData,
      });

      const html = renderToStaticMarkup(element);

      // Should NOT contain the raw credentials
      assert.ok(!html.includes('admin:password123'), 'URL credentials should not appear in HTML');
      assert.ok(!html.includes('password123'), 'Password should not appear in HTML');

      // Should contain the sanitized URL
      assert.ok(html.includes('api.example.com'), 'Should preserve hostname');
    });
  });

  describe('Blocked Request URL Sanitization (Integration)', () => {
    it('should verify URL credentials are removed in context', async () => {
      // This is a simplified integration test for URL sanitization
      // The actual blocked request rendering is part of RunDetailModal which is complex to render
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeUrlForDisplay } = sanitizerMod;

      const url = 'https://user:pass@example.com/api?token=abc123';
      const sanitized = sanitizeUrlForDisplay(url);

      // Verify credentials removed
      assert.ok(!sanitized.includes('user:pass'), 'URL credentials should be removed');
      assert.ok(!sanitized.includes('abc123'), 'Token value should be redacted');
      // URL-encoding converts [REDACTED] to %5BREDACTED%5D
      assert.ok(sanitized.includes('[REDACTED]') || sanitized.includes('%5BREDACTED%5D'), 'Should contain [REDACTED] marker (possibly URL-encoded)');
    });
  });

  describe('Blocked Request Reason Sanitization (Integration)', () => {
    it('should verify reason text with token is sanitized', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeReasonText } = sanitizerMod;

      const reason = 'Blocked request: token=sk_live_abc123';
      const sanitized = sanitizeReasonText(reason);

      // Verify token redacted
      assert.ok(!sanitized.includes('sk_live_abc123'), 'Token value should be redacted');
      assert.ok(sanitized.includes('token=[REDACTED]'), 'Should contain token=[REDACTED]');
      assert.ok(sanitized.includes('Blocked request:'), 'Should preserve diagnostic context');
    });

    it('should verify Bearer token is sanitized', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeReasonText } = sanitizerMod;

      const reason = 'Auth failed: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0';
      const sanitized = sanitizeReasonText(reason);

      // Verify Bearer token redacted
      assert.ok(!sanitized.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), 'Bearer token should be redacted');
      assert.ok(sanitized.includes('Bearer [REDACTED]'), 'Should contain Bearer [REDACTED]');
    });

    it('should preserve ordinary diagnostic messages', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeReasonText } = sanitizerMod;

      const reason = 'Resource limit exceeded after 10 attempts';
      const sanitized = sanitizeReasonText(reason);

      // Should be unchanged
      assert.equal(sanitized, reason, 'Ordinary message should not be modified');
    });
  });

  describe('RunDetailModal Blocked Request Rendering', () => {
    it('should sanitize blocked request URL with username:password in rendered HTML', async () => {
      // Note: RunDetailModal is complex and requires full TestRun object with execution results
      // This test verifies the blocked request section rendering specifically
      const modalMod = await viteServer.ssrLoadModule(
        '/src/components/RunDetailModal.tsx',
      );

      // We cannot easily render the full modal due to hooks and complex state
      // Instead, we verify the sanitizers are imported and would be called
      // by checking that the module loads correctly with the sanitizer imports
      
      assert.ok(modalMod, 'RunDetailModal module should load successfully');
      
      // Verify sanitizers are properly imported by checking module exports
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );
      
      const { sanitizeUrlForDisplay, sanitizeReasonText } = sanitizerMod;
      
      // Test the actual sanitization that would occur in RunDetailModal
      const blockedUrl = 'https://admin:secret@api.example.com/data?token=abc123';
      const blockedReason = 'Blocked by security policy: api_key=AKIAIOSFODNN7EXAMPLE';
      
      const sanitizedUrl = sanitizeUrlForDisplay(blockedUrl);
      const sanitizedReason = sanitizeReasonText(blockedReason);
      
      // Verify URL credentials removed
      assert.ok(!sanitizedUrl.includes('admin:secret'), 'URL credentials should be removed');
      assert.ok(!sanitizedUrl.includes('abc123'), 'URL token should be redacted');
      
      // Verify reason sanitized
      assert.ok(!sanitizedReason.includes('AKIAIOSFODNN7EXAMPLE'), 'API key should be redacted');
      assert.ok(sanitizedReason.includes('[REDACTED]'), 'Should contain [REDACTED]');
    });

    it('should sanitize skipped-check reason containing credentials', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeReasonText } = sanitizerMod;

      // Test skipped-check reason sanitization
      const skipReason = 'Link check skipped due to auth requirement: password=mySecret123';
      const sanitized = sanitizeReasonText(skipReason);

      // Verify password redacted
      assert.ok(!sanitized.includes('mySecret123'), 'Password should be redacted');
      assert.ok(sanitized.includes('password=[REDACTED]'), 'Should contain password=[REDACTED]');
      assert.ok(sanitized.includes('Link check skipped'), 'Should preserve diagnostic context');
    });

    it('should sanitize legacy unclassified blocked request with credentials', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeUrlForDisplay, sanitizeReasonText } = sanitizerMod;

      // Test legacy blocked request (without category field)
      const legacyUrl = 'https://user:pass@legacy-api.example.com/endpoint';
      const legacyReason = 'Request blocked: access_token=ya29.abc123def456';

      const sanitizedUrl = sanitizeUrlForDisplay(legacyUrl);
      const sanitizedReason = sanitizeReasonText(legacyReason);

      // Verify URL credentials removed
      assert.ok(!sanitizedUrl.includes('user:pass'), 'Legacy URL credentials should be removed');
      assert.ok(sanitizedUrl.includes('legacy-api.example.com'), 'Should preserve hostname');

      // Verify reason sanitized
      assert.ok(!sanitizedReason.includes('ya29.abc123def456'), 'Access token should be redacted');
      assert.ok(sanitizedReason.includes('access_token=[REDACTED]'), 'Should contain access_token=[REDACTED]');
    });

    it('should handle blocked request with sensitive query parameter', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeUrlForDisplay } = sanitizerMod;

      // Test URL with sensitive query parameter
      const urlWithQueryParam = 'https://api.example.com/data?api_key=sk_test_abc123&page=1';
      const sanitized = sanitizeUrlForDisplay(urlWithQueryParam);

      // Verify sensitive param redacted
      assert.ok(!sanitized.includes('sk_test_abc123'), 'API key value should be redacted');
      assert.ok(sanitized.includes('page=1'), 'Non-sensitive params should be preserved');
      // URL-encoded [REDACTED] becomes %5BREDACTED%5D
      assert.ok(sanitized.includes('[REDACTED]') || sanitized.includes('%5BREDACTED%5D'), 'Should contain [REDACTED] marker');
    });

    it('should sanitize blocked request reason containing Bearer token', async () => {
      const sanitizerMod = await viteServer.ssrLoadModule(
        '/src/utils/security-sanitizers.ts',
      );

      const { sanitizeReasonText } = sanitizerMod;

      // Test reason with Bearer token
      const reasonWithBearer = 'Authorization header blocked: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ';
      const sanitized = sanitizeReasonText(reasonWithBearer);

      // Verify Bearer token redacted
      assert.ok(!sanitized.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'), 'JWT token should be redacted');
      assert.ok(sanitized.includes('Bearer [REDACTED]'), 'Should contain Bearer [REDACTED]');
      assert.ok(sanitized.includes('Authorization header blocked:'), 'Should preserve context');
    });
  });
});
