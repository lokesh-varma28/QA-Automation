import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  serializeBrowserCall,
  type BrowserEvalArg,
} from '../src/execution/browser-evaluate.js';

const execFileAsync = promisify(execFile);

describe('browser-evaluate helper & tsx __name serialization regression', () => {
  const workerRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
  );
  let fixtureServer: Server;
  let fixtureOrigin: string;
  let tempDir: string;
  let registerSubmitHits = 0;
  let requiredFormSubmitHits = 0;

  beforeAll(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'autoqa-tsx-eval-'));

    fixtureServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;

      if (urlPath === '/api/register' && req.method === 'POST') {
        registerSubmitHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (urlPath === '/api/required-submit' && req.method === 'POST') {
        requiredFormSubmitHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (urlPath === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Login</title></head>
            <body><main><h1>Sign In</h1><p>Login page content</p></main></body>
          </html>`);
        return;
      }

      if (urlPath === '/register') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';",
        });
        res.end(`<!doctype html>
          <html>
            <head><title>Register Account</title></head>
            <body>
              <nav aria-label="Main navigation">
                <a href="/login">Login</a>
              </nav>
              <main>
                <h1>Create Your Account</h1>
                <form id="register-form" method="post" action="/api/register">
                  <label for="reg-name">Full Name</label>
                  <input id="reg-name" name="name" type="text" required />
                  <label for="reg-email">Email</label>
                  <input id="reg-email" name="email" type="email" required />
                  <label for="reg-password">Password</label>
                  <input id="reg-password" name="password" type="password" required />
                  <button type="submit">Register</button>
                </form>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/required-form') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Profile Update</title></head>
            <body>
              <nav aria-label="Main navigation">
                <a href="/login">Login</a>
              </nav>
              <main>
                <h1>Update Profile</h1>
                <form id="profile-form" method="post" action="/api/required-submit">
                  <label for="pf-name">Display Name</label>
                  <input id="pf-name" name="displayName" type="text" value="Original User" required />
                  <label for="pf-email">Email Address</label>
                  <input id="pf-email" name="email" type="email" value="user@example.com" required />
                  <button type="submit">Save Profile</button>
                </form>
              </main>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/csp-strict') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; script-src 'none';",
        });
        res.end(`<!doctype html>
          <html>
            <head><title>Strict CSP</title></head>
            <body><main><h1>CSP Protected</h1></main></body>
          </html>`);
        return;
      }

      if (urlPath === '/worker-lock-check') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Initial</title></head>
            <body>
              <main><h1>Worker Lock Check</h1><p>Verifying worker blocking.</p></main>
              <script>
                let workerErr = 'not-blocked';
                let sharedErr = 'not-blocked';
                try { new Worker('/noop-worker.js'); } catch (e) { workerErr = e && e.name ? e.name : 'error'; }
                try { new SharedWorker('/noop-shared.js'); } catch (e) { sharedErr = e && e.name ? e.name : 'error'; }
                document.title = 'Locked:' + workerErr + ',' + sharedErr;
              </script>
            </body>
          </html>`);
        return;
      }

      if (urlPath === '/test-worker.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript' });
        res.end('self.onmessage = () => {};');
        return;
      }

      if (urlPath === '/raw-worker-host') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Raw Worker Host</title></head>
            <body>
              <main><h1>Raw Worker Host</h1></main>
              <script>window.__testWorker = new Worker('/test-worker.js');</script>
            </body>
          </html>`);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>Not Found</title></head><body>Not Found</body></html>');
    });

    await new Promise<void>((resolve) => {
      fixtureServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (fixtureServer.address() as AddressInfo).port;
    fixtureOrigin = `http://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    registerSubmitHits = 0;
    requiredFormSubmitHits = 0;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      fixtureServer.close((err) => (err ? reject(err) : resolve()));
    });
    await rm(tempDir, { recursive: true, force: true });
  });

  it('strictly validates serialized arguments and binds __name only inside the IIFE scope', () => {
    const noArgScript = serializeBrowserCall(() => 42);
    expect(noArgScript).toContain("const __name = (target) => target;");
    expect(noArgScript).not.toContain('window.__name');
    expect(noArgScript).not.toContain('globalThis.__name');
    expect(noArgScript).not.toContain('eval(');
    expect(noArgScript).not.toContain('new Function(');

    const stringScript = serializeBrowserCall(
      (selector: string) => selector,
      '#register-form',
    );
    expect(stringScript).toContain('("#register-form")');

    const objectScript = serializeBrowserCall(
      (arg: { maxPerType: number; elementTypes: readonly string[] }) => arg,
      { maxPerType: 50, elementTypes: ['form', 'button'] },
    );
    expect(objectScript).toContain(
      '({"maxPerType":50,"elementTypes":["form","button"]})',
    );

    const invalidCases: Array<() => unknown> = [
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          undefined as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          null as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          42 as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          ['a'] as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          new Date() as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { bad: Number.NaN } as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { bad: Number.POSITIVE_INFINITY } as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { nested: { inner: 'x' } } as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { flag: true } as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { items: ['ok', 123] } as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { toJSON: () => 'evil' } as unknown as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          Object.defineProperty({}, '__proto__', {
            value: 'pollute',
            enumerable: true,
          }) as BrowserEvalArg,
        ),
      () =>
        serializeBrowserCall(
          ((x: unknown) => x) as (arg: BrowserEvalArg) => unknown,
          { [Symbol('s')]: 'x' } as unknown as BrowserEvalArg,
        ),
      () => serializeBrowserCall((() => 1).bind(null)),
    ];

    for (const runInvalid of invalidCases) {
      expect(runInvalid).toThrow(TypeError);
    }
  });

  it('reproduces raw ReferenceError: __name is not defined under tsx and proves navigation, discovery, inspection, form testing, and CSP/Worker locks succeed after the fix', async () => {
    const tsxEsmUrl = import.meta.resolve('tsx/esm');
    const playwrightUrl = import.meta.resolve('playwright');
    const runnerScriptPath = path.join(tempDir, 'tsx-regression-runner.mts');
    const artifactsDir = path.join(tempDir, 'artifacts');
    const srcModuleUrl = (relPath: string) =>
      pathToFileURL(path.join(workerRoot, relPath)).href;

    const runnerScript = `
import { chromium } from ${JSON.stringify(playwrightUrl)};
import { parseWorkerConfig } from ${JSON.stringify(srcModuleUrl('src/config/env.ts'))};
import { collectDomSnapshot } from ${JSON.stringify(srcModuleUrl('src/discovery/dom-discovery.ts'))};
import { addBrowserInitScript, evaluateInPage, evaluateInWorker } from ${JSON.stringify(srcModuleUrl('src/execution/browser-evaluate.ts'))};
import { PlaywrightJobRunner } from ${JSON.stringify(srcModuleUrl('src/execution/playwright-runner.ts'))};
import { restoreFormFields, snapshotFormFields } from ${JSON.stringify(srcModuleUrl('src/interactive/form-tester.ts'))};
import { inspectInteractivePageElements } from ${JSON.stringify(srcModuleUrl('src/interactive/page-inspector.ts'))};
import { ensureArtifactsDirectories } from ${JSON.stringify(srcModuleUrl('src/security/artifacts.ts'))};
import { defaultDnsResolver, WorkerUrlSecurityService } from ${JSON.stringify(srcModuleUrl('src/security/url-security.ts'))};
import type { ExecutionJobRequest } from ${JSON.stringify(srcModuleUrl('src/types/contracts.ts'))};

const origin = process.env.FIXTURE_ORIGIN!;
const artifactsDir = process.env.ARTIFACTS_DIR!;

const config = parseWorkerConfig({
  NODE_ENV: 'test',
  WORKER_SHARED_SECRET: 'test-worker-shared-secret-value-123456',
  WORKER_ARTIFACTS_DIR: artifactsDir,
  LOCAL_TEST_FIXTURE_ORIGIN: origin,
  WORKER_EXECUTION_TIMEOUT_MS: '20000',
  WORKER_NAVIGATION_TIMEOUT_MS: '8000',
});
await ensureArtifactsDirectories(config.artifactsDir, config.screenshotsDir);
const security = new WorkerUrlSecurityService(defaultDnsResolver, {
  localTestFixtureOrigin: config.localTestFixtureOrigin,
});
const runner = new PlaywrightJobRunner(config, security);

const makeJob = (testRunId: string, pathSuffix: string): ExecutionJobRequest => {
  const targetUrl = origin + pathSuffix;
  return {
    testRunId,
    websiteUrl: targetUrl,
    testGoal: 'Verify registration page loads, discovers DOM, and tests safe interactive flows',
    plan: {
      plan_id: 'plan-' + testRunId,
      target_url: targetUrl,
      goal: 'Verify registration page loads, discovers DOM, and tests safe interactive flows',
      strategy: 'deterministic-baseline',
      estimated_steps: 3,
      steps: [
        {
          step_number: 1,
          action: 'navigate',
          description: 'Navigate to target URL',
          target: targetUrl,
          expected_result: 'HTTP status < 400',
        },
        {
          step_number: 2,
          action: 'assert_page_ready',
          description: 'Verify non-empty title and primary content',
          target: 'main, [role="main"], body',
          expected_result: 'Page is ready',
        },
        {
          step_number: 3,
          action: 'check_runtime_errors',
          description: 'Verify no runtime errors',
          target: targetUrl,
          expected_result: 'Zero uncaught page errors',
        },
      ],
      assertions: ['HTTP status < 400'],
    },
  };
};

const browser = await chromium.launch({ headless: true });
try {
  // 1. Reproduce raw ReferenceError under actual tsx runtime
  const reproPage = await browser.newPage();
  const unguardedFnWithNamedHelper = (bindingName: string) => {
    const resolveName = (value: string) => value.trim();
    return resolveName(bindingName);
  };
  let rawEvaluateError = '';
  try {
    await reproPage.evaluate(unguardedFnWithNamedHelper, 'worker_lock');
  } catch (err) {
    rawEvaluateError = err instanceof Error ? err.message : String(err);
  }

  const fixedEvalResult = await evaluateInPage(
    reproPage,
    unguardedFnWithNamedHelper,
    'worker_lock',
  );
  const globalNameCheck = await reproPage.evaluate(() => ({
    hasWindowName: '__name' in window,
    hasGlobalName: '__name' in globalThis,
  }));
  await reproPage.close();

  // 2. Verify addBrowserInitScript + evaluateInPage under strict CSP (script-src 'none')
  const cspContext = await browser.newContext();
  await addBrowserInitScript(
    cspContext,
    (flagValue: string) => {
      const writeFlag = (v: string) => {
        (globalThis as Record<string, unknown>).__cspCheck = v;
      };
      writeFlag(flagValue);
    },
    'csp-ok',
  );
  const cspPage = await cspContext.newPage();
  await cspPage.goto(origin + '/csp-strict', { waitUntil: 'load' });
  const cspEvalResult = await evaluateInPage(cspPage, () => {
    const readFlag = () =>
      (globalThis as Record<string, unknown>).__cspCheck ?? null;
    return {
      flag: readFlag(),
      hasGlobalName: '__name' in globalThis,
    };
  });
  await cspContext.close();

  // 3. Directly test DOM discovery, interactive inspection, and form snapshot/restore under tsx
  const directPage = await browser.newPage();
  await directPage.goto(origin + '/required-form', { waitUntil: 'load' });
  const snapshot = await collectDomSnapshot(directPage, {
    pageUrl: origin + '/required-form',
    maxStoredElements: 50,
  });
  const inspection = await inspectInteractivePageElements(directPage);
  const snapResult = await snapshotFormFields(directPage, '#profile-form');
  await directPage.locator('#pf-name').fill('Mutated By Test');
  await directPage.locator('#pf-email').fill('invalid');
  const restoreResult = await restoreFormFields(directPage, '#profile-form');
  const restoredValues = await directPage.evaluate(() => ({
    name: (document.querySelector('#pf-name') as HTMLInputElement).value,
    email: (document.querySelector('#pf-email') as HTMLInputElement).value,
    hasGlobalName: '__name' in globalThis,
  }));
  await directPage.close();

  // 4. Full PlaywrightJobRunner runs under tsx against /register and /required-form
  const registerRun = await runner.executeJob(
    makeJob('tsx-register-run', '/register'),
  );
  const requiredFormRun = await runner.executeJob(
    makeJob('tsx-required-form-run', '/required-form'),
  );

  // 5. Verify Worker/SharedWorker protections remain active under tsx and evaluateInWorker works
  const workerLockRun = await runner.executeJob(
    makeJob('tsx-worker-lock-run', '/worker-lock-check'),
  );

  const rawWorkerPage = await browser.newPage();
  const workerPromise = rawWorkerPage.waitForEvent('worker');
  await rawWorkerPage.goto(origin + '/raw-worker-host', { waitUntil: 'load' });
  const spawnedWorker = await workerPromise;
  const workerEvalResult = await evaluateInWorker(spawnedWorker, () => {
    const computeTag = () => 'worker-ok';
    return {
      tag: computeTag(),
      hasGlobalName: '__name' in globalThis,
    };
  });
  await rawWorkerPage.close();

  console.log(
    JSON.stringify({
      tsxInjectedNameInDomDiscovery: collectDomSnapshot.toString().includes('__name'),
      tsxInjectedNameInPageInspector: inspectInteractivePageElements.toString().includes('__name'),
      tsxInjectedNameInFormTester: snapshotFormFields.toString().includes('__name'),
      tsxInjectedNameInUnguardedFn: unguardedFnWithNamedHelper.toString().includes('__name'),
      rawEvaluateError,
      fixedEvalResult,
      globalNameCheck,
      cspEvalResult,
      snapshot: {
        totalElementsDiscovered: snapshot.totalElementsDiscovered,
        formCount: snapshot.countsByType.form,
        emailInputCount: snapshot.countsByType['email-input'],
      },
      inspection: {
        formsCount: inspection.forms.length,
        linksCount: inspection.navigationLinks.length,
      },
      snapResult,
      restoreResult,
      restoredValues,
      registerRun: {
        status: registerRun.status,
        error: registerRun.error,
        httpStatus: registerRun.httpStatus,
        domStatus: registerRun.domInventory?.status,
        interactiveStatus: registerRun.interactiveTesting?.status,
        formsDiscovered: registerRun.interactiveTesting?.summary.formsDiscovered,
        navPassed: registerRun.interactiveTesting?.summary.navigationTestsPassed,
        actionTypes: registerRun.interactiveTesting?.actions.map((a) => ({
          type: a.actionType,
          status: a.status,
          skipReasonCode: a.skipReasonCode,
        })),
      },
      requiredFormRun: {
        status: requiredFormRun.status,
        error: requiredFormRun.error,
        domStatus: requiredFormRun.domInventory?.status,
        interactiveStatus: requiredFormRun.interactiveTesting?.status,
        formTestsPassed: requiredFormRun.interactiveTesting?.summary.formTestsPassed,
        formTestsFailed: requiredFormRun.interactiveTesting?.summary.formTestsFailed,
        navPassed: requiredFormRun.interactiveTesting?.summary.navigationTestsPassed,
        actions: requiredFormRun.interactiveTesting?.actions.map((a) => ({
          type: a.actionType,
          status: a.status,
          stateRestored: a.evidence.stateRestored ?? null,
        })),
      },
      workerLockRun: {
        status: workerLockRun.status,
        pageTitle: workerLockRun.pageTitle,
        skippedChecks: workerLockRun.skippedChecks?.map((c) => c.reasonCode) ?? [],
      },
      workerEvalResult,
    }),
  );
} finally {
  await browser.close();
}
`;

    await writeFile(runnerScriptPath, runnerScript, 'utf8');

    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', tsxEsmUrl, runnerScriptPath],
      {
        cwd: workerRoot,
        env: {
          ...process.env,
          FIXTURE_ORIGIN: fixtureOrigin,
          ARTIFACTS_DIR: artifactsDir,
        },
        timeout: 35_000,
      },
    );

    const output = JSON.parse(stdout.trim()) as {
      tsxInjectedNameInDomDiscovery: boolean;
      tsxInjectedNameInPageInspector: boolean;
      tsxInjectedNameInFormTester: boolean;
      tsxInjectedNameInUnguardedFn: boolean;
      rawEvaluateError: string;
      fixedEvalResult: string;
      globalNameCheck: { hasWindowName: boolean; hasGlobalName: boolean };
      cspEvalResult: { flag: unknown; hasGlobalName: boolean };
      snapshot: {
        totalElementsDiscovered: number;
        formCount: number;
        emailInputCount: number;
      };
      inspection: { formsCount: number; linksCount: number };
      snapResult: { found: boolean; snapshottedFieldCount: number };
      restoreResult: {
        attempted: boolean;
        restored: boolean;
        restoredFieldCount: number;
        error: string | null;
      };
      restoredValues: {
        name: string;
        email: string;
        hasGlobalName: boolean;
      };
      registerRun: {
        status: string;
        error: unknown;
        httpStatus: number | null;
        domStatus: string | undefined;
        interactiveStatus: string | undefined;
        formsDiscovered: number | undefined;
        navPassed: number | undefined;
        actionTypes:
          | Array<{
              type: string;
              status: string;
              skipReasonCode: string | null;
            }>
          | undefined;
      };
      requiredFormRun: {
        status: string;
        error: unknown;
        domStatus: string | undefined;
        interactiveStatus: string | undefined;
        formTestsPassed: number | undefined;
        formTestsFailed: number | undefined;
        navPassed: number | undefined;
        actions:
          | Array<{
              type: string;
              status: string;
              stateRestored: unknown;
            }>
          | undefined;
      };
      workerLockRun: {
        status: string;
        pageTitle: string | null;
        skippedChecks: string[];
      };
      workerEvalResult: {
        tag: string;
        hasGlobalName: boolean;
      };
    };

    // Confirm the subprocess genuinely ran under tsx with esbuild keepNames: true
    expect(output.tsxInjectedNameInDomDiscovery).toBe(true);
    expect(output.tsxInjectedNameInPageInspector).toBe(true);
    expect(output.tsxInjectedNameInFormTester).toBe(true);
    expect(output.tsxInjectedNameInUnguardedFn).toBe(true);

    // Confirm raw page.evaluate fails with the exact ReferenceError, while evaluateInPage passes
    expect(output.rawEvaluateError).toMatch(
      /page\.evaluate: ReferenceError: __name is not defined/,
    );
    expect(output.fixedEvalResult).toBe('worker_lock');
    expect(output.globalNameCheck).toEqual({
      hasWindowName: false,
      hasGlobalName: false,
    });

    // Confirm strict CSP (script-src 'none') works without window/globalThis pollution
    expect(output.cspEvalResult).toEqual({
      flag: 'csp-ok',
      hasGlobalName: false,
    });

    // Confirm direct DOM discovery, interactive inspection, and form snapshot/restore succeed under tsx
    expect(output.snapshot.totalElementsDiscovered).toBeGreaterThan(0);
    expect(output.snapshot.formCount).toBe(1);
    expect(output.snapshot.emailInputCount).toBe(1);
    expect(output.inspection).toEqual({ formsCount: 1, linksCount: 1 });
    expect(output.snapResult).toMatchObject({
      found: true,
      snapshottedFieldCount: 2,
      liveSafety: {
        actionRaw: '/api/required-submit',
        hasSensitiveControlInjected: false,
      },
    });
    expect(output.restoreResult).toEqual({
      attempted: true,
      restored: true,
      restoredFieldCount: 2,
      error: null,
    });
    expect(output.restoredValues).toEqual({
      name: 'Original User',
      email: 'user@example.com',
      hasGlobalName: false,
    });

    // Confirm full PlaywrightJobRunner execution on /register succeeds (no EXECUTION_NAVIGATION_FAILED)
    expect(output.registerRun.status).toBe('passed');
    expect(output.registerRun.error).toBeNull();
    expect(output.registerRun.httpStatus).toBe(200);
    expect(output.registerRun.domStatus).toBe('completed');
    expect(output.registerRun.interactiveStatus).toBe('completed');
    expect(output.registerRun.formsDiscovered).toBe(1);
    expect(output.registerRun.navPassed).toBe(1);
    expect(output.registerRun.actionTypes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'skip_form_interaction',
          status: 'skipped',
          skipReasonCode: 'PASSWORD_FORM_SKIPPED',
        }),
        expect.objectContaining({
          type: 'navigate_internal_link',
          status: 'passed',
        }),
      ]),
    );

    // Confirm full PlaywrightJobRunner execution on /required-form runs form tests and restores state without mutating POSTs
    expect(output.requiredFormRun.status).toBe('passed');
    expect(output.requiredFormRun.error).toBeNull();
    expect(output.requiredFormRun.domStatus).toBe('completed');
    expect(output.requiredFormRun.interactiveStatus).toBe('completed');
    expect(output.requiredFormRun.formTestsPassed).toBe(2);
    expect(output.requiredFormRun.formTestsFailed).toBe(0);
    expect(output.requiredFormRun.navPassed).toBe(1);
    expect(output.requiredFormRun.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'test_form_required_fields',
          status: 'passed',
          stateRestored: true,
        }),
        expect.objectContaining({
          type: 'test_form_invalid_email',
          status: 'passed',
          stateRestored: true,
        }),
      ]),
    );

    expect(output.workerLockRun.status).toBe('passed');
    expect(output.workerLockRun.pageTitle).toBe(
      'Locked:SecurityError,SecurityError',
    );
    expect(output.workerLockRun.skippedChecks).toContain(
      'WEB_WORKER_UNSUPPORTED',
    );
    expect(output.workerEvalResult).toEqual({
      tag: 'worker-ok',
      hasGlobalName: false,
    });

    expect(registerSubmitHits).toBe(0);
    expect(requiredFormSubmitHits).toBe(0);
  }, 45_000);
});
