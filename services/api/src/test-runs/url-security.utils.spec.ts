import { describe, expect, it } from 'vitest';
import {
  sanitizeObjectForLog,
  sanitizeSensitiveTextForLog,
  sanitizeUrlForLog,
} from './url-security.utils.js';

describe('URL Security Utils - Sensitive Data Redaction', () => {
  describe('sanitizeUrlForLog', () => {
    it('should redact credentials from URLs', () => {
      expect(
        sanitizeUrlForLog('https://user:pass@example.com/path'),
      ).toBe('https://example.com/path');
    });

    it('should redact sensitive query parameters', () => {
      expect(
        sanitizeUrlForLog(
          'https://example.com/?token=secret123&apiKey=secret456&page=2',
        ),
      ).toBe('https://example.com/?token=REDACTED&apiKey=REDACTED&page=2');
    });

    it('should redact sensitive hash fragments', () => {
      expect(
        sanitizeUrlForLog('https://example.com/#access_token=secret789'),
      ).toBe('https://example.com/#access_token=REDACTED');
    });

    it('should redact x-autoqa-worker-secret parameter', () => {
      expect(
        sanitizeUrlForLog(
          'https://example.com/?x-autoqa-worker-secret=mysecret&other=value',
        ),
      ).toBe(
        'https://example.com/?x-autoqa-worker-secret=REDACTED&other=value',
      );
    });

    it('should handle WebSocket URLs with credentials and sensitive params', () => {
      expect(
        sanitizeUrlForLog(
          'wss://alice:secret@example.com/socket?sessionId=sess42&auth_key=ak77',
        ),
      ).toBe(
        'wss://example.com/socket?sessionId=REDACTED&auth_key=REDACTED',
      );
    });
  });

  describe('sanitizeSensitiveTextForLog', () => {
    it('should redact Bearer tokens', () => {
      expect(
        sanitizeSensitiveTextForLog('Auth header: Bearer eyJhbGc...'),
      ).toBe('Auth header: Bearer [REDACTED]');
    });

    it('should redact tokens at string start', () => {
      expect(sanitizeSensitiveTextForLog('token: abc123')).toBe(
        'token: [REDACTED]',
      );
    });

    it('should redact colon-separated header values', () => {
      expect(sanitizeSensitiveTextForLog('x-api-key: SECRET123')).toBe(
        'x-api-key: [REDACTED]',
      );
    });

    it('should redact quoted JSON-style secrets', () => {
      expect(
        sanitizeSensitiveTextForLog('"password": "secretpass"'),
      ).toBe('"password": "[REDACTED]"');
    });

    it('should redact query parameters in text', () => {
      expect(
        sanitizeSensitiveTextForLog('URL is ?token=abc123&page=5'),
      ).toBe('URL is ?token=REDACTED&page=5');
    });

    it('should redact URLs embedded in text', () => {
      expect(
        sanitizeSensitiveTextForLog(
          "WebSocket connection to 'wss://user:pass@example.com/ws?sessionId=S999&auth_key=AK11&bearer=BR22' failed: Bearer TOP_SECRET_JWT",
        ),
      ).toBe(
        "WebSocket connection to 'wss://example.com/ws?sessionId=REDACTED&auth_key=REDACTED&bearer=REDACTED' failed: Bearer [REDACTED]",
      );
    });
  });

  describe('sanitizeObjectForLog', () => {
    it('should redact URLs and sensitive patterns in object values', () => {
      const obj = {
        name: 'test',
        url: 'https://user:pass@example.com/?token=abc',
        message: 'token: secret123',
      };

      const sanitized = sanitizeObjectForLog(obj);

      expect(sanitized.name).toBe('test');
      expect(sanitized.url).toBe('https://example.com/?token=REDACTED');
      expect(sanitized.message).toBe('token: [REDACTED]');
    });

    it('should handle nested objects', () => {
      const obj = {
        config: {
          credentials: {
            token: 'Bearer eyJhbGc...',
          },
        },
      };

      const sanitized = sanitizeObjectForLog(obj);

      expect(sanitized.config.credentials.token).toBe('Bearer [REDACTED]');
    });

    it('should handle arrays', () => {
      const obj = {
        urls: [
          'https://example.com/?token=secret1',
          'https://example.com/?token=secret2',
        ],
      };

      const sanitized = sanitizeObjectForLog(obj);

      expect(sanitized.urls[0]).toBe('https://example.com/?token=REDACTED');
      expect(sanitized.urls[1]).toBe('https://example.com/?token=REDACTED');
    });

    it('should respect max depth to prevent infinite recursion', () => {
      const deep: Record<string, unknown> = {
        level1: {
          level2: {
            level3: {
              level4: 'too deep',
            },
          },
        },
      };

      const sanitized = sanitizeObjectForLog(deep, 2);

      expect(sanitized.level1).toBeDefined();
      expect(
        (sanitized.level1 as Record<string, unknown>).level2,
      ).toBeDefined();
      // At depth 2, we can still access the nested object
      const level2 = (sanitized.level1 as Record<string, unknown>)
        .level2 as Record<string, unknown>;
      // At max depth + 1, the nested content should be replaced
      expect(level2.level3).toBe('[MAX_DEPTH_EXCEEDED]');
    });
  });
});
