"""
Django management command to test NVIDIA NIM API connection.

Usage:
    python manage.py test_nvidia_connection

This command makes a real API call to NVIDIA NIM and reports the result.
Never exposes API keys in output.
"""

from django.core.management.base import BaseCommand, CommandError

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


class Command(BaseCommand):
    """Test NVIDIA NIM API connection."""

    help = 'Test connection to NVIDIA NIM API with configured credentials'

    def add_arguments(self, parser):
        """Add command-line arguments."""
        parser.add_argument(
            '--timeout',
            type=int,
            default=10,
            help='Request timeout in seconds (default: 10)',
        )

    def handle(self, *args, **options):
        """Execute the command."""
        timeout = options['timeout']

        self.stdout.write('Testing NVIDIA NIM API connection...')
        self.stdout.write('')

        try:
            result = test_nvidia_connection(timeout=timeout)

            if result['success']:
                self.stdout.write(self.style.SUCCESS('✓ Connection successful!'))
                self.stdout.write('')
                self.stdout.write(f"Model: {result['model']}")
                self.stdout.write(f"Response: {result['response']}")

                usage = result.get('usage', {})
                if usage:
                    self.stdout.write('')
                    self.stdout.write('Token usage:')
                    self.stdout.write(f"  Prompt tokens: {usage.get('prompt_tokens', 'N/A')}")
                    self.stdout.write(
                        f"  Completion tokens: {usage.get('completion_tokens', 'N/A')}"
                    )
                    self.stdout.write(f"  Total tokens: {usage.get('total_tokens', 'N/A')}")
            else:
                self.stdout.write(self.style.ERROR('✗ Connection failed'))
                self.stdout.write(f"Error: {result.get('error', 'Unknown error')}")
                raise CommandError('NVIDIA NIM connection test failed')

        except NvidiaMissingConfigError as e:
            self.stdout.write(self.style.ERROR('✗ Configuration Error'))
            self.stdout.write(str(e))
            self.stdout.write('')
            self.stdout.write('Please ensure the following environment variables are set:')
            self.stdout.write('  - NVIDIA_API_KEY')
            self.stdout.write('  - NVIDIA_BASE_URL')
            self.stdout.write('  - NVIDIA_MODEL_NAME')
            raise CommandError('Missing NVIDIA configuration')

        except NvidiaAuthenticationError as e:
            self.stdout.write(self.style.ERROR('✗ Authentication Error'))
            self.stdout.write('The API key is invalid or authentication failed.')
            self.stdout.write('')
            self.stdout.write('Please verify:')
            self.stdout.write('  - NVIDIA_API_KEY is correct')
            self.stdout.write('  - API key has not expired')
            self.stdout.write('  - API key has proper permissions')
            raise CommandError('NVIDIA authentication failed')

        except NvidiaRateLimitError as e:
            self.stdout.write(self.style.ERROR('✗ Rate Limit Exceeded'))
            self.stdout.write('The API rate limit has been exceeded.')
            self.stdout.write('Please wait a moment and try again.')
            raise CommandError('NVIDIA rate limit exceeded')

        except NvidiaTimeoutError as e:
            self.stdout.write(self.style.ERROR('✗ Request Timeout'))
            self.stdout.write(f'The request timed out after {timeout} seconds.')
            self.stdout.write('Please check your network connection or try again later.')
            raise CommandError('NVIDIA request timeout')

        except NvidiaProviderError as e:
            self.stdout.write(self.style.ERROR('✗ Provider Error'))
            self.stdout.write('NVIDIA API returned a server error.')
            self.stdout.write('This is likely a temporary issue. Please try again later.')
            raise CommandError('NVIDIA provider error')

        except NvidiaModelDeprecatedError as e:
            self.stdout.write(self.style.ERROR('✗ Model Deprecated'))
            self.stdout.write(str(e))
            self.stdout.write('')
            self.stdout.write('The model is no longer available. This is a permanent condition.')
            self.stdout.write('')
            self.stdout.write('Action required:')
            self.stdout.write('  1. Check https://build.nvidia.com/explore/discover for available models')
            self.stdout.write('  2. Verify model access with: GET https://integrate.api.nvidia.com/v1/models')
            self.stdout.write('  3. Update NVIDIA_MODEL_NAME in your .env file')
            self.stdout.write('')
            self.stdout.write('Common replacement models:')
            self.stdout.write('  - nvidia/nemotron-3-ultra-550b-a55b')
            self.stdout.write('  - nvidia/nemotron-3.5-lightning-30b-a3b')
            self.stdout.write('  - nvidia/nemotron-3-super-120b-a12b')
            raise CommandError('NVIDIA model no longer available')

        except NvidiaConnectionError as e:
            self.stdout.write(self.style.ERROR('✗ Connection Error'))
            self.stdout.write(str(e))
            self.stdout.write('')
            
            # Check if this is a 403 Forbidden error
            error_str = str(e)
            if 'HTTP 403' in error_str or 'Access forbidden' in error_str:
                self.stdout.write('This is a 403 Forbidden error. Common causes:')
                self.stdout.write('  1. Model requires a paid NVIDIA AI Enterprise subscription')
                self.stdout.write('  2. Model is not available in your account tier (free vs paid)')
                self.stdout.write('  3. Geographic or organizational access restrictions')
                self.stdout.write('  4. Model has been moved to a different access tier')
                self.stdout.write('')
                self.stdout.write('Actions to try:')
                self.stdout.write('  1. Visit https://build.nvidia.com/explore/discover')
                self.stdout.write('  2. Check if the model shows "Free" or "Subscription Required"')
                self.stdout.write('  3. Try a different model that shows as "Free"')
                self.stdout.write('  4. For the current model, verify access requirements')
                self.stdout.write('  5. Check your NVIDIA account status and tier')
                self.stdout.write('')
            
            raise CommandError('NVIDIA connection error')

        except Exception as e:
            self.stdout.write(self.style.ERROR('✗ Unexpected Error'))
            self.stdout.write(f'An unexpected error occurred: {e}')
            raise CommandError('Unexpected error during NVIDIA connection test')
