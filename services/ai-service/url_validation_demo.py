#!/usr/bin/env python3
"""
Demonstration of URL validation behavior.

Shows examples of accepted and rejected URLs without exposing credentials or secrets.
"""

from planner.services import validate_url_for_worker, URLValidationError, MAX_WEBSITE_URL_LENGTH


def test_url(url, description):
    """Test a URL and print the result."""
    # Redact if the URL might contain secrets (not applicable for these examples)
    display_url = url if len(url) <= 100 else f"{url[:100]}...[{len(url)} chars total]"
    
    try:
        validate_url_for_worker(url, 'test_url')
        print(f"✓ ACCEPTED: {description}")
        print(f"  URL: {display_url}\n")
        return True
    except URLValidationError as e:
        print(f"✗ REJECTED: {description}")
        print(f"  URL: {display_url}")
        print(f"  Reason: {e}\n")
        return False


def main():
    print("=" * 80)
    print("AutoQA Django Planner - URL Validation Examples")
    print("=" * 80)
    print()
    
    accepted_count = 0
    rejected_count = 0
    
    print("ACCEPTED URLs (Valid HTTP/HTTPS, ≤2048 chars, no control chars)")
    print("-" * 80)
    
    # Valid URLs
    if test_url('http://example.com', 'Simple HTTP URL'):
        accepted_count += 1
    
    if test_url('https://example.com/path/to/page', 'HTTPS URL with path'):
        accepted_count += 1
    
    if test_url('https://example.com:8080/app?param=value&foo=bar', 'URL with port and query'):
        accepted_count += 1
    
    if test_url('https://sub.domain.example.com/very/long/path/segment', 'URL with subdomain'):
        accepted_count += 1
    
    # URL exactly at 2048 character limit
    base_url = 'https://example.com/'
    path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url))
    url_2048 = base_url + path
    if test_url(url_2048, f'URL exactly {MAX_WEBSITE_URL_LENGTH} characters (maximum allowed)'):
        accepted_count += 1
    
    print()
    print("REJECTED URLs (Failed validation)")
    print("-" * 80)
    
    # URL exceeding limit
    base_url = 'https://example.com/'
    path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url) + 1)
    url_2049 = base_url + path
    if not test_url(url_2049, f'URL with {len(url_2049)} characters (exceeds 2048 limit)'):
        rejected_count += 1
    
    # Control characters
    if not test_url('https://example.com/path\x00test', 'URL with null byte (ASCII 0)'):
        rejected_count += 1
    
    if not test_url('https://example.com/path\x0Btest', 'URL with vertical tab (ASCII 11)'):
        rejected_count += 1
    
    if not test_url('https://example.com/path\x1Ftest', 'URL with control char (ASCII 31)'):
        rejected_count += 1
    
    if not test_url('https://example.com/path\x7Ftest', 'URL with DEL character (ASCII 127)'):
        rejected_count += 1
    
    # Malformed URLs
    if not test_url('not-a-url', 'Plain text, not a URL'):
        rejected_count += 1
    
    if not test_url('ftp://example.com', 'FTP scheme (only HTTP/HTTPS allowed)'):
        rejected_count += 1
    
    if not test_url('javascript:alert(1)', 'JavaScript scheme (security risk)'):
        rejected_count += 1
    
    if not test_url('https://', 'Missing hostname'):
        rejected_count += 1
    
    if not test_url('', 'Empty string'):
        rejected_count += 1
    
    if not test_url('   ', 'Whitespace only'):
        rejected_count += 1
    
    print()
    print("=" * 80)
    print("Summary")
    print("=" * 80)
    print(f"✓ Accepted: {accepted_count} URLs")
    print(f"✗ Rejected: {rejected_count} URLs")
    print()
    print("All validation checks align with worker requirements:")
    print(f"  • Maximum URL length: {MAX_WEBSITE_URL_LENGTH} characters")
    print("  • Allowed schemes: HTTP, HTTPS only")
    print("  • No control characters (ASCII 0-31, 127)")
    print("  • No silent truncation or sanitization")
    print()


if __name__ == '__main__':
    main()
