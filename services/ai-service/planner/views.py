from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .authentication import IsServiceAuthenticated, ServiceSecretAuthentication
from .serializers import PlanRequestSerializer
from .services import generate_ai_plan, generate_deterministic_plan, URLValidationError


class PlannerPlanView(APIView):
    """Generate a deterministic test plan for a target URL and goal."""
    
    authentication_classes = [ServiceSecretAuthentication]
    permission_classes = [IsServiceAuthenticated]

    def post(self, request):
        serializer = PlanRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        validated = serializer.validated_data
        
        try:
            plan = generate_deterministic_plan(
                target_url=validated['target_url'],
                goal=validated['goal'],
                max_steps=validated['max_steps'],
            )
        except URLValidationError as e:
            return Response(
                {
                    'success': False,
                    'error': 'URL validation failed',
                    'detail': str(e),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        return Response(
            {
                'success': True,
                'planner_mode': 'deterministic',
                'plan': plan,
            },
            status=status.HTTP_200_OK,
        )


class PlannerAIPlanView(APIView):
    """Generate an AI-enhanced test plan using NVIDIA NIM with deterministic fallback."""
    
    authentication_classes = [ServiceSecretAuthentication]
    permission_classes = [IsServiceAuthenticated]

    def post(self, request):
        serializer = PlanRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        validated = serializer.validated_data
        
        try:
            plan = generate_ai_plan(
                target_url=validated['target_url'],
                goal=validated['goal'],
                max_steps=validated['max_steps'],
            )
        except URLValidationError as e:
            return Response(
                {
                    'success': False,
                    'error': 'URL validation failed',
                    'detail': str(e),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Determine planner mode from strategy
        strategy = plan.get('strategy', 'unknown')
        if strategy == 'ai-generated':
            planner_mode = 'ai-nvidia'
        elif strategy == 'deterministic-fallback':
            planner_mode = 'deterministic-fallback'
        else:
            planner_mode = 'deterministic'

        return Response(
            {
                'success': True,
                'planner_mode': planner_mode,
                'plan': plan,
            },
            status=status.HTTP_200_OK,
        )
