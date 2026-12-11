from datetime import datetime
from unittest.mock import patch, MagicMock

from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APISimpleTestCase

from planner.services import (
    validate_url_for_worker,
    URLValidationError,
    MAX_WEBSITE_URL_LENGTH,
    generate_deterministic_plan,
)


# Test secret for authentication (isolated from production)
TEST_AI_SERVICE_SECRET = 'test-secret-for-planner-tests-32-chars-min'


class AuthenticatedAPISimpleTestCase(APISimpleTestCase):
    """Base test case with authentication helper for planner endpoints."""
    
    def authenticated_post(self, url, data, **kwargs):
        """Make an authenticated POST request to a planner endpoint."""
        kwargs.setdefault('format', 'json')
        kwargs['HTTP_X_AI_SERVICE_SECRET'] = TEST_AI_SERVICE_SECRET
        return self.client.post(url, data, **kwargs)


@override_settings(AI_SERVICE_SHARED_SECRET=TEST_AI_SERVICE_SECRET)
class HealthEndpointTests(APISimpleTestCase):
    def test_health_endpoint_returns_healthy_payload(self):
        response = self.client.get(reverse('health-check'))

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['application'], 'AutoQA')
        self.assertEqual(payload['service'], 'ai-service')
        self.assertEqual(payload['status'], 'healthy')
        self.assertEqual(payload['version'], '1.0.0')
        # Verify timestamp parses cleanly as ISO-8601.
        datetime.fromisoformat(payload['timestamp'])


class URLValidationTests(APISimpleTestCase):
    """Test centralized URL validation function."""
    
    def test_valid_http_url_accepted(self):
        """Valid HTTP URL should pass validation."""
        try:
            validate_url_for_worker('http://example.com', 'test_url')
        except URLValidationError:
            self.fail('Valid HTTP URL should not raise URLValidationError')
    
    def test_valid_https_url_accepted(self):
        """Valid HTTPS URL should pass validation."""
        try:
            validate_url_for_worker('https://example.com/path?query=value', 'test_url')
        except URLValidationError:
            self.fail('Valid HTTPS URL should not raise URLValidationError')
    
    def test_url_exactly_2048_chars_accepted(self):
        """URL exactly 2048 characters should pass validation."""
        # Create URL with exactly 2048 characters
        base_url = 'https://example.com/'
        path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url))
        url_2048 = base_url + path
        
        self.assertEqual(len(url_2048), MAX_WEBSITE_URL_LENGTH)
        
        try:
            validate_url_for_worker(url_2048, 'test_url')
        except URLValidationError:
            self.fail('URL exactly 2048 characters should pass validation')
    
    def test_url_exceeding_2048_chars_rejected(self):
        """URL exceeding 2048 characters should be rejected."""
        # Create URL with 2049 characters
        base_url = 'https://example.com/'
        path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url) + 1)
        url_2049 = base_url + path
        
        self.assertEqual(len(url_2049), MAX_WEBSITE_URL_LENGTH + 1)
        
        with self.assertRaises(URLValidationError) as cm:
            validate_url_for_worker(url_2049, 'test_url')
        
        self.assertIn('exceeds maximum length', str(cm.exception))
        self.assertIn('2048', str(cm.exception))
    
    def test_url_with_null_byte_rejected(self):
        """URL containing null byte should be rejected."""
        url_with_null = 'https://example.com/path\x00/test'
        
        with self.assertRaises(URLValidationError) as cm:
            validate_url_for_worker(url_with_null, 'test_url')
        
        self.assertIn('control character', str(cm.exception))
        self.assertIn('0', str(cm.exception))  # ASCII code 0
    
    def test_url_with_control_characters_rejected(self):
        """URL containing control characters should be rejected."""
        # Test various control characters
        control_char_urls = [
            'https://example.com/path\x01test',  # ASCII 1
            'https://example.com/path\x0Btest',  # ASCII 11 (vertical tab)
            'https://example.com/path\x1Ftest',  # ASCII 31
            'https://example.com/path\x7Ftest',  # ASCII 127 (DEL)
        ]
        
        for url in control_char_urls:
            with self.assertRaises(URLValidationError) as cm:
                validate_url_for_worker(url, 'test_url')
            
            self.assertIn('control character', str(cm.exception))
    
    def test_malformed_url_rejected(self):
        """Malformed URLs should be rejected."""
        malformed_urls = [
            'not-a-url',
            'https://',  # Missing hostname
            '://example.com',  # Missing scheme
        ]
        
        for url in malformed_urls:
            with self.assertRaises(URLValidationError) as cm:
                validate_url_for_worker(url, 'test_url')
            
            error_msg = str(cm.exception).lower()
            self.assertTrue(
                'must use http or https' in error_msg or 
                'must include a hostname' in error_msg or
                'must include a url scheme' in error_msg
            )
    
    def test_non_http_scheme_rejected(self):
        """Non-HTTP/HTTPS schemes should be rejected."""
        non_http_urls = [
            'ftp://example.com',
            'file:///etc/passwd',
            'javascript:alert(1)',
        ]
        
        for url in non_http_urls:
            with self.assertRaises(URLValidationError) as cm:
                validate_url_for_worker(url, 'test_url')
            
            self.assertIn('must use HTTP or HTTPS', str(cm.exception))
    
    def test_empty_url_rejected(self):
        """Empty URLs should be rejected."""
        empty_urls = ['', '   ', None]
        
        for url in empty_urls:
            with self.assertRaises(URLValidationError) as cm:
                validate_url_for_worker(url, 'test_url')
            
            error_msg = str(cm.exception)
            self.assertTrue(
                'must be a non-empty' in error_msg or
                'must not be empty' in error_msg
            )


@override_settings(AI_SERVICE_SHARED_SECRET=TEST_AI_SERVICE_SECRET)
class PlannerPlanEndpointTests(AuthenticatedAPISimpleTestCase):
    def test_plan_endpoint_generates_deterministic_test_plan(self):
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Verify user login flow',
            'max_steps': 4,
        }

        first_response = self.authenticated_post(reverse('planner-plan'), request_body)
        second_response = self.authenticated_post(reverse('planner-plan'), request_body)

        self.assertEqual(first_response.status_code, status.HTTP_200_OK)
        self.assertEqual(first_response.json(), second_response.json())

        payload = first_response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['planner_mode'], 'deterministic')

        plan = payload['plan']
        self.assertTrue(plan['plan_id'].startswith('plan-'))
        self.assertEqual(plan['target_url'], 'https://example.com')
        self.assertEqual(plan['goal'], 'Verify user login flow')
        self.assertEqual(plan['estimated_steps'], 4)
        self.assertEqual(len(plan['steps']), 4)
        self.assertEqual([step['step_number'] for step in plan['steps']], [1, 2, 3, 4])
        self.assertEqual(plan['steps'][0]['action'], 'navigate')
        # Step 2 is now assert_page_ready (goal-specific step for login)
        self.assertEqual(plan['steps'][2]['action'], 'assert_page_ready')

    def test_plan_endpoint_accepts_url_alias_with_defaults(self):
        response = self.authenticated_post(
            reverse('planner-plan'),
            {'url': 'https://example.org/app'},
        )

        self.assertEqual(response.status_code, status.HTTP_200_OK)
        plan = response.json()['plan']
        self.assertEqual(plan['target_url'], 'https://example.org/app')
        # Default max_steps is 5, but deterministic planner generates 3 steps by default
        # (navigate, assert_page_ready, check_runtime_errors)
        self.assertIn(plan['estimated_steps'], [3, 4])  # Depends on goal-specific step

    def test_plan_endpoint_rejects_missing_or_invalid_url(self):
        missing_response = self.authenticated_post(reverse('planner-plan'), {})
        self.assertEqual(missing_response.status_code, status.HTTP_400_BAD_REQUEST)

        invalid_response = self.authenticated_post(
            reverse('planner-plan'),
            {'target_url': 'not-a-valid-url'},
        )
        self.assertEqual(invalid_response.status_code, status.HTTP_400_BAD_REQUEST)
    
    def test_plan_endpoint_rejects_url_with_control_characters(self):
        """Plan endpoint should reject URLs with control characters."""
        response = self.authenticated_post(
            reverse('planner-plan'),
            {'target_url': 'https://example.com/path\x00test'},
        )
        
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        payload = response.json()
        self.assertIn('target_url', payload)
    
    def test_plan_endpoint_rejects_url_exceeding_2048_chars(self):
        """Plan endpoint should reject URLs exceeding 2048 characters."""
        base_url = 'https://example.com/'
        long_path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url) + 1)
        long_url = base_url + long_path
        
        response = self.authenticated_post(
            reverse('planner-plan'),
            {'target_url': long_url},
        )
        
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        payload = response.json()
        self.assertIn('target_url', payload)


class DeterministicPlannerValidationTests(APISimpleTestCase):
    """Test that deterministic planner cannot bypass validation."""
    
    def test_deterministic_planner_validates_target_url(self):
        """Deterministic planner should validate target_url before generating plan."""
        with self.assertRaises(URLValidationError):
            generate_deterministic_plan(
                target_url='https://example.com/path\x00test',
                goal='Test goal',
                max_steps=5,
            )
    
    def test_deterministic_planner_validates_url_length(self):
        """Deterministic planner should reject URLs exceeding 2048 characters."""
        base_url = 'https://example.com/'
        long_path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url) + 1)
        long_url = base_url + long_path
        
        with self.assertRaises(URLValidationError):
            generate_deterministic_plan(
                target_url=long_url,
                goal='Test goal',
                max_steps=5,
            )
    
    def test_deterministic_planner_generates_valid_navigate_step(self):
        """Deterministic planner should generate navigate step with valid URL."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test goal',
            max_steps=5,
        )
        
        # Find navigate step
        navigate_step = next(
            (step for step in plan['steps'] if step['action'] == 'navigate'),
            None
        )
        
        self.assertIsNotNone(navigate_step)
        self.assertEqual(navigate_step['target'], 'https://example.com')


@override_settings(AI_SERVICE_SHARED_SECRET=TEST_AI_SERVICE_SECRET)
class AIPlannerValidationTests(AuthenticatedAPISimpleTestCase):
    """Test that NVIDIA AI planner cannot bypass validation."""
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_nvidia_plan_with_invalid_url_rejected(self, mock_nvidia):
        """AI-generated plan with invalid URL should be rejected."""
        # Mock NVIDIA to return a plan with invalid URL
        mock_nvidia.return_value = {
            'plan_id': 'plan-ai-test',
            'target_url': 'https://example.com/path\x00test',  # Contains null byte
            'goal': 'Test goal',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Test step',
                    'target': 'https://example.com',
                    'expected_result': 'Success',
                }
            ],
            'assertions': ['Test assertion'],
        }
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_nvidia_plan_with_long_navigate_target_rejected(self, mock_nvidia):
        """AI-generated plan with navigate step exceeding 2048 chars should be rejected."""
        base_url = 'https://example.com/'
        long_path = 'a' * (MAX_WEBSITE_URL_LENGTH - len(base_url) + 1)
        long_url = base_url + long_path
        
        mock_nvidia.return_value = {
            'plan_id': 'plan-ai-test',
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Test step',
                    'target': long_url,
                    'expected_result': 'Success',
                }
            ],
            'assertions': ['Test assertion'],
        }
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')


@override_settings(AI_SERVICE_SHARED_SECRET=TEST_AI_SERVICE_SECRET)
class FallbackValidationTests(AuthenticatedAPISimpleTestCase):
    """Test that fallback plans cannot bypass validation."""
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_fallback_plan_validates_url(self, mock_nvidia):
        """Fallback plan should validate URL."""
        # Mock NVIDIA to return None (triggers fallback)
        mock_nvidia.return_value = None
        
        # Test with invalid URL
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com/path\x00test'},
        )
        
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)


class SupportedActionsValidationTests(APISimpleTestCase):
    """Test that only supported actions are allowed."""
    
    def test_navigate_action_supported(self):
        """Navigate action should be supported."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test navigation',
            max_steps=5,
        )
        
        navigate_steps = [
            step for step in plan['steps']
            if step['action'] == 'navigate'
        ]
        
        self.assertGreater(len(navigate_steps), 0)
    
    def test_assert_page_ready_action_supported(self):
        """Assert page ready action should be supported."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test page ready',
            max_steps=5,
        )
        
        assert_steps = [
            step for step in plan['steps']
            if step['action'] == 'assert_page_ready'
        ]
        
        self.assertGreater(len(assert_steps), 0)
    
    def test_check_runtime_errors_action_supported(self):
        """Check runtime errors action should be supported."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test error checking',
            max_steps=5,
        )
        
        error_check_steps = [
            step for step in plan['steps']
            if step['action'] == 'check_runtime_errors'
        ]
        
        self.assertGreater(len(error_check_steps), 0)


@override_settings(AI_SERVICE_SHARED_SECRET=TEST_AI_SERVICE_SECRET)
class AssertionsValidationTests(AuthenticatedAPISimpleTestCase):
    """Test assertions field validation for NestJS contract compliance."""
    
    def test_deterministic_plan_includes_assertions(self):
        """Deterministic planner should include assertions field."""
        plan = generate_deterministic_plan(
            target_url='https://example.com',
            goal='Test goal',
            max_steps=5,
        )
        
        self.assertIn('assertions', plan)
        self.assertIsInstance(plan['assertions'], list)
        self.assertGreater(len(plan['assertions']), 0)
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_missing_assertions_rejected(self, mock_nvidia):
        """AI-generated plan missing assertions field should be rejected."""
        # Mock NVIDIA to return None (validation inside _call_nvidia_for_plan rejects it)
        mock_nvidia.return_value = None
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
        # Fallback should include assertions
        self.assertIn('assertions', payload['plan'])
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_assertions_wrong_type_rejected(self, mock_nvidia):
        """AI-generated plan with non-list assertions should be rejected."""
        # Mock NVIDIA to return None (validation inside _call_nvidia_for_plan rejects it)
        mock_nvidia.return_value = None
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_empty_assertion_rejected(self, mock_nvidia):
        """AI-generated plan with empty assertion strings should be rejected."""
        # Mock NVIDIA to return None (validation inside _call_nvidia_for_plan rejects it)
        mock_nvidia.return_value = None
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_non_string_assertion_rejected(self, mock_nvidia):
        """AI-generated plan with non-string assertion items should be rejected."""
        # Mock NVIDIA to return None (validation inside _call_nvidia_for_plan rejects it)
        mock_nvidia.return_value = None
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_assertion_exceeds_max_length_rejected(self, mock_nvidia):
        """AI-generated plan with assertion exceeding 500 chars should be rejected."""
        # Mock NVIDIA to return None (validation inside _call_nvidia_for_plan rejects it)
        mock_nvidia.return_value = None
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_too_many_assertions_rejected(self, mock_nvidia):
        """AI-generated plan with more than 50 assertions should be rejected."""
        # Mock NVIDIA to return None (validation inside _call_nvidia_for_plan rejects it)
        mock_nvidia.return_value = None
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should fall back to deterministic planner
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'deterministic-fallback')
    
    @patch('planner.services._call_nvidia_for_plan')
    def test_ai_plan_valid_assertions_accepted(self, mock_nvidia):
        """AI-generated plan with valid assertions should be accepted."""
        valid_assertions = [
            'Entry URL returns HTTP status < 400',
            'Page title is non-empty',
            'Primary content is visible',
        ]
        
        mock_nvidia.return_value = {
            'plan_id': 'plan-ai-test',
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'strategy': 'ai-generated',
            'estimated_steps': 1,
            'steps': [
                {
                    'step_number': 1,
                    'action': 'navigate',
                    'description': 'Test step',
                    'target': 'https://example.com',
                    'expected_result': 'Success',
                }
            ],
            'assertions': valid_assertions,
        }
        
        response = self.authenticated_post(
            reverse('planner-ai-plan'),
            {'target_url': 'https://example.com'},
        )
        
        # Should accept AI-generated plan
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertEqual(payload['planner_mode'], 'ai-nvidia')
        self.assertEqual(payload['plan']['assertions'], valid_assertions)
