"""
Django management command to test NVIDIA API access and model availability.

Usage:
    python manage.py test_nvidia_access

This command makes a real API call to NVIDIA's models endpoint to verify:
- Authentication (API key validity)
- Access permissions
- Configured model availability
Never exposes API keys or authorization headers in output.
"""

import json
import urllib.request
from urllib.error import HTTPError, URLError

from django.conf import settings
from django.core.management.base import BaseCommand


class Command(BaseCommand):
    """Test NVIDIA API access and model availability."""

    help = 'Test NVIDIA API access and verify configured model availability'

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

        # Load configuration from Django settings
        api_key = getattr(settings, 'NVIDIA_API_KEY', '').strip()
        base_url = getattr(settings, 'NVIDIA_BASE_URL', '').strip().rstrip('/')
        model_name = getattr(settings, 'NVIDIA_MODEL_NAME', '').strip()

        if not api_key:
            self.stdout.write('Error: NVIDIA_API_KEY not configured')
            return

        if not base_url:
            self.stdout.write('Error: NVIDIA_BASE_URL not configured')
            return

        # Construct models endpoint URL
        endpoint = f"{base_url}/models"

        # Prepare headers - never log or expose the API key
        headers = {
            'Authorization': f"Bearer {api_key}",
            'Accept': 'application/json',
        }

        try:
            request = urllib.request.Request(
                endpoint,
                headers=headers,
                method='GET',
            )

            with urllib.request.urlopen(request, timeout=timeout) as response:
                status_code = response.status
                response_data = json.loads(response.read().decode('utf-8'))

                # Print status code
                self.stdout.write(f"Status: {status_code}")

                # Check authentication
                self.stdout.write("Authentication: Succeeded")

                # Check if configured model is in the list
                models = response_data.get('data', [])
                model_ids = [m.get('id', '') for m in models]
                
                if model_name:
                    if model_name in model_ids:
                        self.stdout.write(f"Model '{model_name}': Present")
                    else:
                        self.stdout.write(f"Model '{model_name}': Absent")
                else:
                    self.stdout.write("Model check: Skipped (NVIDIA_MODEL_NAME not configured)")

        except HTTPError as e:
            status_code = e.code
            self.stdout.write(f"Status: {status_code}")

            if status_code == 401:
                self.stdout.write("Authentication: Failed (Invalid API key)")
            elif status_code == 403:
                self.stdout.write("Authentication: Failed (Access forbidden)")
            else:
                self.stdout.write(f"Authentication: Failed (HTTP {status_code})")

            # Try to extract sanitized error message
            try:
                error_body = e.read().decode('utf-8')
                error_data = json.loads(error_body)
                
                # Extract error message safely
                error_message = None
                if 'error' in error_data and isinstance(error_data['error'], dict):
                    error_message = error_data['error'].get('message')
                elif 'message' in error_data:
                    error_message = error_data['message']
                elif 'detail' in error_data:
                    error_message = error_data['detail']
                elif 'error' in error_data and isinstance(error_data['error'], str):
                    error_message = error_data['error']
                
                if error_message:
                    # Sanitize: remove any potential sensitive data
                    # Keep message concise and safe for display
                    safe_message = str(error_message)[:200]
                    self.stdout.write(f"Error: {safe_message}")
                else:
                    self.stdout.write(f"Error: HTTP {status_code}")
            except Exception:
                self.stdout.write(f"Error: HTTP {status_code}")

        except URLError as e:
            self.stdout.write("Status: Network error")
            self.stdout.write("Authentication: Failed (Network timeout or unreachable)")
            
            # Sanitized error message
            if 'timed out' in str(e.reason).lower():
                self.stdout.write(f"Error: Request timed out after {timeout} seconds")
            else:
                self.stdout.write("Error: Network connection failed")

        except json.JSONDecodeError as e:
            self.stdout.write("Status: Invalid response")
            self.stdout.write("Authentication: Unknown (Malformed JSON response)")
            self.stdout.write("Error: Invalid JSON in response")

        except Exception as e:
            self.stdout.write("Status: Unexpected error")
            self.stdout.write("Authentication: Unknown")
            # Sanitize exception message
            safe_error = str(e)[:200]
            self.stdout.write(f"Error: {safe_error}")
