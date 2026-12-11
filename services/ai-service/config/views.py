from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView


class HealthCheckView(APIView):
    """Return service health status for the AutoQA AI service."""

    def get(self, request):
        return Response(
            {
                'success': True,
                'application': 'AutoQA',
                'service': 'ai-service',
                'status': 'healthy',
                'version': '1.0.0',
                'timestamp': timezone.now().isoformat(),
            },
            status=status.HTTP_200_OK,
        )
