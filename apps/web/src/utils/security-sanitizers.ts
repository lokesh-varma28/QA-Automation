/**
 * Security sanitization utilities for preventing credential exposure in UI.
 * 
 * These sanitizers provide defense-in-depth by redacting sensitive information
 * before rendering it in the browser. Backend sanitization remains the primary
 * security layer.
 */

/**
 * Sanitizes URLs by removing credentials and redacting sensitive query parameters.
 * 
 * @param url - URL string to sanitize
 * @returns Sanitized URL with credentials removed and sensitive params redacted
 * 
 * @example
 * sanitizeUrlForDisplay('https://user:pass@example.com/api?token=abc123')
 * // Returns: 'https://example.com/api?token=%5BREDACTED%5D'
 */
export function sanitizeUrlForDisplay(url: string): string {
  try {
    const parsed = new URL(url);
    
    // Remove URL credentials (username:password@host)
    const hasCredentials = parsed.username || parsed.password;
    if (hasCredentials) {
      parsed.username = '';
      parsed.password = '';
    }
    
    // Check for sensitive query parameters (case-insensitive)
    const sensitiveParams = ['token', 'key', 'secret', 'password', 'pwd', 'auth', 'api_key', 'apikey', 'access_token'];
    const params = new URLSearchParams(parsed.search);
    let hasSensitiveParams = false;

    const paramNames = Array.from(params.keys());
    for (const paramName of paramNames) {
      const lowerParamName = paramName.toLowerCase();
      if (sensitiveParams.includes(lowerParamName)) {
        params.set(paramName, '[REDACTED]');
        hasSensitiveParams = true;
      }
    }

    if (hasSensitiveParams) {
      parsed.search = params.toString();
    }
    
    // Return sanitized URL if any changes were made, otherwise original
    if (hasCredentials || hasSensitiveParams) {
      return parsed.toString();
    }
    return url;
  } catch {
    // For malformed URLs, return as-is (React will escape it safely)
    return url;
  }
}

/**
 * Sanitizes reason text by redacting credentials and tokens.
 * 
 * @param reason - Reason text string to sanitize
 * @returns Sanitized text with credentials redacted as [REDACTED]
 * 
 * @example
 * sanitizeReasonText('Blocked: token=sk_live_abc123')
 * // Returns: 'Blocked: token=[REDACTED]'
 */
export function sanitizeReasonText(reason: string): string {
  if (!reason || typeof reason !== 'string') {
    return '';
  }
  
  // Handle unexpectedly long strings defensively
  if (reason.length > 10000) {
    reason = reason.substring(0, 10000) + '... [truncated]';
  }
  
  let sanitized = reason;
  
  // Redact common token/credential patterns (case-insensitive)
  // Pattern 1: key=value pairs (token=..., password=..., etc.)
  sanitized = sanitized.replace(
    /\b(token|api_key|apikey|access_token|refresh_token|secret|password|pwd|auth|authorization|bearer)(\s*[=:]\s*)([^\s&,;"'<>]+)/gi,
    '$1$2[REDACTED]'
  );
  
  // Pattern 2: Bearer tokens
  sanitized = sanitized.replace(
    /\bBearer\s+[A-Za-z0-9_\-. ]{20,}/gi,
    'Bearer [REDACTED]'
  );
  
  // Pattern 3: Common API key formats (sk_live_, pk_test_, etc.)
  sanitized = sanitized.replace(
    /\b(sk_live_|sk_test_|pk_live_|pk_test_|rk_live_|rk_test_)[A-Za-z0-9]{20,}/g,
    '$1[REDACTED]'
  );
  
  // Pattern 4: Long hexadecimal strings that look like tokens (40+ chars)
  sanitized = sanitized.replace(
    /\b[0-9a-fA-F]{40,}\b/g,
    '[REDACTED]'
  );
  
  // Pattern 5: URLs with embedded credentials
  sanitized = sanitized.replace(
    /https?:\/\/[^:@\s]+:[^@\s]+@[^\s<>"']+/gi,
    (match) => {
      try {
        const parsed = new URL(match);
        parsed.username = '';
        parsed.password = '';
        return parsed.toString();
      } catch {
        return '[URL_REDACTED]';
      }
    }
  );
  
  return sanitized;
}
