"""
Tests for AI-powered planner with NVIDIA NIM integration.

All tests use mocks and never make real API calls.
Validates security, fallback behavior, and plan validation.
"""

import json
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

from django.test import SimpleTestCase, override_settings
from django.urls import reverse
from rest_framework import status

from planner.services import (
    ALLOWED_ACTIONS,
    _validate_ai_generated_plan,
    generate_ai_plan,
)


# Test secret for authentication (isolated from production)
TEST_AI_SERVICE_SECRET = 'test-secret-for-ai-planner-tests-32chars'


class AIPlanValidationTests(SimpleTestCase):
    """Test AI-generated plan validation logic."""

    def test_valid_plan_passes_validation(self):
        """Test that a properly structured plan passes validation."""
        plan = {
            'plan_id': 'plan-ai-test123',
            'target_url': 'https://example.com',
            'goal': 'Test login',
            'strategy': 'ai-generated',
            'estimated_steps': 2,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Navigate to site',
                    'target': 'https://example.com',
                    'expected_result': 'Page loads',
                },
                {
                    'step_number': 2,
                    'action': 'assert_page_ready',
                    'description': 'Check page is ready',
                    'target': 'form',
                    'expected_result': 'Form is visible',
                },
            ],
            'assertions': ['Page loads successfully', 'Form is accessible'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertTrue(is_valid)
        self.assertIsNone(error)

    def test_missing_required_field_fails(self):
        """Test that missing required fields fail validation."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            # Missing 'estimated_steps' and 'steps'
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('estimated_steps', error)

    def test_invalid_action_type_fails(self):
        """Test that invalid action types are rejected."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'execute_arbitrary_code',  # Invalid action
                    'description': 'Bad action',
                    'target': 'body',
                    'expected_result': 'Should fail',
                }
            ],
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('invalid action', error.lower())
        self.assertIn('execute_arbitrary_code', error)

    def test_javascript_in_target_fails(self):
        """Test that JavaScript in target field is rejected."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Navigate',
                    'target': 'javascript:alert(1)',  # Dangerous
                    'expected_result': 'Should fail',
                }
            ],
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('dangerous', error.lower())

    def test_script_tag_in_target_fails(self):
        """Test that script tags in target are rejected."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'assert_page_ready',
                    'description': 'Check',
                    'target': '<script>alert(1)</script>',
                    'expected_result': 'Should fail',
                }
            ],
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('dangerous', error.lower())

    def test_event_handler_in_target_fails(self):
        """Test that event handlers in target are rejected."""
        dangerous_targets = [
            'onclick=alert(1)',
            'onerror=alert(1)',
            'eval(malicious)',
        ]

        for target in dangerous_targets:
            with self.subTest(target=target):
                plan = {
                    'plan_id': 'plan-test',
                    'target_url': 'https://example.com',
                    'goal': 'Test',
                    'strategy': 'ai-generated',
                    'estimated_steps': 1,
                    'steps': [
                        {
                            'step_number': 1,
                            'action': 'navigate',
                            'description': 'Test',
                            'target': target,
                            'expected_result': 'Should fail',
                        }
                    ],
                    'assertions': ['Test assertion'],
                }

                is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
                self.assertFalse(is_valid)
                self.assertIn('dangerous', error.lower())

    def test_exceeds_max_steps_fails(self):
        """Test that plans exceeding max_steps are rejected."""
        steps = [
            {
                'step_number': i,
                'action': 'navigate',
                'description': f'Step {i}',
                'target': 'https://example.com',
                'expected_result': 'Loads',
            }
            for i in range(1, 11)  # 10 steps
        ]

        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 10,
            'steps': steps,
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('exceeds max_steps', error)

    def test_empty_steps_fails(self):
        """Test that plan with no steps fails validation."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 0,
            'steps': [],
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('at least one step', error)

    def test_missing_step_field_fails(self):
        """Test that steps missing required fields fail validation."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    # Missing description, target, expected_result
                }
            ],
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('missing required field', error.lower())

    def test_wrong_step_number_fails(self):
        """Test that incorrect step_number fails validation."""
        plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 5,  # Should be 1
                    'action': 'navigate',
                    'description': 'Test',
                    'target': 'https://example.com',
                    'expected_result': 'Loads',
                }
            ],
            'assertions': ['Test assertion'],
        }

        is_valid, error = _validate_ai_generated_plan(plan, 'https://example.com', 5)
        self.assertFalse(is_valid)
        self.assertIn('step_number must be 1', error)


class AIPlannerNvidiaIntegrationTests(SimpleTestCase):
    """Test NVIDIA NIM integration with planner service."""

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_successful_ai_plan_generation(self, mock_urlopen):
        """Test successful AI plan generation from NVIDIA."""
        ai_response = {
            'plan_id': 'plan-ai-abc123',
            'target_url': 'https://example.com',
            'goal': 'Test login flow',
            'strategy': 'ai-generated',
            'estimated_steps': 3,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Navigate to login page',
                    'target': 'https://example.com',
                    'expected_result': 'Page loads successfully',
                },
                {
                    'step_number': 2,
                    'action': 'assert_page_ready',
                    'description': 'Verify login form is present',
                    'target': 'form[action="/login"]',
                    'expected_result': 'Login form with email and password fields visible',
                },
                {
                    'step_number': 3,
                    'action': 'check_runtime_errors',
                    'description': 'Check for console errors',
                    'target': 'https://example.com',
                    'expected_result': 'No console errors',
                },
            ],
            'assertions': ['Login form is accessible', 'No errors on page'],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(ai_response)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test login flow', 5)

        self.assertEqual(plan['strategy'], 'ai-generated')
        self.assertEqual(plan['target_url'], 'https://example.com')
        self.assertEqual(len(plan['steps']), 3)
        self.assertEqual(plan['steps'][0]['action'], 'navigate')

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_nvidia_timeout_uses_fallback(self, mock_urlopen):
        """Test that NVIDIA timeout triggers deterministic fallback."""
        mock_urlopen.side_effect = URLError('timed out')

        plan = generate_ai_plan('https://example.com', 'Test app', 3)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')
        self.assertEqual(plan['target_url'], 'https://example.com')
        self.assertGreater(len(plan['steps']), 0)

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_nvidia_403_error_uses_fallback(self, mock_urlopen):
        """Test that NVIDIA 403 error triggers deterministic fallback."""
        mock_error = HTTPError(
            url='https://test.nvidia.com/v1/chat/completions',
            code=403,
            msg='Forbidden',
            hdrs={},
            fp=MagicMock(read=lambda: b'{"error": {"message": "Access denied"}}'),
        )
        mock_urlopen.side_effect = mock_error

        plan = generate_ai_plan('https://example.com', 'Test app', 4)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_invalid_json_response_uses_fallback(self, mock_urlopen):
        """Test that invalid JSON from NVIDIA triggers fallback."""
        mock_response = MagicMock()
        mock_response.read.return_value = b'<html>Not JSON</html>'
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 3)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_malformed_plan_uses_fallback(self, mock_urlopen):
        """Test that malformed plan structure triggers fallback."""
        malformed_plan = {
            'plan_id': 'test',
            # Missing required fields
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(malformed_plan)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 3)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_plan_with_invalid_action_uses_fallback(self, mock_urlopen):
        """Test that plan with invalid action type triggers fallback."""
        invalid_plan = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'run_arbitrary_command',  # Not allowed
                    'description': 'Bad',
                    'target': 'body',
                    'expected_result': 'Fails',
                }
            ],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(invalid_plan)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 3)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')

    @override_settings(NVIDIA_API_KEY='')
    def test_missing_config_uses_fallback(self):
        """Test that missing NVIDIA config triggers deterministic fallback."""
        plan = generate_ai_plan('https://example.com', 'Test app', 3)

        self.assertEqual(plan['strategy'], 'deterministic-fallback')
        self.assertGreater(len(plan['steps']), 0)

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_markdown_wrapped_json_is_parsed(self, mock_urlopen):
        """Test that JSON wrapped in markdown code blocks is handled."""
        ai_response = {
            'plan_id': 'plan-ai-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Go to site',
                    'target': 'https://example.com',
                    'expected_result': 'Loads',
                }
            ],
            'assertions': ['Page loads'],
        }

        # Wrap in markdown
        content = f"```json\n{json.dumps(ai_response)}\n```"

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': content}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        plan = generate_ai_plan('https://example.com', 'Test', 3)

        self.assertEqual(plan['strategy'], 'ai-generated')


@override_settings(AI_SERVICE_SHARED_SECRET=TEST_AI_SERVICE_SECRET)
class AIPlannerAPIEndpointTests(SimpleTestCase):
    """Test AI planner API endpoint."""

    @override_settings(
        NVIDIA_API_KEY='test-key',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_ai_plan_endpoint_returns_ai_plan(self, mock_urlopen):
        """Test /api/planner/ai-plan/ endpoint with successful AI generation."""
        ai_response = {
            'plan_id': 'plan-ai-xyz',
            'target_url': 'https://example.com',
            'goal': 'Test search',
            'strategy': 'ai-generated',
            'estimated_steps': 2,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Navigate',
                    'target': 'https://example.com',
                    'expected_result': 'Loads',
                },
                {
                    'step_number': 2,
                    'action': 'assert_page_ready',
                    'description': 'Test search functionality',
                    'target': 'input[type="search"]',
                    'expected_result': 'Search works',
                },
            ],
            'assertions': ['Search is functional'],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(ai_response)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        response = self.client.post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com', 'goal': 'Test search', 'max_steps': 3},
            format='json',
            HTTP_X_AI_SERVICE_SECRET=TEST_AI_SERVICE_SECRET,
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['planner_mode'], 'ai-nvidia')
        self.assertEqual(payload['plan']['strategy'], 'ai-generated')

    @override_settings(NVIDIA_API_KEY='')
    def test_ai_plan_endpoint_fallback_without_config(self):
        """Test that AI endpoint falls back when NVIDIA not configured."""
        response = self.client.post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com', 'goal': 'Test', 'max_steps': 3},
            format='json',
            HTTP_X_AI_SERVICE_SECRET=TEST_AI_SERVICE_SECRET,
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')


class AIPlannerSecurityTests(SimpleTestCase):
    """Test security aspects of AI planner."""

    @override_settings(
        NVIDIA_API_KEY='secret-key-should-not-leak',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_api_key_never_in_logs_on_success(self, mock_urlopen):
        """Test that API key is never exposed in success path."""
        ai_response = {
            'plan_id': 'plan-test',
            'target_url': 'https://example.com',
            'goal': 'Test',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Go',
                    'target': 'https://example.com',
                    'expected_result': 'Loads',
                }
            ],
        }

        mock_response = MagicMock()
        mock_response.read.return_value = json.dumps({
            'choices': [{'message': {'content': json.dumps(ai_response)}}]
        }).encode('utf-8')
        mock_response.__enter__ = MagicMock(return_value=mock_response)
        mock_response.__exit__ = MagicMock(return_value=False)
        mock_urlopen.return_value = mock_response

        # Capture what would be logged
        with self.assertLogs('planner.services', level='INFO') as logs:
            plan = generate_ai_plan('https://example.com', 'Test', 3)

        # Verify API key is not in logs
        log_output = '\n'.join(logs.output)
        self.assertNotIn('secret-key-should-not-leak', log_output)

    @override_settings(
        NVIDIA_API_KEY='secret-key-should-not-leak',
        NVIDIA_BASE_URL='https://test.nvidia.com/v1',
        NVIDIA_MODEL_NAME='test-model',
    )
    @patch('planner.services.urllib.request.urlopen')
    def test_api_key_never_in_logs_on_error(self, mock_urlopen):
        """Test that API key is never exposed in error path."""
        mock_urlopen.side_effect = URLError('Network error')

        # Capture what would be logged
        with self.assertLogs('planner.services', level='WARNING') as logs:
            plan = generate_ai_plan('https://example.com', 'Test', 3)

        # Verify API key is not in logs
        log_output = '\n'.join(logs.output)
        self.assertNotIn('secret-key-should-not-leak', log_output)

    def test_all_allowed_actions_are_valid(self):
        """Test that ALLOWED_ACTIONS contains only worker-supported actions."""
        expected_actions = {
            'navigate',
            'assert_page_ready',
            'check_runtime_errors',
        }

        from planner.services import WORKER_SUPPORTED_ACTIONS
        self.assertEqual(WORKER_SUPPORTED_ACTIONS, expected_actions)
        self.assertEqual(ALLOWED_ACTIONS, expected_actions)
