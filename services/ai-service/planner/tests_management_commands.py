"""
Unit tests for NVIDIA management commands.

Tests the test_nvidia_access management command with mocked HTTP responses.
"""

import json
from io import StringIO
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

from django.core.management import call_command
from django.test import SimpleTestCase, override_settings


class TestNvidiaAccessCommandTests(SimpleTestCase):
    """Tests for test_nvidia_access management command."""

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_http_200_with_configured_model_present(self, mock_urlopen):
        """Test successful response with configured model in the list."""
        # Mock response data
        mock_response_data = {
            'data': [
                {'id': 'nvidia/llama-3.1-nemotron-70b-instruct'},
                {'id': 'nvidia/nemotron-3.5-super-vl-120b-a12b'},
                {'id': 'nvidia/nemotron-3-ultra-550b-a55b'},
            ]
        }
        
        # Create mock response object
        mock_response = Mock()
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(mock_response_data).encode('utf-8')
        mock_response.__enter__ = Mock(return_value=mock_response)
        mock_response.__exit__ = Mock(return_value=False)
        
        mock_urlopen.return_value = mock_response

        # Capture command output
        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: 200', output)
        self.assertIn('Authentication: Succeeded', output)
        self.assertIn("Model 'nvidia/nemotron-3.5-super-vl-120b-a12b': Present", output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/non-existent-model',
    )
    @patch('urllib.request.urlopen')
    def test_http_200_with_configured_model_absent(self, mock_urlopen):
        """Test successful response with configured model NOT in the list."""
        # Mock response data without the configured model
        mock_response_data = {
            'data': [
                {'id': 'nvidia/llama-3.1-nemotron-70b-instruct'},
                {'id': 'nvidia/nemotron-3-ultra-550b-a55b'},
            ]
        }
        
        mock_response = Mock()
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(mock_response_data).encode('utf-8')
        mock_response.__enter__ = Mock(return_value=mock_response)
        mock_response.__exit__ = Mock(return_value=False)
        
        mock_urlopen.return_value = mock_response

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: 200', output)
        self.assertIn('Authentication: Succeeded', output)
        self.assertIn("Model 'nvidia/non-existent-model': Absent", output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-invalid-key',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_http_401_unauthorized(self, mock_urlopen):
        """Test HTTP 401 Unauthorized response."""
        # Mock HTTP 401 error
        error_response_data = {
            'error': {
                'message': 'Invalid authentication credentials',
                'type': 'invalid_request_error',
            }
        }
        
        mock_error = HTTPError(
            url='https://integrate.api.nvidia.com/v1/models',
            code=401,
            msg='Unauthorized',
            hdrs={},
            fp=None,
        )
        mock_error.read = Mock(return_value=json.dumps(error_response_data).encode('utf-8'))
        
        mock_urlopen.side_effect = mock_error

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: 401', output)
        self.assertIn('Authentication: Failed (Invalid API key)', output)
        self.assertIn('Error:', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_http_403_forbidden(self, mock_urlopen):
        """Test HTTP 403 Forbidden response."""
        # Mock HTTP 403 error
        error_response_data = {
            'error': {
                'message': 'Model access requires subscription',
                'type': 'permission_error',
            }
        }
        
        mock_error = HTTPError(
            url='https://integrate.api.nvidia.com/v1/models',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=None,
        )
        mock_error.read = Mock(return_value=json.dumps(error_response_data).encode('utf-8'))
        
        mock_urlopen.side_effect = mock_error

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: 403', output)
        self.assertIn('Authentication: Failed (Access forbidden)', output)
        self.assertIn('Error:', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_network_timeout(self, mock_urlopen):
        """Test network timeout error."""
        # Mock timeout error
        mock_urlopen.side_effect = URLError('timed out')

        out = StringIO()
        call_command('test_nvidia_access', timeout=5, stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: Network error', output)
        self.assertIn('Authentication: Failed (Network timeout or unreachable)', output)
        self.assertIn('Error: Request timed out after 5 seconds', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_malformed_json_response(self, mock_urlopen):
        """Test handling of malformed JSON response."""
        # Mock response with invalid JSON
        mock_response = Mock()
        mock_response.status = 200
        mock_response.read.return_value = b'<html>Not JSON</html>'
        mock_response.__enter__ = Mock(return_value=mock_response)
        mock_response.__exit__ = Mock(return_value=False)
        
        mock_urlopen.return_value = mock_response

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: Invalid response', output)
        self.assertIn('Authentication: Unknown (Malformed JSON response)', output)
        self.assertIn('Error: Invalid JSON in response', output)

    @override_settings(
        NVIDIA_API_KEY='',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    def test_missing_api_key(self):
        """Test handling when API key is not configured."""
        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Error: NVIDIA_API_KEY not configured', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    def test_missing_base_url(self):
        """Test handling when base URL is not configured."""
        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Error: NVIDIA_BASE_URL not configured', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='',
    )
    @patch('urllib.request.urlopen')
    def test_model_check_skipped_when_not_configured(self, mock_urlopen):
        """Test that model check is skipped when NVIDIA_MODEL_NAME is not set."""
        mock_response_data = {
            'data': [
                {'id': 'nvidia/llama-3.1-nemotron-70b-instruct'},
            ]
        }
        
        mock_response = Mock()
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(mock_response_data).encode('utf-8')
        mock_response.__enter__ = Mock(return_value=mock_response)
        mock_response.__exit__ = Mock(return_value=False)
        
        mock_urlopen.return_value = mock_response

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: 200', output)
        self.assertIn('Authentication: Succeeded', output)
        self.assertIn('Model check: Skipped (NVIDIA_MODEL_NAME not configured)', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_http_error_with_string_error_format(self, mock_urlopen):
        """Test HTTP error handling with simple string error format."""
        # Mock HTTP 403 with string error format
        error_response_data = {
            'error': 'Access denied to this resource'
        }
        
        mock_error = HTTPError(
            url='https://integrate.api.nvidia.com/v1/models',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=None,
        )
        mock_error.read = Mock(return_value=json.dumps(error_response_data).encode('utf-8'))
        
        mock_urlopen.side_effect = mock_error

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: 403', output)
        self.assertIn('Authentication: Failed (Access forbidden)', output)
        self.assertIn('Error: Access denied to this resource', output)

    @override_settings(
        NVIDIA_API_KEY='nvapi-test-key-1234567890',
        NVIDIA_BASE_URL='https://integrate.api.nvidia.com/v1',
        NVIDIA_MODEL_NAME='nvidia/nemotron-3.5-super-vl-120b-a12b',
    )
    @patch('urllib.request.urlopen')
    def test_network_error_connection_refused(self, mock_urlopen):
        """Test network error when connection is refused."""
        # Mock connection refused error
        mock_urlopen.side_effect = URLError('Connection refused')

        out = StringIO()
        call_command('test_nvidia_access', stdout=out)
        output = out.getvalue()

        # Verify output
        self.assertIn('Status: Network error', output)
        self.assertIn('Authentication: Failed (Network timeout or unreachable)', output)
        self.assertIn('Error: Network connection failed', output)
