from rest_framework import serializers

from .services import validate_url_for_worker, URLValidationError


class PlanRequestSerializer(serializers.Serializer):
    """Validate incoming deterministic test plan generation requests."""

    target_url = serializers.URLField(required=False, allow_blank=False)
    url = serializers.URLField(required=False, allow_blank=False)
    goal = serializers.CharField(
        required=False,
        allow_blank=False,
        max_length=500,
        default='Verify core user journeys and page health',
    )
    max_steps = serializers.IntegerField(
        required=False,
        min_value=1,
        max_value=20,
        default=5,
    )

    def validate(self, attrs):
        resolved_url = attrs.get('target_url') or attrs.get('url')
        if not resolved_url:
            raise serializers.ValidationError(
                {'target_url': ['Either target_url or url is required.']}
            )
        
        # Apply worker URL validation at request level
        try:
            validate_url_for_worker(resolved_url, 'target_url')
        except URLValidationError as e:
            raise serializers.ValidationError(
                {'target_url': [str(e)]}
            )
        
        attrs['target_url'] = resolved_url
        return attrs
