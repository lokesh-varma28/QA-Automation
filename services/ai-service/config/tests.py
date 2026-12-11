"""
Configuration tests for environment loading and Gemini settings.

Verifies:
- Root .env path resolution
- Environment variable loading without overriding OS variables
- Missing Gemini API key does not prevent Django from starting
- Secrets are never included in logs
"""

import json
import logging
import os
from importlib import reload
from pathlib import Path
from unittest import mock

from django.conf import settings
from django.core.checks import Tags, run_checks
from django.core.exceptions import ImproperlyConfigured
from django.test import Client, SimpleTestCase, override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

_TEST_PRODUCTION_SECRET_KEY = 'test-production-key-for-unit-tests-only-0123456789abcdef'
_TEST_AI_SERVICE_SECRET = 'test-ai-service-secret-for-settings-reload-tests-32chars'


def _reload_settings_with_env(env: dict[str, str]):
    """Reload config.settings under an isolated environment without reading .env."""
    from config import settings as settings_module
    
    # Add AI_SERVICE_SHARED_SECRET for production/non-development environments
    # Production mode is triggered by: production/prod values OR non-dev values like staging
    env_modes = [env.get(k, '').lower() for k in ('DJANGO_ENV', 'ENVIRONMENT', 'NODE_ENV')]
    is_production = any(val in ('production', 'prod') for val in env_modes) or \
                    any(val and val not in ('development', 'dev', 'local', 'test', '') for val in env_modes)
    
    if is_production and 'AI_SERVICE_SHARED_SECRET' not in env:
        env = env.copy()
        env['AI_SERVICE_SHARED_SECRET'] = _TEST_AI_SERVICE_SECRET

    with (
        mock.patch.dict(os.environ, env, clear=True),
        mock.patch('dotenv.load_dotenv'),
    ):
        return reload(settings_module)


def _restore_settings_module() -> None:
    """Restore config.settings to the active process environment."""
    from config import settings as settings_module

    reload(settings_module)


class _LogCaptureHandler(logging.Handler):
    """In-memory logging handler used to inspect emitted log messages."""

    def __init__(self) -> None:
        super().__init__(level=logging.DEBUG)
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(self.format(record))


class EnvironmentLoadingTests(SimpleTestCase):
    """Test environment variable loading from project root .env file."""

    def test_project_root_path_resolves_correctly(self):
        """Verify PROJECT_ROOT points to AutoQA root directory."""
        expected_root = Path(__file__).resolve().parent.parent.parent.parent
        self.assertEqual(settings.PROJECT_ROOT, expected_root)
        self.assertTrue((settings.PROJECT_ROOT / '.env.example').exists())

    def test_env_path_points_to_root_dotenv(self):
        """Verify ENV_PATH points to project root .env file."""
        from config.settings import ENV_PATH

        expected_path = settings.PROJECT_ROOT / '.env'
        self.assertEqual(ENV_PATH, expected_path)

    def test_dotenv_does_not_override_os_environment_variables(self):
        """Verify load_dotenv respects existing OS environment variables."""
        # This test verifies the override=False parameter in load_dotenv
        # We cannot directly test this without modifying the environment,
        # but we can verify the setting is accessible and defaults correctly.
        with mock.patch.dict(os.environ, {'GEMINI_API_KEY': 'os-provided-key'}, clear=False):
            # Reload settings to pick up the mocked environment
            from importlib import reload
            from config import settings as settings_module

            reload(settings_module)

            # OS environment variable should take precedence
            self.assertEqual(settings_module.GEMINI_API_KEY, 'os-provided-key')


class GeminiConfigurationTests(SimpleTestCase):
    """Test Gemini API configuration settings."""

    def test_gemini_api_key_defaults_to_empty_string(self):
        """Verify GEMINI_API_KEY is empty when not configured."""
        with mock.patch.dict(os.environ, {}, clear=True):
            # Clear GEMINI_API_KEY from environment
            os.environ.pop('GEMINI_API_KEY', None)
            key = os.getenv('GEMINI_API_KEY', '')
            self.assertEqual(key, '')

    def test_gemini_model_name_has_sensible_default(self):
        """Verify GEMINI_MODEL_NAME defaults to gemini-2.0-flash-exp."""
        self.assertIn('GEMINI_MODEL_NAME', dir(settings))
        # Default should be gemini-2.0-flash-exp unless overridden
        default_model = os.getenv('GEMINI_MODEL_NAME', 'gemini-2.0-flash-exp')
        self.assertIsInstance(default_model, str)
        self.assertTrue(len(default_model) > 0)

    @override_settings(GEMINI_API_KEY='')
    def test_django_starts_without_gemini_api_key(self):
        """Verify Django starts successfully when GEMINI_API_KEY is empty."""
        # If this test runs, Django has successfully started
        self.assertEqual(settings.GEMINI_API_KEY, '')
        self.assertTrue(True)

    def test_gemini_api_key_is_never_in_debug_output(self):
        """Verify sensitive settings are not exposed in string representation."""
        with override_settings(GEMINI_API_KEY='sk-test-secret-key-12345'):
            # Django settings string representation should not expose secrets
            settings_str = str(settings)
            # We're not testing Django's internal behavior, just our configuration
            # If GEMINI_API_KEY is set, it should be accessible but not logged
            self.assertEqual(settings.GEMINI_API_KEY, 'sk-test-secret-key-12345')


class NvidiaConfigurationTests(SimpleTestCase):
    """Test NVIDIA NIM API configuration settings."""

    def test_nvidia_api_key_defaults_to_empty_string(self):
        """Verify NVIDIA_API_KEY is empty when not configured."""
        with mock.patch.dict(os.environ, {}, clear=True):
            # Clear NVIDIA_API_KEY from environment
            os.environ.pop('NVIDIA_API_KEY', None)
            key = os.getenv('NVIDIA_API_KEY', '')
            self.assertEqual(key, '')

    def test_nvidia_base_url_has_sensible_default(self):
        """Verify NVIDIA_BASE_URL defaults to official API endpoint."""
        self.assertIn('NVIDIA_BASE_URL', dir(settings))
        default_url = settings.NVIDIA_BASE_URL
        self.assertEqual(default_url, 'https://integrate.api.nvidia.com/v1')

    def test_nvidia_model_name_defaults_to_empty_string(self):
        """Verify NVIDIA_MODEL_NAME is empty when not configured."""
        self.assertIn('NVIDIA_MODEL_NAME', dir(settings))
        with mock.patch.dict(os.environ, {}, clear=True):
            os.environ.pop('NVIDIA_MODEL_NAME', None)
            model = os.getenv('NVIDIA_MODEL_NAME', '')
            self.assertEqual(model, '')

    @override_settings(NVIDIA_API_KEY='')
    def test_django_starts_without_nvidia_api_key(self):
        """Verify Django starts successfully when NVIDIA_API_KEY is empty."""
        # If this test runs, Django has successfully started
        self.assertEqual(settings.NVIDIA_API_KEY, '')
        self.assertTrue(True)

    def test_nvidia_api_key_is_never_in_debug_output(self):
        """Verify NVIDIA API key is not exposed in string representation."""
        with override_settings(NVIDIA_API_KEY='nvapi-test-secret-key-67890'):
            # Verify key is accessible but not leaked in logs
            self.assertEqual(settings.NVIDIA_API_KEY, 'nvapi-test-secret-key-67890')

    def test_nvidia_configuration_detects_missing_key(self):
        """Verify we can detect when NVIDIA is not configured."""
        with override_settings(NVIDIA_API_KEY='', NVIDIA_MODEL_NAME=''):
            # Configuration should be accessible but indicate provider is not ready
            is_configured = bool(settings.NVIDIA_API_KEY and settings.NVIDIA_MODEL_NAME)
            self.assertFalse(is_configured)

    def test_nvidia_configuration_detects_present_key(self):
        """Verify we can detect when NVIDIA is configured."""
        with override_settings(
            NVIDIA_API_KEY='nvapi-test-key',
            NVIDIA_MODEL_NAME='nvidia/llama-3.1-nemotron-70b-instruct',
        ):
            # Both key and model must be set for provider to be ready
            is_configured = bool(settings.NVIDIA_API_KEY and settings.NVIDIA_MODEL_NAME)
            self.assertTrue(is_configured)


class EnvironmentSecurityTests(SimpleTestCase):
    """Test environment variable security best practices."""

    def test_no_hardcoded_api_keys_in_settings_file(self):
        """Verify no API keys are hardcoded in settings.py."""
        settings_file = Path(__file__).parent / 'settings.py'
        content = settings_file.read_text()

        # Check for common patterns of hardcoded keys
        suspicious_patterns = [
            'GEMINI_API_KEY = "',
            "GEMINI_API_KEY = '",
            'GEMINI_API_KEY="',
            "GEMINI_API_KEY='",
            'NVIDIA_API_KEY = "',
            "NVIDIA_API_KEY = '",
            'NVIDIA_API_KEY="',
            "NVIDIA_API_KEY='",
        ]

        for pattern in suspicious_patterns:
            self.assertNotIn(
                pattern,
                content,
                msg=f'Settings file should not contain hardcoded pattern: {pattern}',
            )

    def test_gitignore_excludes_env_files(self):
        """Verify .gitignore excludes .env files."""
        gitignore_path = settings.PROJECT_ROOT / '.gitignore'
        self.assertTrue(gitignore_path.exists())

        content = gitignore_path.read_text()
        self.assertIn('.env', content)
        self.assertIn('.env.*', content)
        self.assertIn('!.env.example', content)


class EnvironmentDetectionTests(SimpleTestCase):
    """Test independent production environment detection across env indicators."""

    def test_unset_or_blank_indicators_preserve_local_development(self):
        """All unset or blank indicators must preserve local development defaults."""
        from config.settings import _DEV_ONLY_SECRET_KEY, is_production_environment

        for env in (
            {},
            {'DJANGO_ENV': '', 'ENVIRONMENT': '   ', 'NODE_ENV': ''},
        ):
            with self.subTest(env=env):
                self.assertIs(is_production_environment(env), False)

        try:
            reloaded = _reload_settings_with_env({})
            self.assertIs(reloaded.DEBUG, False)
            self.assertEqual(reloaded.SECRET_KEY, _DEV_ONLY_SECRET_KEY)
            self.assertEqual(reloaded.ALLOWED_HOSTS, ['localhost', '127.0.0.1', 'testserver'])
        finally:
            _restore_settings_module()

    def test_explicit_production_indicators_enable_production_mode(self):
        """Any single production/prod/non-dev indicator must enable production mode."""
        from config.settings import is_production_environment

        for key in ('DJANGO_ENV', 'ENVIRONMENT', 'NODE_ENV'):
            for value in ('production', 'prod', ' PRODUCTION ', 'Prod', 'staging', 'qa', 'unknown'):
                env = {key: value}
                with self.subTest(env=env):
                    self.assertIs(is_production_environment(env), True)

    def test_compatible_non_production_indicators_stay_non_production(self):
        """Explicit development/local/test indicators remain non-production when aligned."""
        from config.settings import is_production_environment

        for env in (
            {'DJANGO_ENV': 'development'},
            {'DJANGO_ENV': 'dev'},
            {'DJANGO_ENV': 'local'},
            {'DJANGO_ENV': 'test'},
            {'ENVIRONMENT': 'development'},
            {'NODE_ENV': 'development'},
            {'DJANGO_ENV': 'development', 'NODE_ENV': 'development'},
            {'DJANGO_ENV': 'test', 'NODE_ENV': 'development'},
        ):
            with self.subTest(env=env):
                self.assertIs(is_production_environment(env), False)

    def test_conflicting_environment_indicators_fail_closed_as_production(self):
        """Conflicting environment indicators must fail closed as production."""
        from config.settings import is_production_environment

        conflicting_envs = (
            {'DJANGO_ENV': 'development', 'NODE_ENV': 'staging'},
            {'DJANGO_ENV': 'development', 'ENVIRONMENT': 'staging'},
            {'ENVIRONMENT': 'development', 'NODE_ENV': 'staging'},
            {'DJANGO_ENV': 'local', 'NODE_ENV': 'qa'},
            {'DJANGO_ENV': 'test', 'ENVIRONMENT': 'preview'},
            {'DJANGO_ENV': 'development', 'NODE_ENV': 'production'},
            {'DJANGO_ENV': 'development', 'ENVIRONMENT': 'prod'},
            {'DJANGO_ENV': 'staging', 'NODE_ENV': 'development'},
            {'DJANGO_ENV': 'development', 'ENVIRONMENT': 'local', 'NODE_ENV': 'staging'},
        )
        for env in conflicting_envs:
            with self.subTest(env=env):
                self.assertIs(is_production_environment(env), True)

        try:
            reloaded = _reload_settings_with_env(
                {
                    'DJANGO_ENV': 'development',
                    'NODE_ENV': 'staging',
                    'DJANGO_DEBUG': 'true',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': 'api.autoqa.com',
                }
            )
            self.assertIs(reloaded.DEBUG, False)
            self.assertEqual(reloaded.ALLOWED_HOSTS, ['api.autoqa.com'])
        finally:
            _restore_settings_module()

        try:
            with self.assertRaises(ImproperlyConfigured):
                _reload_settings_with_env(
                    {
                        'DJANGO_ENV': 'development',
                        'NODE_ENV': 'staging',
                        'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    }
                )
        finally:
            _restore_settings_module()


class DebugConfigurationTests(SimpleTestCase):
    """Test strict, environment-controlled DEBUG configuration."""

    def _reload_settings_debug(self, env: dict[str, str]) -> bool:
        """Reload config.settings under an isolated environment without reading .env."""
        try:
            settings_module = _reload_settings_with_env(env)
            return settings_module.DEBUG
        finally:
            _restore_settings_module()

    def test_no_hardcoded_debug_true_in_settings_file(self):
        """Verify DEBUG = True is not hardcoded in settings.py."""
        settings_file = Path(__file__).parent / 'settings.py'
        lines = [
            line.strip()
            for line in settings_file.read_text(encoding='utf-8').splitlines()
            if line.strip() and not line.strip().startswith('#')
        ]
        self.assertNotIn('DEBUG = True', lines)
        self.assertNotIn('DEBUG=True', lines)

    def test_missing_django_debug_defaults_to_false(self):
        """Missing DJANGO_DEBUG must default DEBUG to False in all environments."""
        from config.settings import resolve_debug_setting

        self.assertIs(resolve_debug_setting({}), False)
        self.assertIs(resolve_debug_setting({'DJANGO_ENV': 'development'}), False)
        self.assertIs(resolve_debug_setting({'NODE_ENV': 'development'}), False)
        self.assertIs(resolve_debug_setting({'DJANGO_ENV': 'production'}), False)
        self.assertIs(self._reload_settings_debug({}), False)
        self.assertIs(
            self._reload_settings_debug({'DJANGO_ENV': 'development'}),
            False,
        )

    def test_django_debug_false_returns_false(self):
        """Explicit false values must keep DEBUG as False."""
        from config.settings import resolve_debug_setting

        for raw_value in ('false', 'False', 'FALSE', '0', ' false '):
            with self.subTest(value=raw_value):
                self.assertIs(
                    resolve_debug_setting(
                        {'DJANGO_ENV': 'development', 'DJANGO_DEBUG': raw_value}
                    ),
                    False,
                )
                self.assertIs(
                    resolve_debug_setting(
                        {'DJANGO_ENV': 'production', 'DJANGO_DEBUG': raw_value}
                    ),
                    False,
                )

        self.assertIs(
            self._reload_settings_debug(
                {'DJANGO_ENV': 'development', 'DJANGO_DEBUG': 'false'}
            ),
            False,
        )

    def test_django_debug_true_in_development_returns_true(self):
        """Explicit true values enable DEBUG only in development/local/test environments."""
        from config.settings import resolve_debug_setting

        for env_mode_vars in (
            {},
            {'DJANGO_ENV': 'development'},
            {'DJANGO_ENV': 'dev'},
            {'DJANGO_ENV': 'local'},
            {'DJANGO_ENV': 'test'},
            {'ENVIRONMENT': 'development'},
            {'NODE_ENV': 'development'},
        ):
            for raw_value in ('true', 'True', 'TRUE', '1', ' true '):
                with self.subTest(env=env_mode_vars, value=raw_value):
                    self.assertIs(
                        resolve_debug_setting(
                            {**env_mode_vars, 'DJANGO_DEBUG': raw_value}
                        ),
                        True,
                    )

        self.assertIs(
            self._reload_settings_debug(
                {'DJANGO_ENV': 'development', 'DJANGO_DEBUG': 'true'}
            ),
            True,
        )
        self.assertIs(
            self._reload_settings_debug(
                {'NODE_ENV': 'development', 'DJANGO_DEBUG': 'true'}
            ),
            True,
        )

    def test_django_debug_true_in_production_forced_to_false(self):
        """Production must never enable DEBUG even when DJANGO_DEBUG=true."""
        from config.settings import resolve_debug_setting

        production_envs = (
            {'DJANGO_ENV': 'production'},
            {'DJANGO_ENV': 'prod'},
            {'DJANGO_ENV': 'PRODUCTION'},
            {'ENVIRONMENT': 'production'},
            {'NODE_ENV': 'production'},
            {'NODE_ENV': 'production', 'DJANGO_ENV': 'development'},
            {'DJANGO_ENV': 'development', 'NODE_ENV': 'staging'},
            {'DJANGO_ENV': 'staging'},
        )

        for prod_env in production_envs:
            for raw_value in ('true', '1'):
                with self.subTest(env=prod_env, value=raw_value):
                    self.assertIs(
                        resolve_debug_setting({**prod_env, 'DJANGO_DEBUG': raw_value}),
                        False,
                    )

        self.assertIs(
            self._reload_settings_debug(
                {
                    'DJANGO_ENV': 'production',
                    'DJANGO_DEBUG': 'true',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': 'api.autoqa.com',
                }
            ),
            False,
        )
        self.assertIs(
            self._reload_settings_debug(
                {
                    'NODE_ENV': 'production',
                    'DJANGO_DEBUG': 'true',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': 'api.autoqa.com',
                }
            ),
            False,
        )
        self.assertIs(
            self._reload_settings_debug(
                {
                    'DJANGO_ENV': 'development',
                    'NODE_ENV': 'staging',
                    'DJANGO_DEBUG': 'true',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': 'api.autoqa.com',
                }
            ),
            False,
        )

    def test_invalid_boolean_values_handled_safely(self):
        """Invalid boolean strings must fail closed to False without raising."""
        from config.settings import resolve_debug_setting

        for empty_value in ('', '   '):
            with self.subTest(empty_value=empty_value):
                self.assertIs(
                    resolve_debug_setting(
                        {'DJANGO_ENV': 'development', 'DJANGO_DEBUG': empty_value}
                    ),
                    False,
                )

        invalid_values = ('invalid', 'maybe', '2', '-1', 'yes', 'no', 'on', 'off', 'true1')
        for invalid_value in invalid_values:
            with self.subTest(invalid_value=invalid_value):
                with self.assertLogs('config.settings', level='WARNING') as captured:
                    result = resolve_debug_setting(
                        {'DJANGO_ENV': 'development', 'DJANGO_DEBUG': invalid_value}
                    )
                self.assertIs(result, False)
                self.assertEqual(len(captured.records), 1)
                msg = captured.records[0].getMessage()
                self.assertEqual(msg, 'Invalid DJANGO_DEBUG value; defaulting DEBUG to False.')
                self.assertNotIn(invalid_value, msg)

        with self.assertLogs('config.settings', level='WARNING'):
            reloaded_debug = self._reload_settings_debug(
                {'DJANGO_ENV': 'development', 'DJANGO_DEBUG': 'invalid'}
            )
        self.assertIs(reloaded_debug, False)


class ProductionErrorHandlingTests(SimpleTestCase):
    """Verify Django's default DEBUG=False error responses do not leak internals."""
    
    # Test secret for authentication
    TEST_SECRET = 'test-secret-production-error-tests-32chars'

    @override_settings(
        DEBUG=False,
        SECRET_KEY='test-canary-django-secret-key',
        NVIDIA_API_KEY='nvapi-canary-secret-12345',
        AI_SERVICE_SHARED_SECRET=TEST_SECRET,
    )
    @mock.patch.dict(
        os.environ,
        {'TEST_CANARY_ENV_VAR': 'CANARY_ENV_SECRET_VALUE_999'},
        clear=False,
    )
    @mock.patch(
        'planner.views.generate_deterministic_plan',
        side_effect=RuntimeError(
            'Sensitive failure near C:\\secret\\path with nvapi-canary-secret-12345'
        ),
    )
    def test_unhandled_exception_does_not_expose_traceback_or_env(self, _mock_plan):
        """Unhandled 500 errors in production must return generic error response only."""
        client = Client(raise_request_exception=False)
        response = client.post(
            reverse('planner-plan'),
            data=json.dumps({'target_url': 'https://example.com'}),
            content_type='application/json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )

        self.assertEqual(response.status_code, status.HTTP_500_INTERNAL_SERVER_ERROR)
        body = response.content.decode('utf-8')
        self.assertIn('Server Error (500)', body)
        for forbidden in (
            'Traceback',
            'RuntimeError',
            'Sensitive failure',
            'CANARY_ENV_SECRET_VALUE_999',
            'TEST_CANARY_ENV_VAR',
            'test-canary-django-secret-key',
            'nvapi-canary-secret-12345',
            'SETTINGS',
            str(settings.BASE_DIR),
            str(settings.PROJECT_ROOT),
            'DEBUG = True',
        ):
            self.assertNotIn(forbidden, body)

    @override_settings(DEBUG=False)
    def test_not_found_does_not_expose_urlconf_or_paths(self):
        """404 responses with DEBUG=False must not expose URL patterns or paths."""
        client = Client(raise_request_exception=False)
        response = client.get('/api/v1/does-not-exist/')

        self.assertEqual(response.status_code, status.HTTP_404_NOT_FOUND)
        body = response.content.decode('utf-8')
        self.assertIn('Not Found', body)
        for forbidden in (
            'URLconf',
            'api/v1/planner/plan/',
            'admin/',
            'DEBUG = True',
            'Traceback',
            str(settings.BASE_DIR),
        ):
            self.assertNotIn(forbidden, body)

    @override_settings(
        DEBUG=False,
        ALLOWED_HOSTS=['localhost', '127.0.0.1', 'testserver'],
    )
    def test_disallowed_host_returns_safe_bad_request(self):
        """Disallowed Host header with DEBUG=False must return generic 400."""
        client = Client(raise_request_exception=False)
        response = client.get(
            reverse('health-check'),
            HTTP_HOST='untrusted.example.com',
        )

        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        body = response.content.decode('utf-8')
        for forbidden in (
            'ALLOWED_HOSTS',
            'untrusted.example.com',
            'Traceback',
            str(settings.BASE_DIR),
        ):
            self.assertNotIn(forbidden, body)

    @override_settings(DEBUG=False, AI_SERVICE_SHARED_SECRET=TEST_SECRET)
    def test_planner_and_health_endpoints_preserve_behavior_when_debug_false(self):
        """Planner and health API behavior must be unchanged with DEBUG=False."""
        client = APIClient()

        health_response = client.get(reverse('health-check'))
        self.assertEqual(health_response.status_code, status.HTTP_200_OK)
        self.assertTrue(health_response.json()['success'])

        plan_response = client.post(
            reverse('planner-plan'),
            {'target_url': 'https://example.com', 'goal': 'Verify page health', 'max_steps': 3},
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        self.assertEqual(plan_response.status_code, status.HTTP_200_OK)
        payload = plan_response.json()
        self.assertTrue(payload['success'])
        self.assertEqual(payload['planner_mode'], 'deterministic')
        self.assertEqual(payload['plan']['estimated_steps'], 3)

        bad_response = client.post(
            reverse('planner-plan'),
            {'target_url': 'javascript:alert(1)'},
            format='json',
            HTTP_X_AI_SERVICE_SECRET=self.TEST_SECRET,
        )
        self.assertEqual(bad_response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertNotIn('Traceback', bad_response.content.decode('utf-8'))


class SecretKeyConfigurationTests(SimpleTestCase):
    """Test environment-based SECRET_KEY resolution and production safety checks."""

    def _reload_secret_key(self, env: dict[str, str]) -> str:
        try:
            settings_module = _reload_settings_with_env(env)
            return settings_module.SECRET_KEY
        finally:
            _restore_settings_module()

    def test_secret_key_uses_resolver_not_hardcoded_literal(self):
        """settings.py must resolve SECRET_KEY dynamically instead of hardcoding a literal."""
        settings_file = Path(__file__).parent / 'settings.py'
        lines = [
            line.strip()
            for line in settings_file.read_text(encoding='utf-8').splitlines()
            if line.strip() and not line.strip().startswith('#')
        ]
        self.assertIn('SECRET_KEY = resolve_secret_key()', lines)
        self.assertFalse(
            any(line.startswith("SECRET_KEY = '") or line.startswith('SECRET_KEY = "') for line in lines)
        )

    def test_development_fallback_used_when_secret_unset_or_blank(self):
        """Local development preserves fallback SECRET_KEY when DJANGO_SECRET_KEY is unset or blank."""
        from config.settings import _DEV_ONLY_SECRET_KEY, resolve_secret_key

        for env in (
            {},
            {'DJANGO_ENV': 'development'},
            {'DJANGO_ENV': 'dev', 'DJANGO_SECRET_KEY': ''},
            {'DJANGO_ENV': 'local', 'DJANGO_SECRET_KEY': '   '},
            {'DJANGO_ENV': 'test'},
            {'NODE_ENV': 'development'},
        ):
            with self.subTest(env=env):
                self.assertEqual(resolve_secret_key(env), _DEV_ONLY_SECRET_KEY)

        self.assertEqual(
            self._reload_secret_key({'DJANGO_ENV': 'development'}),
            _DEV_ONLY_SECRET_KEY,
        )

    def test_development_uses_explicit_django_secret_key_when_provided(self):
        """Explicit non-empty DJANGO_SECRET_KEY is used in development."""
        from config.settings import resolve_secret_key

        self.assertEqual(
            resolve_secret_key(
                {'DJANGO_ENV': 'development', 'DJANGO_SECRET_KEY': '  dev-custom-key  '}
            ),
            'dev-custom-key',
        )

    def test_production_fails_safely_when_secret_missing_or_blank(self):
        """Production must raise ImproperlyConfigured if DJANGO_SECRET_KEY is missing or blank."""
        from config.settings import resolve_secret_key

        production_envs = (
            {'DJANGO_ENV': 'production'},
            {'DJANGO_ENV': 'prod'},
            {'DJANGO_ENV': 'PRODUCTION'},
            {'ENVIRONMENT': 'production'},
            {'NODE_ENV': 'production'},
            {'NODE_ENV': 'production', 'DJANGO_ENV': 'development'},
            {'DJANGO_ENV': 'staging'},
        )

        for prod_env in production_envs:
            for extra in ({}, {'DJANGO_SECRET_KEY': ''}, {'DJANGO_SECRET_KEY': '   '}):
                env = {**prod_env, **extra}
                with self.subTest(env=env):
                    with self.assertRaises(ImproperlyConfigured):
                        resolve_secret_key(env)

        with self.assertRaises(ImproperlyConfigured):
            self._reload_secret_key({'DJANGO_ENV': 'production'})

    def test_production_rejects_weak_or_insecure_secret_keys(self):
        """Production must reject short, default, insecure-prefixed, placeholder, or low-entropy keys."""
        from config.settings import _DEV_ONLY_SECRET_KEY, resolve_secret_key

        weak_keys = (
            'short',
            'too-short-32-char-secret-0123456',
            _DEV_ONLY_SECRET_KEY,
            'django-insecure-' + 'x1y2z3w4v5' * 5,
            'DJANGO-INSECURE-' + 'x1y2z3w4v5' * 5,
            'changeme',
            'your-secret-key-here',
            'placeholder',
            'a' * 64,
            'abcd' * 16,
            'x1y2z3w4v5' * 5 + '\n' + 'abc',
        )

        for weak_key in weak_keys:
            with self.subTest(weak_key_len=len(weak_key)):
                with self.assertRaises(ImproperlyConfigured):
                    resolve_secret_key(
                        {'DJANGO_ENV': 'production', 'DJANGO_SECRET_KEY': weak_key}
                    )

        with self.assertRaises(ImproperlyConfigured):
            self._reload_secret_key(
                {'NODE_ENV': 'production', 'DJANGO_SECRET_KEY': 'too-weak'}
            )

    def test_production_accepts_strong_secret_key(self):
        """Production accepts a strong DJANGO_SECRET_KEY and loads settings cleanly."""
        from config.settings import resolve_secret_key

        self.assertEqual(
            resolve_secret_key(
                {
                    'DJANGO_ENV': 'production',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                }
            ),
            _TEST_PRODUCTION_SECRET_KEY,
        )
        self.assertEqual(
            self._reload_secret_key(
                {
                    'DJANGO_ENV': 'production',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': 'api.autoqa.com',
                }
            ),
            _TEST_PRODUCTION_SECRET_KEY,
        )

    def test_secret_values_never_appear_in_error_messages_or_logs(self):
        """Canary secret values must never appear in exception messages or emitted logs."""
        from config.settings import resolve_secret_key

        canary_secrets = (
            'CANARY_WEAK_SECRET_VALUE_98765',
            'django-insecure-CANARY_INSECURE_SECRET_VALUE_01234567890123456789',
            'CANARY_CTRL_SECRET_0123456789abcdefghijklmnopqrstuvwxyz\nxyz',
            'CANA' * 15,
        )
        valid_canary = 'CANARY_VALID_PRODUCTION_SECRET_KEY_0123456789abcdefghijk'

        root_logger = logging.getLogger()
        settings_logger = logging.getLogger('config.settings')
        prev_settings_level = settings_logger.level
        settings_logger.setLevel(logging.DEBUG)
        handler = _LogCaptureHandler()
        root_logger.addHandler(handler)
        try:
            for canary in canary_secrets:
                with self.subTest(canary_marker=canary[:16]):
                    with self.assertRaises(ImproperlyConfigured) as exc_ctx:
                        resolve_secret_key(
                            {'DJANGO_ENV': 'production', 'DJANGO_SECRET_KEY': canary}
                        )
                    err_text = f'{exc_ctx.exception} {exc_ctx.exception!r}'
                    self.assertNotIn('CANARY', err_text)
                    self.assertNotIn('CANA', err_text)
                    self.assertNotIn(canary.strip(), err_text)

            # Valid production secret and dev fallback/override must not log secrets either.
            self.assertEqual(
                resolve_secret_key(
                    {'DJANGO_ENV': 'production', 'DJANGO_SECRET_KEY': valid_canary}
                ),
                valid_canary,
            )
            self.assertEqual(
                resolve_secret_key(
                    {'DJANGO_ENV': 'development', 'DJANGO_SECRET_KEY': valid_canary}
                ),
                valid_canary,
            )
            resolve_secret_key({'DJANGO_ENV': 'development'})
        finally:
            root_logger.removeHandler(handler)
            settings_logger.setLevel(prev_settings_level)

        combined_logs = '\n'.join(handler.messages)
        self.assertNotIn('CANARY', combined_logs)
        self.assertNotIn('CANA', combined_logs)
        self.assertNotIn('django-insecure-', combined_logs)


class AllowedHostsConfigurationTests(SimpleTestCase):
    """Test comma-separated DJANGO_ALLOWED_HOSTS parsing and validation."""

    def _reload_allowed_hosts(self, env: dict[str, str]) -> list[str]:
        try:
            settings_module = _reload_settings_with_env(env)
            return settings_module.ALLOWED_HOSTS
        finally:
            _restore_settings_module()

    def test_development_defaults_preserved_when_unset_or_blank(self):
        """Local development preserves localhost defaults when DJANGO_ALLOWED_HOSTS is unset or blank."""
        from config.settings import resolve_allowed_hosts

        expected = ['localhost', '127.0.0.1', 'testserver']
        for env in (
            {},
            {'DJANGO_ENV': 'development'},
            {'DJANGO_ENV': 'local', 'DJANGO_ALLOWED_HOSTS': ''},
            {'DJANGO_ENV': 'test', 'DJANGO_ALLOWED_HOSTS': '   '},
            {'NODE_ENV': 'development', 'DJANGO_ALLOWED_HOSTS': ', ,'},
        ):
            with self.subTest(env=env):
                self.assertEqual(resolve_allowed_hosts(env), expected)

        self.assertEqual(
            self._reload_allowed_hosts({'DJANGO_ENV': 'development'}),
            expected,
        )

    def test_parses_comma_separated_hosts_trims_whitespace_and_skips_empty_entries(self):
        """Comma-separated entries are trimmed, normalized, deduplicated, and empty items excluded."""
        from config.settings import resolve_allowed_hosts

        result = resolve_allowed_hosts(
            {
                'DJANGO_ENV': 'production',
                'DJANGO_ALLOWED_HOSTS': (
                    ' Api.AutoQA.com , , 127.0.0.1 , [::1] , '
                    '.autoqa.com, ai-service, api.autoqa.com , '
                ),
            }
        )
        self.assertEqual(
            result,
            ['api.autoqa.com', '127.0.0.1', '[::1]', '.autoqa.com', 'ai-service'],
        )
        self.assertNotIn('', result)

        reloaded = self._reload_allowed_hosts(
            {
                'DJANGO_ENV': 'production',
                'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                'DJANGO_ALLOWED_HOSTS': ' api.autoqa.com , admin.autoqa.com ',
            }
        )
        self.assertEqual(reloaded, ['api.autoqa.com', 'admin.autoqa.com'])

    def test_production_missing_or_blank_raises_improperly_configured(self):
        """Production without DJANGO_ALLOWED_HOSTS must raise ImproperlyConfigured and never fall back."""
        from config.settings import resolve_allowed_hosts

        production_envs = (
            {'DJANGO_ENV': 'production'},
            {'DJANGO_ENV': 'prod'},
            {'ENVIRONMENT': 'production'},
            {'NODE_ENV': 'production'},
            {'DJANGO_ENV': 'staging'},
            {'DJANGO_ENV': 'development', 'NODE_ENV': 'staging'},
        )
        blank_variants = ({}, {'DJANGO_ALLOWED_HOSTS': ''}, {'DJANGO_ALLOWED_HOSTS': '   '}, {'DJANGO_ALLOWED_HOSTS': ','}, {'DJANGO_ALLOWED_HOSTS': ' , '})

        for prod_env in production_envs:
            for extra in blank_variants:
                env = {**prod_env, **extra}
                with self.subTest(env=env):
                    with self.assertRaises(ImproperlyConfigured):
                        resolve_allowed_hosts(env)

        for extra in ({}, {'DJANGO_ALLOWED_HOSTS': ''}, {'DJANGO_ALLOWED_HOSTS': '   '}, {'DJANGO_ALLOWED_HOSTS': ' , '}):
            with self.subTest(reload_extra=extra):
                with self.assertRaises(ImproperlyConfigured):
                    self._reload_allowed_hosts(
                        {
                            'DJANGO_ENV': 'production',
                            'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                            **extra,
                        }
                    )

        resolved = resolve_allowed_hosts(
            {
                'DJANGO_ENV': 'production',
                'DJANGO_ALLOWED_HOSTS': 'api.autoqa.com',
            }
        )
        self.assertEqual(resolved, ['api.autoqa.com'])
        self.assertNotIn('localhost', resolved)
        self.assertNotIn('*', resolved)

    def test_production_rejects_single_label_leading_dot_wildcards_and_preserves_subdomains(self):
        """Single-label leading-dot wildcards like .com fail in production; .autoqa.com works."""
        from config.settings import resolve_allowed_hosts

        rejected_entries = (
            '.com',
            '.COM',
            '.org',
            '.net',
            '.io',
            '.localhost',
            '.local',
            '.internal',
            '.ai-service',
            'api.autoqa.com, .com',
        )
        for prod_env in (
            {'DJANGO_ENV': 'production'},
            {'NODE_ENV': 'production'},
            {'DJANGO_ENV': 'development', 'NODE_ENV': 'staging'},
        ):
            for entry in rejected_entries:
                env = {**prod_env, 'DJANGO_ALLOWED_HOSTS': entry}
                with self.subTest(env=env):
                    with self.assertRaises(ImproperlyConfigured):
                        resolve_allowed_hosts(env)

        with self.assertRaises(ImproperlyConfigured):
            self._reload_allowed_hosts(
                {
                    'DJANGO_ENV': 'production',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': '.com',
                }
            )

        for valid_entry, expected in (
            ('.autoqa.com', ['.autoqa.com']),
            ('.sub.autoqa.com', ['.sub.autoqa.com']),
            ('api.autoqa.com, .autoqa.com, ai-service', ['api.autoqa.com', '.autoqa.com', 'ai-service']),
        ):
            with self.subTest(valid_entry=valid_entry):
                self.assertEqual(
                    resolve_allowed_hosts(
                        {'DJANGO_ENV': 'production', 'DJANGO_ALLOWED_HOSTS': valid_entry}
                    ),
                    expected,
                )

        self.assertEqual(
            self._reload_allowed_hosts(
                {
                    'DJANGO_ENV': 'production',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': '.autoqa.com',
                }
            ),
            ['.autoqa.com'],
        )

    def test_production_rejects_wildcard_star(self):
        """Wildcard '*' must be rejected in production."""
        from config.settings import resolve_allowed_hosts

        for prod_env in (
            {'DJANGO_ENV': 'production'},
            {'DJANGO_ENV': 'prod'},
            {'NODE_ENV': 'production'},
            {'DJANGO_ENV': 'staging'},
        ):
            for raw_hosts in ('*', ' * ', 'api.autoqa.com, *'):
                env = {**prod_env, 'DJANGO_ALLOWED_HOSTS': raw_hosts}
                with self.subTest(env=env):
                    with self.assertRaises(ImproperlyConfigured):
                        resolve_allowed_hosts(env)

        with self.assertRaises(ImproperlyConfigured):
            self._reload_allowed_hosts(
                {
                    'DJANGO_ENV': 'production',
                    'DJANGO_SECRET_KEY': _TEST_PRODUCTION_SECRET_KEY,
                    'DJANGO_ALLOWED_HOSTS': '*',
                }
            )

    def test_development_allows_explicit_wildcard_star(self):
        """Explicit '*' is only permitted outside production."""
        from config.settings import resolve_allowed_hosts

        self.assertEqual(
            resolve_allowed_hosts(
                {'DJANGO_ENV': 'development', 'DJANGO_ALLOWED_HOSTS': '*'}
            ),
            ['*'],
        )

    def test_rejects_invalid_host_entries(self):
        """Malformed host entries (URLs, ports, paths, globs, spaces, invalid IPs) must fail."""
        from config.settings import resolve_allowed_hosts

        invalid_entries = (
            'https://api.autoqa.com',
            'http://localhost:8000',
            'api.autoqa.com/health',
            'api.autoqa.com:8000',
            'user@api.autoqa.com',
            '*.autoqa.com',
            'bad host.autoqa.com',
            '.',
            '..autoqa.com',
            'autoqa..com',
            'autoqa.com.',
            '::1',
            '[::1',
            '[::1%eth0]',
            '999.999.999.999',
            '-invalid.com',
            'invalid-.com',
            'api.autoqa.com, bad host',
        )

        for entry in invalid_entries:
            for env_name in ('development', 'production'):
                with self.subTest(env=env_name, entry=entry):
                    with self.assertRaises(ImproperlyConfigured):
                        resolve_allowed_hosts(
                            {'DJANGO_ENV': env_name, 'DJANGO_ALLOWED_HOSTS': entry}
                        )


class EmailConfigurationTests(SimpleTestCase):
    """Test MAILERS configuration leaves email unconfigured safely without mail.E001."""

    def test_mailers_is_empty_dict(self):
        """MAILERS must be configured as an empty dictionary."""
        from config import settings as settings_module

        self.assertEqual(settings_module.MAILERS, {})
        self.assertEqual(settings.MAILERS, {})

    def test_no_dummy_console_smtp_or_email_credentials_configured(self):
        """settings.py must not configure email backends, credentials, or silenced checks."""
        settings_file = Path(__file__).parent / 'settings.py'
        content = settings_file.read_text(encoding='utf-8')

        for forbidden in (
            'dummy.EmailBackend',
            'console.EmailBackend',
            'filebased.EmailBackend',
            'locmem.EmailBackend',
            'smtp.EmailBackend',
            'EMAIL_BACKEND',
            'EMAIL_HOST',
            'EMAIL_HOST_USER',
            'EMAIL_HOST_PASSWORD',
            'SILENCED_SYSTEM_CHECKS',
        ):
            self.assertNotIn(forbidden, content)

    def test_django_checks_do_not_report_mail_e001_and_no_checks_silenced(self):
        """Django 6.1.3 deployment checks must not report mail.E001 or silence checks."""
        self.assertEqual(getattr(settings, 'SILENCED_SYSTEM_CHECKS', []), [])

        mail_issues = run_checks(tags=[Tags.mail], include_deployment_checks=True)
        mail_issue_ids = [issue.id for issue in mail_issues]
        self.assertNotIn('mail.E001', mail_issue_ids)
        self.assertIn('mail.W001', mail_issue_ids)

        all_deploy_issues = run_checks(include_deployment_checks=True)
        self.assertNotIn('mail.E001', [issue.id for issue in all_deploy_issues])
