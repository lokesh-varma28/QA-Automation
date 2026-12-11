import dns from 'node:dns/promises';
import net from 'node:net';
import {
  BadRequestException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import {
  hasControlCharacters,
  isBlockedHostname,
  isPublicRoutableIp,
  isValidPublicDomainHostname,
  MAX_WEBSITE_URL_LENGTH,
  normalizeHostname,
  stripIpv6Brackets,
  validateHttpUrlSyntax,
} from './url-security.utils.js';

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsResolver = (hostname: string) => Promise<DnsLookupAddress[]>;

export const DNS_RESOLVER = Symbol('DNS_RESOLVER');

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
    const records = await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      timeoutPromise,
    ]);
    return records;
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

export interface ValidatedTargetUrl {
  normalizedUrl: string;
  hostname: string;
  protocol: 'http:' | 'https:';
  resolvedAddresses: string[];
}

export interface RedirectValidationOptions {
  allowProtocolDowngrade?: boolean;
}

export const URL_SECURITY_OPTIONS = Symbol('URL_SECURITY_OPTIONS');

export interface UrlSecurityOptions {
  localTestFixtureOrigin?: string;
}

@Injectable()
export class UrlSecurityService {
  constructor(
    @Inject(DNS_RESOLVER) private readonly dnsResolver: DnsResolver,
    @Optional()
    @Inject(URL_SECURITY_OPTIONS)
    private readonly options: UrlSecurityOptions = {},
  ) {}

  /**
   * Validates an untrusted URL syntactically and resolves DNS before any
   * outbound request is initiated, blocking localhost, loopback, private,
   * link-local, metadata, and non-HTTP(S) destinations.
   */
  async validatePublicTargetUrl(rawUrl: string): Promise<ValidatedTargetUrl> {
    const parsed = this.parseAndValidateSyntax(rawUrl);
    const rawBracketStripped = stripIpv6Brackets(parsed.hostname);
    const normalizedHost = normalizeHostname(parsed.hostname);

    if (rawBracketStripped.includes('%')) {
      throw new BadRequestException(
        'websiteUrl must not contain an IPv6 zone identifier.',
      );
    }

    if (
      this.options.localTestFixtureOrigin &&
      parsed.origin === this.options.localTestFixtureOrigin
    ) {
      return {
        normalizedUrl: parsed.toString(),
        hostname: rawBracketStripped.toLowerCase(),
        protocol: parsed.protocol as 'http:' | 'https:',
        resolvedAddresses: ['127.0.0.1'],
      };
    }

    if (isBlockedHostname(normalizedHost)) {
      throw new BadRequestException(
        'websiteUrl must not target localhost, internal, or metadata hostnames.',
      );
    }

    const ipVersion = net.isIP(rawBracketStripped);
    if (ipVersion !== 0) {
      if (!isPublicRoutableIp(rawBracketStripped)) {
        throw new BadRequestException(
          'websiteUrl must not target loopback, private network, link-local, or reserved IP addresses.',
        );
      }

      return {
        normalizedUrl: parsed.toString(),
        hostname: rawBracketStripped.toLowerCase(),
        protocol: parsed.protocol as 'http:' | 'https:',
        resolvedAddresses: [rawBracketStripped.toLowerCase()],
      };
    }

    if (!isValidPublicDomainHostname(normalizedHost)) {
      throw new BadRequestException(
        'websiteUrl must contain a valid public domain name or public IP address.',
      );
    }

    const resolvedAddresses = await this.resolveAndVerifyPublicIps(
      normalizedHost,
    );

    return {
      normalizedUrl: parsed.toString(),
      hostname: normalizedHost,
      protocol: parsed.protocol as 'http:' | 'https:',
      resolvedAddresses,
    };
  }

  /**
   * Revalidates HTTP redirect Location targets against SSRF, scheme, and DNS rules.
   */
  async revalidateRedirectDestination(
    currentUrl: string,
    locationHeader: string,
    options: RedirectValidationOptions = {},
  ): Promise<ValidatedTargetUrl> {
    if (typeof locationHeader !== 'string') {
      throw new BadRequestException('Redirect destination must be a string.');
    }

    const trimmedLocation = locationHeader.trim();
    if (!trimmedLocation || trimmedLocation.length > MAX_WEBSITE_URL_LENGTH) {
      throw new BadRequestException(
        'Redirect destination is empty or exceeds maximum URL length.',
      );
    }

    if (
      hasControlCharacters(trimmedLocation, false) ||
      /[\s\\]/.test(trimmedLocation)
    ) {
      throw new BadRequestException(
        'Redirect destination contains invalid characters.',
      );
    }

    let currentParsed: URL;
    let resolvedDestination: URL;
    try {
      currentParsed = new URL(currentUrl);
      resolvedDestination = new URL(trimmedLocation, currentParsed);
    } catch {
      throw new BadRequestException('Redirect destination is not a valid URL.');
    }

    if (
      resolvedDestination.protocol !== 'http:' &&
      resolvedDestination.protocol !== 'https:'
    ) {
      throw new BadRequestException(
        'Redirect destination must use the http:// or https:// protocol.',
      );
    }

    if (
      !options.allowProtocolDowngrade &&
      currentParsed.protocol === 'https:' &&
      resolvedDestination.protocol === 'http:'
    ) {
      throw new BadRequestException(
        'Redirect downgrade from https:// to http:// is not allowed.',
      );
    }

    return this.validatePublicTargetUrl(resolvedDestination.toString());
  }

  parseAndValidateSyntax(rawUrl: string): URL {
    const result = validateHttpUrlSyntax(rawUrl, 'websiteUrl');
    if (!result.valid) {
      throw new BadRequestException(result.reason);
    }
    return result.url;
  }

  private async resolveAndVerifyPublicIps(hostname: string): Promise<string[]> {
    let records: DnsLookupAddress[];
    try {
      records = await this.dnsResolver(hostname);
    } catch {
      throw new BadRequestException(
        'Target hostname could not be resolved to a public IP address.',
      );
    }

    if (!Array.isArray(records) || records.length === 0) {
      throw new BadRequestException(
        'Target hostname did not resolve to any IP address.',
      );
    }

    const resolvedIps: string[] = [];
    for (const record of records) {
      if (!record?.address || !isPublicRoutableIp(record.address)) {
        throw new BadRequestException(
          'Target hostname resolved to a disallowed private, loopback, link-local, or reserved IP address.',
        );
      }
      resolvedIps.push(record.address);
    }

    return resolvedIps;
  }
}
