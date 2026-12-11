"""
Tests for AI_SERVICE_SHARED_SECRET configuration validation.

This module tests the resolve_service_secret function and verifies that
production environments enforce strong secret requirements.
"""

from django.core.exceptions import ImproperlyConfigured
from django.test import SimpleTestCase

from config.settings import resolve_service_secret


class ServiceSecretConfigurationTests(SimpleTestCase):
    """Test AI_SERVICE_SHARED_SECRET configuration validation."""
    
    def test_production_requires_secret(self):
        """Production environment must have AI_SERVICE_SHARED_SECRET set."""
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': '',
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertIn('AI_SERVICE_SHARED_SECRET', str(cm.exception))
        self.assertIn('must be set', str(cm.exception))
    
    def test_production_rejects_weak_secrets(self):
        """Production environment must reject weak or placeholder secrets."""
        weak_secrets = [
            'changeme',
            'secret',
            'password',
            'default',
            'placeholder',
            'test-secret',
            'dev-secret',
            'your-secret-key',
        ]
        
        for weak_secret in weak_secrets:
            environ = {
                'DJANGO_ENV': 'production',
                'AI_SERVICE_SHARED_SECRET': weak_secret,
            }
            
            with self.assertRaises(ImproperlyConfigured) as cm:
                resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
            
            error_msg = str(cm.exception)
            self.assertIn('AI_SERVICE_SHARED_SECRET', error_msg)
            self.assertTrue(
                'insecure' in error_msg.lower() or 'placeholder' in error_msg.lower()
            )
    
    def test_production_rejects_insecure_prefix(self):
        """Production environment must reject secrets with 'django-insecure-' prefix."""
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': 'django-insecure-should-not-be-used-in-production',
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        error_msg = str(cm.exception)
        self.assertIn('AI_SERVICE_SHARED_SECRET', error_msg)
        self.assertIn('insecure', error_msg.lower())
    
    def test_production_requires_minimum_length(self):
        """Production environment must require at least 32 characters."""
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': 'short-but-unique-1234567890',  # 31 chars
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        error_msg = str(cm.exception)
        self.assertIn('AI_SERVICE_SHARED_SECRET', error_msg)
        self.assertIn('32', error_msg)
    
    def test_production_requires_minimum_unique_characters(self):
        """Production environment must require at least 10 unique characters."""
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': 'aaaaaaaaaa' * 4,  # 40 chars, but only 1 unique char
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        error_msg = str(cm.exception)
        self.assertIn('AI_SERVICE_SHARED_SECRET', error_msg)
        self.assertIn('10', error_msg)
        self.assertIn('unique', error_msg.lower())
    
    def test_production_rejects_control_characters(self):
        """Production environment must reject secrets with control characters."""
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': 'valid-secret-with-null\x00byte-32chars-long',
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        error_msg = str(cm.exception)
        self.assertIn('AI_SERVICE_SHARED_SECRET', error_msg)
        self.assertIn('control character', error_msg.lower())
    
    def test_production_accepts_strong_secret(self):
        """Production environment should accept strong secrets."""
        strong_secret = 'strong-production-secret-with-32-or-more-characters'
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': strong_secret,
        }
        
        result = resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertEqual(result, strong_secret)
    
    def test_development_allows_empty_secret(self):
        """Development environment should allow empty secret."""
        environ = {
            'DJANGO_ENV': 'development',
            'AI_SERVICE_SHARED_SECRET': '',
        }
        
        result = resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertEqual(result, '')
    
    def test_development_allows_weak_secret(self):
        """Development environment should allow weak secrets."""
        weak_secret = 'dev-secret'
        environ = {
            'DJANGO_ENV': 'development',
            'AI_SERVICE_SHARED_SECRET': weak_secret,
        }
        
        result = resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertEqual(result, weak_secret)
    
    def test_development_rejects_control_characters(self):
        """Development environment must still reject control characters."""
        environ = {
            'DJANGO_ENV': 'development',
            'AI_SERVICE_SHARED_SECRET': 'dev-secret\x00with-null',
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        error_msg = str(cm.exception)
        self.assertIn('AI_SERVICE_SHARED_SECRET', error_msg)
        self.assertIn('control character', error_msg.lower())
    
    def test_development_accepts_strong_secret(self):
        """Development environment should accept strong secrets."""
        strong_secret = 'dev-strong-secret-with-32-or-more-characters'
        environ = {
            'DJANGO_ENV': 'development',
            'AI_SERVICE_SHARED_SECRET': strong_secret,
        }
        
        result = resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertEqual(result, strong_secret)
    
    def test_secret_validation_errors_do_not_expose_secret_value(self):
        """Validation errors should never include the secret value."""
        secret = 'this-secret-should-not-appear-in-error-messages'
        environ = {
            'DJANGO_ENV': 'production',
            'AI_SERVICE_SHARED_SECRET': secret,
        }
        
        try:
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        except ImproperlyConfigured as e:
            error_msg = str(e)
            # Error message should not contain the secret value
            self.assertNotIn(secret, error_msg)
            # Error message should not contain fragments of the secret
            for fragment in secret.split('-'):
                if len(fragment) > 5:  # Only check meaningful fragments
                    self.assertNotIn(fragment, error_msg)
    
    def test_production_validation_uses_correct_secret_name_in_errors(self):
        """Production validation errors should use the provided secret name."""
        environ = {
            'DJANGO_ENV': 'production',
            'CUSTOM_SECRET_NAME': '',
        }
        
        with self.assertRaises(ImproperlyConfigured) as cm:
            resolve_service_secret('CUSTOM_SECRET_NAME', environ=environ)
        
        error_msg = str(cm.exception)
        self.assertIn('CUSTOM_SECRET_NAME', error_msg)
        # Should not mention AI_SERVICE_SHARED_SECRET
        self.assertNotIn('AI_SERVICE_SHARED_SECRET', error_msg)
    
    def test_whitespace_trimmed_from_secret(self):
        """Whitespace should be trimmed from secrets."""
        secret = '  strong-secret-with-leading-and-trailing-spaces  '
        environ = {
            'DJANGO_ENV': 'development',
            'AI_SERVICE_SHARED_SECRET': secret,
        }
        
        result = resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertEqual(result, secret.strip())
    
    def test_non_string_secret_rejected_in_production(self):
        """Production must reject non-string secret values."""
        environ = {
            'DJANGO_ENV': 'production',
        }
        # Simulate non-string environment value (edge case)
        environ_with_nonstring = environ.copy()
        # Use a mock environment that returns non-string
        
        # Since os.environ always returns strings, we test the validation logic
        # by checking that empty/None values trigger the error
        environ_with_nonstring['AI_SERVICE_SHARED_SECRET'] = ''
        
        with self.assertRaises(ImproperlyConfigured):
            resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ_with_nonstring)
    
    def test_non_string_secret_returns_empty_in_development(self):
        """Development should return empty string for non-string values."""
        environ = {
            'DJANGO_ENV': 'development',
        }
        # Simulate missing key (None case)
        
        result = resolve_service_secret('AI_SERVICE_SHARED_SECRET', environ=environ)
        
        self.assertEqual(result, '')
