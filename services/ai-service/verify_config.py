#!/usr/bin/env python
"""
Configuration verification script for NVIDIA NIM and Gemini API settings.

This script verifies:
1. Environment variables are loaded from project root .env
2. Settings are accessible without exposing secret values
3. Configuration state can be detected (configured vs not configured)

SECURITY: This script does NOT print API key values.
"""

import os
import sys
from pathlib import Path

# Add project to Python path
BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

# Setup Django
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')

import django

django.setup()

from django.conf import settings


def mask_key(key: str) -> str:
    """Mask API key for safe display."""
    if not key:
        return '[NOT CONFIGURED]'
    if len(key) < 8:
        return '[CONFIGURED - TOO SHORT]'
    return f'{key[:4]}...{key[-4:]}'


def check_gemini_config():
    """Verify Gemini configuration."""
    print('\n=== Gemini Configuration ===')
    print(f'GEMINI_API_KEY: {mask_key(settings.GEMINI_API_KEY)}')
    print(f'GEMINI_MODEL_NAME: {settings.GEMINI_MODEL_NAME or "[NOT SET]"}')

    is_configured = bool(settings.GEMINI_API_KEY)
    print(f'Status: {"✓ CONFIGURED" if is_configured else "○ NOT CONFIGURED (using deterministic planner)"}')


def check_nvidia_config():
    """Verify NVIDIA NIM configuration."""
    print('\n=== NVIDIA NIM Configuration ===')
    print(f'NVIDIA_API_KEY: {mask_key(settings.NVIDIA_API_KEY)}')
    print(f'NVIDIA_BASE_URL: {settings.NVIDIA_BASE_URL}')
    print(f'NVIDIA_MODEL_NAME: {settings.NVIDIA_MODEL_NAME or "[NOT SET]"}')

    is_configured = bool(settings.NVIDIA_API_KEY and settings.NVIDIA_MODEL_NAME)
    print(f'Status: {"✓ CONFIGURED" if is_configured else "○ NOT CONFIGURED (using deterministic planner)"}')

    if settings.NVIDIA_API_KEY and not settings.NVIDIA_MODEL_NAME:
        print('⚠ WARNING: API key is set but model name is missing. Set NVIDIA_MODEL_NAME to use NVIDIA provider.')


def check_env_file():
    """Verify .env file location and .gitignore protection."""
    print('\n=== Environment File Status ===')
    env_path = settings.PROJECT_ROOT / '.env'
    gitignore_path = settings.PROJECT_ROOT / '.gitignore'

    print(f'.env location: {env_path}')
    print(f'.env exists: {"✓ YES" if env_path.exists() else "✗ NO"}')

    if gitignore_path.exists():
        content = gitignore_path.read_text()
        is_protected = '.env' in content
        print(f'.gitignore protects .env: {"✓ YES" if is_protected else "✗ NO - SECURITY RISK"}')
    else:
        print('.gitignore: ✗ NOT FOUND - SECURITY RISK')


def main():
    """Run configuration verification."""
    print('AutoQA AI Service - Configuration Verification')
    print('=' * 50)

    try:
        check_gemini_config()
        check_nvidia_config()
        check_env_file()

        print('\n' + '=' * 50)
        print('✓ Configuration verification complete')
        print('All settings loaded successfully without exposing secrets')

    except Exception as e:
        print(f'\n✗ Configuration verification failed: {e}')
        sys.exit(1)


if __name__ == '__main__':
    main()
