"""
Tests for NVIDIA NIM service.

All tests use mocks and never make real API calls.
"""

import json
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

from django.conf import settings
from django.test import SimpleTestCase, override_settings

from planner.nvidia_service import (
    NvidiaAuthenticationError,
    NvidiaConnectionError,
    NvidiaModelDeprecatedError,
    NvidiaMissingConfigError,
    NvidiaProviderError,
    NvidiaRateLimitError,
    NvidiaTimeoutError,
    test_nvidia_connection,
)


class NvidiaServiceConfigTests(SimpleTestCase):
    """Test NVIDIA configuration validation."""

    @override_settings(NVIDIA_API_KEY='')
    def test_missing_api_key_raises_error(self):
        with self.assertRaises(NvidiaMissingConfigError) as ctx:
            test_nvidia_connection()

        self.assertIn('NVIDIA_API_KEY', str(ctx.exception))

    @override_settings(NVIDIA_BASE_URL='')
    def test_missing_base_url_raises_error(self):
        with self.assertRaises(NvidiaMissingConfigError) as ctx:
            test_nvidia_connection()

        self.assertIn('NVIDIA_BASE_URL', str(ctx.exception))

    @override_settings(NVIDIA_MODEL_NAME='')
    def test_missing_model_name_raises_error(self):
        with self.assertRaises(NvidiaMissingConfigError) as ctx:
            test_nvidia_connection()

        self.assertIn('NVIDIA_MODEL_NAME', str(ctx.exception))

    @override_settings(NVIDIA_API_KEY='', NVIDIA_BASE_URL='', NVIDIA_MODEL_NAME='')
    def test_multiple_missing_configs_listed(self):
        with self.assertRaises(NvidiaMissingConfigError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('NVIDIA_API_KEY', error_msg)
        self.assertIn('NVIDIA_BASE_URL', error_msg)
        self.assertIn('NVIDIA_MODEL_NAME', error_msg)


class NvidiaServiceConnectionTests(SimpleTestCase):
    """Test NVIDIA API connection handling."""

    def setUp(self):
        """Set up valid test configuration."""
        self.valid_settings = {
            'NVIDIA_API_KEY': 'test-api-key-123',
            'NVIDIA_BASE_URL': 'https://test.nvidia.com/v1',
            'NVIDIA_MODEL_NAME': 'test-model',
        }

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_successful_connection_returns_response(self, mock_urlopen):
        """Test successful API connection and response parsing."""
        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps(
            {
                'choices': [
                    {
                        'message': {
                            'role': 'assistant',
                            'content': 'OK',
                        }
                    }
                ],
                'usage': {
                    'prompt_tokens': 10,
                    'completion_tokens': 2,
                    'total_tokens': 12,
                },
            }
        ).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        result = test_nvidia_connection()

        self.assertTrue(result['success'])
        self.assertEqual(result['model'], 'test-model')
        self.assertEqual(result['response'], 'OK')
        self.assertIn('usage', result)
        self.assertEqual(result['usage']['total_tokens'], 12)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_request_uses_correct_endpoint_and_headers(self, mock_urlopen):
        """Test that request is constructed with correct endpoint and headers."""
        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps(
            {'choices': [{'message': {'content': 'OK'}}]}
        ).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        test_nvidia_connection()

        # Verify urlopen was called
        self.assertTrue(mock_urlopen.called)
        call_args = mock_urlopen.call_args

        # Verify request object
        request = call_args[0][0]
        self.assertEqual(request.get_full_url(), 'https://test.nvidia.com/v1/chat/completions')
        self.assertEqual(request.get_method(), 'POST')

        # Verify headers contain authorization and content type
        headers = request.headers
        self.assertEqual(headers.get('Authorization'), 'Bearer test-api-key-123')
        self.assertEqual(headers.get('Content-type'), 'application/json')
        self.assertEqual(headers.get('Accept'), 'application/json')

        # Verify timeout parameter
        self.assertEqual(call_args[1]['timeout'], 10)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_request_payload_structure(self, mock_urlopen):
        """Test that request payload includes all required NVIDIA-specific parameters."""
        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps(
            {'choices': [{'message': {'content': 'OK'}}]}
        ).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        test_nvidia_connection()

        # Extract request object and decode payload
        request = mock_urlopen.call_args[0][0]
        payload = json.loads(request.data.decode('utf-8'))

        # Verify model and messages
        self.assertEqual(payload['model'], 'test-model')
        self.assertIn('messages', payload)
        self.assertEqual(len(payload['messages']), 1)
        self.assertEqual(payload['messages'][0]['role'], 'user')

        # Verify NVIDIA-recommended parameters
        self.assertEqual(payload['temperature'], 1)
        self.assertEqual(payload['top_p'], 0.95)
        self.assertEqual(payload['max_tokens'], 2048)
        self.assertEqual(payload['seed'], 42)

        # Verify model-specific chat_template_kwargs
        self.assertIn('chat_template_kwargs', payload)
        self.assertIsInstance(payload['chat_template_kwargs'], dict)
        self.assertEqual(payload['chat_template_kwargs']['enable_thinking'], False)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_empty_choices_returns_error(self, mock_urlopen):
        """Test handling of response with no choices."""
        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({'choices': []}).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        result = test_nvidia_connection()

        self.assertFalse(result['success'])
        self.assertIn('No response choices', result['error'])


class NvidiaServiceErrorHandlingTests(SimpleTestCase):
    """Test NVIDIA API error handling."""

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_410_error_raises_model_deprecated_error(self, mock_urlopen):
        """Test that 410 status raises NvidiaModelDeprecatedError."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=410,
            msg='Gone',
            hdrs={},
            fp=MagicMock(
                read=lambda: b'{"error": {"message": "Model has reached end of life on 2026-08-26", "type": "model_deprecated", "code": "gone"}}'
            ),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaModelDeprecatedError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('no longer available', error_msg)
        self.assertIn('test-model', error_msg)
        self.assertIn('end of life', error_msg)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_401_error_raises_authentication_error(self, mock_urlopen):
        """Test that 401 status raises NvidiaAuthenticationError."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=401,
            msg='Unauthorized',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"error": {"message": "Invalid API key"}}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaAuthenticationError) as ctx:
            test_nvidia_connection()

        self.assertIn('Invalid API key', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_429_error_raises_rate_limit_error(self, mock_urlopen):
        """Test that 429 status raises NvidiaRateLimitError."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=429,
            msg='Too Many Requests',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"error": {"message": "Rate limit exceeded"}}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaRateLimitError) as ctx:
            test_nvidia_connection()

        self.assertIn('Rate limit', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_500_error_raises_provider_error(self, mock_urlopen):
        """Test that 5xx status raises NvidiaProviderError."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=500,
            msg='Internal Server Error',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"error": {"message": "Service unavailable"}}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaProviderError) as ctx:
            test_nvidia_connection()

        self.assertIn('server error', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_timeout_raises_timeout_error(self, mock_urlopen):
        """Test that timeout raises NvidiaTimeoutError."""
        mock_urlopen.side_effect = URLError('timed out')

        with self.assertRaises(NvidiaTimeoutError) as ctx:
            test_nvidia_connection()

        self.assertIn('timed out', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_network_error_raises_connection_error(self, mock_urlopen):
        """Test that network errors raise NvidiaConnectionError."""
        mock_urlopen.side_effect = URLError('Network unreachable')

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        self.assertIn('Network error', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_invalid_json_response_raises_connection_error(self, mock_urlopen):
        """Test that invalid JSON response raises NvidiaConnectionError."""
        mock_response = MagicMock()
        mock_response.read.return_value = b'<html>Not JSON</html>'
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        self.assertIn('Invalid JSON', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_error_detail_extraction(self, mock_urlopen):
        """Test that error type and code are extracted from NVIDIA response."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=400,
            msg='Bad Request',
            hdrs={},
            fp=MagicMock(
                read=lambda: b'{"error": {"message": "Invalid request format", "type": "invalid_request_error", "code": "bad_format"}}'
            ),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Invalid request format', error_msg)
        self.assertIn('type=invalid_request_error', error_msg)
        self.assertIn('code=bad_format', error_msg)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_unexpected_exception_raises_connection_error(self, mock_urlopen):
        """Test that unexpected exceptions are wrapped in NvidiaConnectionError."""
        mock_urlopen.side_effect = RuntimeError('Unexpected error')

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        self.assertIn('Unexpected error', str(ctx.exception))

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_403_error_with_nested_error_format(self, mock_urlopen):
        """Test that 403 Forbidden error extracts nested error message."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(
                read=lambda: b'{"error": {"message": "Model not available on free tier", "type": "access_denied", "code": "forbidden"}}'
            ),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Access forbidden', error_msg)
        self.assertIn('Model not available on free tier', error_msg)
        self.assertIn('test-model', error_msg)
        self.assertIn('type=access_denied', error_msg)
        self.assertIn('code=forbidden', error_msg)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_403_error_with_message_format(self, mock_urlopen):
        """Test that 403 error extracts message from {"message": "..."} format."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"message": "Access to this model requires subscription"}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Access forbidden', error_msg)
        self.assertIn('Access to this model requires subscription', error_msg)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_403_error_with_detail_format(self, mock_urlopen):
        """Test that 403 error extracts message from {"detail": "..."} format."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"detail": "Model access restricted by account policy"}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Access forbidden', error_msg)
        self.assertIn('Model access restricted by account policy', error_msg)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_403_error_with_string_error_format(self, mock_urlopen):
        """Test that 403 error extracts message from {"error": "..."} string format."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"error": "Geographic restrictions apply"}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Access forbidden', error_msg)
        self.assertIn('Geographic restrictions apply', error_msg)

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_403_error_with_unparseable_body(self, mock_urlopen):
        """Test that 403 error handles unparseable response body gracefully."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(read=lambda: b'<html>Forbidden</html>'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Access forbidden', error_msg)
        self.assertIn('HTTP 403', error_msg)
        # Should fall back to generic error message when body is not JSON

    @override_settings(
        NVIDIA_API_KEY='test-api-key-123',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_403_error_with_empty_body(self, mock_urlopen):
        """Test that 403 error handles empty response body gracefully."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(read=lambda: b''),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaConnectionError) as ctx:
            test_nvidia_connection()

        error_msg = str(ctx.exception)
        self.assertIn('Access forbidden', error_msg)
        # Should provide useful guidance even with empty body


class NvidiaServiceSecurityTests(SimpleTestCase):
    """Test security aspects of NVIDIA service."""

    @override_settings(
        NVIDIA_API_KEY='secret-key-should-not-appear',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_api_key_not_in_exception_messages(self, mock_urlopen):
        """Test that API key is never exposed in exception messages."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=401,
            msg='Unauthorized',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"error": {"message": "Invalid key"}}'),
        )
        mock_urlopen.side_effect = mock_error

        with self.assertRaises(NvidiaAuthenticationError) as ctx:
            test_nvidia_connection()

        # Ensure API key is not in exception message
        exception_message = str(ctx.exception)
        self.assertNotIn('secret-key-should-not-appear', exception_message)

    @override_settings(
        NVIDIA_API_KEY='secret-key-should-not-appear',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.nvidia_service.urllib.request.urlopen')
    def test_api_key_not_in_success_response(self, mock_urlopen):
        """Test that API key is never exposed in success response."""
        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps(
            {'choices': [{'message': {'content': 'OK'}}]}
        ).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        result = test_nvidia_connection()

        # Ensure API key is not in result
        result_str = json.dumps(result)
        self.assertNotIn('secret-key-should-not-appear', result_str)
