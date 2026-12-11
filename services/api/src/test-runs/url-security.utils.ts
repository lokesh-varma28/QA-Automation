import net from 'node:net';

export const MAX_WEBSITE_URL_LENGTH = 2048;

export type HttpUrlSyntaxResult =
  | { valid: true; url: URL; trimmed: string }
  | { valid: false; reason: string };

export function hasControlCharacters(
  value: string,
  allowTabAndNewlines = false,
): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (allowTabAndNewlines && (code === 9 || code === 10 || code === 13)) {
      continue;
    }
    if (code <= 31 || code === 127) {
      return true;
    }
  }
  return false;
}

/**
 * Validates HTTP(S) URL syntax, length, scheme, credentials, and control characters
 * without performing DNS lookups.
 */
export function validateHttpUrlSyntax(
  rawUrl: unknown,
  fieldLabel = 'URL',
): HttpUrlSyntaxResult {
  if (typeof rawUrl !== 'string') {
    return { valid: false, reason: `${fieldLabel} must be a string.` };
  }

  if (hasControlCharacters(rawUrl, false)) {
    return {
      valid: false,
      reason: `${fieldLabel} contains invalid whitespace, control characters, or backslashes.`,
    };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: `${fieldLabel} is required.` };
  }

  if (trimmed.length > MAX_WEBSITE_URL_LENGTH) {
    return {
      valid: false,
      reason: `${fieldLabel} must be at most ${MAX_WEBSITE_URL_LENGTH} characters.`,
    };
  }

  // Reject whitespace, control characters, and backslashes to prevent URL parser differentials.
  if (hasControlCharacters(trimmed, false) || /[\s\\]/.test(trimmed)) {
    return {
      valid: false,
      reason: `${fieldLabel} contains invalid whitespace, control characters, or backslashes.`,
    };
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z\d+\-.]*):(.*)$/.exec(trimmed);
  if (!schemeMatch) {
    return {
      valid: false,
      reason: `${fieldLabel} must include an explicit http:// or https:// scheme.`,
    };
  }

  const scheme = schemeMatch[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return {
      valid: false,
      reason: 'Only http:// and https:// URLs are supported.',
    };
  }

  // Reject "http:example.com" or "https:/example.com" without double slash.
  if (!/^https?:\/\//i.test(trimmed)) {
    return {
      valid: false,
      reason: `${fieldLabel} must be a valid http:// or https:// URL.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      reason: `${fieldLabel} must be a valid http:// or https:// URL.`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      reason: 'Only http:// and https:// URLs are supported.',
    };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return {
      valid: false,
      reason: `${fieldLabel} must not contain embedded credentials.`,
    };
  }

  if (!parsed.hostname) {
    return {
      valid: false,
      reason: `${fieldLabel} must include a valid host.`,
    };
  }

  return { valid: true, url: parsed, trimmed };
}

const BLOCKED_EXACT_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
];

const IPV4_BLOCKED_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "This network" / unspecified
  ['10.0.0.0', 8], // RFC 1918 private
  ['100.64.0.0', 10], // RFC 6598 CGNAT / Alibaba metadata 100.100.100.200
  ['127.0.0.0', 8], // Loopback
  ['169.254.0.0', 16], // Link-local & AWS/GCP/Azure IMDS (169.254.169.254)
  ['172.16.0.0', 12], // RFC 1918 private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // RFC 1918 private
  ['198.18.0.0', 15], // Benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // Multicast
  ['240.0.0.0', 4], // Reserved & broadcast (255.255.255.255)
];

function ipv4ToUint32(ip: string): number {
  const octets = ip.split('.').map((part) => Number.parseInt(part, 10));
  if (
    octets.length !== 4 ||
    octets.some((octet) => Number.isNaN(octet) || octet < 0 || octet > 255)
  ) {
    throw new Error(`Invalid IPv4 address: ${ip}`);
  }
  return (
    ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>>
    0
  );
}

const IPV4_BLOCKED_MASKS = IPV4_BLOCKED_CIDRS.map(([network, prefix]) => {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  const maskedNetwork = (ipv4ToUint32(network) & mask) >>> 0;
  return { maskedNetwork, mask };
});

export function isBlockedIpv4Uint32(ipInt: number): boolean {
  return IPV4_BLOCKED_MASKS.some(
    ({ maskedNetwork, mask }) => ((ipInt & mask) >>> 0) === maskedNetwork,
  );
}

function parseIpv6ToBigInt(rawIp: string): bigint | null {
  if (!rawIp || rawIp.includes('%') || !net.isIPv6(rawIp)) {
    return null;
  }

  let normalized = rawIp.toLowerCase();

  // Convert trailing dotted IPv4 (e.g. ::ffff:127.0.0.1) to two 16-bit hextets.
  const lastColon = normalized.lastIndexOf(':');
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (!net.isIPv4(tail)) {
      return null;
    }
    const ipv4Int = ipv4ToUint32(tail);
    const high = ((ipv4Int >>> 16) & 0xffff).toString(16);
    const low = (ipv4Int & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const parts = normalized.split('::');
  if (parts.length > 2) {
    return null;
  }

  const headGroups = parts[0] ? parts[0].split(':') : [];
  const tailGroups = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missingGroups =
    parts.length === 2 ? 8 - (headGroups.length + tailGroups.length) : 0;

  if (
    missingGroups < 0 ||
    (parts.length === 1 && headGroups.length !== 8)
  ) {
    return null;
  }

  const allGroups = [
    ...headGroups,
    ...Array.from({ length: missingGroups }, () => '0'),
    ...tailGroups,
  ];

  if (allGroups.length !== 8) {
    return null;
  }

  let result = 0n;
  for (const group of allGroups) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) {
      return null;
    }
    result = (result << 16n) | BigInt(Number.parseInt(group, 16));
  }
  return result;
}

function isIpv6InPrefix(
  value: bigint,
  networkBigInt: bigint,
  prefixBits: number,
): boolean {
  const shift = BigInt(128 - prefixBits);
  return (value >> shift) === (networkBigInt >> shift);
}

const IPV6_TEREDO_PREFIX = parseIpv6ToBigInt('2001::')!;
const IPV6_ORCHID_PREFIX = parseIpv6ToBigInt('2001:10::')!;
const IPV6_ORCHID2_PREFIX = parseIpv6ToBigInt('2001:20::')!;
const IPV6_BENCHMARK_PREFIX = parseIpv6ToBigInt('2001:2::')!;
const IPV6_DOC_PREFIX = parseIpv6ToBigInt('2001:db8::')!;
const IPV6_DISCARD_PREFIX = parseIpv6ToBigInt('100::')!;
const IPV6_NAT64_LOCAL_PREFIX = parseIpv6ToBigInt('64:ff9b:1::')!;
const IPV6_NAT64_WELL_KNOWN_PREFIX = parseIpv6ToBigInt('64:ff9b::')!;
const IPV6_6TO4_PREFIX = parseIpv6ToBigInt('2002::')!;
const IPV6_ULA_PREFIX = parseIpv6ToBigInt('fc00::')!;
const IPV6_LINK_LOCAL_PREFIX = parseIpv6ToBigInt('fe80::')!;
const IPV6_SITE_LOCAL_PREFIX = parseIpv6ToBigInt('fec0::')!;
const IPV6_MULTICAST_PREFIX = parseIpv6ToBigInt('ff00::')!;

export function isBlockedIpv6(ip: string): boolean {
  const value = parseIpv6ToBigInt(ip);
  if (value === null) {
    return true;
  }

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (value === 0n || value === 1n) {
    return true;
  }

  // ::/96 (deprecated IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped)
  const upper96 = value >> 32n;
  if (upper96 === 0n || upper96 === 0xffffn) {
    const embeddedIpv4 = Number(value & 0xffff_ffffn);
    return isBlockedIpv4Uint32(embeddedIpv4);
  }

  // NAT64 well-known prefix (64:ff9b::/96) embeds IPv4 in lowest 32 bits
  if (isIpv6InPrefix(value, IPV6_NAT64_WELL_KNOWN_PREFIX, 96)) {
    const embeddedIpv4 = Number(value & 0xffff_ffffn);
    return isBlockedIpv4Uint32(embeddedIpv4);
  }

  // NAT64 local-use prefix (64:ff9b:1::/48)
  if (isIpv6InPrefix(value, IPV6_NAT64_LOCAL_PREFIX, 48)) {
    return true;
  }

  // 6to4 (2002::/16) embeds IPv4 in bits 16..47 from MSB (bits 80..111 from LSB)
  if (isIpv6InPrefix(value, IPV6_6TO4_PREFIX, 16)) {
    const embeddedIpv4 = Number((value >> 80n) & 0xffff_ffffn);
    if (isBlockedIpv4Uint32(embeddedIpv4)) {
      return true;
    }
  }

  return (
    isIpv6InPrefix(value, IPV6_DISCARD_PREFIX, 64) ||
    isIpv6InPrefix(value, IPV6_TEREDO_PREFIX, 32) ||
    isIpv6InPrefix(value, IPV6_BENCHMARK_PREFIX, 48) ||
    isIpv6InPrefix(value, IPV6_ORCHID_PREFIX, 28) ||
    isIpv6InPrefix(value, IPV6_ORCHID2_PREFIX, 28) ||
    isIpv6InPrefix(value, IPV6_DOC_PREFIX, 32) ||
    isIpv6InPrefix(value, IPV6_ULA_PREFIX, 7) ||
    isIpv6InPrefix(value, IPV6_LINK_LOCAL_PREFIX, 10) ||
    isIpv6InPrefix(value, IPV6_SITE_LOCAL_PREFIX, 10) ||
    isIpv6InPrefix(value, IPV6_MULTICAST_PREFIX, 8)
  );
}

export function isPublicRoutableIp(rawIp: string): boolean {
  const ip = rawIp.trim();
  const version = net.isIP(ip);
  if (version === 4) {
    return !isBlockedIpv4Uint32(ipv4ToUint32(ip));
  }
  if (version === 6) {
    return !isBlockedIpv6(ip);
  }
  return false;
}

export function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return hostname.slice(1, -1);
  }
  return hostname;
}

export function normalizeHostname(hostname: string): string {
  return stripIpv6Brackets(hostname).replace(/\.+$/, '').toLowerCase();
}

export function isBlockedHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized) {
    return true;
  }
  if (BLOCKED_EXACT_HOSTNAMES.has(normalized)) {
    return true;
  }
  return BLOCKED_HOSTNAME_SUFFIXES.some((suffix) =>
    normalized.endsWith(suffix),
  );
}

export function isValidPublicDomainHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname);
  if (!normalized || normalized.length > 253) {
    return false;
  }

  // Require at least two labels so single-label internal names (e.g. redis, db) fail.
  if (!normalized.includes('.')) {
    return false;
  }

  const labels = normalized.split('.');
  if (
    labels.some(
      (label) =>
        label.length === 0 ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
    )
  ) {
    return false;
  }

  const tld = labels[labels.length - 1];
  return tld.length >= 2 && !/^\d+$/.test(tld);
}

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'id_token',
  'refresh_token',
  'auth',
  'auth_key',
  'authorization',
  'key',
  'api_key',
  'apikey',
  'accesskey',
  'access_key',
  'private_key',
  'privatekey',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'passphrase',
  'session',
  'session_id',
  'sessionid',
  'sid',
  'cookie',
  'jwt',
  'bearer',
  'code',
  'signature',
  'sig',
  'credential',
  'credentials',
  'x-api-key',
  'x-auth-token',
  'x-autoqa-worker-secret',
  'csrf',
  'xsrf',
  'otp',
  'pin',
]);

function isSensitiveParamKey(rawKey: string): boolean {
  const normalizedKey = rawKey.trim().toLowerCase();
  const collapsedKey = normalizedKey.replace(/[-_]/g, '');
  return (
    SENSITIVE_QUERY_KEYS.has(normalizedKey) ||
    SENSITIVE_QUERY_KEYS.has(collapsedKey) ||
    collapsedKey.includes('token') ||
    collapsedKey.includes('secret') ||
    collapsedKey.includes('password') ||
    collapsedKey.includes('passwd') ||
    collapsedKey.includes('passphrase') ||
    collapsedKey.includes('apikey') ||
    collapsedKey.includes('authkey') ||
    collapsedKey.includes('accesskey') ||
    collapsedKey.includes('privatekey') ||
    collapsedKey.includes('signingkey') ||
    collapsedKey.includes('credential') ||
    collapsedKey.includes('sessionid') ||
    collapsedKey.includes('sessid') ||
    collapsedKey.includes('bearer') ||
    collapsedKey.includes('signature') ||
    collapsedKey.includes('authorization')
  );
}

function redactKeyValueFragment(rawFragment: string): string {
  if (!rawFragment || !rawFragment.includes('=')) {
    return rawFragment;
  }
  const stripped = rawFragment.startsWith('#')
    ? rawFragment.slice(1)
    : rawFragment;
  const parts = stripped.split('&');
  let changed = false;
  const redacted = parts.map((part) => {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      return part;
    }
    const key = part.slice(0, eqIdx);
    let decodedKey = key;
    try {
      decodedKey = decodeURIComponent(key);
    } catch {
      decodedKey = key;
    }
    if (isSensitiveParamKey(decodedKey)) {
      changed = true;
      return `${key}=REDACTED`;
    }
    return part;
  });
  return changed ? `#${redacted.join('&')}` : rawFragment;
}

/**
 * Strips credentials and redacts sensitive query parameter values before logging or persisting URLs.
 */
export function sanitizeUrlForLog(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return '';
  }

  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'ws:' &&
      parsed.protocol !== 'wss:'
    ) {
      return `${parsed.protocol}[REDACTED]`;
    }

    parsed.username = '';
    parsed.password = '';

    for (const key of Array.from(parsed.searchParams.keys())) {
      if (isSensitiveParamKey(key)) {
        parsed.searchParams.set(key, 'REDACTED');
      }
    }

    if (parsed.hash) {
      parsed.hash = redactKeyValueFragment(parsed.hash);
    }

    const formatted = parsed.toString();
    return formatted.length > 300
      ? `${formatted.slice(0, 300)}...[truncated]`
      : formatted;
  } catch {
    const schemeMatch = /^([a-zA-Z][a-zA-Z\d+\-.]*):/.exec(rawUrl.trim());
    return schemeMatch
      ? `${schemeMatch[1].toLowerCase()}:[invalid-or-redacted]`
      : '[invalid-url]';
  }
}

/**
 * Redacts embedded URL credentials, sensitive query parameters, and common
 * auth token patterns inside console/runtime/error log strings.
 * 
 * Handles:
 * - URLs with credentials and sensitive query params
 * - Bearer/Basic auth tokens
 * - Tokens at the beginning of strings
 * - Quoted and JSON-style key/value secrets
 * - Colon-separated header-style values (e.g., "x-api-key: SECRET")
 * - x-autoqa-worker-secret and other sensitive headers
 */
export function sanitizeSensitiveTextForLog(
  rawText: string,
  maxLength = 1500,
): string {
  if (!rawText || typeof rawText !== 'string') {
    return '';
  }

  let sanitized = rawText;

  // 1. Redact URLs (credentials, query params, fragments)
  sanitized = sanitized.replace(
    /(?:https?|wss?|file|ftp|data|blob):\/\/[^\s'"`<>)]+/gi,
    (match) => {
      const trailingMatch = /[.,;:!?]+$/.exec(match);
      const urlPart = trailingMatch
        ? match.slice(0, match.length - trailingMatch[0].length)
        : match;
      const suffix = trailingMatch ? trailingMatch[0] : '';
      return `${sanitizeUrlForLog(urlPart)}${suffix}`;
    },
  );

  // 2. Redact Bearer/Basic tokens
  sanitized = sanitized.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi,
    '$1 [REDACTED]',
  );

  // 3. Redact tokens at the beginning of strings (e.g., "token: abc123")
  sanitized = sanitized.replace(
    /^([A-Za-z0-9_.-]+):\s*([^\s'"`<>{};,]+)/gm,
    (full, key: string, _value: string) => {
      if (isSensitiveParamKey(key)) {
        return `${key}: [REDACTED]`;
      }
      return full;
    },
  );

  // 4. Redact colon-separated header-style values (e.g., "x-api-key: SECRET")
  sanitized = sanitized.replace(
    /\b([A-Za-z0-9_-]+):\s*([^\s'"`<>{};,]+)/g,
    (full, key: string, _value: string) => {
      if (isSensitiveParamKey(key)) {
        return `${key}: [REDACTED]`;
      }
      return full;
    },
  );

  // 5. Redact quoted secrets (e.g., "token": "abc123" or 'secret': 'xyz')
  sanitized = sanitized.replace(
    /["']([A-Za-z0-9_.-]+)["']\s*:\s*["']([^"']+)["']/g,
    (full, key: string, _value: string) => {
      if (isSensitiveParamKey(key)) {
        const quote = full.charAt(0);
        return `${quote}${key}${quote}: ${quote}[REDACTED]${quote}`;
      }
      return full;
    },
  );

  // 6. Redact query-style parameters (e.g., ?token=abc or &secret=xyz)
  sanitized = sanitized.replace(
    /([?&\s])([A-Za-z0-9_.-]+)=([^\s&'"`<>{};]+)/g,
    (full, prefix: string, key: string) =>
      isSensitiveParamKey(key) ? `${prefix}${key}=REDACTED` : full,
  );

  if (sanitized.length > maxLength) {
    return `${sanitized.slice(0, maxLength - 15)}...[truncated]`;
  }
  return sanitized;
}

/**
 * Deep redacts sensitive data from objects, arrays, and nested structures.
 * Sanitizes all string values and recursively processes nested objects/arrays.
 */
export function sanitizeObjectForLog<T>(
  obj: T,
  maxDepth = 10,
  currentDepth = 0,
): T {
  if (currentDepth > maxDepth) {
    return '[MAX_DEPTH_EXCEEDED]' as T;
  }

  if (obj === null || obj === undefined) {
    return obj;
  }

  if (typeof obj === 'string') {
    return sanitizeSensitiveTextForLog(obj) as T;
  }

  if (typeof obj === 'number' || typeof obj === 'boolean') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) =>
      sanitizeObjectForLog(item, maxDepth, currentDepth + 1),
    ) as T;
  }

  if (typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = sanitizeObjectForLog(value, maxDepth, currentDepth + 1);
    }
    return result as T;
  }

  return obj;
}
