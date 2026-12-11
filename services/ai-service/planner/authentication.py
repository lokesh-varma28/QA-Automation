"""
Service-to-service authentication for planner endpoints.

This module implements authentication for internal service communication
between the NestJS API and Django AI service using a shared secret header.
"""

import hmac
import logging

from django.conf import settings
from rest_framework import authentication, exceptions
from rest_framework.permissions import BasePermission

logger = logging.getLogger(__name__)


class ServicePrincipal:
    """
    Represents an authenticated service principal.
    
    This is a lightweight authentication principal that does not require
    a Django User model or database record. It fulfills the DRF authentication
    contract by providing an is_authenticated property.
    """
    
    def __init__(self):
        self.is_authenticated = True
    
    def __bool__(self):
        """Allow truthiness checks on the principal."""
        return self.is_authenticated
    
    def __str__(self):
        return 'ServicePrincipal(authenticated)'


class ServiceSecretAuthentication(authentication.BaseAuthentication):
    """
    Authenticate service-to-service requests using X-AI-Service-Secret header.
    
    This authentication class validates requests from the NestJS API service
    using a shared secret passed via the X-AI-Service-Secret header.
    
    Security properties:
    - Uses constant-time comparison via hmac.compare_digest on UTF-8 bytes
    - Rejects missing, empty, or mismatched secrets
    - Never exposes configured or supplied secrets in responses or logs
    - Fails closed if the server-side secret is not configured
    - Returns HTTP 401 (not 500) for non-ASCII or malformed credentials
    
    Usage:
        Apply to APIView classes via authentication_classes:
        
        class MyProtectedView(APIView):
            authentication_classes = [ServiceSecretAuthentication]
            permission_classes = [IsServiceAuthenticated]
    """
    
    keyword = 'X-AI-Service-Secret'
    
    def authenticate(self, request):
        """
        Authenticate the request using the X-AI-Service-Secret header.
        
        Returns:
            tuple: (ServicePrincipal(), None) if authentication succeeds
            
        Raises:
            AuthenticationFailed: If authentication fails for any reason
        """
        # Retrieve configured server-side secret
        configured_secret = getattr(settings, 'AI_SERVICE_SHARED_SECRET', None)
        
        # Fail closed if secret is not configured
        if not configured_secret or not isinstance(configured_secret, str):
            logger.error('AI_SERVICE_SHARED_SECRET is not configured or invalid')
            raise exceptions.AuthenticationFailed('Authentication configuration error')
        
        # Retrieve supplied secret from request header
        supplied_secret = request.META.get('HTTP_X_AI_SERVICE_SECRET')
        
        # Reject missing header
        if supplied_secret is None:
            raise exceptions.AuthenticationFailed('Authentication credentials were not provided')
        
        # Reject empty header
        if not supplied_secret or not supplied_secret.strip():
            raise exceptions.AuthenticationFailed('Authentication credentials were not provided')
        
        # Compare secrets using constant-time comparison on UTF-8 bytes
        # This handles non-ASCII characters safely and prevents timing attacks
        try:
            configured_bytes = configured_secret.encode('utf-8')
            supplied_bytes = supplied_secret.encode('utf-8')
        except UnicodeEncodeError:
            # If encoding fails, the credential is malformed
            # Return 401, not 500
            logger.warning(
                'Service authentication failed: malformed credential encoding',
                extra={'path': request.path, 'method': request.method}
            )
            raise exceptions.AuthenticationFailed('Invalid authentication credentials')
        
        if not hmac.compare_digest(configured_bytes, supplied_bytes):
            # Log authentication failure without exposing secrets
            logger.warning(
                'Service authentication failed: invalid secret provided',
                extra={'path': request.path, 'method': request.method}
            )
            raise exceptions.AuthenticationFailed('Invalid authentication credentials')
        
        # Authentication successful
        # Return a ServicePrincipal that fulfills the DRF authentication contract
        return (ServicePrincipal(), None)
    
    def authenticate_header(self, request):
        """
        Return WWW-Authenticate header value for 401 responses.
        
        This helps clients understand what authentication is required.
        """
        return self.keyword


class IsServiceAuthenticated(BasePermission):
    """
    Permission class that grants access when ServiceSecretAuthentication succeeds.
    
    This works with ServiceSecretAuthentication which returns (ServicePrincipal(), None).
    The ServicePrincipal has is_authenticated=True.
    """
    
    def has_permission(self, request, view):
        """
        Return True if request.user.is_authenticated is True.
        """
        return getattr(request.user, 'is_authenticated', False)
