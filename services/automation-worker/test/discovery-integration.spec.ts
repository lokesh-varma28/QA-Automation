import { mkdtemp, rm } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseWorkerConfig } from '../src/config/env.js';
import { PlaywrightJobRunner } from '../src/execution/playwright-runner.js';
import { ensureArtifactsDirectories } from '../src/security/artifacts.js';
import {
  defaultDnsResolver,
  WorkerUrlSecurityService,
} from '../src/security/url-security.js';
import type { ExecutionJobRequest } from '../src/types/contracts.js';

// Minimal valid 1x1 PNG buffer
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('Milestone 5A DOM Discovery & Deterministic Bug Detection (Playwright integration)', () => {
  let fixtureServer: Server;
  let fixtureOrigin: string;
  let blockedSinkServer: Server;
  let blockedSinkHits = 0;
  let blockedPort = 0;
  let tempArtifactsDir: string;

  beforeAll(async () => {
    tempArtifactsDir = await mkdtemp(
      path.join(os.tmpdir(), 'autoqa-m5a-pw-'),
    );

    blockedSinkServer = createServer((_req, res) => {
      blockedSinkHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('blocked sink should never receive traffic');
    });
    await new Promise<void>((resolve) => {
      blockedSinkServer.listen(0, '127.0.0.1', () => resolve());
    });
    blockedPort = (blockedSinkServer.address() as AddressInfo).port;

    fixtureServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const urlPath = reqUrl.pathname;

      if (urlPath === '/valid.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(VALID_PNG_BYTES);
        return;
      }

      if (urlPath === '/broken.png') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Image not found');
        return;
      }

      if (urlPath === '/working-page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Working Internal Page</title></head>
            <body><main><h1>Working Page</h1></main></body>
          </html>`);
        return;
      }

      if (urlPath === '/redir-to-blocked') {
        res.writeHead(302, {
          Location: `http://127.0.0.1:${blockedPort}/secret-leak`,
        });
        res.end();
        return;
      }

      if (urlPath === '/fixture-clean') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html lang="en">
            <head><title>Clean Accessible Fixture</title></head>
            <body>
              <nav aria-label="Primary">
                <a href="/working-page">Working Page</a>
              </nav>
              <main>
                <h1>Clean Fixture Home</h1>
                <form>
                  <label for="clean-user">Username</label>
                  <input id="clean-user" type="text" placeholder="Enter username" />
                  <label for="clean-email">Email</label>
                  <input id="clean-email" type="email" />
                  <label for="clean-pass">Password</label>
                  <input id="clean-pass" type="password" />
                  <label for="clean-bio">Bio</label>
                  <textarea id="clean-bio"></textarea>
                  <label for="clean-role">Role</label>
                  <select id="clean-role"><option value="qa">QA</option></select>
                  <button type="submit">Save Profile</button>
                </form>
                <img src="/valid.png" alt="Verified badge" width="16" height="16" />
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/fixture-duplicate-ids') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html lang="en">
            <head><title>Duplicate ID Fixture</title></head>
            <body>
              <main>
                <h1>Duplicate ID Test</h1>
                <div id="duplicate-alpha">First alpha</div>
                <div id="duplicate-alpha">Second alpha</div>
                <span id="duplicate-beta">First beta</span>
                <span id="duplicate-beta">Second beta</span>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/fixture-broken-aria') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html lang="en">
            <head><title>Broken ARIA Fixture</title></head>
            <body>
              <main>
                <h1>ARIA Reference Test</h1>

                <span id="valid-label">Valid label</span>
                <button aria-labelledby="valid-label">Valid reference</button>

                <button aria-labelledby="missing-label">Broken label</button>

                <p aria-describedby="missing-description-a missing-description-b">
                  Broken description
                </p>

                <span id="duplicate-target">First duplicate</span>
                <span id="duplicate-target">Second duplicate</span>
                <button aria-labelledby="duplicate-target">Existing duplicate reference</button>

                <div aria-labelledby="   " aria-describedby="   ">Whitespace references</div>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/fixture-suspicious-alt') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html lang="en">
            <head><title>Suspicious Alt Fixture</title></head>
            <body>
              <main>
                <h1>Image Alt Text Test</h1>
                <img id="generic-image" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="image" />
                <img id="generic-photo" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="Photo 2" />
                <img id="meaningful-cat" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="A cat sitting on a chair" />
                <img id="decorative-image" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="" />
                <img id="hidden-image" hidden src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="picture" />
                <img id="presentation-image" role="presentation" src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=" alt="graphic" />
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/fixture-audit') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Set-Cookie': 'session=top-secret-cookie-value',
        });
        res.end(`<!doctype html>
          <html>
            <head><title>Audit Defect Fixture</title></head>
            <body>
              <nav aria-label="Main Navigation">
                <a href="/working-page">Working Link</a>
                <a href="/broken-internal?token=secretQueryToken999">Broken Internal</a>
                <a href="/missing-label"></a>
                <a href="https://external-site.example.org/out">External Link</a>
                <a href="http://localhost:9999/local-admin">Localhost Link</a>
                <a href="http://127.0.0.1:${blockedPort}/private-link">Blocked Loopback Link</a>
                <a href="http://10.0.0.8/internal">Private IP Link</a>
                <a href="javascript:alert(1)">Unsafe JS Link</a>
                <a href="/redir-to-blocked">Redirect To Private</a>
              </nav>
              <main>
                <h1>Audit Fixture Page</h1>
                <form id="audit-form">
                  <label for="labeled-name">Full Name</label>
                  <input id="labeled-name" type="text" value="SensitiveUserTextValue" />
                  <input id="unlabeled-email" type="email" placeholder="Unlabeled Email" />
                  <input id="unlabeled-pass" type="password" value="SuperSecretPassword123!" />
                  <textarea id="unlabeled-notes"></textarea>
                  <select id="unlabeled-select"><option>One</option></select>
                  <button id="named-btn" type="button">Submit</button>
                  <button id="unnamed-btn" type="button"></button>
                </form>
                <img id="img-no-alt" src="/valid.png" width="16" height="16" />
                <img id="img-broken" src="/broken.png" alt="Broken chart" />
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/fixture-document-defects') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>   </title></head>
            <body>
              <h1>   </h1>
              <p>Page missing main landmark and having empty h1 plus JS error.</p>
              <script>
                throw new Error('Fixture runtime crash');
              </script>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/fixture-many-elements') {
        const buttons = Array.from(
          { length: 12 },
          (_, i) => `<button type="button">Action ${i + 1}</button>`,
        ).join('');
        const links = Array.from(
          { length: 6 },
          (_, i) => `<a href="/working-page?item=${i + 1}">Link ${i + 1}</a>`,
        ).join('');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Bounded Collection Fixture</title></head>
            <body>
              <main>
                <h1>Many Elements</h1>
                <nav>${links}</nav>
                <div>${buttons}</div>
              </main>
            </body>
          </html>`);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Not Found</title></head><body><main>404</main></body></html>');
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

  async function createRunner(overrides: Record<string, string> = {}) {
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
    return new PlaywrightJobRunner(config, security);
  }

  function buildJob(testRunId: string, pathWithQuery: string): ExecutionJobRequest {
    const targetUrl = `${fixtureOrigin}${pathWithQuery}`;
    return {
      testRunId,
      websiteUrl: targetUrl,
      testGoal: 'Inspect page elements and verify deterministic quality rules',
      plan: {
        plan_id: 'plan-m5a-fixture',
        target_url: targetUrl,
        goal: 'Inspect page elements and verify deterministic quality rules',
        strategy: 'deterministic-baseline',
        estimated_steps: 3,
        steps: [
          {
            step_number: 1,
            action: 'navigate',
            description: 'Navigate to fixture',
            target: targetUrl,
            expected_result: 'HTTP < 400',
          },
          {
            step_number: 2,
            action: 'assert_page_ready',
            description: 'Verify page ready',
            target: 'main, [role="main"], body',
            expected_result: 'Title and content present',
          },
          {
            step_number: 3,
            action: 'check_runtime_errors',
            description: 'Check runtime errors',
            target: targetUrl,
            expected_result: 'Zero uncaught errors',
          },
        ],
        assertions: ['Entry URL returns HTTP status < 400'],
      },
    };
  }

  it('detects duplicate HTML IDs from the real browser DOM snapshot', async () => {
    const runner = await createRunner();
    const result = await runner.executeJob(
      buildJob('m5a-duplicate-ids', '/fixture-duplicate-ids'),
    );

    expect(result.status).toBe('passed');

    const duplicateIdFindings = (result.findings ?? []).filter(
      (finding) => finding.ruleId === 'DUPLICATE_HTML_ID',
    );

    expect(duplicateIdFindings).toHaveLength(1);
    expect(duplicateIdFindings[0]).toMatchObject({
      category: 'accessibility',
      severity: 'medium',
      evidence: {
        duplicateIdGroupCount: 2,
        duplicateIdElementCount: 4,
      },
    });
  });

  it('detects broken ARIA ID references without flagging valid or existing duplicate IDs', async () => {
    const runner = await createRunner();
    const result = await runner.executeJob(
      buildJob('m5a-broken-aria', '/fixture-broken-aria'),
    );

    expect(result.status).toBe('passed');

    const ariaFindings = (result.findings ?? []).filter(
      (finding) => finding.ruleId === 'ARIA_BROKEN_REFERENCE',
    );

    expect(ariaFindings).toHaveLength(1);
    expect(ariaFindings[0]).toMatchObject({
      category: 'accessibility',
      severity: 'medium',
      evidence: {
        ariaLabelledByBrokenElementCount: 1,
        ariaDescribedByBrokenElementCount: 1,
        ariaBrokenReferenceCount: 3,
      },
    });

    const duplicateIdFindings = (result.findings ?? []).filter(
      (finding) => finding.ruleId === 'DUPLICATE_HTML_ID',
    );

    expect(duplicateIdFindings).toHaveLength(1);
    expect(duplicateIdFindings[0]).toMatchObject({
      evidence: {
        duplicateIdGroupCount: 1,
        duplicateIdElementCount: 2,
      },
    });
  });

  it('detects generic image alt text from the real browser DOM snapshot without flagging meaningful or decorative images', async () => {
    const runner = await createRunner();
    const result = await runner.executeJob(
      buildJob('m5a-suspicious-alt', '/fixture-suspicious-alt'),
    );

    expect(result.status).toBe('passed');

    const suspiciousAltFindings = (result.findings ?? []).filter(
      (finding) => finding.ruleId === 'IMG_SUSPICIOUS_ALT',
    );

    expect(suspiciousAltFindings).toHaveLength(2);
    expect(suspiciousAltFindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 'low',
          selector: '#generic-image',
        }),
        expect.objectContaining({
          severity: 'low',
          selector: '#generic-photo',
        }),
      ]),
    );

    expect(
      (result.findings ?? []).some(
        (finding) =>
          finding.ruleId === 'IMG_SUSPICIOUS_ALT' &&
          [
            '#meaningful-cat',
            '#decorative-image',
            '#hidden-image',
            '#presentation-image',
          ].includes(finding.selector ?? ''),
      ),
    ).toBe(false);
  });

  it('discovers all element types on a clean fixture with zero false-positive findings', async () => {
    const runner = await createRunner();
    const result = await runner.executeJob(
      buildJob('m5a-clean-1', '/fixture-clean'),
    );

    expect(result.status).toBe('passed');
    expect(result.discoveryDurationMs).toBeGreaterThanOrEqual(0);
    expect(result.domInventory).toBeDefined();
    expect(result.domInventory?.status).toBe('completed');
    expect(result.domInventory?.countsByType).toEqual({
      button: 1,
      link: 1,
      'text-input': 1,
      'password-input': 1,
      'email-input': 1,
      textarea: 1,
      select: 1,
      form: 1,
      image: 1,
      heading: 1,
      'nav-landmark': 1,
      'main-landmark': 1,
    });
    expect(result.domInventory?.linkCheckSummary).toMatchObject({
      totalCandidates: 1,
      checkedCount: 1,
      workingCount: 1,
      brokenCount: 0,
      skippedCount: 0,
    });
    expect(result.findings).toEqual([]);
    expect(result.findingSummary?.total).toBe(0);
  });

  it('detects accessibility, broken image, and broken internal link findings while keeping execution passed and enforcing SSRF & redaction', async () => {
    const runner = await createRunner();
    const result = await runner.executeJob(
      buildJob('m5a-audit-1', '/fixture-audit?api_key=TopSecretApiKey888'),
    );

    // Run still passes execution steps while reporting deterministic findings
    expect(result.status).toBe('passed');
    expect(result.error).toBeNull();
    expect(blockedSinkHits).toBe(0);

    const ruleIds = (result.findings ?? []).map((f) => f.ruleId);
    expect(ruleIds).toContain('IMG_MISSING_ALT');
    expect(ruleIds).toContain('BROKEN_IMAGE');
    expect(ruleIds).toContain('FORM_INPUT_MISSING_ACCESSIBLE_NAME');
    expect(ruleIds).toContain('BUTTON_MISSING_ACCESSIBLE_NAME');
    expect(ruleIds).toContain('LINK_MISSING_ACCESSIBLE_NAME');
    expect(ruleIds).toContain('BROKEN_INTERNAL_LINK');

    // Properly labeled input (#labeled-name) must NOT be flagged
    const unlabeledInputSelectors = (result.findings ?? [])
      .filter((f) => f.ruleId === 'FORM_INPUT_MISSING_ACCESSIBLE_NAME')
      .map((f) => f.selector);
    expect(unlabeledInputSelectors).not.toContain('#labeled-name');
    expect(unlabeledInputSelectors).toContain('#unlabeled-email');
    expect(unlabeledInputSelectors).toContain('#unlabeled-pass');

    // Skipped checks must distinguish external, private/localhost, unsafe schemes, and blocked redirects
    const skipCodes = new Set(
      (result.skippedChecks ?? []).map((s) => s.reasonCode),
    );
    expect(skipCodes.has('EXTERNAL_ORIGIN')).toBe(true);
    expect(skipCodes.has('SECURITY_BLOCKED')).toBe(true);
    expect(skipCodes.has('UNSAFE_OR_NON_HTTP_SCHEME')).toBe(true);
    expect(skipCodes.has('UNSAFE_REDIRECT_BLOCKED')).toBe(true);

    // Sensitive values (input values, cookies, query secrets) must never leak anywhere in result
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('SensitiveUserTextValue');
    expect(serialized).not.toContain('SuperSecretPassword123!');
    expect(serialized).not.toContain('top-secret-cookie-value');
    expect(serialized).not.toContain('secretQueryToken999');
    expect(serialized).not.toContain('TopSecretApiKey888');
  });

  it('detects empty document title, missing main landmark, empty primary heading, and runtime JS error', async () => {
    const runner = await createRunner();
    const result = await runner.executeJob(
      buildJob('m5a-doc-defects', '/fixture-document-defects'),
    );

    expect(result.status).toBe('failed');
    const ruleIds = (result.findings ?? []).map((f) => f.ruleId);
    expect(ruleIds).toContain('DOCUMENT_MISSING_TITLE');
    expect(ruleIds).toContain('DOCUMENT_MISSING_MAIN_LANDMARK');
    expect(ruleIds).toContain('DOCUMENT_EMPTY_PRIMARY_HEADING');
    expect(ruleIds).toContain('RUNTIME_JS_ERROR');
  });

  it('enforces bounded DOM element collection and internal link checking limits', async () => {
    const runner = await createRunner({
      WORKER_MAX_DISCOVERED_ELEMENTS: '5',
      WORKER_MAX_INTERNAL_LINKS: '2',
    });
    const result = await runner.executeJob(
      buildJob('m5a-bounded-1', '/fixture-many-elements'),
    );

    expect(result.status).toBe('passed');
    expect(result.domInventory?.status).toBe('partial');
    expect(result.domInventory?.truncated).toBe(true);
    expect(result.domInventory?.elements.length).toBeLessThanOrEqual(5);
    expect(result.domInventory?.linkCheckSummary.checkedCount).toBeLessThanOrEqual(2);
    expect(
      result.skippedChecks?.some((s) => s.reasonCode === 'MAX_LINKS_LIMIT_REACHED'),
    ).toBe(true);
  });
});

