import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeUrlForDisplay, sanitizeReasonText } from '../src/utils/security-sanitizers.ts';

/**
 * Security hardening tests for blocked request sanitization.
 * Tests URL credential redaction and reason text sanitization.
 */

describe('URL Credential Redaction', () => {
  it('should remove username and password from URLs', () => {
    const url = 'https://user:pass@example.com/api';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('user:pass'));
    assert.ok(!sanitized.includes('user'));
    assert.ok(!sanitized.includes('pass'));
    assert.ok(sanitized.includes('example.com'));
    assert.ok(sanitized.includes('/api'));
  });

  it('should remove credentials and redact query params together', () => {
    const url = 'https://admin:secret@example.com/path?token=abc123';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('admin'));
    assert.ok(!sanitized.includes('secret'));
    assert.ok(!sanitized.includes('abc123'));
    assert.ok(sanitized.includes('example.com'));
    assert.ok(sanitized.includes('%5BREDACTED%5D') || sanitized.includes('[REDACTED]'));
  });

  it('should handle username-only credentials', () => {
    const url = 'https://admin@example.com/api';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('admin@'));
    assert.ok(sanitized.includes('example.com'));
  });

  it('should handle password-only credentials (unusual but valid)', () => {
    const url = 'https://:secretpass@example.com/api';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('secretpass'));
    assert.ok(sanitized.includes('example.com'));
  });

  it('should preserve URLs without credentials', () => {
    const url = 'https://example.com/api/endpoint';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.equal(sanitized, url);
  });

  it('should handle mixed-case schemes and hostnames with credentials', () => {
    const url = 'HTTPS://User:Pass@Example.COM/api';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('User'));
    assert.ok(!sanitized.includes('Pass'));
    assert.ok(sanitized.toLowerCase().includes('example.com'));
  });

  it('should handle URLs with credentials and fragments', () => {
    const url = 'https://user:pass@example.com/path#section';
    const sanitized = sanitizeUrlForDisplay(url);
    
    assert.ok(!sanitized.includes('user:pass'));
    assert.ok(sanitized.includes('example.com'));
    // Fragment preservation is acceptable (not a security risk)
  });

  it('should handle malformed URLs with apparent credentials safely', () => {
    const malformed = 'not-a-url-with-user:pass@somewhere';
    const sanitized = sanitizeUrlForDisplay(malformed);
    
    // Malformed URLs return as-is (React escapes them)
    assert.equal(sanitized, malformed);
  });

  it('should handle URLs with special characters in credentials', () => {
    const url = 'https://user%40:p%40ss@example.com/api';
    const sanitized = sanitizeUrlForDisplay(url);
    
    // URL parsing handles encoded credentials
    assert.ok(!sanitized.includes('user%40'));
    assert.ok(!sanitized.includes('p%40ss'));
    assert.ok(sanitized.includes('example.com'));
  });

  it('should preserve credentials in path that look like credentials', () => {
    const url = 'https://example.com/api/user:value@param';
    const sanitized = sanitizeUrlForDisplay(url);
    
    // This is part of path, not credentials - should be preserved
    assert.ok(sanitized.includes('user:value@param'));
  });
});

describe('Reason Text Sanitization', () => {
  it('should redact token= patterns (case-insensitive)', () => {
    const reason = 'Blocked due to invalid token=sk_live_abc123def456';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('sk_live_abc123def456'));
    assert.ok(sanitized.includes('token=[REDACTED]'));
    assert.ok(sanitized.includes('Blocked due to invalid'));
  });

  it('should redact TOKEN= patterns (uppercase)', () => {
    const reason = 'Error: TOKEN=secret123';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('secret123'));
    assert.ok(sanitized.includes('TOKEN=[REDACTED]'));
  });

  it('should redact api_key patterns', () => {
    const reason = 'Request failed: api_key=AKIAIOSFODNN7EXAMPLE';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('AKIAIOSFODNN7EXAMPLE'));
    assert.ok(sanitized.includes('api_key=[REDACTED]'));
  });

  it('should redact password patterns', () => {
    const reason = 'Authentication failed with password=mySecretPass123';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('mySecretPass123'));
    assert.ok(sanitized.includes('password=[REDACTED]'));
  });

  it('should redact secret patterns', () => {
    const reason = 'Config error: secret:abc123def456';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('abc123def456'));
    assert.ok(sanitized.includes('secret:[REDACTED]'));
  });

  it('should redact Bearer tokens', () => {
    const reason = 'Authorization failed with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'));
    assert.ok(sanitized.includes('Bearer [REDACTED]'));
  });

  it('should redact BEARER tokens (case-insensitive)', () => {
    const reason = 'Error: BEARER abc123def456ghi789jkl012mno345';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('abc123def456ghi789jkl012mno345'));
    // Case-insensitive Bearer matching
    assert.ok(sanitized.includes('[REDACTED]'));
  });

  it('should redact Stripe-style API keys', () => {
    const reason = 'Payment failed: sk_live_51AbCdEfGhIjKlMnOpQrStUvWxYz';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('51AbCdEfGhIjKlMnOpQrStUvWxYz'));
    assert.ok(sanitized.includes('sk_live_[REDACTED]'));
  });

  it('should redact pk_test_ keys', () => {
    const reason = 'Config: pk_test_abc123def456ghi789jkl';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('abc123def456ghi789jkl'));
    assert.ok(sanitized.includes('pk_test_[REDACTED]'));
  });

  it('should redact long hexadecimal tokens', () => {
    const reason = 'Session token: a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'));
    assert.ok(sanitized.includes('[REDACTED]'));
  });

  it('should redact URLs with embedded credentials in reason text', () => {
    const reason = 'Connection failed to https://admin:secret@api.example.com/data';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('admin:secret'));
    assert.ok(sanitized.includes('example.com'));
  });

  it('should preserve ordinary diagnostic messages', () => {
    const reason = 'Resource limit exceeded after 10 attempts';
    const sanitized = sanitizeReasonText(reason);
    
    assert.equal(sanitized, reason);
  });

  it('should preserve technical error codes', () => {
    const reason = 'HTTP 429 Too Many Requests - Rate limit exceeded';
    const sanitized = sanitizeReasonText(reason);
    
    assert.equal(sanitized, reason);
  });

  it('should handle empty reason strings', () => {
    const sanitized = sanitizeReasonText('');
    assert.equal(sanitized, '');
  });

  it('should handle null/undefined reason defensively', () => {
    // @ts-expect-error Testing runtime safety
    const sanitizedNull = sanitizeReasonText(null);
    assert.equal(sanitizedNull, '');
    
    // @ts-expect-error Testing runtime safety
    const sanitizedUndef = sanitizeReasonText(undefined);
    assert.equal(sanitizedUndef, '');
  });

  it('should handle non-string reason defensively', () => {
    // @ts-expect-error Testing runtime safety
    const sanitized = sanitizeReasonText(12345);
    assert.equal(sanitized, '');
  });

  it('should truncate extremely long reason strings', () => {
    const longReason = 'a'.repeat(15000);
    const sanitized = sanitizeReasonText(longReason);
    
    assert.ok(sanitized.length < 10100);
    assert.ok(sanitized.includes('[truncated]'));
  });

  it('should redact multiple sensitive patterns in one string', () => {
    const reason = 'Error: token=abc123 password=secret api_key=xyz789';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('abc123'));
    assert.ok(!sanitized.includes('secret'));
    assert.ok(!sanitized.includes('xyz789'));
    assert.ok(sanitized.includes('token=[REDACTED]'));
    assert.ok(sanitized.includes('password=[REDACTED]'));
    assert.ok(sanitized.includes('api_key=[REDACTED]'));
  });

  it('should not over-redact technical terms', () => {
    const reason = 'API key validation failed';
    const sanitized = sanitizeReasonText(reason);
    
    // "API key" as text should not be redacted, only "api_key=value"
    assert.ok(sanitized.includes('API key validation'));
  });

  it('should handle access_token patterns', () => {
    const reason = 'OAuth error: access_token=ya29.abc123def456';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('ya29.abc123def456'));
    assert.ok(sanitized.includes('access_token=[REDACTED]'));
  });

  it('should handle refresh_token patterns', () => {
    const reason = 'Token refresh failed: refresh_token=1//abc123';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('1//abc123'));
    assert.ok(sanitized.includes('refresh_token=[REDACTED]'));
  });

  it('should redact authorization: patterns', () => {
    const reason = 'Header error: authorization: abc123def456ghi789jkl012mno345';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('abc123def456ghi789jkl012mno345'));
    assert.ok(sanitized.includes('authorization: [REDACTED]'));
  });

  it('should preserve URLs without credentials', () => {
    const reason = 'Failed to fetch https://api.example.com/data?page=1';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(sanitized.includes('https://api.example.com/data?page=1'));
  });

  it('should handle mixed case Bearer token', () => {
    const reason = 'Auth failed: bearer abc123def456ghi789jkl012mno345pqr678';
    const sanitized = sanitizeReasonText(reason);
    
    assert.ok(!sanitized.includes('abc123def456ghi789jkl012mno345pqr678'));
    assert.ok(sanitized.toLowerCase().includes('bearer [redacted]'));
  });
});

describe('Combined URL and Reason Security', () => {
  it('should handle blocked request with both URL and reason containing credentials', () => {
    const url = 'https://admin:secret@api.example.com/data?token=abc123';
    const reason = 'Blocked request to admin API: token=abc123';
    
    const sanitizedUrl = sanitizeUrlForDisplay(url);
    const sanitizedReason = sanitizeReasonText(reason);
    
    // URL credentials removed
    assert.ok(!sanitizedUrl.includes('admin'));
    assert.ok(!sanitizedUrl.includes('secret'));
    
    // URL query param redacted
    assert.ok(!sanitizedUrl.includes('abc123'));
    
    // Reason token redacted
    assert.ok(!sanitizedReason.includes('abc123'));
    assert.ok(sanitizedReason.includes('token=[REDACTED]'));
  });

  it('should ensure no credential appears in final rendered output', () => {
    const url = 'https://user:pass@example.com/api?key=secret123';
    const reason = 'Connection refused: api_key=secret456 password=mypass';
    
    const sanitizedUrl = sanitizeUrlForDisplay(url);
    const sanitizedReason = sanitizeReasonText(reason);
    
    // Combine as would appear in UI
    const displayText = `${sanitizedUrl} - ${sanitizedReason}`;
    
    // No credentials visible
    assert.ok(!displayText.includes('user:pass'));
    assert.ok(!displayText.includes('secret123'));
    assert.ok(!displayText.includes('secret456'));
    assert.ok(!displayText.includes('mypass'));
    
    // Sanitized indicators present
    assert.ok(displayText.includes('[REDACTED]'));
  });
});
