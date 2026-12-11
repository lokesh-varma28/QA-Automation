import dns from 'node:dns/promises';
import net from 'node:net';
import {
  hasControlCharacters,
  isBlockedHostname,
  isPublicRoutableIp,
  isValidPublicDomainHostname,
  MAX_WEBSITE_URL_LENGTH,
  normalizeHostname,
  stripIpv6Brackets,
} from './url-security.utils.js';

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsResolver = (hostname: string) => Promise<DnsLookupAddress[]>;

const DNS_LOOKUP_TIMEOUT_MS = 3000;

export async function defaultDnsResolver(
  hostname: string,
): Promise<DnsLookupAddress[]> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error('DNS_LOOKUP_TIMEOUT'));
    }, DNS_LOOKUP_TIMEOUT_MS);
  });

  try {
    return await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      timeoutPromise,
    ]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

export class UrlSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlSecurityError';
  }
}

export interface ValidatedTargetUrl {
  normalizedUrl: string;
  hostname: string;
  protocol: 'http:' | 'https:' | 'ws:' | 'wss:';
  resolvedAddresses: string[];
}

export interface UrlSecurityOptions {
  /**
   * Optional exact http://127.0.0.1:<port> origin allowed solely for controlled local
   * test fixtures during isolated verification. Never populated from job payloads.
   */
  localTestFixtureOrigin?: string;
}

export class WorkerUrlSecurityService {
  private readonly localTestFixtureOrigin?: string;

  constructor(
    private readonly dnsResolver: DnsResolver = defaultDnsResolver,
    options: UrlSecurityOptions = {},
  ) {
    this.localTestFixtureOrigin = options.localTestFixtureOrigin;
  }

  async validatePublicTargetUrl(rawUrl: string): Promise<ValidatedTargetUrl> {
    return this.validateUrlWithSchemes(rawUrl, ['http:', 'https:']);
  }

  async validatePublicWebSocketUrl(rawUrl: string): Promise<ValidatedTargetUrl> {
    return this.validateUrlWithSchemes(rawUrl, ['ws:', 'wss:']);
  }

  private async validateUrlWithSchemes(
    rawUrl: string,
    allowedProtocols: ReadonlyArray<'http:' | 'https:' | 'ws:' | 'wss:'>,
  ): Promise<ValidatedTargetUrl> {
    const parsed = this.parseAndValidateSyntax(rawUrl, allowedProtocols);
    const rawBracketStripped = stripIpv6Brackets(parsed.hostname);
    const normalizedHost = normalizeHostname(parsed.hostname);

    if (rawBracketStripped.includes('%')) {
      throw new UrlSecurityError(
        'Target URL must not contain an IPv6 zone identifier.',
      );
    }

    // Controlled local fixture exception (strictly exact http://127.0.0.1:<port> configured by server env/tests).
    if (this.localTestFixtureOrigin) {
      const fixtureUrl = new URL(this.localTestFixtureOrigin);
      const protocolMatchesFixture =
        parsed.origin === this.localTestFixtureOrigin ||
        (parsed.protocol === 'ws:' &&
          fixtureUrl.protocol === 'http:' &&
          parsed.hostname === fixtureUrl.hostname &&
          parsed.port === fixtureUrl.port);
      if (protocolMatchesFixture) {
        return {
          normalizedUrl: parsed.toString(),
          hostname: rawBracketStripped.toLowerCase(),
          protocol: parsed.protocol as ValidatedTargetUrl['protocol'],
          resolvedAddresses: ['127.0.0.1'],
        };
      }
    }

    if (isBlockedHostname(normalizedHost)) {
      throw new UrlSecurityError(
        'Target URL must not target localhost, internal, or metadata hostnames.',
      );
    }

    const ipVersion = net.isIP(rawBracketStripped);
    if (ipVersion !== 0) {
      if (!isPublicRoutableIp(rawBracketStripped)) {
        throw new UrlSecurityError(
          'Target URL must not target loopback, private network, link-local, or reserved IP addresses.',
        );
      }

      return {
        normalizedUrl: parsed.toString(),
        hostname: rawBracketStripped.toLowerCase(),
        protocol: parsed.protocol as ValidatedTargetUrl['protocol'],
        resolvedAddresses: [rawBracketStripped.toLowerCase()],
      };
    }

    if (!isValidPublicDomainHostname(normalizedHost)) {
      throw new UrlSecurityError(
        'Target URL must contain a valid public domain name or public IP address.',
      );
    }

    const resolvedAddresses = await this.resolveAndVerifyPublicIps(
      normalizedHost,
    );

    return {
      normalizedUrl: parsed.toString(),
      hostname: normalizedHost,
      protocol: parsed.protocol as ValidatedTargetUrl['protocol'],
      resolvedAddresses,
    };
  }

  async revalidateRedirectDestination(
    currentUrl: string,
    locationHeader: string,
    allowProtocolDowngrade = false,
  ): Promise<ValidatedTargetUrl> {
    if (typeof locationHeader !== 'string') {
      throw new UrlSecurityError('Redirect destination must be a string.');
    }

    const trimmedLocation = locationHeader.trim();
    if (!trimmedLocation || trimmedLocation.length > MAX_WEBSITE_URL_LENGTH) {
      throw new UrlSecurityError(
        'Redirect destination is empty or exceeds maximum URL length.',
      );
    }

    if (
      hasControlCharacters(trimmedLocation, false) ||
      /[\s\\]/.test(trimmedLocation)
    ) {
      throw new UrlSecurityError(
        'Redirect destination contains invalid characters.',
      );
    }

    let currentParsed: URL;
    let resolvedDestination: URL;
    try {
      currentParsed = new URL(currentUrl);
      resolvedDestination = new URL(trimmedLocation, currentParsed);
    } catch {
      throw new UrlSecurityError('Redirect destination is not a valid URL.');
    }

    if (
      resolvedDestination.protocol !== 'http:' &&
      resolvedDestination.protocol !== 'https:'
    ) {
      throw new UrlSecurityError(
        'Redirect destination must use the http:// or https:// protocol.',
      );
    }

    if (
      !allowProtocolDowngrade &&
      currentParsed.protocol === 'https:' &&
      resolvedDestination.protocol === 'http:'
    ) {
      throw new UrlSecurityError(
        'Redirect downgrade from https:// to http:// is not allowed.',
      );
    }

    return this.validatePublicTargetUrl(resolvedDestination.toString());
  }

  parseAndValidateSyntax(
    rawUrl: string,
    allowedProtocols: ReadonlyArray<'http:' | 'https:' | 'ws:' | 'wss:'> = [
      'http:',
      'https:',
    ],
  ): URL {
    if (typeof rawUrl !== 'string') {
      throw new UrlSecurityError('Target URL must be a string.');
    }

    const trimmed = rawUrl.trim();
    if (!trimmed) {
      throw new UrlSecurityError('Target URL is required.');
    }

    if (trimmed.length > MAX_WEBSITE_URL_LENGTH) {
      throw new UrlSecurityError(
        `Target URL must be at most ${MAX_WEBSITE_URL_LENGTH} characters.`,
      );
    }

    if (hasControlCharacters(trimmed, false) || /[\s\\]/.test(trimmed)) {
      throw new UrlSecurityError(
        'Target URL contains invalid whitespace, control characters, or backslashes.',
      );
    }

    const schemeMatch = /^([a-zA-Z][a-zA-Z\d+\-.]*):(.*)$/.exec(trimmed);
    if (!schemeMatch) {
      throw new UrlSecurityError(
        'Target URL must include an explicit protocol scheme.',
      );
    }

    const schemeWithColon = `${schemeMatch[1]!.toLowerCase()}:`;
    if (
      !allowedProtocols.includes(
        schemeWithColon as 'http:' | 'https:' | 'ws:' | 'wss:',
      )
    ) {
      throw new UrlSecurityError(
        `Only ${allowedProtocols.join(' and ')} URLs are supported.`,
      );
    }

    const schemePrefixRegex = allowedProtocols.includes('ws:')
      ? /^(?:https?|wss?):\/\//i
      : /^https?:\/\//i;
    if (!schemePrefixRegex.test(trimmed)) {
      throw new UrlSecurityError(
        `Target URL must be a valid ${allowedProtocols.join(' or ')} URL.`,
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new UrlSecurityError(
        `Target URL must be a valid ${allowedProtocols.join(' or ')} URL.`,
      );
    }

    if (
      !allowedProtocols.includes(
        parsed.protocol as 'http:' | 'https:' | 'ws:' | 'wss:',
      )
    ) {
      throw new UrlSecurityError(
        `Only ${allowedProtocols.join(' and ')} URLs are supported.`,
      );
    }

    if (parsed.username !== '' || parsed.password !== '') {
      throw new UrlSecurityError(
        'Target URL must not contain embedded credentials.',
      );
    }

    if (!parsed.hostname) {
      throw new UrlSecurityError('Target URL must include a valid host.');
    }

    return parsed;
  }

  private async resolveAndVerifyPublicIps(hostname: string): Promise<string[]> {
    let records: DnsLookupAddress[];
    try {
      records = await this.dnsResolver(hostname);
    } catch {
      throw new UrlSecurityError(
        'Target hostname could not be resolved to a public IP address.',
      );
    }

    if (!Array.isArray(records) || records.length === 0) {
      throw new UrlSecurityError(
        'Target hostname did not resolve to any IP address.',
      );
    }

    const resolvedIps: string[] = [];
    for (const record of records) {
      if (!record?.address || !isPublicRoutableIp(record.address)) {
        throw new UrlSecurityError(
          'Target hostname resolved to a disallowed private, loopback, link-local, or reserved IP address.',
        );
      }
      resolvedIps.push(record.address);
    }

    return resolvedIps;
  }
}
