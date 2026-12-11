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
import { chromium } from 'playwright';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseWorkerConfig, WORKER_SHARED_SECRET_HEADER } from '../src/config/env.js';
import { PlaywrightJobRunner } from '../src/execution/playwright-runner.js';
import {
  createInactiveMutatingGuard,
  evaluateFormRequestGuard,
  type MutatingRequestGuardState,
} from '../src/interactive/form-tester.js';
import { runInteractiveTestingSuite } from '../src/interactive/interactive-runner.js';
import { ensureArtifactsDirectories } from '../src/security/artifacts.js';
import {
  defaultDnsResolver,
  WorkerUrlSecurityService,
} from '../src/security/url-security.js';
import { createWorkerApp } from '../src/server.js';
import type { ExecutionJobRequest } from '../src/types/contracts.js';

const TEST_SECRET = 'test-worker-shared-secret-value-123456';

describe('Milestone 5B Safe Interactive Testing (Playwright Chromium integration)', () => {
  let fixtureServer: Server;
  let fixtureOrigin: string;
  let externalServer: Server;
  let externalOrigin: string;
  let externalHits = 0;
  let unsafePostHits = 0;
  let safePostHits = 0;
  let getFormSubmitHits = 0;
  let unexpectedBlurGetHits = 0;
  let tempArtifactsDir: string;

  beforeAll(async () => {
    tempArtifactsDir = await mkdtemp(path.join(os.tmpdir(), 'autoqa-m5b-pw-'));

    externalServer = createServer((_req, res) => {
      externalHits += 1;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>External</title></head><body>External</body></html>');
    });
    await new Promise<void>((resolve) => {
      externalServer.listen(0, '127.0.0.1', () => resolve());
    });
    const externalPort = (externalServer.address() as AddressInfo).port;
    externalOrigin = `http://127.0.0.1:${externalPort}`;

    fixtureServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;

      if (pathname === '/api/unsafe-submit' && req.method === 'POST') {
        unsafePostHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === '/api/safe-prefs') {
        safePostHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === '/api/get-submit') {
        getFormSubmitHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === '/api/blur-track') {
        unexpectedBlurGetHits += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ tracked: true }));
        return;
      }

      if (pathname === '/about') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>About Page</title></head>
            <body><main><h1>About AutoQA</h1><p>Safe destination page.</p></main></body>
          </html>`);
        return;
      }

      if (pathname === '/broken-dest') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Missing Page</title></head>
            <body><main><h1>Not Found</h1></main></body>
          </html>`);
        return;
      }

      if (pathname === '/redir-external') {
        res.writeHead(302, { Location: `${externalOrigin}/landing` });
        res.end();
        return;
      }

      if (pathname === '/redir-public-external') {
        res.writeHead(302, {
          Location: 'https://external-public.example.org/landing',
        });
        res.end();
        return;
      }

      if (pathname === '/redir-imds') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }

      if (pathname === '/slow-dest') {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end('<html><head><title>Slow</title></head><body><main><h1>Done</h1></main></body></html>');
          }
        }, 3000).unref();
        return;
      }

      if (pathname === '/safe-forms-and-nav') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Interactive Safe Fixture</title></head>
            <body>
              <nav aria-label="Primary">
                <a href="/about">About Us</a>
                <a href="/broken-dest">Broken Link</a>
                <a href="/redir-external">Loopback Port Redirect</a>
                <a href="/redir-public-external">External Domain Redirect</a>
                <a href="/redir-imds">IMDS Redirect</a>
                <a href="${externalOrigin}/direct">Direct External</a>
                <a href="http://localhost:9999/admin">Localhost Link</a>
              </nav>
              <main>
                <h1>Interactive Test Page</h1>
                <form id="profile-prefs" method="get" action="/api/get-submit">
                  <label for="display-name">Display Name</label>
                  <input id="display-name" name="displayName" type="text" required />
                  <label for="notify-email">Alert Email</label>
                  <input id="notify-email" name="notifyEmail" type="email" required />
                  <button id="check-prefs-btn" type="submit">Validate Preferences</button>
                </form>

                <form id="safe-post-prefs" method="post" action="/api/safe-prefs">
                  <label for="pref-title">Workspace Label</label>
                  <input id="pref-title" name="workspaceLabel" type="text" required />
                  <label for="pref-reply-email">Alert Email</label>
                  <input id="pref-reply-email" name="replyEmail" type="email" required />
                  <button id="save-post-prefs-btn" type="submit">Save Preferences</button>
                </form>

                <form id="checkout-step" method="post" action="/api/unsafe-submit">
                  <label for="card-num">Card Number</label>
                  <input id="card-num" name="cardNumber" autocomplete="cc-number" type="text" required />
                  <button id="checkout-continue" type="submit">Continue</button>
                </form>

                <form id="contact-form" method="post" action="/api/unsafe-submit">
                  <label for="contact-email">Your Email</label>
                  <input id="contact-email" name="email" type="email" required />
                  <label for="contact-msg">Message</label>
                  <textarea id="contact-msg" name="message" required></textarea>
                  <button id="send-msg" type="submit">Send</button>
                </form>

                <form id="delete-account-form" method="post" action="/api/unsafe-submit">
                  <label for="del-confirm">Reason</label>
                  <input id="del-confirm" name="reason" type="text" required />
                  <button id="del-btn" type="submit">Confirm</button>
                </form>

                <button id="unknown-action-btn" type="button">Run Mystery Action</button>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/validation-defects') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Broken Validation Fixture</title></head>
            <body>
              <main>
                <h1>Validation Defect Page</h1>
                <form id="broken-form" method="get" action="/api/get-submit" novalidate>
                  <label for="req-name">Name</label>
                  <input id="req-name" name="name" type="text" required />
                  <label for="bad-email">Email</label>
                  <input id="bad-email" name="email" type="email" required />
                  <button id="broken-submit" type="submit">Submit Without Validation</button>
                </form>

                <form id="broken-post-js-bypass" method="post" action="/api/safe-prefs">
                  <label for="js-bypass-req">Required Tag</label>
                  <input id="js-bypass-req" name="tag" type="text" required />
                  <button id="js-bypass-submit" type="submit">Save Tag</button>
                </form>
                <script>
                  document.getElementById('js-bypass-submit').addEventListener('click', function () {
                    fetch('/api/safe-prefs', { method: 'POST', body: '{}' }).catch(function () {});
                  });
                </script>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/form-method-matrix') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Form Method Matrix</title></head>
            <body>
              <main>
                <h1>Form Method Matrix</h1>
                <form id="get-only-form" method="get" action="/api/get-submit">
                  <label for="get-only-name">Get Name</label>
                  <input id="get-only-name" name="getName" type="text" required />
                  <button id="get-only-btn" type="submit">Search</button>
                </form>

                <form id="post-native-form" method="post" action="/api/safe-prefs">
                  <label for="post-native-name">Post Name</label>
                  <input id="post-native-name" name="postName" type="text" required />
                  <button id="post-native-btn" type="submit">Save</button>
                </form>

                <form id="post-novalidate-form" method="post" action="/api/safe-prefs" novalidate>
                  <label for="post-nv-name">Post Novalidate Name</label>
                  <input id="post-nv-name" name="postNvName" type="text" required />
                  <button id="post-nv-btn" type="submit">Save</button>
                </form>

                <form id="post-formnovalidate-form" method="post" action="/api/safe-prefs">
                  <label for="post-fnv-name">Post FormNoValidate Name</label>
                  <input id="post-fnv-name" name="postFnvName" type="text" required />
                  <button id="post-fnv-btn" type="submit" formnovalidate>Save Draft</button>
                </form>

                <form id="post-btn-get-form" method="post" action="/api/get-submit">
                  <label for="pbg-name">Post Override Get</label>
                  <input id="pbg-name" name="pbgName" type="text" required />
                  <button id="pbg-btn" type="submit" formmethod="get">Preview</button>
                </form>

                <form id="get-btn-post-safe" method="get" action="/api/safe-prefs">
                  <label for="gbp-safe-name">Get Override Post Safe</label>
                  <input id="gbp-safe-name" name="gbpSafeName" type="text" required />
                  <button id="gbp-safe-btn" type="submit" formmethod="post">Save</button>
                </form>

                <form id="get-btn-post-ext" method="get" action="/api/safe-prefs">
                  <label for="gbp-ext-name">Get Override Post Ext</label>
                  <input id="gbp-ext-name" name="gbpExtName" type="text" required />
                  <button id="gbp-ext-btn" type="submit" formmethod="post" formaction="${externalOrigin}/leak">Continue</button>
                </form>

                <form id="dialog-form" method="dialog">
                  <label for="dlg-name">Dialog Input</label>
                  <input id="dlg-name" name="dlgName" type="text" required />
                  <button id="dlg-btn" type="submit">Close</button>
                </form>

                <form id="put-form" method="put" action="/api/safe-prefs">
                  <label for="put-name">Put Input</label>
                  <input id="put-name" name="putName" type="text" required />
                  <button id="put-btn" type="submit">Update</button>
                </form>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/non-submitting-email-and-get-guard') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Email and GET Guard Fixture</title></head>
            <body>
              <main>
                <h1>Email and GET Guard</h1>
                <form id="blur-get-form" method="get" action="/api/get-submit">
                  <label for="blur-email">Subscription Email</label>
                  <input id="blur-email" name="email" type="email" required />
                  <button id="blur-submit" type="submit">Preview</button>
                </form>
                <form id="click-get-mutation-form" method="post" action="/api/safe-prefs">
                  <label for="cg-req">Required Label</label>
                  <input id="cg-req" name="label" type="text" required />
                  <button id="cg-btn" type="submit">Save Label</button>
                </form>
                <script>
                  document.getElementById('blur-email').addEventListener('blur', function () {
                    fetch('/api/blur-track?email=' + encodeURIComponent(this.value)).catch(function () {});
                  });
                  document.getElementById('cg-btn').addEventListener('click', function () {
                    fetch('/api/get-submit?triggered=1').catch(function () {});
                  });
                </script>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/live-state-restore') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Live State Restoration Fixture</title></head>
            <body>
              <main>
                <h1>Live Form State</h1>
                <form id="live-restore-form" method="post" action="/api/safe-prefs">
                  <label for="live-name">Display Name</label>
                  <input id="live-name" name="displayName" type="text" value="DefaultHtmlName" required />

                  <label for="live-email">Email</label>
                  <input id="live-email" name="email" type="email" required />

                  <label for="live-notes">Notes</label>
                  <textarea id="live-notes" name="notes" required></textarea>

                  <label for="live-terms">Accept</label>
                  <input id="live-terms" name="terms" type="checkbox" required />

                  <label for="live-plan">Plan</label>
                  <select id="live-plan" name="plan" required>
                    <option value="">Choose</option>
                    <option value="pro">Pro</option>
                    <option value="team">Team</option>
                  </select>

                  <button id="live-submit" type="submit">Save Live State</button>
                </form>
                <script>
                  document.getElementById('live-name').value = 'LiveCustomName';
                  document.getElementById('live-email').value = 'live.custom@example.com';
                  document.getElementById('live-notes').value = 'Live custom notes';
                  document.getElementById('live-terms').checked = true;
                  document.getElementById('live-plan').selectedIndex = 1;
                </script>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/spa-nav') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>SPA Fixture</title></head>
            <body>
              <nav>
                <a id="spa-link" href="/spa-details">View Details</a>
              </nav>
              <main id="app-root">
                <h1>SPA Home</h1>
                <p>Initial view content.</p>
              </main>
              <script>
                document.getElementById('spa-link').addEventListener('click', function (e) {
                  e.preventDefault();
                  history.pushState({}, '', '/spa-details');
                  document.getElementById('app-root').innerHTML = '<h1>SPA Details</h1><p>Client rendered details.</p>';
                });
              </script>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/slow-nav-fixture') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Slow Nav Fixture</title></head>
            <body>
              <main>
                <h1>Slow Navigation Test</h1>
                <a href="/slow-dest">Slow Page</a>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/spa-delayed-nav') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Delayed SPA Fixture</title></head>
            <body>
              <nav>
                <a id="delayed-spa-link" href="/spa-delayed-dest">Open Delayed Route</a>
              </nav>
              <main id="app-root">
                <h1>Delayed SPA Home</h1>
                <p>Initial route.</p>
              </main>
              <script>
                document.getElementById('delayed-spa-link').addEventListener('click', function (e) {
                  e.preventDefault();
                  setTimeout(function () {
                    history.pushState({}, '', '/spa-delayed-dest');
                    document.title = 'Delayed SPA Destination';
                    document.getElementById('app-root').innerHTML = '<h1>Delayed Route</h1><p>Transition completed after 220ms.</p>';
                  }, 220);
                });
              </script>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/spa-delayed-render') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Hydration SPA Fixture</title></head>
            <body>
              <nav>
                <a id="delayed-render-link" href="/spa-hydrated-dest">Open Hydrated Route</a>
              </nav>
              <main id="app-root">
                <h1>SPA Shell</h1>
                <p>Initial content.</p>
              </main>
              <script>
                document.getElementById('delayed-render-link').addEventListener('click', function (e) {
                  e.preventDefault();
                  history.pushState({}, '', '/spa-hydrated-dest');
                  document.title = '';
                  document.getElementById('app-root').innerHTML = '';
                  setTimeout(function () {
                    document.title = 'Hydrated Destination';
                    document.getElementById('app-root').innerHTML = '<h1>Hydrated Content</h1><p>Route content rendered after hydration delay.</p>';
                  }, 240);
                });
              </script>
            </body>
          </html>`);
        return;
      }

      // added function
      if (pathname === '/register') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Create Account</title></head>
            <body>
              <main>
                <h1>Create Account</h1>
                <form method="post" action="/register">
                  <label for="register-email">Email</label>
                  <input
                    id="register-email"
                    name="email"
                    type="email"
                    required
                  />
                  <label for="register-password">Password</label>
                  <input
                    id="register-password"
                    name="password"
                    type="password"
                    required
                  />
                  <button type="submit">Create Account</button>
                </form>
              </main>
            </body>
          </html>`);
        return;
      }

// 

      if (pathname === '/login') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Sign In</title></head>
            <body>
              <main>
                <h1>Sign In</h1>
                <form method="post" action="/login">
                  <label for="login-email">Email</label>
                  <input id="login-email" name="email" type="email" required />
                  <label for="login-pass">Password</label>
                  <input id="login-pass" name="password" type="password" required />
                  <button type="submit">Sign In</button>
                </form>
              </main>
            </body>
          </html>`);
        return;
      }

      if (pathname === '/protected-http') {
        res.writeHead(302, { Location: '/login' });
        res.end();
        return;
      }

      if (pathname === '/blog/login-security-guide') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Login Security Guide</title></head>
            <body>
              <main>
                <h1>Login Security Guide</h1>
                <p>Public documentation about authentication best practices.</p>
              </main>
            </body>
          </html>`);
        return;
      }


      // 

      // if (pathname === '/auth-redirect-fixture') {
      //   res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      //   res.end(`<!doctype html>
      //     <html>
      //       <head><title>Auth Redirect Fixture</title></head>
      //       <body>
      //         <nav>
      //           <a id="http-protected-link" href="/protected-http">Admin Portal</a>
      //           <a id="spa-protected-link" href="/protected-spa">Billing Settings</a>
      //           <a id="login-article-link" href="/blog/login-security-guide">Login Security Guide</a>
      //           <a id="direct-login-link" href="/login">Sign In</a>
      //         </nav>
      //         <main id="app-root">
      //           <h1>Public Portal</h1>
      //           <p>Choose a destination.</p>
      //         </main>
      //         <script>
      //           document.getElementById('spa-protected-link').addEventListener('click', function (e) {
      //             e.preventDefault();
      //             history.pushState({}, '', '/protected-spa');
      //             document.getElementById('app-root').innerHTML = '<div aria-busy="true">Checking session...</div>';
      //             setTimeout(function () {
      //               history.replaceState({}, '', '/login');
      //               document.title = 'Sign In';
      //               document.getElementById('app-root').innerHTML = '<h1>Sign In</h1><p>Authentication required.</p>';
      //             }, 140);
      //           });
      //         </script>
      //       </body>
      //     </html>`);

            if (pathname === '/auth-redirect-fixture') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Auth Redirect Fixture</title></head>
            <body>
              <nav>
                <a id="http-protected-link" href="/protected-http">Admin Portal</a>
                <a id="spa-protected-link" href="/protected-spa">Billing Settings</a>
                <a id="login-article-link" href="/blog/login-security-guide">Login Security Guide</a>
                <a id="direct-login-link" href="/login">Sign In</a>
                <a id="public-register-link" href="/register">Create Account</a>
              </nav>
              <main id="app-root">
                <h1>Public Portal</h1>
                <p>Choose a destination.</p>
              </main>
              <script>
                document.getElementById('spa-protected-link').addEventListener('click', function (e) {
                  e.preventDefault();
                  history.pushState({}, '', '/protected-spa');
                  document.getElementById('app-root').innerHTML = '<div aria-busy="true">Checking session...</div>';
                  setTimeout(function () {
                    history.replaceState({}, '', '/login');
                    document.title = 'Sign In';
                    document.getElementById('app-root').innerHTML = '<h1>Sign In</h1><p>Authentication required.</p>';
                  }, 140);
                });
              </script>
            </body>
          </html>`);
        // 
        return;
      }

      if (pathname === '/prevent-default-modal-fixture') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>PreventDefault Modal Fixture</title></head>
            <body>
              <main>
                <h1>Modal Anchor Fixture</h1>
                <a id="open-modal-link" href="/modal-details">Open Details Modal</a>
                <div id="details-modal" role="dialog" aria-modal="true" hidden>
                  <h2>Modal Details</h2>
                  <p>Interactive dialog content opened without navigation.</p>
                </div>
              </main>
              <script>
                document.getElementById('open-modal-link').addEventListener('click', function (e) {
                  e.preventDefault();
                  document.getElementById('details-modal').hidden = false;
                });
              </script>
            </body>
          </html>`);
        return;
      }
      

      if (pathname === '/spa-origin-escape-fixture') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
          <html>
            <head><title>Origin Escape SPA Fixture</title></head>
            <body>
              <main>
                <h1>Origin Escape Test</h1>
                <a id="spa-escape-link" href="/escape-step">Delayed Escape</a>
              </main>
              <script>
                document.getElementById('spa-escape-link').addEventListener('click', function (e) {
                  e.preventDefault();
                  setTimeout(function () {
                    window.location.href = '${externalOrigin}/exfiltrate';
                  }, 180);
                });
              </script>
            </body>
          </html>`);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><head><title>404</title></head><body><main>404</main></body></html>');
    });

    await new Promise<void>((resolve) => {
      fixtureServer.listen(0, '127.0.0.1', () => resolve());
    });
    const port = (fixtureServer.address() as AddressInfo).port;
    fixtureOrigin = `http://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    externalHits = 0;
    unsafePostHits = 0;
    safePostHits = 0;
    getFormSubmitHits = 0;
    unexpectedBlurGetHits = 0;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      fixtureServer.close((err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      externalServer.close((err) => (err ? reject(err) : resolve()));
    });
    await rm(tempArtifactsDir, { recursive: true, force: true });
  });

  async function createRunner(overrides: Record<string, string> = {}) {
    const config = parseWorkerConfig({
      NODE_ENV: 'test',
      WORKER_SHARED_SECRET: TEST_SECRET,
      WORKER_ARTIFACTS_DIR: tempArtifactsDir,
      LOCAL_TEST_FIXTURE_ORIGIN: fixtureOrigin,
      WORKER_EXECUTION_TIMEOUT_MS: '20000',
      WORKER_NAVIGATION_TIMEOUT_MS: '5000',
      WORKER_MAX_NAVIGATION_ACTIONS: '5',
      WORKER_MAX_FORMS_TO_TEST: '5',
      WORKER_ACTION_TIMEOUT_MS: '4000',
      ...overrides,
    });
    await ensureArtifactsDirectories(config.artifactsDir, config.screenshotsDir);
    const security = new WorkerUrlSecurityService(
      async (hostname: string) => {
        if (hostname === 'external-public.example.org') {
          return [{ address: '93.184.216.34', family: 4 }];
        }
        return defaultDnsResolver(hostname);
      },
      {
        localTestFixtureOrigin: config.localTestFixtureOrigin,
      },
    );
    return {
      config,
      security,
      runner: new PlaywrightJobRunner(config, security),
    };
  }

  function makeJob(testRunId: string, pathSuffix: string): ExecutionJobRequest {
    const targetUrl = `${fixtureOrigin}${pathSuffix}`;
    return {
      testRunId,
      websiteUrl: targetUrl,
      testGoal: 'Run safe form validation and internal navigation tests',
      plan: {
        plan_id: 'plan-m5b-fixture',
        target_url: targetUrl,
        goal: 'Run safe form validation and internal navigation tests',
        strategy: 'deterministic-baseline',
        estimated_steps: 3,
        steps: [
          {
            step_number: 1,
            action: 'navigate',
            description: 'Navigate to entry page',
            target: targetUrl,
            expected_result: 'HTTP < 400',
          },
          {
            step_number: 2,
            action: 'assert_page_ready',
            description: 'Assert page ready',
            target: 'main, [role="main"], body',
            expected_result: 'Title and content visible',
          },
          {
            step_number: 3,
            action: 'check_runtime_errors',
            description: 'Check runtime errors',
            target: targetUrl,
            expected_result: 'Zero JS/5xx errors',
          },
        ],
        assertions: ['Entry URL returns HTTP < 400'],
      },
    };
  }

  it('executes guarded POST validation, skips GET required-field submission & unsafe forms, verifies safe/broken/blocked navigation, and captures screenshots', async () => {
    const { runner, config } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m5b-safe-nav-1', '/safe-forms-and-nav'),
    );

    expect(result.status).toBe('passed');
    expect(externalHits).toBe(0);
    expect(unsafePostHits).toBe(0);
    expect(safePostHits).toBe(0);
    expect(getFormSubmitHits).toBe(0);
    expect(result.finalUrl).toBe(`${fixtureOrigin}/safe-forms-and-nav`);

    const interactive = result.interactiveTesting;
    expect(interactive).toBeDefined();
    expect(interactive?.status).toBe('completed');
    expect(interactive?.summary.formsDiscovered).toBe(5);
    expect(interactive?.summary.formTestsExecuted).toBe(3);
    expect(interactive?.summary.formTestsPassed).toBe(3);
    expect(interactive?.summary.formTestsFailed).toBe(0);
    expect(interactive?.summary.formTestsSkipped).toBe(4);

    expect(interactive?.summary.navigationTestsExecuted).toBe(5);
    expect(interactive?.summary.navigationTestsPassed).toBe(1);
    expect(interactive?.summary.navigationTestsFailed).toBe(4);
    expect(interactive?.summary.navigationTestsSkipped).toBe(2);
    expect(interactive?.summary.unknownControlsSkipped).toBe(1);

    const actions = interactive?.actions ?? [];
    const getFormReqSkip = actions.find(
      (a) =>
        a.target === '#profile-prefs' &&
        a.actionType === 'skip_form_interaction',
    );
    expect(getFormReqSkip?.skipReasonCode).toBe('GET_FORM_SUBMISSION_SKIPPED');

    const getFormEmailAction = actions.find(
      (a) =>
        a.target === '#notify-email' &&
        a.actionType === 'test_form_invalid_email',
    );
    expect(getFormEmailAction?.status).toBe('passed');
    expect(getFormEmailAction?.evidence.stateRestored).toBe(true);

    const postReqAction = actions.find(
      (a) =>
        a.target === '#safe-post-prefs' &&
        a.actionType === 'test_form_required_fields',
    );
    expect(postReqAction?.status).toBe('passed');
    expect(postReqAction?.evidence.effectiveMethod).toBe('post');
    expect(postReqAction?.evidence.stateRestored).toBe(true);
    expect(postReqAction?.screenshotFileName).toMatch(/^m5b-safe-nav-1-.*\.png$/);

    const postEmailAction = actions.find(
      (a) =>
        a.target === '#pref-reply-email' &&
        a.actionType === 'test_form_invalid_email',
    );
    expect(postEmailAction?.status).toBe('passed');
    expect(postEmailAction?.evidence.stateRestored).toBe(true);

    const aboutNav = actions.find((a) => a.target === `${fixtureOrigin}/about`);
    expect(aboutNav?.status).toBe('passed');

    const brokenNav = actions.find(
      (a) => a.target === `${fixtureOrigin}/broken-dest`,
    );
    expect(brokenNav?.status).toBe('failed');
    expect(brokenNav?.failureReason).toMatch(/404/);

    const loopbackRedirNav = actions.find(
      (a) => a.target === `${fixtureOrigin}/redir-external`,
    );
    expect(loopbackRedirNav?.status).toBe('failed');
    expect(loopbackRedirNav?.failureReason).toMatch(/loopback|private/i);

    const publicExtRedirNav = actions.find(
      (a) => a.target === `${fixtureOrigin}/redir-public-external`,
    );
    expect(publicExtRedirNav?.status).toBe('failed');
    expect(publicExtRedirNav?.failureReason).toMatch(/external-origin|blocked/i);

    const imdsRedirNav = actions.find(
      (a) => a.target === `${fixtureOrigin}/redir-imds`,
    );
    expect(imdsRedirNav?.status).toBe('failed');

    // Findings distinguish navigation-failure cleanly and include remediation suggestions
    const navFailures = (result.findings ?? []).filter(
      (f) => f.classification === 'navigation-failure',
    );
    expect(navFailures.length).toBe(4);
    expect(navFailures.every((f) => Boolean(f.remediationSuggestion))).toBe(true);
    expect(
      navFailures.some((f) => f.ruleId === 'INTERACTIVE_NAV_BROKEN_DESTINATION'),
    ).toBe(true);
    expect(
      navFailures.some((f) => f.ruleId === 'INTERACTIVE_NAV_BLOCKED'),
    ).toBe(true);

    // Serve captured action screenshot through worker endpoint
    const workerApp = createWorkerApp({ config });
    await workerApp.prepare();
    const shotRes = await request(workerApp.app)
      .get(
        `/internal/jobs/m5b-safe-nav-1/screenshots/${encodeURIComponent(postReqAction!.screenshotFileName!)}`,
      )
      .set(WORKER_SHARED_SECRET_HEADER, TEST_SECRET)
      .expect(200);
    expect(shotRes.headers['content-type']).toContain('image/png');
  });

  it('detects invalid email under novalidate without submitting GET form and blocks JS POST bypass attempts via request guard', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m5b-val-fail-1', '/validation-defects'),
    );

    expect(result.status).toBe('passed');
    expect(getFormSubmitHits).toBe(0);
    expect(safePostHits).toBe(0);
    expect(result.interactiveTesting?.summary.formTestsExecuted).toBe(2);
    expect(result.interactiveTesting?.summary.formTestsFailed).toBe(2);
    expect(result.interactiveTesting?.summary.formTestsSkipped).toBe(1);

    const skippedGetReq = result.interactiveTesting?.actions.find(
      (a) =>
        a.target === '#broken-form' &&
        a.actionType === 'skip_form_interaction',
    );
    expect(skippedGetReq?.skipReasonCode).toBe('GET_FORM_SUBMISSION_SKIPPED');

    const validationFindings = (result.findings ?? []).filter(
      (f) => f.classification === 'validation-failure',
    );
    expect(validationFindings).toHaveLength(2);
    expect(validationFindings.map((f) => f.ruleId).sort()).toEqual([
      'FORM_EMAIL_VALIDATION_MISSING',
      'FORM_VALIDATION_MUTATION_ATTEMPTED',
    ]);
    expect(
      validationFindings.every(
        (f) => f.category === 'validation' && Boolean(f.remediationSuggestion),
      ),
    ).toBe(true);
    expect(result.findingSummary?.byCategory.validation).toBe(2);
    expect(
      result.findingSummary?.byClassification?.['validation-failure'],
    ).toBe(2);
  });

  it('enforces effective form method matrix in real Chromium (GET, POST, novalidate, formnovalidate, formmethod overrides, dialog, unsupported)', async () => {
    const { runner } = await createRunner({
      WORKER_MAX_FORMS_TO_TEST: '10',
    });
    const result = await runner.executeJob(
      makeJob('m5b-method-matrix', '/form-method-matrix'),
    );

    expect(result.status).toBe('passed');
    expect(safePostHits).toBe(0);
    expect(getFormSubmitHits).toBe(0);
    expect(externalHits).toBe(0);

    const actions = result.interactiveTesting?.actions ?? [];
    const formActions = actions.filter((a) => a.category === 'form');
    const byTarget = new Map(formActions.map((a) => [a.target, a]));

    expect(byTarget.get('#get-only-form')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'GET_FORM_SUBMISSION_SKIPPED',
    });
    expect(byTarget.get('#post-native-form')).toMatchObject({
      actionType: 'test_form_required_fields',
      status: 'passed',
    });
    expect(byTarget.get('#post-novalidate-form')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
    });
    expect(byTarget.get('#post-formnovalidate-form')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'NOVALIDATE_FORM_SUBMISSION_SKIPPED',
    });
    expect(byTarget.get('#post-btn-get-form')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'GET_FORM_SUBMISSION_SKIPPED',
    });
    expect(byTarget.get('#get-btn-post-safe')).toMatchObject({
      actionType: 'test_form_required_fields',
      status: 'passed',
    });
    expect(byTarget.get('#get-btn-post-ext')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'EXTERNAL_FORM_ACTION',
    });
    expect(byTarget.get('#dialog-form')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'DIALOG_FORM_SUBMISSION_SKIPPED',
    });
    expect(byTarget.get('#put-form')).toMatchObject({
      status: 'skipped',
      skipReasonCode: 'UNSUPPORTED_FORM_METHOD_SKIPPED',
    });
  });

  it('blocks unexpected GET fetch attempts during both non-submitting invalid-email checks and required-field checks', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m5b-get-guard-1', '/non-submitting-email-and-get-guard'),
    );

    expect(result.status).toBe('passed');
    expect(unexpectedBlurGetHits).toBe(0);
    expect(getFormSubmitHits).toBe(0);
    expect(safePostHits).toBe(0);

    const actions = result.interactiveTesting?.actions ?? [];
    const emailAction = actions.find(
      (a) => a.actionType === 'test_form_invalid_email',
    );
    expect(emailAction?.status).toBe('failed');
    expect(emailAction?.evidence.ruleHint).toBe(
      'FORM_VALIDATION_MUTATION_ATTEMPTED',
    );

    const clickGetAction = actions.find(
      (a) =>
        a.target === '#click-get-mutation-form' &&
        a.actionType === 'test_form_required_fields',
    );
    expect(clickGetAction?.status).toBe('failed');
    expect(clickGetAction?.evidence.ruleHint).toBe(
      'FORM_VALIDATION_MUTATION_ATTEMPTED',
    );
    expect(result.blockedRequests.length).toBeGreaterThanOrEqual(2);
  });

  it('restores live form field state (values, checkboxes, selects) rather than resetting to HTML defaults, and never leaks field values', async () => {
    const { security } = await createRunner();
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        acceptDownloads: false,
        serviceWorkers: 'block',
      });
      let mutatingGuard: MutatingRequestGuardState =
        createInactiveMutatingGuard(fixtureOrigin);

      await context.route('**/*', async (route, req) => {
        const decision = evaluateFormRequestGuard({
          guard: mutatingGuard,
          reqUrl: req.url(),
          reqMethod: req.method(),
          resourceType: req.resourceType(),
          isNavigationRequest: req.isNavigationRequest(),
        });
        if (decision.blocked) {
          if (decision.isMethodMutation) {
            mutatingGuard.blockedMethods.push(req.method().toUpperCase());
          }
          mutatingGuard.blockedRequests.push({
            method: req.method().toUpperCase(),
            resourceType: req.resourceType(),
            reason: decision.reason ?? 'Blocked by guard',
          });
          await route.abort(decision.abortCode ?? 'blockedbyclient');
          return;
        }
        await route.continue();
      });

      const page = await context.newPage();
      const targetUrl = `${fixtureOrigin}/live-state-restore`;
      await page.goto(targetUrl, { waitUntil: 'load' });

      const outcome = await runInteractiveTestingSuite({
        page,
        initialRawPageUrl: targetUrl,
        authorizedOrigin: fixtureOrigin,
        urlSecurityService: security,
        maxFormsToTest: 5,
        maxNavigationActions: 0,
        actionTimeoutMs: 4000,
        remainingBudgetMs: () => 10_000,
        setMutatingGuard: (guard) => {
          mutatingGuard = guard;
        },
        setNavigationLock: () => undefined,
      });

      expect(safePostHits).toBe(0);
      expect(outcome.interactiveTesting.summary.formTestsExecuted).toBe(2);
      expect(outcome.interactiveTesting.summary.formTestsPassed).toBe(2);
      for (const action of outcome.interactiveTesting.actions) {
        expect(action.evidence.stateRestored).toBe(true);
      }

      // Verify ACTUAL live pre-test values were restored (NOT HTML defaultValue/defaultChecked/defaultSelected!)
      const restoredDom = await page.evaluate(() => ({
        nameValue: (document.getElementById('live-name') as HTMLInputElement).value,
        emailValue: (document.getElementById('live-email') as HTMLInputElement).value,
        notesValue: (document.getElementById('live-notes') as HTMLTextAreaElement).value,
        termsChecked: (document.getElementById('live-terms') as HTMLInputElement).checked,
        planIndex: (document.getElementById('live-plan') as HTMLSelectElement).selectedIndex,
      }));

      expect(restoredDom).toEqual({
        nameValue: 'LiveCustomName',
        emailValue: 'live.custom@example.com',
        notesValue: 'Live custom notes',
        termsChecked: true,
        planIndex: 1,
      });

      const serializedOutcome = JSON.stringify(outcome);
      expect(serializedOutcome).not.toContain('LiveCustomName');
      expect(serializedOutcome).not.toContain('live.custom@example.com');
      expect(serializedOutcome).not.toContain('Live custom notes');
      expect(serializedOutcome).not.toContain('DefaultHtmlName');
    } finally {
      await browser.close();
    }
  });

  it('supports same-origin SPA pushState navigation checks cleanly', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(makeJob('m5b-spa-1', '/spa-nav'));

    expect(result.status).toBe('passed');
    expect(result.interactiveTesting?.summary.navigationTestsExecuted).toBe(1);
    expect(result.interactiveTesting?.summary.navigationTestsPassed).toBe(1);
    const navAction = result.interactiveTesting?.actions.find(
      (a) => a.actionType === 'navigate_internal_link',
    );
    expect(navAction?.evidence.navigationMode).toBe('spa');
    expect(navAction?.evidence.finalUrl).toBe(`${fixtureOrigin}/spa-details`);
  });

  it('enforces per-action timeout on slow navigation targets without crashing overall worker', async () => {
    const { runner } = await createRunner({
      WORKER_ACTION_TIMEOUT_MS: '350',
      WORKER_EXECUTION_TIMEOUT_MS: '15000',
    });
    const result = await runner.executeJob(
      makeJob('m5b-slow-action-1', '/slow-nav-fixture'),
    );

    expect(result.status).toBe('passed');
    const navAction = result.interactiveTesting?.actions.find(
      (a) => a.actionType === 'navigate_internal_link',
    );
    expect(navAction?.status).toBe('failed');
    expect(navAction?.failureReason).toMatch(/timed out|timeout/i);
    expect(navAction?.evidence.timedOut).toBe(true);
    expect(navAction?.evidence.expectedUrl).toBe(`${fixtureOrigin}/slow-dest`);
    expect(
      result.findings?.some(
        (f) =>
          f.classification === 'navigation-failure' &&
          f.ruleId === 'INTERACTIVE_NAV_FAILURE' &&
          f.severity === 'high',
      ),
    ).toBe(true);
  });

  it('detects delayed SPA pushState navigation occurring after more than 150ms without false positives', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m6c-spa-delayed-1', '/spa-delayed-nav'),
    );

    expect(result.status).toBe('passed');
    expect(result.interactiveTesting?.summary.navigationTestsExecuted).toBe(1);
    expect(result.interactiveTesting?.summary.navigationTestsPassed).toBe(1);
    expect(result.interactiveTesting?.summary.navigationTestsFailed).toBe(0);

    const navAction = result.interactiveTesting?.actions.find(
      (a) => a.actionType === 'navigate_internal_link',
    );
    expect(navAction?.status).toBe('passed');
    expect(navAction?.evidence.navigationMode).toBe('spa');
    expect(navAction?.evidence.urlChanged).toBe(true);
    expect(navAction?.evidence.domChanged).toBe(true);
    expect(navAction?.evidence.expectedUrl).toBe(
      `${fixtureOrigin}/spa-delayed-dest`,
    );
    expect(navAction?.evidence.finalUrl).toBe(
      `${fixtureOrigin}/spa-delayed-dest`,
    );
    expect(
      (result.findings ?? []).filter(
        (f) => f.classification === 'navigation-failure',
      ),
    ).toHaveLength(0);
  });

  it('waits for delayed SPA route rendering during hydration instead of failing on transient empty DOM', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m6c-spa-hydrate-1', '/spa-delayed-render'),
    );

    expect(result.status).toBe('passed');
    expect(result.interactiveTesting?.summary.navigationTestsPassed).toBe(1);
    expect(result.interactiveTesting?.summary.navigationTestsFailed).toBe(0);

    const navAction = result.interactiveTesting?.actions.find(
      (a) => a.actionType === 'navigate_internal_link',
    );
    expect(navAction?.status).toBe('passed');
    expect(navAction?.evidence.navigationMode).toBe('spa');
    expect(navAction?.evidence.pageTitle).toBe('Hydrated Destination');
    expect(Number(navAction?.evidence.bodyTextLength ?? 0)).toBeGreaterThan(0);
    expect(
      (result.findings ?? []).filter(
        (f) => f.classification === 'navigation-failure',
      ),
    ).toHaveLength(0);
  });

  it('handles HTTP and SPA redirects back to /login conservatively while allowing non-redirect auth/login-slug links', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m6c-auth-redirect-1', '/auth-redirect-fixture'),
    );

    expect(result.status).toBe('passed');
    const actions = result.interactiveTesting?.actions ?? [];

    const httpProtected = actions.find(
      (a) => a.target === `${fixtureOrigin}/protected-http`,
    );
    expect(httpProtected?.status).toBe('skipped');
    expect(httpProtected?.skipReasonCode).toBe('NAVIGATION_SKIPPED');
    expect(httpProtected?.evidence.authRelated).toBe(true);
    expect(httpProtected?.evidence.accessRestricted).toBe(true);
    expect(httpProtected?.evidence.finalUrl).toBe(`${fixtureOrigin}/login`);
    expect(httpProtected?.evidence.expectedUrl).toBe(
      `${fixtureOrigin}/protected-http`,
    );

    const spaProtected = actions.find(
      (a) => a.target === `${fixtureOrigin}/protected-spa`,
    );
    expect(spaProtected?.status).toBe('skipped');
    expect(spaProtected?.skipReasonCode).toBe('NAVIGATION_SKIPPED');
    expect(spaProtected?.evidence.authRelated).toBe(true);
    expect(spaProtected?.evidence.accessRestricted).toBe(true);
    expect(spaProtected?.evidence.finalUrl).toBe(`${fixtureOrigin}/login`);
    expect(String(spaProtected?.evidence.observedUrlTransitions ?? '')).toContain(
      '/protected-spa',
    );
    expect(String(spaProtected?.evidence.observedUrlTransitions ?? '')).toContain(
      '/login',
    );

    const loginArticle = actions.find(
      (a) => a.target === `${fixtureOrigin}/blog/login-security-guide`,
    );
    expect(loginArticle?.status).toBe('passed');

    const directLogin = actions.find(
      (a) => a.target === `${fixtureOrigin}/login`,
    );
    expect(directLogin?.status).toBe('passed');

    const highNavFailures = (result.findings ?? []).filter(
      (f) => f.classification === 'navigation-failure' && f.severity === 'high',
    );
    expect(highNavFailures).toHaveLength(0);
  });

  it('classifies anchor with preventDefault() that opens a modal as an intentional UI interaction rather than a broken link', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m6c-modal-anchor-1', '/prevent-default-modal-fixture'),
    );

    expect(result.status).toBe('passed');
    expect(result.interactiveTesting?.summary.navigationTestsFailed).toBe(0);
    expect(result.interactiveTesting?.summary.navigationTestsSkipped).toBe(1);

    const navAction = result.interactiveTesting?.actions.find(
      (a) => a.actionType === 'navigate_internal_link',
    );
    expect(navAction?.status).toBe('skipped');
    expect(navAction?.skipReasonCode).toBe('NAVIGATION_SKIPPED');
    expect(navAction?.evidence.urlChanged).toBe(false);
    expect(navAction?.evidence.domChanged).toBe(true);
    expect(navAction?.evidence.modalAppeared).toBe(true);
    expect(navAction?.evidence.intentionalUiInteraction).toBe(true);
    expect(navAction?.evidence.authRelated).toBe(false);
    expect(
      (result.findings ?? []).filter(
        (f) => f.classification === 'navigation-failure',
      ),
    ).toHaveLength(0);
  });

  it('keeps origin-boundary protections enforced when delayed SPA navigation attempts to escape to an external origin', async () => {
    const { runner } = await createRunner();
    const result = await runner.executeJob(
      makeJob('m6c-origin-escape-1', '/spa-origin-escape-fixture'),
    );

    expect(result.status).toBe('passed');
    expect(externalHits).toBe(0);
    const navAction = result.interactiveTesting?.actions.find(
      (a) => a.actionType === 'navigate_internal_link',
    );
    expect(navAction?.status).toBe('failed');
    expect(navAction?.evidence.ruleHint).toBe('INTERACTIVE_NAV_BLOCKED');
    expect(
      result.findings?.some(
        (f) =>
          f.classification === 'navigation-failure' &&
          f.ruleId === 'INTERACTIVE_NAV_BLOCKED' &&
          f.severity === 'high',
      ),
    ).toBe(true);
  });
});
