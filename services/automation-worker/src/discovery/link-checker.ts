import net from 'node:net';
import { UrlSecurityError, type WorkerUrlSecurityService } from '../security/url-security.js';
import { getSafeSkipReasonMessage } from '../security/callback-reason-sanitizer.js';
import {
  isBlockedHostname,
  isPublicRoutableIp,
  sanitizeUrlForLog,
  stripIpv6Brackets,
} from '../security/url-security.utils.js';
import type {
  ExecutionBlockedRequest,
  LinkCheckSummary,
  SkippedCheck,
} from '../types/contracts.js';
import type { DiscoveredLinkCandidate } from './dom-discovery.js';

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface BrokenInternalLinkDetail {
  sanitizedUrl: string;
  finalSanitizedUrl: string;
  statusCode: number;
  selector: string | null;
  elementDescription: string | null;
  occurrenceCount: number;
}

export interface LinkVerificationResult {
  summary: LinkCheckSummary;
  brokenLinks: BrokenInternalLinkDetail[];
  skippedChecks: SkippedCheck[];
  blockedRequests: ExecutionBlockedRequest[];
}

export interface VerifyInternalLinksOptions {
  candidates: readonly DiscoveredLinkCandidate[];
  pageUrl: string;
  authorizedOrigin: string;
  urlSecurityService: WorkerUrlSecurityService;
  maxLinksToCheck: number;
  linkTimeoutMs: number;
  maxRedirects: number;
  remainingBudgetMs: () => number;
  fetchFn?: FetchLike;
}

interface UniqueInternalCandidate {
  canonicalUrl: string;
  sanitizedUrl: string;
  selector: string | null;
  elementDescription: string | null;
  occurrenceCount: number;
}

function isDefinitelyPrivateOrLocalUrl(parsed: URL): boolean {
  const rawBracketStripped = stripIpv6Brackets(parsed.hostname);
  if (rawBracketStripped.includes('%')) {
    return true;
  }
  if (isBlockedHostname(parsed.hostname)) {
    return true;
  }
  if (net.isIP(rawBracketStripped) !== 0) {
    return !isPublicRoutableIp(rawBracketStripped);
  }
  return false;
}

export async function verifyInternalLinks(
  options: VerifyInternalLinksOptions,
): Promise<LinkVerificationResult> {
  const fetchFn: FetchLike =
    options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));

  const skippedChecks: SkippedCheck[] = [];
  const blockedRequests: ExecutionBlockedRequest[] = [];
  const brokenLinks: BrokenInternalLinkDetail[] = [];

  if (options.candidates.length === 0) {
    return {
      summary: {
        totalCandidates: 0,
        checkedCount: 0,
        workingCount: 0,
        brokenCount: 0,
        skippedCount: 0,
      },
      brokenLinks,
      skippedChecks,
      blockedRequests,
    };
  }

  let parsedPageUrl: URL;
  try {
    parsedPageUrl = new URL(options.pageUrl);
  } catch {
    return {
      summary: {
        totalCandidates: options.candidates.length,
        checkedCount: 0,
        workingCount: 0,
        brokenCount: 0,
        skippedCount: options.candidates.length,
      },
      brokenLinks,
      skippedChecks: [
        {
          checkType: 'internal-link',
          target: sanitizeUrlForLog(options.pageUrl),
          reasonCode: 'INVALID_BASE_URL',
          reason: 'Could not parse base page URL for internal link verification.',
        },
      ],
      blockedRequests,
    };
  }

  const uniqueInternalByCanonicalUrl = new Map<string, UniqueInternalCandidate>();
  let skippedCandidateCount = 0;

  const recordSkipped = (
    target: string,
    reasonCode: string,
    reason: string,
  ): void => {
    skippedCandidateCount += 1;
    if (skippedChecks.length < 50) {
      skippedChecks.push({
        checkType: 'internal-link',
        target,
        reasonCode,
        reason,
      });
    }
  };

  for (const candidate of options.candidates) {
    const trimmedHref = candidate.rawHref.trim();
    if (!trimmedHref) {
      recordSkipped('', 'EMPTY_HREF', 'Link has an empty href attribute.');
      continue;
    }

    if (trimmedHref.startsWith('#')) {
      recordSkipped(
        trimmedHref.slice(0, 120),
        'FRAGMENT_ONLY',
        'Same-document hash fragment link is not verified over HTTP.',
      );
      continue;
    }

    const explicitSchemeMatch = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(trimmedHref);
    if (explicitSchemeMatch) {
      const scheme = explicitSchemeMatch[1]!.toLowerCase();
      if (scheme !== 'http' && scheme !== 'https') {
        recordSkipped(
          `${scheme}:[REDACTED]`,
          'UNSAFE_OR_NON_HTTP_SCHEME',
          getSafeSkipReasonMessage('UNSAFE_OR_NON_HTTP_SCHEME'),
        );
        continue;
      }
    }

    let resolved: URL;
    try {
      resolved = new URL(trimmedHref, parsedPageUrl);
    } catch {
      recordSkipped(
        sanitizeUrlForLog(trimmedHref),
        'INVALID_URL',
        'Link href could not be parsed as a valid URL.',
      );
      continue;
    }

    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      recordSkipped(
        sanitizeUrlForLog(resolved.toString()),
        'UNSAFE_OR_NON_HTTP_SCHEME',
        getSafeSkipReasonMessage('UNSAFE_OR_NON_HTTP_SCHEME'),
      );
      continue;
    }

    if (resolved.username !== '' || resolved.password !== '') {
      recordSkipped(
        sanitizeUrlForLog(resolved.toString()),
        'SECURITY_BLOCKED',
        'Skipped link containing embedded credentials.',
      );
      continue;
    }

    if (
      resolved.origin === parsedPageUrl.origin &&
      resolved.pathname === parsedPageUrl.pathname &&
      resolved.search === parsedPageUrl.search &&
      resolved.hash !== ''
    ) {
      recordSkipped(
        sanitizeUrlForLog(resolved.toString()),
        'FRAGMENT_ONLY',
        'Same-document hash fragment link is not verified over HTTP.',
      );
      continue;
    }

    if (resolved.origin !== options.authorizedOrigin) {
      const sanitizedTarget = sanitizeUrlForLog(resolved.toString());
      if (isDefinitelyPrivateOrLocalUrl(resolved)) {
        recordSkipped(
          sanitizedTarget,
          'SECURITY_BLOCKED',
          'Blocked link targeting localhost, private IP, loopback, or internal metadata host.',
        );
      } else {
        recordSkipped(
          sanitizedTarget,
          'EXTERNAL_ORIGIN',
          'Excluded external origin link from internal link verification.',
        );
      }
      continue;
    }

    resolved.hash = '';
    const canonicalUrl = resolved.toString();
    const existing = uniqueInternalByCanonicalUrl.get(canonicalUrl);
    if (existing) {
      existing.occurrenceCount += 1;
      continue;
    }

    uniqueInternalByCanonicalUrl.set(canonicalUrl, {
      canonicalUrl,
      sanitizedUrl: sanitizeUrlForLog(canonicalUrl),
      selector: candidate.selector,
      elementDescription: candidate.elementDescription,
      occurrenceCount: 1,
    });
  }

  let attemptedCount = 0;
  let checkedCount = 0;
  let workingCount = 0;
  let brokenCount = 0;

  for (const item of uniqueInternalByCanonicalUrl.values()) {
    if (attemptedCount >= options.maxLinksToCheck) {
      recordSkipped(
        item.sanitizedUrl,
        'MAX_LINKS_LIMIT_REACHED',
        getSafeSkipReasonMessage('MAX_LINKS_LIMIT_REACHED'),
      );
      continue;
    }

    const budgetMs = options.remainingBudgetMs();
    if (budgetMs < 300) {
      recordSkipped(
        item.sanitizedUrl,
        'EXECUTION_BUDGET_EXHAUSTED',
        'Skipped because remaining execution timeout budget was insufficient.',
      );
      continue;
    }

    try {
      await options.urlSecurityService.validatePublicTargetUrl(
        item.canonicalUrl,
      );
    } catch (error) {
      const blockedReason =
        error instanceof UrlSecurityError
          ? error.message
          : 'Internal link failed URL security policy.';
      blockedRequests.push({
        url: item.sanitizedUrl,
        resourceType: 'internal-link-check',
        reason: blockedReason,
        category: 'security_policy',
        timestamp: new Date().toISOString(),
      });
      recordSkipped(
        item.sanitizedUrl,
        'SECURITY_BLOCKED',
        getSafeSkipReasonMessage('SECURITY_BLOCKED'),
      );
      continue;
    }

    attemptedCount += 1;
    const outcome = await fetchInternalLinkSafely({
      initialUrl: item.canonicalUrl,
      sanitizedInitialUrl: item.sanitizedUrl,
      authorizedOrigin: options.authorizedOrigin,
      urlSecurityService: options.urlSecurityService,
      timeoutMs: Math.min(options.linkTimeoutMs, Math.max(250, budgetMs)),
      maxRedirects: options.maxRedirects,
      fetchFn,
    });

    if (outcome.kind === 'blocked') {
      blockedRequests.push({
        url: outcome.blockedUrl,
        resourceType: 'internal-link-check',
        reason: outcome.reason,
        category: 'security_policy',
        timestamp: new Date().toISOString(),
      });
      recordSkipped(item.sanitizedUrl, outcome.reasonCode, outcome.reason);
      continue;
    }

    if (outcome.kind === 'skipped') {
      recordSkipped(item.sanitizedUrl, outcome.reasonCode, outcome.reason);
      continue;
    }

    checkedCount += 1;
    if (outcome.statusCode >= 400) {
      brokenCount += 1;
      brokenLinks.push({
        sanitizedUrl: item.sanitizedUrl,
        finalSanitizedUrl: outcome.finalSanitizedUrl,
        statusCode: outcome.statusCode,
        selector: item.selector,
        elementDescription: item.elementDescription,
        occurrenceCount: item.occurrenceCount,
      });
    } else {
      workingCount += 1;
    }
  }

  return {
    summary: {
      totalCandidates: options.candidates.length,
      checkedCount,
      workingCount,
      brokenCount,
      skippedCount: skippedCandidateCount,
    },
    brokenLinks,
    skippedChecks,
    blockedRequests,
  };
}

type SingleLinkCheckOutcome =
  | {
      kind: 'checked';
      statusCode: number;
      finalSanitizedUrl: string;
    }
  | {
      kind: 'blocked';
      blockedUrl: string;
      reasonCode: string;
      reason: string;
    }
  | {
      kind: 'skipped';
      reasonCode: string;
      reason: string;
    };

async function fetchSingleHopWithHeadFallback(
  url: string,
  timeoutMs: number,
  fetchFn: FetchLike,
): Promise<Response> {
  const headResponse = await fetchFn(url, {
    method: 'HEAD',
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (headResponse.status !== 405 && headResponse.status !== 501) {
    await headResponse.body?.cancel().catch(() => undefined);
    return headResponse;
  }

  await headResponse.body?.cancel().catch(() => undefined);

  const getResponse = await fetchFn(url, {
    method: 'GET',
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(timeoutMs),
  });
  await getResponse.body?.cancel().catch(() => undefined);
  return getResponse;
}

async function fetchInternalLinkSafely(input: {
  initialUrl: string;
  sanitizedInitialUrl: string;
  authorizedOrigin: string;
  urlSecurityService: WorkerUrlSecurityService;
  timeoutMs: number;
  maxRedirects: number;
  fetchFn: FetchLike;
}): Promise<SingleLinkCheckOutcome> {
  let currentUrl = input.initialUrl;
  let hopCount = 0;

  try {
    let response = await fetchSingleHopWithHeadFallback(
      currentUrl,
      input.timeoutMs,
      input.fetchFn,
    );

    while (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get('location')
    ) {
      const locationHeader = response.headers.get('location')!;
      hopCount += 1;
      if (hopCount > input.maxRedirects) {
        return {
          kind: 'blocked',
          blockedUrl: sanitizeUrlForLog(currentUrl),
          reasonCode: 'REDIRECT_LIMIT_EXCEEDED',
          reason: `Internal link redirect limit of ${input.maxRedirects} hops exceeded.`,
        };
      }

      let validatedNext;
      try {
        validatedNext =
          await input.urlSecurityService.revalidateRedirectDestination(
            currentUrl,
            locationHeader,
            false,
          );
      } catch (error) {
        let resolvedForLog = locationHeader;
        try {
          resolvedForLog = new URL(locationHeader, currentUrl).toString();
        } catch {
          // Keep raw string for sanitizer.
        }
        return {
          kind: 'blocked',
          blockedUrl: sanitizeUrlForLog(resolvedForLog),
          reasonCode: 'UNSAFE_REDIRECT_BLOCKED',
          reason:
            error instanceof UrlSecurityError
              ? error.message
              : 'Redirect destination failed security policy.',
        };
      }

      const nextParsed = new URL(validatedNext.normalizedUrl);
      if (nextParsed.origin !== input.authorizedOrigin) {
        return {
          kind: 'skipped',
          reasonCode: 'EXTERNAL_REDIRECT',
          reason:
            'Internal link redirected to an external origin and was not followed.',
        };
      }

      currentUrl = validatedNext.normalizedUrl;
      response = await fetchSingleHopWithHeadFallback(
        currentUrl,
        input.timeoutMs,
        input.fetchFn,
      );
    }

    return {
      kind: 'checked',
      statusCode: response.status,
      finalSanitizedUrl: sanitizeUrlForLog(currentUrl),
    };
  } catch (error) {
    const isTimeout =
      error instanceof DOMException
        ? error.name === 'TimeoutError' || error.name === 'AbortError'
        : error instanceof Error &&
          (error.name === 'TimeoutError' ||
            error.name === 'AbortError' ||
            /timeout/i.test(error.message));
    return {
      kind: 'skipped',
      reasonCode: isTimeout ? 'LINK_CHECK_TIMEOUT' : 'LINK_CHECK_NETWORK_ERROR',
      reason: getSafeSkipReasonMessage(
        isTimeout ? 'LINK_CHECK_TIMEOUT' : 'LINK_CHECK_NETWORK_ERROR',
      ),
    };
  }
}
