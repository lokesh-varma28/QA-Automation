import { describe, expect, it, vi } from 'vitest';
import { verifyInternalLinks, type FetchLike } from '../src/discovery/link-checker.js';
import {
  WorkerUrlSecurityService,
  type DnsResolver,
} from '../src/security/url-security.js';

function createSecurity(localOrigin?: string) {
  const dnsResolver: DnsResolver = vi.fn(async (hostname: string) => {
    if (hostname === 'rebind.example.com') {
      return [{ address: '127.0.0.1', family: 4 }];
    }
    return [{ address: '93.184.216.34', family: 4 }];
  });
  return new WorkerUrlSecurityService(dnsResolver, {
    localTestFixtureOrigin: localOrigin,
  });
}

describe('Internal link verification safety & SSRF controls', () => {
  it('verifies same-origin links, handles HEAD 405->GET fallback, and detects 404/500 links', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url, init) => {
      if (url === 'https://example.com/working') {
        return new Response(null, { status: 200 });
      }
      if (url === 'https://example.com/head-405') {
        if (init?.method === 'HEAD') {
          return new Response(null, { status: 405 });
        }
        return new Response('ok', { status: 200 });
      }
      if (url === 'https://example.com/broken') {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 500 });
    });

    const res = await verifyInternalLinks({
      candidates: [
        { rawHref: '/working', selector: 'a[href="/working"]', elementDescription: '<a> "Working"', visible: true },
        { rawHref: '/head-405', selector: 'a[href="/head-405"]', elementDescription: '<a> "Head405"', visible: true },
        { rawHref: '/broken', selector: 'a[href="/broken"]', elementDescription: '<a> "Broken"', visible: true },
        { rawHref: '/broken#top', selector: 'a[href="/broken#top"]', elementDescription: '<a> "Broken Top"', visible: true },
      ],
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      urlSecurityService: createSecurity(),
      maxLinksToCheck: 10,
      linkTimeoutMs: 2000,
      maxRedirects: 5,
      remainingBudgetMs: () => 10_000,
      fetchFn: fetchMock,
    });

    expect(res.summary).toEqual({
      totalCandidates: 4,
      checkedCount: 3,
      workingCount: 2,
      brokenCount: 1,
      skippedCount: 0,
    });
    expect(res.brokenLinks).toHaveLength(1);
    expect(res.brokenLinks[0]).toMatchObject({
      sanitizedUrl: 'https://example.com/broken',
      statusCode: 404,
      occurrenceCount: 2,
    });
  });

  it('excludes private IP links, localhost links, unsafe schemes, and external origins without fetching them', async () => {
    const fetchMock = vi.fn<FetchLike>(async () => new Response(null, { status: 200 }));

    const res = await verifyInternalLinks({
      candidates: [
        { rawHref: 'http://127.0.0.1:4000/admin', selector: null, elementDescription: null, visible: true },
        { rawHref: 'http://localhost:8080/api', selector: null, elementDescription: null, visible: true },
        { rawHref: 'http://10.0.0.5/internal', selector: null, elementDescription: null, visible: true },
        { rawHref: 'http://169.254.169.254/latest/meta-data/', selector: null, elementDescription: null, visible: true },
        { rawHref: 'http://[::1]/secret', selector: null, elementDescription: null, visible: true },
        { rawHref: 'javascript:alert(1)', selector: null, elementDescription: null, visible: true },
        { rawHref: 'data:text/html,<script>alert(1)</script>', selector: null, elementDescription: null, visible: true },
        { rawHref: 'file:///etc/passwd', selector: null, elementDescription: null, visible: true },
        { rawHref: 'https://external.example.org/docs?token=secret123', selector: null, elementDescription: null, visible: true },
        { rawHref: '#section-1', selector: null, elementDescription: null, visible: true },
      ],
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      urlSecurityService: createSecurity(),
      maxLinksToCheck: 10,
      linkTimeoutMs: 2000,
      maxRedirects: 5,
      remainingBudgetMs: () => 10_000,
      fetchFn: fetchMock,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.summary.checkedCount).toBe(0);
    expect(res.summary.skippedCount).toBe(10);
    expect(res.skippedChecks.some((s) => s.reasonCode === 'SECURITY_BLOCKED')).toBe(true);
    expect(res.skippedChecks.some((s) => s.reasonCode === 'UNSAFE_OR_NON_HTTP_SCHEME')).toBe(true);
    expect(res.skippedChecks.some((s) => s.reasonCode === 'EXTERNAL_ORIGIN')).toBe(true);
    expect(res.skippedChecks.some((s) => s.reasonCode === 'FRAGMENT_ONLY')).toBe(true);

    // Ensure sensitive query params are redacted in skippedChecks
    const serialized = JSON.stringify(res);
    expect(serialized).not.toContain('secret123');
    expect(serialized).toContain('token=REDACTED');
  });

  it('blocks redirects to private addresses and stops external redirects without following them', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url) => {
      if (url === 'https://example.com/redir-private') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      if (url === 'https://example.com/redir-external') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://external.example.org/landing' },
        });
      }
      throw new Error(`Unexpected fetch to ${url}`);
    });

    const res = await verifyInternalLinks({
      candidates: [
        { rawHref: '/redir-private', selector: null, elementDescription: null, visible: true },
        { rawHref: '/redir-external', selector: null, elementDescription: null, visible: true },
      ],
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      urlSecurityService: createSecurity(),
      maxLinksToCheck: 10,
      linkTimeoutMs: 2000,
      maxRedirects: 5,
      remainingBudgetMs: () => 10_000,
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.blockedRequests).toHaveLength(1);
    expect(res.blockedRequests[0]?.url).toContain('169.254.169.254');
    expect(res.skippedChecks.map((s) => s.reasonCode)).toEqual([
      'UNSAFE_REDIRECT_BLOCKED',
      'EXTERNAL_REDIRECT',
    ]);
  });

  it('blocks https:// to http:// redirect downgrades without following the downgraded hop', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url) => {
      if (url === 'https://example.com/start-tls') {
        return new Response(null, {
          status: 302,
          headers: { location: 'http://example.com/insecure-hop' },
        });
      }
      throw new Error(`Unexpected downgraded fetch to ${url}`);
    });

    const res = await verifyInternalLinks({
      candidates: [
        { rawHref: '/start-tls', selector: null, elementDescription: null, visible: true },
      ],
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      urlSecurityService: createSecurity(),
      maxLinksToCheck: 10,
      linkTimeoutMs: 2000,
      maxRedirects: 5,
      remainingBudgetMs: () => 10_000,
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.blockedRequests).toHaveLength(1);
    expect(res.blockedRequests[0]?.reason).toMatch(/downgrade/i);
    expect(res.skippedChecks.map((s) => s.reasonCode)).toEqual([
      'UNSAFE_REDIRECT_BLOCKED',
    ]);
  });

  it('enforces maxLinksToCheck limit and handles timeouts cleanly', async () => {
    const fetchMock = vi.fn<FetchLike>(async (url) => {
      if (url.endsWith('/timeout-link')) {
        throw new DOMException('Timed out', 'TimeoutError');
      }
      return new Response(null, { status: 200 });
    });

    const res = await verifyInternalLinks({
      candidates: [
        { rawHref: '/page-1', selector: null, elementDescription: null, visible: true },
        { rawHref: '/timeout-link', selector: null, elementDescription: null, visible: true },
        { rawHref: '/page-3', selector: null, elementDescription: null, visible: true },
      ],
      pageUrl: 'https://example.com/',
      authorizedOrigin: 'https://example.com',
      urlSecurityService: createSecurity(),
      maxLinksToCheck: 2,
      linkTimeoutMs: 500,
      maxRedirects: 5,
      remainingBudgetMs: () => 10_000,
      fetchFn: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.summary.checkedCount).toBe(1);
    expect(res.summary.workingCount).toBe(1);
    expect(res.skippedChecks.map((s) => s.reasonCode)).toEqual([
      'LINK_CHECK_TIMEOUT',
      'MAX_LINKS_LIMIT_REACHED',
    ]);
  });
});
