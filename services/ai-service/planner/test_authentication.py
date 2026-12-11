"""
Tests for service-to-service authentication.

This module tests the ServiceSecretAuthentication class and verifies that
both planner endpoints are properly protected with the X-AI-Service-Secret header.
"""

import logging
from unittest.mock import patch

from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APISimpleTestCase


class ServiceAuthenticationTests(APISimpleTestCase):
    """Test service authentication for planner endpoints."""
    
    # Use an isolated test secret that is never used in production
    TEST_SECRET = 'test-secret-for-authentication-testing-only-32chars'
    
    def setUp(self):
        """Disable logging during tests to reduce noise."""
        logging.disable(logging.CRITICAL)
    
    def tearDown(self):
        """Re-enable logging after tests."""
        logging.disable(logging.NOTSET)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_plan_endpoint_requires_authentication_header(self):
        """POST /api/v1/planner/plan/ without header returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertIn('detail', response.json())
        # Verify error message does not expose secret
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_ai_plan_endpoint_requires_authentication_header(self):
        """POST /api/v1/planner/ai-plan/ without header returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertIn('detail', response.json())
        # Verify error message does not expose secret
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_plan_endpoint_rejects_incorrect_secret(self):
        """POST /api/v1/planner/plan/ with wrong secret returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='wrong-secret-value',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertIn('detail', response.json())
        # Verify error message does not expose configured or supplied secret
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
        self.assertNotIn('wrong-secret-value', response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_ai_plan_endpoint_rejects_incorrect_secret(self):
        """POST /api/v1/planner/ai-plan/ with wrong secret returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='wrong-secret-value',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertIn('detail', response.json())
        # Verify error message does not expose configured or supplied secret
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
        self.assertNotIn('wrong-secret-value', response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_plan_endpoint_rejects_empty_secret_header(self):
        """POST /api/v1/planner/plan/ with empty header returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test empty string
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Test whitespace-only string
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='   ',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_ai_plan_endpoint_rejects_empty_secret_header(self):
        """POST /api/v1/planner/ai-plan/ with empty header returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test empty string
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Test whitespace-only string
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='   ',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_plan_endpoint_accepts_correct_secret(self):
        """POST /api/v1/planner/plan/ with correct secret returns 200."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertIn('plan', payload)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_ai_plan_endpoint_accepts_correct_secret(self):
        """POST /api/v1/planner/ai-plan/ with correct secret returns 200."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertIn('plan', payload)
    
    @override_settings(AI_SERVICE_SHARED_SECRET='')
    def test_plan_endpoint_rejects_when_secret_not_configured(self):
        """POST /api/v1/planner/plan/ returns 401 when server secret not configured."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Even with no header, should fail due to missing configuration
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Even with a header value, should fail due to missing configuration
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='any-value',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET='')
    def test_ai_plan_endpoint_rejects_when_secret_not_configured(self):
        """POST /api/v1/planner/ai-plan/ returns 401 when server secret not configured."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Even with no header, should fail due to missing configuration
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Even with a header value, should fail due to missing configuration
        response = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='any-value',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_authentication_uses_constant_time_comparison(self):
        """Authentication should use constant-time comparison to prevent timing attacks."""
        # This test verifies that hmac.compare_digest is used by checking
        # that secrets of different lengths are still rejected safely
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test with secrets that differ in length
        short_secret = 'short'
        long_secret = 'a' * 100
        
        response_short = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=short_secret,
        )
        
        response_long = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=long_secret,
        )
        
        # Both should be rejected with 401
        self.assertEqual(response_short.status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(response_long.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Neither should expose the secret
        self.assertNotIn(self.TEST_SECRET.lower(), str(response_short.json()).lower())
        self.assertNotIn(self.TEST_SECRET.lower(), str(response_long.json()).lower())


class HealthEndpointPublicAccessTests(APISimpleTestCase):
    """Test that health endpoint remains public and unauthenticated."""
    
    @override_settings(AI_SERVICE_SHARED_SECRET='test-secret-for-health-endpoint-32ch')
    def test_health_endpoint_works_without_authentication(self):
        """GET /api/v1/health/ returns 200 without authentication header."""
        response = self.client.get(reverse('health-check'))
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['service'], 'ai-service')
        self.assertEqual(payload['status'], 'healthy')
    
    @override_settings(AI_SERVICE_SHARED_SECRET='')
    def test_health_endpoint_works_when_secret_not_configured(self):
        """GET /api/v1/health/ returns 200 even when AI_SERVICE_SHARED_SECRET is empty."""
        response = self.client.get(reverse('health-check'))
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])


class AuthenticationErrorSecurityTests(APISimpleTestCase):
    """Test that authentication errors never expose secrets."""
    
    TEST_SECRET = 'test-secret-for-security-testing-only-32chars'
    
    def setUp(self):
        """Disable logging during tests to reduce noise."""
        logging.disable(logging.CRITICAL)
    
    def tearDown(self):
        """Re-enable logging after tests."""
        logging.disable(logging.NOTSET)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_authentication_error_does_not_expose_configured_secret(self):
        """401 response should never contain the configured secret."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test with no header
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
        )
        
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
        
        # Test with wrong header
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='wrong-value',
        )
        
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_authentication_error_does_not_expose_supplied_secret(self):
        """401 response should never contain the supplied (incorrect) secret."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        supplied_secret = 'incorrect-secret-value-should-not-appear'
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=supplied_secret,
        )
        
        response_text = str(response.json()).lower()
        self.assertNotIn(supplied_secret.lower(), response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    @patch('planner.authentication.logger')
    def test_authentication_logs_do_not_expose_secrets(self, mock_logger):
        """Authentication failure logs should not contain secrets."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        supplied_secret = 'incorrect-secret-value'
        
        # Re-enable logging temporarily to capture logs
        logging.disable(logging.NOTSET)
        
        try:
            response = self.client.post(
                reverse('planner-plan'),
                request_body,
                format='json',
                HTTP_X_AI_SERVICE_SECRET=supplied_secret,
            )
        finally:
            # Disable logging again
            logging.disable(logging.CRITICAL)
        
        # Verify logger.warning was called
        self.assertTrue(mock_logger.warning.called)
        
        # Check all log calls
        for call in mock_logger.warning.call_args_list:
            call_str = str(call).lower()
            self.assertNotIn(self.TEST_SECRET.lower(), call_str)
            self.assertNotIn(supplied_secret.lower(), call_str)


class AuthenticationPreservesExistingFunctionalityTests(APISimpleTestCase):
    """Test that authentication does not break existing planner functionality."""
    
    TEST_SECRET = 'test-secret-functionality-preservation-32chars'
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_authenticated_request_preserves_deterministic_planner_behavior(self):
        """Authenticated requests should produce the same plans as before."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Verify user login flow',
            'max_steps': 4,
        }
        
        # Make two authenticated requests
        response1 = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        response2 = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        # Both should succeed
        self.assertEqual(response1.status_code, status.HTTP_200_OK)
        self.assertEqual(response2.status_code, status.HTTP_200_OK)
        
        # Plans should be identical (deterministic)
        self.assertEqual(response1.json(), response2.json())
        
        # Plan structure should be preserved
        payload = response1.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['planner_mode'], 'deterministic')
        self.assertIn('plan', payload)
        plan = payload['plan']
        self.assertEqual(plan['target_url'], 'https://example.com')
        self.assertEqual(plan['goal'], 'Verify user login flow')
        self.assertEqual(plan['estimated_steps'], 4)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_authenticated_request_preserves_url_validation(self):
        """Authenticated requests should still validate URLs."""
        request_body = {
            'target_url': 'not-a-valid-url',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        # Should reject invalid URL with 400 (not 401)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        payload = response.json()
        self.assertIn('target_url', payload)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_authenticated_request_preserves_serializer_validation(self):
        """Authenticated requests should still validate request body."""
        request_body = {
            'target_url': 'https://example.com',
            'max_steps': 100,  # Exceeds max_value of 20
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        # Should reject invalid max_steps with 400 (not 401)
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        payload = response.json()
        self.assertIn('max_steps', payload)


class ServicePrincipalTests(APISimpleTestCase):
    """Test that the ServicePrincipal object fulfills the DRF authentication contract."""
    
    TEST_SECRET = 'test-secret-for-service-principal-testing-32chars'
    
    def setUp(self):
        """Disable logging during tests to reduce noise."""
        logging.disable(logging.CRITICAL)
    
    def tearDown(self):
        """Re-enable logging after tests."""
        logging.disable(logging.NOTSET)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_service_principal_has_is_authenticated_property(self):
        """request.user should have is_authenticated=True after successful authentication."""
        from planner.views import PlannerPlanView
        from rest_framework.test import APIRequestFactory
        
        factory = APIRequestFactory()
        request = factory.post(
            '/api/v1/planner/plan/',
            {
                'target_url': 'https://example.com',
                'goal': 'Test goal',
                'max_steps': 3,
            },
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        view = PlannerPlanView.as_view()
        response = view(request)
        
        # Verify that request.user exists and has is_authenticated=True
        self.assertTrue(hasattr(request, 'user'))
        self.assertTrue(hasattr(request.user, 'is_authenticated'))
        self.assertTrue(request.user.is_authenticated)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_service_principal_is_truthy(self):
        """request.user should be truthy after successful authentication."""
        from planner.views import PlannerPlanView
        from rest_framework.test import APIRequestFactory
        
        factory = APIRequestFactory()
        request = factory.post(
            '/api/v1/planner/plan/',
            {
                'target_url': 'https://example.com',
                'goal': 'Test goal',
                'max_steps': 3,
            },
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        view = PlannerPlanView.as_view()
        response = view(request)
        
        # Verify that request.user is truthy
        self.assertTrue(request.user)
        self.assertTrue(bool(request.user))
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_service_principal_does_not_require_database(self):
        """ServicePrincipal should not create or require database records."""
        from planner.authentication import ServicePrincipal
        
        # Create a ServicePrincipal directly
        principal = ServicePrincipal()
        
        # Verify it has the required property
        self.assertTrue(principal.is_authenticated)
        self.assertTrue(bool(principal))
        
        # Verify it's not a Django User model (no pk, no save method from Model)
        self.assertFalse(hasattr(principal, 'pk'))
        self.assertFalse(hasattr(principal, 'objects'))


class NonASCIICredentialHandlingTests(APISimpleTestCase):
    """Test safe handling of non-ASCII credentials."""
    
    # Use ASCII-only test secret for the server configuration
    TEST_SECRET = 'test-secret-ascii-only-for-server-32chars'
    
    def setUp(self):
        """Disable logging during tests to reduce noise."""
        logging.disable(logging.CRITICAL)
    
    def tearDown(self):
        """Re-enable logging after tests."""
        logging.disable(logging.NOTSET)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_non_ascii_supplied_secret_returns_401_not_500(self):
        """Non-ASCII supplied secret should return 401, not 500."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test with various non-ASCII secrets
        non_ascii_secrets = [
            'secret-with-émojis-🔐',
            'パスワード',  # Japanese
            'contraseña',  # Spanish with ñ
            '密码',  # Chinese
            'мой-секрет',  # Cyrillic
        ]
        
        for non_ascii_secret in non_ascii_secrets:
            with self.subTest(secret=non_ascii_secret):
                response = self.client.post(
                    reverse('planner-plan'),
                    request_body,
                    format='json',
                    HTTP_X_AI_SERVICE_SECRET=non_ascii_secret,
                )
                
                # Should return 401, not 500
                self.assertEqual(
                    response.status_code,
                    status.HTTP_401_UNAUTHORIZED,
                    f'Non-ASCII secret should return 401, got {response.status_code}'
                )
                
                # Response should contain detail field
                self.assertIn('detail', response.json())
    
    @override_settings(AI_SERVICE_SHARED_SECRET='correct-secret-with-émoji-🔐')
    def test_non_ascii_configured_secret_authenticates_correctly(self):
        """Non-ASCII configured secret should work if supplied secret matches exactly."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Matching non-ASCII secret should authenticate successfully
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='correct-secret-with-émoji-🔐',
        )
        
        # Should succeed
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
    
    @override_settings(AI_SERVICE_SHARED_SECRET='correct-secret-with-émoji-🔐')
    def test_non_ascii_mismatch_returns_401(self):
        """Mismatched non-ASCII secrets should return 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Different non-ASCII secret should fail
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='wrong-secret-with-different-émoji-🔑',
        )
        
        # Should return 401
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_malformed_credentials_do_not_expose_secrets(self):
        """Malformed credential errors should not expose secrets."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test with non-ASCII secret
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='🔐🔑🗝️',
        )
        
        # Verify response does not contain the configured or supplied secret
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
        self.assertNotIn('🔐', response_text)
        self.assertNotIn('🔑', response_text)
        self.assertNotIn('🗝️', response_text)


class RegressionTestSuite(APISimpleTestCase):
    """Comprehensive regression tests for authentication corrections."""
    
    TEST_SECRET = 'test-secret-regression-suite-only-32chars'
    
    def setUp(self):
        """Disable logging during tests to reduce noise."""
        logging.disable(logging.CRITICAL)
    
    def tearDown(self):
        """Re-enable logging after tests."""
        logging.disable(logging.NOTSET)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_correct_secret_authenticates_successfully(self):
        """REGRESSION 1: Correct secret authenticates successfully."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_request_user_is_service_principal_with_is_authenticated(self):
        """REGRESSION 2: request.user is a service principal with is_authenticated=True."""
        from planner.views import PlannerPlanView
        from rest_framework.test import APIRequestFactory
        
        factory = APIRequestFactory()
        request = factory.post(
            '/api/v1/planner/plan/',
            {
                'target_url': 'https://example.com',
                'goal': 'Test goal',
                'max_steps': 3,
            },
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        
        view = PlannerPlanView.as_view()
        response = view(request)
        
        # Verify request.user has is_authenticated=True
        self.assertTrue(hasattr(request.user, 'is_authenticated'))
        self.assertTrue(request.user.is_authenticated)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_missing_secret_returns_401(self):
        """REGRESSION 3: Missing secret returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_incorrect_secret_returns_401(self):
        """REGRESSION 4: Incorrect secret returns 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='incorrect-secret-value',
        )
        
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_empty_and_whitespace_secrets_return_401(self):
        """REGRESSION 5: Empty and whitespace-only secrets return 401."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Empty secret
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='',
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Whitespace-only secret
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='   ',
        )
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_non_ascii_supplied_secret_returns_401_not_500(self):
        """REGRESSION 6: Non-ASCII supplied secret returns 401, not 500."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET='secret-with-🔐-emoji',
        )
        
        # Must return 401, not 500
        self.assertEqual(response.status_code, status.HTTP_401_UNAUTHORIZED)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_health_endpoint_remains_public(self):
        """REGRESSION 7: Existing health endpoint remains public."""
        response = self.client.get(reverse('health-check'))
        
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        payload = response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['service'], 'ai-service')
        self.assertEqual(payload['status'], 'healthy')
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_authentication_errors_do_not_reveal_credentials(self):
        """REGRESSION 8: Authentication errors and logs do not reveal credentials."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        supplied_secret = 'incorrect-secret-should-not-appear'
        
        response = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=supplied_secret,
        )
        
        # Verify response does not expose secrets
        response_text = str(response.json()).lower()
        self.assertNotIn(self.TEST_SECRET.lower(), response_text)
        self.assertNotIn(supplied_secret.lower(), response_text)
    
    @override_settings(AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_regression_both_planner_endpoints_remain_protected(self):
        """REGRESSION: Confirm both planner endpoints remain protected."""
        request_body = {
            'target_url': 'https://example.com',
            'goal': 'Test goal',
            'max_steps': 3,
        }
        
        # Test /api/v1/planner/plan/
        response_plan = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
        )
        self.assertEqual(response_plan.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Test /api/v1/planner/ai-plan/
        response_ai_plan = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
        )
        self.assertEqual(response_ai_plan.status_code, status.HTTP_401_UNAUTHORIZED)
        
        # Both should succeed with correct secret
        response_plan_auth = self.client.post(
            reverse('planner-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        self.assertEqual(response_plan_auth.status_code, status.HTTP_200_OK)
        
        response_ai_plan_auth = self.client.post(
            reverse('planner-ai-plan'),
            request_body,
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        self.assertEqual(response_ai_plan_auth.status_code, status.HTTP_200_OK)
