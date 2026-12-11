import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseWorkerConfig } from '../src/config/env.js';
import { PlaywrightJobRunner } from '../src/execution/playwright-runner.js';
import { ensureArtifactsDirectories, resolveSafeScreenshotPath } from '../src/security/artifacts.js';
import { defaultDnsResolver, WorkerUrlSecurityService } from '../src/security/url-security.js';
import type { ExecutionJobRequest, PlannerStep } from '../src/types/contracts.js';

describe('PlaywrightJobRunner (real headless Chromium against controlled local fixtures)', () => {
  let fixtureServer: Server;
  let fixtureOrigin: string;
  let blockedSinkServer: Server;
  let blockedSinkHits = 0;
  let tempArtifactsDir: string;

  beforeAll(async () => {
    tempArtifactsDir = await mkdtemp(
      path.join(os.tmpdir(), 'autoqa-worker-pw-'),
    );

    blockedSinkServer = createServer((_req, res) => {
      blockedSinkHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('should never be reached');
    });
    await new Promise<void>((resolve) => {
      blockedSinkServer.listen(0, '127.0.0.1', () => resolve());
    });
    const blockedPort = (blockedSinkServer.address() as AddressInfo).port;

    fixtureServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const urlPath = req.url ?? '/';

      if (urlPath === '/slow-external-resource') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head>
              <title>Slow External Resource Fixture</title>
              <link rel="stylesheet" href="/slow-stylesheet.css">
            </head>
            <body>
              <main>
                <h1>Page HTML loaded immediately</h1>
                <p>The stylesheet is intentionally delayed.</p>
              </main>
          </body>
          </html>`);
        return;
      }

      if (urlPath === '/slow-stylesheet.css') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'text/css' });
            res.end('body { font-family: sans-serif; }');
          }
        }, 2500);
        return;
      }
      if (urlPath === '/healthy') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>AutoQA Fixture App</title></head>
            <body>
              <main>
                <h1>Welcome to AutoQA Fixture</h1>
                <p>Visible primary content for Playwright verification.</p>
                <nav><a href="/healthy">Home</a></nav>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/empty-title') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>   </title></head>
            <body><main><p>Content without a document title</p></main></body>
          </html>`);
        return;
      }

      if (urlPath === '/js-error') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>JS Error Fixture</title></head>
            <body>
              <main><p>Triggering uncaught error</p></main>
              <script>
                throw new Error('Uncaught fixture boom');
              </script>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/subresource-500') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Subresource 500 Fixture</title></head>
            <body>
              <main><p>Loading broken subresource</p></main>
              <script src="/api/fail-500"></script>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/api/fail-500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal Server Error' }));
        return;
      }

      if (urlPath === '/server-500') {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><head><title>Server Error</title></head><body><main>500 Error</main></body></html>');
        return;
      }

      if (urlPath === '/delayed-hydration') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Delayed Hydration Fixture</title></head>
            <body>
              <div id="app"></div>
              <script>
                // Simulate client-side rendering delay (1 second)
                setTimeout(() => {
                  const app = document.getElementById('app');
                  const main = document.createElement('main');
                  const h1 = document.createElement('h1');
                  h1.textContent = 'Content loaded after hydration';
                  const p = document.createElement('p');
                  p.textContent = 'This content appears after a 1-second delay to simulate SPA hydration.';
                  main.appendChild(h1);
                  main.appendChild(p);
                  app.appendChild(main);
                }, 1000);
              </script>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/empty-page-timeout') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Empty Page Timeout</title></head>
            <body>
              <div id="app"></div>
              <!-- Content never appears -->
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/hidden-landmark-only') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Hidden Landmark Only</title></head>
            <body>
              <main style="display: none;">
                <h1>Hidden Content</h1>
                <p>This landmark is not visible</p>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/visible-text-no-landmark') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Visible Text No Landmark</title></head>
            <body>
              <div>
                <h1>Visible Content Without Main Landmark</h1>
                <p>This page has visible text but no main or role=main element.</p>
              </div>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/visible-landmark') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Visible Landmark</title></head>
            <body>
              <main>
                <h1>Visible Primary Landmark</h1>
                <p>This page has a visible main landmark.</p>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/slow-hang') {
        // Intentionally delay response beyond worker execution timeout.
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><head><title>Late</title></head><body><main>Too late</main></body></html>');
          }
        }, 5000).unref();
        return;
      }

      if (urlPath === '/redirect-to-blocked-loopback') {
        res.writeHead(302, {
          Location: `http://127.0.0.1:${blockedPort}/secret`,
        });
        res.end();
        return;
      }

      if (urlPath === '/redirect-to-metadata') {
        res.writeHead(302, {
          Location: 'http://169.254.169.254/latest/meta-data/',
        });
        res.end();
        return;
      }

      if (urlPath === '/redirect-to-file') {
        res.writeHead(302, {
          Location: 'file:///etc/passwd',
        });
        res.end();
        return;
      }

      if (urlPath === '/redirect-loop-1') {
        res.writeHead(302, { Location: '/redirect-loop-2' });
        res.end();
        return;
      }

      if (urlPath === '/redirect-loop-2') {
        res.writeHead(302, { Location: '/redirect-loop-3' });
        res.end();
        return;
      }

      if (urlPath === '/redirect-loop-3') {
        res.writeHead(302, { Location: '/healthy' });
        res.end();
        return;
      }

      if (urlPath === '/popup-opener') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Popup Fixture</title></head>
            <body>
              <main><p>Attempting popup</p></main>
              <script>window.open('/healthy', '_blank');</script>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/unsafe-subresource') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Unsafe Subresource Fixture</title></head>
            <body>
              <main><p>Subresource SSRF test</p></main>
              <img src="http://127.0.0.1:${blockedPort}/leak.png" alt="blocked" />
              <img src="http://169.254.169.254/latest/meta-data/" alt="imds" />
              <iframe src="data:text/html,<h1>blocked</h1>"></iframe>
            </body>
          </html>`);
        return;
      }

      if (urlPath.startsWith('/budget-asset-')) {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end('window.__budgetLoaded = (window.__budgetLoaded || 0) + 1;');
        return;
      }

      if (urlPath === '/budget-subresources') {
        const scripts = Array.from(
          { length: 14 },
          (_, idx) => `<script src="/budget-asset-${idx + 1}.js"></script>`,
        ).join('');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Budget Subresources Fixture</title>${scripts}</head>
            <body>
              <main>
                <h1>Budget Subresources</h1>
                <p>Page loading more subresources than a 10-request budget.</p>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/budget-interactive-nav') {
        const scripts = Array.from(
          { length: 10 },
          (_, idx) => `<script src="/budget-asset-${idx + 1}.js"></script>`,
        ).join('');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Budget Interactive Nav Fixture</title>${scripts}</head>
            <body>
              <main>
                <h1>Budget Interactive Navigation</h1>
                <p>Clicking the link below occurs after the 10-request budget is exhausted.</p>
                <nav><a href="/healthy">Go Healthy</a></nav>
              </main>
            </body>
          </html>`);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Not Found</title></head><body><main>404 Not Found</main></body></html>');
    });

    await new Promise<void>((resolve) => {
      fixtureServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (fixtureServer.address() as AddressInfo).port;
    fixtureOrigin = `http://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    blockedSinkHits = 0;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      fixtureServer.close((err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      blockedSinkServer.close((err) => (err ? reject(err) : resolve()));
    });
    await rm(tempArtifactsDir, { recursive: true, force: true });
  });

  async function createRunner(
    overrides: Partial<Record<string, string>> = {},
  ): Promise<{
    runner: PlaywrightJobRunner;
    screenshotsDir: string;
  }> {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: 'test-worker-shared-secret-value-123456',
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      LOCAL_TEST_FIXTURE_ORIGIN: fixtureOrigin,
      WORKER_EXECUTION_TIMEOUT_MS: '15000',
      WORKER_NAVIGATION_TIMEOUT_MS: '5000',
      ...overrides,
    });
    await ensureArtifactsDirectories(config.artifactsDir, config.screenshotsDir);
    const security = new WorkerUrlSecurityService(defaultDnsResolver, {
      localTestFixtureOrigin: config.localTestFixtureOrigin,
    });
    return {
      runner: new PlaywrightJobRunner(config, security),
      screenshotsDir: config.screenshotsDir,
    };
  }

  function makeJob(
    testRunId: string,
    pathSuffix: string,
    steps?: PlannerStep[],
  ): ExecutionJobRequest {
    const targetUrl = `${fixtureOrigin}${pathSuffix}`;
    return {
      testRunId,
      websiteUrl: targetUrl,
      testGoal: 'Verify user login flow and baseline page health',
      plan: {
        plan_id: 'plan-fixture-123',
        target_url: targetUrl,
        goal: 'Verify user login flow and baseline page health',
        strategy: 'deterministic-baseline',
        estimated_steps: steps ? steps.length : 5,
        steps: steps ?? [
          {
            step_number: 1,
            action: 'navigate',
            description: 'Navigate to target application entry URL',
            target: targetUrl,
            expected_result: 'HTTP status < 400',
          },
          {
            step_number: 2,
            action: 'assert_page_ready',
            description: 'Verify document title and primary landmark visibility',
            target: 'main, [role="main"], body',
            expected_result: 'Non-empty title and visible primary content',
          },
          {
            step_number: 3,
            action: 'verify_auth_flow',
            description: 'Locate login form inputs',
            target: targetUrl,
            expected_result: 'Auth controls enabled',
          },
          {
            step_number: 4,
            action: 'inspect_navigation',
            description: 'Verify navigation links',
            target: 'nav a, header a, button',
            expected_result: 'Accessible labels',
          },
          {
            step_number: 5,
            action: 'check_runtime_errors',
            description: 'Monitor console and network responses',
            target: targetUrl,
            expected_result: 'Zero uncaught page errors or HTTP 5xx',
          },
        ],
        assertions: [
          'Entry URL returns HTTP status < 400',
          'Document has a non-empty title and visible primary content',
        ],
      },
    };
  }

  it('executes supported checks, marks unsupported actions skipped with explanations, and creates screenshot', async () => {
    const { runner, screenshotsDir } = await createRunner();
    const result = await runner.executeJob(makeJob('pw-healthy-1', '/healthy'));

    expect(result.status).toBe('passed');
    expect(result.httpStatus).toBe(200);
    expect(result.pageTitle).toBe('AutoQA Fixture App');
    expect(result.error).toBeNull();
    expect(result.summary).toMatchObject({
      totalSteps: 5,
      passedSteps: 3,
      failedSteps: 0,
      skippedSteps: 2,
      pageErrorCount: 0,
      http5xxCount: 0,
    });

    expect(result.steps.map((s) => s.status)).toEqual([
      'passed',
      'passed',
      'skipped',
      'skipped',
      'passed',
    ]);
    for (const step of result.steps) {
      expect(Date.parse(step.startedAt)).not.toBeNaN();
      expect(Date.parse(step.endedAt)).not.toBeNaN();
      expect(step.durationMs).toBeGreaterThanOrEqual(0);
    }
    expect(result.steps[2]?.message).toMatch(/skipped|unsupported/i);
    expect(result.steps[3]?.message).toMatch(/skipped|not supported/i);

    expect(result.screenshot).not.toBeNull();
    expect(result.screenshot?.fileName).toBe('pw-healthy-1.png');
    expect(result.screenshot?.sizeBytes).toBeGreaterThan(100);
    const { absolutePath } = resolveSafeScreenshotPath(
      screenshotsDir,
      'pw-healthy-1',
    );
    await expect(access(absolutePath)).resolves.toBeUndefined();
  });

  it('does not claim pass when plan has only unsupported actions', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-only-unsupported', '/healthy', [
        {
          step_number: 1,
          action: 'verify_auth_flow',
          description: 'Auth flow',
          target: `${fixtureOrigin}/healthy`,
          expected_result: 'Auth controls enabled',
        },
      ]),
    );

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('NO_EXECUTABLE_STEPS');
    expect(result.steps[0]?.status).toBe('skipped');
  });

  it('fails navigation step when target returns HTTP 404', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(makeJob('pw-404', '/missing-page'));

    expect(result.status).toBe('failed');
    expect(result.httpStatus).toBe(404);
    expect(result.steps[0]?.status).toBe('failed');
    expect(result.error?.code).toBe('EXECUTION_NAVIGATION_FAILED');
  });

  it('fails assertion when page title is empty', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(makeJob('pw-empty-title', '/empty-title'));

    expect(result.status).toBe('failed');
    expect(result.steps[0]?.status).toBe('passed');
    expect(result.steps[1]?.status).toBe('failed');
    expect(result.steps[1]?.message).toMatch(/title is empty/i);
    expect(result.error?.code).toBe('EXECUTION_ASSERTION_FAILED');
  });

  it('detects uncaught JavaScript page errors', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(makeJob('pw-js-error', '/js-error'));

    expect(result.status).toBe('failed');
    expect(result.summary.pageErrorCount).toBeGreaterThanOrEqual(1);
    expect(result.pageErrors[0]?.message).toContain('Uncaught fixture boom');
    expect(result.steps[4]?.status).toBe('failed');
    expect(result.error?.code).toBe('EXECUTION_RUNTIME_ERRORS');
  });

  it('records HTTP 5xx responses on main document and subresources', async () => {
    const { runner } = await createRunner();
    const subresourceResult = await runner.executeJob(
      makeJob('pw-sub-500', '/subresource-500'),
    );

    expect(subresourceResult.status).toBe('failed');
    expect(subresourceResult.summary.http5xxCount).toBe(1);
    expect(subresourceResult.http5xxResponses[0]).toMatchObject({
      status: 500,
    });
    expect(subresourceResult.steps[4]?.status).toBe('failed');
    expect(subresourceResult.error?.code).toBe('EXECUTION_RUNTIME_ERRORS');

    const doc500Result = await runner.executeJob(
      makeJob('pw-doc-500', '/server-500'),
    );
    expect(doc500Result.status).toBe('failed');
    expect(doc500Result.httpStatus).toBe(500);
    expect(doc500Result.summary.http5xxCount).toBe(1);
  });

  it('enforces execution timeout and terminates browser cleanly', async () => {
    const { runner } = await createRunner({
      WORKER_EXECUTION_TIMEOUT_MS: '700',
      WORKER_NAVIGATION_TIMEOUT_MS: '5000',
    });
    const result = await runner.executeJob(makeJob('pw-timeout', '/slow-hang'));

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('EXECUTION_TIMEOUT');
    expect(result.steps.every((s) => s.status === 'failed' || s.status === 'skipped')).toBe(true);
  });

  it('passes assert_page_ready for static page with immediate content', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-static-immediate', '/healthy'),
    );

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.status).toBe('passed'); // navigate
    expect(result.steps[1]?.status).toBe('passed'); // assert_page_ready
    expect(result.steps[1]?.message).toMatch(/Verified non-empty title/);
    expect(result.steps[1]?.message).toMatch(/visible primary content/);
  });

  it('navigates successfully when an external stylesheet is slow', async () => {
    const { runner } = await createRunner({
      WORKER_NAVIGATION_TIMEOUT_MS: '1000',
      WORKER_EXECUTION_TIMEOUT_MS: '10000',
    });

    const result = await runner.executeJob(
      makeJob('pw-slow-external-resource', '/slow-external-resource'),
    );


    expect(result.status).toBe('passed');
    expect(result.steps[0]?.status).toBe('passed'); // navigate
    expect(result.steps[1]?.status).toBe('passed'); // assert_page_ready
  });
  it('AFTER FIX: passes assert_page_ready for SPA with 1-second delayed content', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-delayed-hydration-after', '/delayed-hydration'),
    );

    expect(result.status).toBe('passed');
    expect(result.steps[0]?.status).toBe('passed'); // navigate
    expect(result.steps[1]?.status).toBe('passed'); // assert_page_ready
    expect(result.steps[1]?.message).toMatch(/Verified non-empty title/);
    expect(result.steps[1]?.durationMs).toBeGreaterThanOrEqual(1000); // Waited for hydration
  });

  it('fails assert_page_ready when page remains empty until timeout', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-empty-timeout', '/empty-page-timeout'),
    );

    expect(result.status).toBe('failed');
    expect(result.steps[1]?.status).toBe('failed');
    expect(result.steps[1]?.message).toMatch(/Primary landmark or visible text content is missing/);
    expect(result.steps[1]?.message).toMatch(/after waiting up to 5000ms/);
    expect(result.steps[1]?.durationMs).toBeGreaterThanOrEqual(5000);
  });

  it('fails assert_page_ready when page has only hidden main landmark with no visible text', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-hidden-landmark', '/hidden-landmark-only'),
    );

    expect(result.status).toBe('failed');
    expect(result.steps[1]?.status).toBe('failed');
    expect(result.steps[1]?.message).toMatch(/Primary landmark or visible text content is missing/);
    expect(result.steps[1]?.message).toMatch(/visible=false.*textLength=0/);
  });

  it('passes assert_page_ready when page has visible content without main landmark', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-visible-text-no-landmark', '/visible-text-no-landmark'),
    );

    expect(result.status).toBe('passed');
    expect(result.steps[1]?.status).toBe('passed');
    expect(result.steps[1]?.message).toMatch(/Verified non-empty title/);
    expect(result.steps[1]?.message).toMatch(/visible primary content/);
  });

  it('passes assert_page_ready when page has visible primary landmark', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('pw-visible-landmark', '/visible-landmark'),
    );

    expect(result.status).toBe('passed');
    expect(result.steps[1]?.status).toBe('passed');
    expect(result.steps[1]?.message).toMatch(/Verified non-empty title/);
    expect(result.steps[1]?.message).toMatch(/visible primary content/);
  });

  it('blocks SSRF HTTP redirects to blocked loopback, metadata, and file:// targets in Chromium', async () => {
    const { runner } = await createRunner();

    const redirectLoopback = await runner.executeJob(
      makeJob('pw-ssrf-redir-loopback', '/redirect-to-blocked-loopback'),
    );
    expect(redirectLoopback.status).toBe('failed');
    expect(redirectLoopback.error?.code).toBe('EXECUTION_SECURITY_BLOCKED');
    expect(redirectLoopback.blockedRequests.length).toBeGreaterThanOrEqual(1);
    expect(
      redirectLoopback.blockedRequests.every(
        (b) => b.category === 'security_policy',
      ),
    ).toBe(true);
    expect(blockedSinkHits).toBe(0);

    const redirectImds = await runner.executeJob(
      makeJob('pw-ssrf-redir-imds', '/redirect-to-metadata'),
    );
    expect(redirectImds.status).toBe('failed');
    expect(redirectImds.error?.code).toBe('EXECUTION_SECURITY_BLOCKED');

    const redirectFile = await runner.executeJob(
      makeJob('pw-ssrf-redir-file', '/redirect-to-file'),
    );
    expect(redirectFile.status).toBe('failed');
    expect(['EXECUTION_SECURITY_BLOCKED', 'EXECUTION_NAVIGATION_FAILED']).toContain(
      redirectFile.error?.code,
    );
  });

  it('intercepts unsafe subresources and data: frames without hitting internal targets', async () => {
    const { runner } = await createRunner();
    const subresource = await runner.executeJob(
      makeJob('pw-ssrf-subresource', '/unsafe-subresource'),
    );
    expect(blockedSinkHits).toBe(0);
    expect(subresource.blockedRequests.length).toBeGreaterThanOrEqual(2);
    expect(
      subresource.blockedRequests.every(
        (b) => b.category === 'security_policy',
      ),
    ).toBe(true);
  });

  it('enforces redirect hop limit while allowing safe redirects within limit', async () => {
    const { runner: strictRedirectRunner } = await createRunner({
      WORKER_MAX_REDIRECTS: '1',
    });
    const overHop = await strictRedirectRunner.executeJob(
      makeJob('pw-max-redirects', '/redirect-loop-1'),
    );
    expect(overHop.status).toBe('failed');
    expect(overHop.error?.code).toBe('EXECUTION_SECURITY_BLOCKED');

    const { runner } = await createRunner();
    const safeRedirect = await runner.executeJob(
      makeJob('pw-safe-redirects', '/redirect-loop-1'),
    );
    expect(safeRedirect.status).toBe('passed');
    expect(safeRedirect.finalUrl).toBe(`${fixtureOrigin}/healthy`);
  });

  it('closes extra popup pages immediately and records PAGE_LIMIT_EXCEEDED with safety_guard category', async () => {
    const { runner } = await createRunner();
    const popupRun = await runner.executeJob(
      makeJob('pw-popup-limit', '/popup-opener'),
    );
    expect(
      popupRun.blockedRequests.some(
        (b) =>
          b.reason === 'PAGE_LIMIT_EXCEEDED' && b.category === 'safety_guard',
      ),
    ).toBe(true);
  });

  it('classifies request-limit events as execution_budget without triggering EXECUTION_SECURITY_BLOCKED or INTERACTIVE_NAV_BLOCKED', async () => {
    const { runner } = await createRunner({
      WORKER_MAX_REQUESTS_PER_JOB: '10',
    });

    // 1. Subresource budget exhaustion does not fail the job as a security block.
    const subresourceBudgetRun = await runner.executeJob(
      makeJob('pw-budget-subresources', '/budget-subresources'),
    );
    expect(subresourceBudgetRun.status).toBe('passed');
    expect(subresourceBudgetRun.error).toBeNull();
    const budgetBlocks = subresourceBudgetRun.blockedRequests.filter((b) =>
      /^Request limit of 10 exceeded\.$/.test(b.reason),
    );
    expect(budgetBlocks.length).toBeGreaterThanOrEqual(1);
    expect(
      budgetBlocks.every((b) => b.category === 'execution_budget'),
    ).toBe(true);

    // 2. Main-frame navigation exceeding request budget does not trigger EXECUTION_SECURITY_BLOCKED.
    const secondNavJob = makeJob('pw-budget-main-nav', '/budget-subresources', [
      {
        step_number: 1,
        action: 'navigate',
        description: 'Navigate to budget-exhausting page',
        target: `${fixtureOrigin}/budget-subresources`,
        expected_result: 'HTTP status < 400',
      },
      {
        step_number: 2,
        action: 'navigate',
        description: 'Second main-frame navigation after budget exhaustion',
        target: `${fixtureOrigin}/healthy`,
        expected_result: 'HTTP status < 400',
      },
    ]);
    const mainNavBudgetRun = await runner.executeJob(secondNavJob);
    expect(mainNavBudgetRun.status).toBe('failed');
    expect(mainNavBudgetRun.error?.code).not.toBe('EXECUTION_SECURITY_BLOCKED');
    expect(mainNavBudgetRun.error?.code).toBe('EXECUTION_NAVIGATION_FAILED');
    expect(
      mainNavBudgetRun.blockedRequests.some(
        (b) =>
          b.category === 'execution_budget' &&
          b.resourceType === 'document' &&
          b.url === `${fixtureOrigin}/healthy`,
      ),
    ).toBe(true);

    // 3. Interactive navigation exceeding request budget does not trigger INTERACTIVE_NAV_BLOCKED.
    const interactiveNavBudgetRun = await runner.executeJob(
      makeJob('pw-budget-interactive-nav', '/budget-interactive-nav'),
    );
    expect(interactiveNavBudgetRun.error?.code).not.toBe(
      'EXECUTION_SECURITY_BLOCKED',
    );
    expect(
      interactiveNavBudgetRun.blockedRequests.some(
        (b) =>
          b.category === 'execution_budget' &&
          /^Request limit of 10 exceeded\.$/.test(b.reason),
      ),
    ).toBe(true);
    const navActions =
      interactiveNavBudgetRun.interactiveTesting?.actions.filter(
        (a) => a.category === 'navigation',
      ) ?? [];
    expect(
      navActions.some(
        (a) => a.evidence.ruleHint === 'INTERACTIVE_NAV_BLOCKED',
      ),
    ).toBe(false);
    expect(
      (interactiveNavBudgetRun.findings ?? []).some(
        (f) => f.ruleId === 'INTERACTIVE_NAV_BLOCKED',
      ),
    ).toBe(false);
  });
});
