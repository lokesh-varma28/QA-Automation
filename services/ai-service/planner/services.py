import hashlib
import json
import logging
import urllib.request
from urllib.parse import urlparse

from django.conf import settings

from .nvidia_service import (
    NvidiaConnectionError,
    _validate_nvidia_config,
)

logger = logging.getLogger(__name__)

# Worker URL validation constants (must match automation-worker/src/security/url-security.utils.ts)
MAX_WEBSITE_URL_LENGTH = 2048

# Worker-supported action types (must match automation-worker/src/schemas/job.schema.ts)
# These are the ONLY actions the automation worker can execute
WORKER_SUPPORTED_ACTIONS = {
    'navigate',
    'assert_page_ready',
    'check_runtime_errors',
}

# Alias for backward compatibility
ALLOWED_ACTIONS = WORKER_SUPPORTED_ACTIONS


class URLValidationError(ValueError):
    """Raised when a URL fails validation against worker requirements."""
    pass


def validate_url_for_worker(url: str, field_name: str = 'url') -> None:
    """
    Validate URL meets worker security and compatibility requirements.
    
    SECURITY BOUNDARY: Django vs Worker Validation
    ===============================================
    
    Django Planner Responsibilities (this function):
    - Syntactic validation: Length, control characters, scheme, hostname presence
    - Reject obviously dangerous URLs: javascript:, file:, data:, ftp:, etc.
    - Enforce worker action compatibility
    - Validate plan structure and step fields
    
    Automation Worker Runtime Responsibilities (NOT validated here):
    - DNS resolution: Hostname → IP address mapping
    - IP blocking: Private (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16), 
                   loopback (127.0.0.0/8), link-local (169.254.0.0/16)
    - IPv6 blocking: ::1, fe80::/10, fc00::/7, etc.
    - Cloud metadata blocking: 169.254.169.254, metadata.google.internal
    - Hostname blocklist: localhost, .local, .internal, .home.arpa
    - Redirect validation: Prevents HTTPS → HTTP downgrade
    - Embedded credential stripping: Removes username:password@ from URLs
    - Log sanitization: Redacts sensitive query parameters
    
    Defense-in-Depth Strategy:
    - Django validates early: Reject invalid plans before they reach the worker
    - Worker validates at runtime: Full network context with DNS/IP resolution
    - Worker is final authority: Makes navigation decision with complete security context
    
    Worker constraints enforced by this function:
    - Maximum length: 2048 characters
    - No control characters (ASCII 0-31, 127)
    - Valid HTTP/HTTPS URLs only
    - Non-empty after trimming
    
    Args:
        url: URL string to validate
        field_name: Field name for error messages
    
    Raises:
        URLValidationError: If URL fails any validation check
    """
    # 1. Reject empty URLs
    if not url or not isinstance(url, str):
        raise URLValidationError(f'{field_name} must be a non-empty string')
    
    trimmed_url = url.strip()
    if not trimmed_url:
        raise URLValidationError(f'{field_name} must not be empty after trimming')
    
    # 2. Reject URLs exceeding worker's 2048-character limit
    if len(trimmed_url) > MAX_WEBSITE_URL_LENGTH:
        raise URLValidationError(
            f'{field_name} exceeds maximum length of {MAX_WEBSITE_URL_LENGTH} characters '
            f'(received {len(trimmed_url)} characters)'
        )
    
    # 3. Reject control characters (ASCII 0-31, 127)
    # Control characters include null bytes, tabs, newlines, etc.
    for i, char in enumerate(trimmed_url):
        code = ord(char)
        if code <= 31 or code == 127:
            raise URLValidationError(
                f'{field_name} contains control character at position {i} '
                f'(ASCII code {code})'
            )
    
    # 4. Reject malformed URLs
    try:
        parsed = urlparse(trimmed_url)
    except Exception as e:
        raise URLValidationError(f'{field_name} is malformed: {e}')
    
    # 5. Preserve existing HTTP/HTTPS restrictions
    if not parsed.scheme:
        raise URLValidationError(f'{field_name} must include a URL scheme (e.g., https://)')
    
    if parsed.scheme not in ('http', 'https'):
        raise URLValidationError(
            f'{field_name} must use HTTP or HTTPS scheme '
            f'(received: {parsed.scheme})'
        )
    
    if not parsed.netloc:
        raise URLValidationError(f'{field_name} must include a hostname')
    
    # 6. Avoid silently truncating - already checked length above


def _build_goal_specific_step(target_url: str, goal: str) -> dict | None:
    """
    Return a deterministic step customized to the goal using worker-supported actions only.
    
    Uses only: navigate, assert_page_ready, check_runtime_errors
    """
    normalized_goal = goal.lower()
    
    # Customize description based on goal keywords, but use supported actions only
    if any(keyword in normalized_goal for keyword in ('login', 'sign in', 'signin', 'auth')):
        return {
            'action': 'assert_page_ready',
            'description': 'Verify authentication page loads and login form is visible',
            'target': 'form, [role="form"], input[type="email"], input[type="password"]',
            'expected_result': 'Login form with email/username and password fields is visible',
        }
    if any(keyword in normalized_goal for keyword in ('search', 'filter', 'query')):
        return {
            'action': 'assert_page_ready',
            'description': 'Verify search functionality is visible and accessible',
            'target': 'input[type="search"], [role="search"], form[role="search"]',
            'expected_result': 'Search input or search form is visible and interactive',
        }
    if any(keyword in normalized_goal for keyword in ('form', 'signup', 'sign up', 'register', 'checkout')):
        return {
            'action': 'assert_page_ready',
            'description': 'Verify primary form fields are visible and ready for input',
            'target': 'form, input, textarea, button[type="submit"]',
            'expected_result': 'Form fields are visible and submit button is accessible',
        }
    
    return None


def _validate_plan_final(plan: dict) -> None:
    """
    Final validation of complete plan before returning to NestJS.
    
    Validates plan structure, URLs, and all step fields against worker requirements.
    This is the last defense against invalid plans reaching the worker.
    
    Args:
        plan: Complete test plan dictionary
    
    Raises:
        URLValidationError: If plan fails validation
    """
    if not isinstance(plan, dict):
        raise URLValidationError("Plan must be a dictionary")
    
    # Validate plan target_url
    plan_url = plan.get('target_url', '')
    if not plan_url or not isinstance(plan_url, str):
        raise URLValidationError("Plan target_url must be a non-empty string")
    
    validate_url_for_worker(plan_url, 'plan.target_url')
    
    # Validate steps array
    steps = plan.get('steps', [])
    if not isinstance(steps, list):
        raise URLValidationError("Plan steps must be a list")
    
    if len(steps) == 0:
        raise URLValidationError("Plan must contain at least one step")
    
    # Validate each step's target field (may contain URLs for 'navigate' action)
    for idx, step in enumerate(steps):
        if not isinstance(step, dict):
            raise URLValidationError(f"Step {idx} must be a dictionary")
        
        action = step.get('action', '')
        target = step.get('target', '')
        
        # For navigate actions, target is a URL and must pass URL validation
        if action == 'navigate':
            if not isinstance(target, str) or not target.strip():
                raise URLValidationError(f"Step {idx}: navigate target must be a non-empty string")
            
            validate_url_for_worker(target, f'step[{idx}].target')


def _validate_ai_generated_plan(plan: dict, target_url: str, max_steps: int) -> tuple[bool, str | None]:
    """
    Validate AI-generated test plan structure and content.
    
    Args:
        plan: The AI-generated plan to validate
        target_url: Expected target URL
        max_steps: Maximum allowed steps
    
    Returns:
        Tuple of (is_valid, error_message)
    """
    # Validate required top-level fields
    if not isinstance(plan, dict):
        return False, "Plan must be a dictionary"
    
    required_fields = ['plan_id', 'target_url', 'goal', 'strategy', 'estimated_steps', 'steps', 'assertions']
    for field in required_fields:
        if field not in plan:
            return False, f"Missing required field: {field}"
    
    # Validate steps is a list
    steps = plan.get('steps', [])
    if not isinstance(steps, list):
        return False, "steps must be a list"
    
    if len(steps) == 0:
        return False, "Plan must contain at least one step"
    
    if len(steps) > max_steps:
        return False, f"Plan contains {len(steps)} steps, exceeds max_steps={max_steps}"
    
    # Validate assertions field (required by NestJS and worker)
    assertions = plan.get('assertions', [])
    if not isinstance(assertions, list):
        return False, "assertions must be a list"
    
    # Maximum assertions from worker schema (job.schema.ts)
    MAX_ASSERTIONS = 50
    MAX_ASSERTION_LENGTH = 500
    
    if len(assertions) > MAX_ASSERTIONS:
        return False, f"Plan contains {len(assertions)} assertions, exceeds maximum of {MAX_ASSERTIONS}"
    
    # Validate each assertion
    for idx, assertion in enumerate(assertions):
        if not isinstance(assertion, str):
            return False, f"Assertion {idx}: must be a string"
        
        # Check for empty assertion after trimming
        if not assertion.strip():
            return False, f"Assertion {idx}: must not be empty after trimming"
        
        # Check length
        if len(assertion) > MAX_ASSERTION_LENGTH:
            return False, f"Assertion {idx}: exceeds {MAX_ASSERTION_LENGTH} characters"
    
    # Maximum field lengths from worker schema
    MAX_DESCRIPTION_LENGTH = 500
    MAX_TARGET_LENGTH = MAX_WEBSITE_URL_LENGTH
    MAX_EXPECTED_RESULT_LENGTH = 500
    
    # Validate each step
    for idx, step in enumerate(steps):
        if not isinstance(step, dict):
            return False, f"Step {idx} must be a dictionary"
        
        # Required step fields
        step_required = ['step_number', 'action', 'description', 'target', 'expected_result']
        for field in step_required:
            if field not in step:
                return False, f"Step {idx}: missing required field '{field}'"
        
        # Validate action type against worker-supported actions
        action = step.get('action', '')
        if action not in WORKER_SUPPORTED_ACTIONS:
            return False, f"Step {idx}: invalid action '{action}'. Worker only supports: {', '.join(sorted(WORKER_SUPPORTED_ACTIONS))}"
        
        # Validate step_number
        if step.get('step_number') != idx + 1:
            return False, f"Step {idx}: step_number must be {idx + 1}"
        
        # Validate strings are non-empty and within length limits
        description = step.get('description', '')
        if not isinstance(description, str) or not description.strip():
            return False, f"Step {idx}: description must be a non-empty string"
        if len(description) > MAX_DESCRIPTION_LENGTH:
            return False, f"Step {idx}: description exceeds {MAX_DESCRIPTION_LENGTH} characters"
        
        target = step.get('target', '')
        if not isinstance(target, str) or not target.strip():
            return False, f"Step {idx}: target must be a non-empty string"
        if len(target) > MAX_TARGET_LENGTH:
            return False, f"Step {idx}: target exceeds {MAX_TARGET_LENGTH} characters"
        
        # Validate target for control characters (critical for navigate actions)
        # Note: Full URL validation for navigate action targets is applied in _validate_plan_final()
        # This check catches control characters early; _validate_plan_final() enforces complete
        # URL validation (length, scheme, hostname) for navigate steps before returning to NestJS.
        for i, char in enumerate(target):
            code = ord(char)
            if code <= 31 or code == 127:
                return False, f"Step {idx}: target contains control character at position {i} (ASCII code {code})"
        
        expected_result = step.get('expected_result', '')
        if not isinstance(expected_result, str) or not expected_result.strip():
            return False, f"Step {idx}: expected_result must be a non-empty string"
        if len(expected_result) > MAX_EXPECTED_RESULT_LENGTH:
            return False, f"Step {idx}: expected_result exceeds {MAX_EXPECTED_RESULT_LENGTH} characters"
        
        # Security: Validate target doesn't contain executable code patterns
        dangerous_patterns = ['javascript:', '<script', 'eval(', 'onclick=', 'onerror=']
        if any(pattern in target.lower() for pattern in dangerous_patterns):
            return False, f"Step {idx}: target contains potentially dangerous content"
    
    # Validate target_url with worker validation
    plan_url = plan.get('target_url', '')
    if not plan_url or not isinstance(plan_url, str):
        return False, "target_url must be a non-empty string"
    
    try:
        validate_url_for_worker(plan_url, 'target_url')
    except URLValidationError as e:
        return False, str(e)
    
    return True, None


def _call_nvidia_for_plan(target_url: str, goal: str, max_steps: int, timeout: int = 30) -> dict | None:
    """
    Call NVIDIA NIM API to generate a structured test plan.
    
    Args:
        target_url: Target website URL
        goal: User's testing goal
        max_steps: Maximum number of test steps
        timeout: API timeout in seconds
    
    Returns:
        dict: Validated plan or None if generation fails
    """
    try:
        # Validate config - will raise NvidiaMissingConfigError if missing
        config = _validate_nvidia_config()
        
        endpoint = f"{config['base_url']}/chat/completions"
        
        # Construct prompt for structured output
        system_prompt = f"""You are a QA automation expert. Generate a structured JSON test plan for website testing.

WORKER-SUPPORTED ACTIONS (use ONLY these three):
- navigate: Navigate to a URL
- assert_page_ready: Verify page loaded and content visible (can target specific elements)
- check_runtime_errors: Check for console/network errors

FORBIDDEN ACTIONS (do NOT use):
- verify_auth_flow, verify_search_flow, verify_form_validation
- inspect_navigation, capture_layout_snapshot
- Any other actions not in the supported list

REQUIRED JSON STRUCTURE:
{{
  "plan_id": "plan-<hash>",
  "target_url": "{target_url}",
  "goal": "{goal}",
  "strategy": "ai-generated",
  "estimated_steps": <number>,
  "steps": [
    {{
      "step_number": 1,
      "action": "<navigate|assert_page_ready|check_runtime_errors>",
      "description": "Brief step description (max 500 chars)",
      "target": "{target_url} (use this exact URL for every step)",
      "expected_result": "What should happen (max 500 chars)"
    }}
  ],
  "assertions": ["assertion 1", "assertion 2"]
}}

SECURITY RULES:
- Use ONLY the three worker-supported actions listed above
- Never include JavaScript code in targets
- Every step target must be the exact supplied target_url; never use CSS selectors or external URLs
- Maximum {max_steps} steps
- Descriptions, expected_result: max 500 characters
- Target: max 2048 characters

Generate ONLY valid JSON, no markdown, no explanations."""

        user_prompt = f"""Create a {max_steps}-step test plan for:
URL: {target_url}
Goal: {goal}

Return ONLY the JSON plan."""

        payload = {
            'model': config['model_name'],
            'messages': [
                {'role': 'system', 'content': system_prompt},
                {'role': 'user', 'content': user_prompt},
            ],
            'temperature': 0.7,
            'top_p': 0.95,
            'max_tokens': 2048,
            'seed': 42,
            'chat_template_kwargs': {
                'enable_thinking': False,
            },
        }
        
        headers = {
            'Authorization': f"Bearer {config['api_key']}",
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        }
        
        request = urllib.request.Request(
            endpoint,
            data=json.dumps(payload).encode('utf-8'),
            headers=headers,
            method='POST',
        )
        
        with urllib.request.urlopen(request, timeout=timeout) as response:
            response_data = json.loads(response.read().decode('utf-8'))
            
            choices = response_data.get('choices', [])
            if not choices:
                logger.warning("NVIDIA API returned no choices")
                return None
            
            content = choices[0].get('message', {}).get('content', '').strip()
            if not content:
                logger.warning("NVIDIA API returned empty content")
                return None
            
            # Try to parse JSON (handle markdown code blocks if present)
            content_cleaned = content
            if content.startswith('```'):
                # Remove markdown code fences
                lines = content.split('\n')
                content_cleaned = '\n'.join(
                    line for line in lines 
                    if not line.strip().startswith('```')
                )
            
            try:
                plan = json.loads(content_cleaned)
            except json.JSONDecodeError as e:
                logger.warning(f"Failed to parse NVIDIA response as JSON: {e}")
                return None
            
            # Validate the plan structure and security
            is_valid, error_msg = _validate_ai_generated_plan(plan, target_url, max_steps)
            if not is_valid:
                logger.warning(f"AI-generated plan validation failed: {error_msg}")
                return None
            
            # Add plan_id if missing
            if not plan.get('plan_id'):
                digest = hashlib.sha256(f'{target_url}|{goal}|{max_steps}'.encode('utf-8')).hexdigest()[:12]
                plan['plan_id'] = f'plan-ai-{digest}'
            
            # Ensure strategy is set
            plan['strategy'] = 'ai-generated'
            
            logger.info(f"Successfully generated AI plan: {plan['plan_id']}")
            return plan
            
    except NvidiaConnectionError as e:
        logger.info(f"NVIDIA API unavailable: {e}")
        return None
    except Exception as e:
        logger.warning(f"Unexpected error calling NVIDIA API: {e}")
        return None


def generate_deterministic_plan(target_url: str, goal: str, max_steps: int = 5) -> dict:
    """
    Generate a deterministic, repeatable website test plan using worker-supported actions only.
    
    Uses only: navigate, assert_page_ready, check_runtime_errors
    
    Args:
        target_url: Target website URL
        goal: User's testing goal
        max_steps: Maximum number of test steps
    
    Returns:
        dict: Validated test plan
    
    Raises:
        URLValidationError: If target_url fails validation
    """
    # Validate target_url before generating plan
    validate_url_for_worker(target_url, 'target_url')
    
    digest = hashlib.sha256(f'{target_url}|{goal}|{max_steps}'.encode('utf-8')).hexdigest()[:12]

    candidate_steps = [
        {
            'action': 'navigate',
            'description': 'Navigate to target application entry URL',
            'target': target_url,
            'expected_result': 'Document responds with HTTP 2xx/3xx and completes initial load',
        },
        {
            'action': 'assert_page_ready',
            'description': 'Verify document title and primary landmark visibility',
            'target': 'main, [role="main"], body',
            'expected_result': 'Page title is non-empty and primary content is visible',
        },
    ]

    # Add goal-specific step if applicable (uses only supported actions)
    goal_step = _build_goal_specific_step(target_url, goal)
    if goal_step is not None:
        candidate_steps.append(goal_step)

    # Always include error checking as final step
    candidate_steps.append({
        'action': 'check_runtime_errors',
        'description': 'Monitor browser console and network responses during baseline checks',
        'target': target_url,
        'expected_result': 'Zero uncaught page errors, console errors, or HTTP 5xx responses',
    })

    # Respect max_steps limit - take first max_steps candidates
    steps = [
        {'step_number': index, **step}
        for index, step in enumerate(candidate_steps[:max_steps], start=1)
    ]

    plan = {
        'plan_id': f'plan-{digest}',
        'target_url': target_url,
        'goal': goal,
        'strategy': 'deterministic-baseline',
        'estimated_steps': len(steps),
        'steps': steps,
        'assertions': [
            'Entry URL returns HTTP status < 400',
            'Document has a non-empty title and visible primary content',
            'Zero uncaught page errors or HTTP 5xx responses during execution',
        ],
    }
    
    # Apply final validation before returning
    _validate_plan_final(plan)
    
    return plan


def generate_ai_plan(target_url: str, goal: str, max_steps: int = 5) -> dict:
    """
    Generate an AI-enhanced test plan using NVIDIA NIM.
    
    Falls back to deterministic plan if:
    - NVIDIA config is missing
    - API call times out
    - API returns error
    - Generated plan is invalid
    
    Args:
        target_url: Target website URL
        goal: User's testing goal
        max_steps: Maximum number of test steps (1-20)
    
    Returns:
        dict: Test plan with 'strategy' indicating 'ai-generated' or 'deterministic-fallback'
    
    Raises:
        URLValidationError: If target_url fails validation
    """
    # Validate target_url before attempting any plan generation
    validate_url_for_worker(target_url, 'target_url')
    
    # Try AI-powered generation first
    ai_plan = _call_nvidia_for_plan(target_url, goal, max_steps)
    
    if ai_plan is not None:
        # Apply final validation to AI-generated plan
        try:
            _validate_plan_final(ai_plan)
            return ai_plan
        except URLValidationError as e:
            logger.warning(f"AI-generated plan failed final validation: {e}")
            # Fall through to deterministic fallback
    
    # Fallback to deterministic planner
    logger.info("Falling back to deterministic planner")
    fallback_plan = generate_deterministic_plan(target_url, goal, max_steps)
    fallback_plan['strategy'] = 'deterministic-fallback'
    
    # Final validation already applied in generate_deterministic_plan
    return fallback_plan
