"""
NVIDIA NIM API client service for AutoQA.

Provides secure connection testing and API interaction with NVIDIA NIM endpoints.
Never logs, prints, or exposes API keys in any output.
"""

import json
import urllib.request
from typing import Any
from urllib.error import HTTPError, URLError

from django.conf import settings


class NvidiaConnectionError(Exception):
    """Base exception for NVIDIA NIM connection errors."""

    pass


class NvidiaMissingConfigError(NvidiaConnectionError):
    """Raised when required NVIDIA configuration is missing."""

    pass


class NvidiaAuthenticationError(NvidiaConnectionError):
    """Raised when API key is invalid or authentication fails."""

    pass


class NvidiaRateLimitError(NvidiaConnectionError):
    """Raised when rate limit is exceeded."""

    pass


class NvidiaTimeoutError(NvidiaConnectionError):
    """Raised when API request times out."""

    pass


class NvidiaProviderError(NvidiaConnectionError):
    """Raised when NVIDIA API returns a server error."""

    pass


class NvidiaModelDeprecatedError(NvidiaConnectionError):
    """Raised when model is deprecated or no longer available (HTTP 410)."""

    pass


def _validate_nvidia_config() -> dict[str, str]:
    """
    Validate that all required NVIDIA configuration is present.

    Returns:
        dict: Configuration dictionary with api_key, base_url, and model_name.

    Raises:
        NvidiaMissingConfigError: If any required configuration is missing.
    """
    api_key = getattr(settings, 'NVIDIA_API_KEY', None)
    base_url = getattr(settings, 'NVIDIA_BASE_URL', None)
    model_name = getattr(settings, 'NVIDIA_MODEL_NAME', None)

    missing = []
    if not api_key or not str(api_key).strip():
        missing.append('NVIDIA_API_KEY')
    if not base_url or not str(base_url).strip():
        missing.append('NVIDIA_BASE_URL')
    if not model_name or not str(model_name).strip():
        missing.append('NVIDIA_MODEL_NAME')

    if missing:
        raise NvidiaMissingConfigError(
            f"Missing required NVIDIA configuration: {', '.join(missing)}"
        )

    return {
        'api_key': str(api_key).strip(),
        'base_url': str(base_url).strip().rstrip('/'),
        'model_name': str(model_name).strip(),
    }


def test_nvidia_connection(timeout: int = 10) -> dict[str, Any]:
    """
    Test connection to NVIDIA NIM API with a simple prompt.

    Args:
        timeout: Request timeout in seconds (default: 10).

    Returns:
        dict: Response containing success status and model response or error details.

    Raises:
        NvidiaMissingConfigError: If required configuration is missing.
        NvidiaAuthenticationError: If authentication fails.
        NvidiaRateLimitError: If rate limit is exceeded.
        NvidiaTimeoutError: If request times out.
        NvidiaProviderError: If NVIDIA API returns a server error.
        NvidiaConnectionError: For other connection failures.
    """
    config = _validate_nvidia_config()

    # Construct API endpoint URL
    endpoint = f"{config['base_url']}/chat/completions"

    # Prepare request payload aligned with NVIDIA's official API example
    payload = {
        'model': config['model_name'],
        'messages': [
            {
                'role': 'user',
                'content': 'Respond with the word OK',
            }
        ],
        'temperature': 1,
        'top_p': 0.95,
        'max_tokens': 2048,
        'seed': 42,
        'chat_template_kwargs': {
            'enable_thinking': False,
        },
    }

    # Prepare headers - never log or expose the API key
    headers = {
        'Authorization': f"Bearer {config['api_key']}",
        'Content-Type': 'application/json',
        'Accept': 'application/json',
    }

    try:
        request = urllib.request.Request(
            endpoint,
            data=json.dumps(payload).encode('utf-8'),
            headers=headers,
            method='POST',
        )

        with urllib.request.urlopen(request, timeout=timeout) as response:
            response_data = json.loads(response.read().decode('utf-8'))

            # Extract the assistant's reply
            choices = response_data.get('choices', [])
            if not choices:
                return {
                    'success': False,
                    'error': 'No response choices returned from NVIDIA API',
                }

            message_content = (
                choices[0].get('message', {}).get('content') or ''
            ).strip()

            return {
                'success': True,
                'model': config['model_name'],
                'response': message_content,
                'usage': response_data.get('usage', {}),
            }

    except HTTPError as e:
        status_code = e.code
        error_message = f'HTTP {status_code} error'
        error_type = ''
        error_code = ''
        
        try:
            error_body = e.read().decode('utf-8')
            error_data = json.loads(error_body)
            
            # Try multiple response formats that NVIDIA might use
            # Format 1: {"error": {"message": "...", "type": "...", "code": "..."}}
            if 'error' in error_data and isinstance(error_data['error'], dict):
                error_message = error_data['error'].get('message', error_message)
                error_type = error_data['error'].get('type', '')
                error_code = error_data['error'].get('code', '')
            # Format 2: {"message": "..."}
            elif 'message' in error_data:
                error_message = error_data['message']
            # Format 3: {"detail": "..."}
            elif 'detail' in error_data:
                error_message = error_data['detail']
            # Format 4: {"error": "..."} (simple string error)
            elif 'error' in error_data and isinstance(error_data['error'], str):
                error_message = error_data['error']
        except Exception:
            # If error body can't be parsed, use the HTTP status message
            pass

        # Build detailed error message (safe for logging - no credentials)
        error_detail = error_message
        if error_type or error_code:
            details = []
            if error_type:
                details.append(f"type={error_type}")
            if error_code:
                details.append(f"code={error_code}")
            error_detail = f"{error_message} ({', '.join(details)})"

        if status_code == 401:
            raise NvidiaAuthenticationError('Invalid API key or authentication failed')
        elif status_code == 403:
            # HTTP 403 Forbidden: Access denied, model not available, or account issue
            raise NvidiaConnectionError(
                f"Access forbidden: {error_detail}. "
                f"Model '{config['model_name']}' may require different permissions, "
                f"may not be available on your account tier, or may have restricted access."
            )
        elif status_code == 410:
            # HTTP 410 Gone: Model is deprecated/retired or not accessible
            raise NvidiaModelDeprecatedError(
                f"Model '{config['model_name']}' is no longer available. {error_detail}"
            )
        elif status_code == 429:
            raise NvidiaRateLimitError('Rate limit exceeded')
        elif 500 <= status_code < 600:
            raise NvidiaProviderError(f'NVIDIA API server error: {error_detail}')
        else:
            raise NvidiaConnectionError(f'HTTP {status_code}: {error_detail}')

    except URLError as e:
        if 'timed out' in str(e.reason).lower():
            raise NvidiaTimeoutError(f'Request timed out after {timeout} seconds')
        raise NvidiaConnectionError(f'Network error: {e.reason}')

    except json.JSONDecodeError as e:
        raise NvidiaConnectionError(f'Invalid JSON response from NVIDIA API: {e}')

    except Exception as e:
        raise NvidiaConnectionError(f'Unexpected error during NVIDIA API request: {e}')
