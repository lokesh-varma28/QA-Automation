# AI Planner Quick Reference Guide

## Overview
The AI Planner uses NVIDIA NIM to generate intelligent test plans with automatic fallback to deterministic planning.

---

## Quick Start

### Use AI Planner in Code
```python
from planner.services import generate_ai_plan

plan = generate_ai_plan(
    target_url='https://example.com',
    goal='Test user login and navigation',
    max_steps=5
)

# Check which planner was used
print(f"Strategy: {plan['strategy']}")  # 'ai-generated' or 'deterministic-fallback'
print(f"Steps: {len(plan['steps'])}")
```

### Use via REST API
```bash
curl -X POST http://localhost:8000/api/planner/ai-plan/ \
  -H "Content-Type: application/json" \
  -d '{
    "target_url": "https://example.com",
    "goal": "Test checkout flow",
    "max_steps": 5
  }'
```

---

## Response Format

### Success (AI-Generated)
```json
{
  "success": true,
  "planner_mode": "ai-nvidia",
  "plan": {
    "plan_id": "plan-ai-abc123",
    "target_url": "https://example.com",
    "goal": "Test checkout flow",
    "strategy": "ai-generated",
    "estimated_steps": 5,
    "steps": [
      {
        "step_number": 1,
        "action": "navigate",
        "description": "Navigate to homepage",
        "target": "https://example.com",
        "expected_result": "Page loads successfully"
      }
    ],
    "assertions": ["Checkout completes", "No errors"]
  }
}
```

### Fallback (Deterministic)
```json
{
  "success": true,
  "planner_mode": "deterministic-fallback",
  "plan": {
    "plan_id": "plan-def456",
    "strategy": "deterministic-fallback",
    ...
  }
}
```

---

## Allowed Action Types

The automation worker supports only these **3 action types**:

1. **navigate** - Navigate to a URL (target must be a valid HTTP/HTTPS URL)
2. **assert_page_ready** - Verify page loaded and content visible (target is a CSS selector or landmark)
3. **check_runtime_errors** - Check for console/network errors (target is typically the page URL)

**Previously supported actions (now deprecated):**
- `verify_auth_flow`, `verify_search_flow`, `verify_form_validation`
- `inspect_navigation`, `capture_layout_snapshot`

These legacy actions are no longer supported by the automation worker. If the AI generates plans containing unsupported actions, the planner will automatically fall back to deterministic mode.

**Action Synchronization:**
- Django planner enforces `WORKER_SUPPORTED_ACTIONS` from `services.py`
- Automation worker validates against `SUPPORTED_ACTIONS` schema
- Both must remain synchronized to prevent execution errors

---

## Fallback Triggers

The AI planner automatically falls back to deterministic planning when:

### Configuration Issues
- ❌ Missing `NVIDIA_API_KEY`
- ❌ Missing `NVIDIA_BASE_URL`
- ❌ Missing `NVIDIA_MODEL_NAME`

### Network/API Errors
- ❌ Connection timeout (>30s)
- ❌ HTTP 401 (Invalid API key)
- ❌ HTTP 403 (Access forbidden)
- ❌ HTTP 429 (Rate limit exceeded)
- ❌ HTTP 5xx (Server errors)

### Response Issues
- ❌ Invalid JSON
- ❌ Empty response
- ❌ Missing required fields

### Validation Failures
- ❌ Invalid action types
- ❌ Dangerous content (JavaScript, scripts, event handlers)
- ❌ Exceeds max_steps
- ❌ Schema violations

---

## Security Features

### Automatic Rejection
The AI planner automatically rejects plans containing:
- JavaScript URLs (`javascript:alert(1)`)
- Script tags (`<script>`)
- Event handlers (`onclick=`, `onerror=`)
- eval() calls
- Arbitrary code execution patterns

### API Key Protection
- ✅ Never logged
- ✅ Never in exception messages
- ✅ Never in API responses
- ✅ Redacted in all outputs

---

## Configuration

### Environment Variables
```env
# Required for AI planning
NVIDIA_API_KEY=nvapi-xxxxxxxxxxxxxxxxxxxxx
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
NVIDIA_MODEL_NAME=nvidia/nemotron-3.5-super-vl-120b-a12b
```

If any are missing, the planner automatically uses deterministic mode.

---

## Testing

### Run Tests
```bash
# All AI planner tests
python manage.py test planner.test_ai_planner

# Specific test class
python manage.py test planner.test_ai_planner.AIPlanValidationTests

# Specific test
python manage.py test planner.test_ai_planner.AIPlanValidationTests.test_valid_plan_passes_validation
```

### Mock NVIDIA Responses in Tests
```python
from unittest.mock import MagicMock, patch

@patch('planner.services.urllib.request.urlopen')
def test_my_feature(self, mock_urlopen):
    # Mock successful AI response
    mock_response = MagicMock()
    mock_response.read.return_value = json.dumps({
        'choices': [{'message': {'content': json.dumps(my_plan)}}]
    }).encode('utf-8')
    mock_response.__enter__ = MagicMock(return_value=mock_response)
    mock_response.__exit__ = MagicMock(return_value=False)
    mock_urlopen.return_value = mock_response
    
    # Test your code
    plan = generate_ai_plan('https://example.com', 'Test', 3)
    self.assertEqual(plan['strategy'], 'ai-generated')
```

---

## Troubleshooting

### AI Always Falls Back to Deterministic

**Check 1: Configuration**
```python
from django.conf import settings
print(f"API Key: {'SET' if settings.NVIDIA_API_KEY else 'MISSING'}")
print(f"Base URL: {settings.NVIDIA_BASE_URL}")
print(f"Model: {settings.NVIDIA_MODEL_NAME}")
```

**Check 2: Test Connection**
```bash
python manage.py test_nvidia_access
```

**Check 3: Review Logs**
```python
import logging
logging.getLogger('planner.services').setLevel(logging.DEBUG)
```

### Plan Validation Fails

**Common Issues:**
- Using unsupported action types
- JavaScript in target fields
- Missing required fields
- Wrong step numbering

**Debug:**
```python
from planner.services import _validate_ai_generated_plan

is_valid, error = _validate_ai_generated_plan(my_plan, target_url, max_steps)
if not is_valid:
    print(f"Validation error: {error}")
```

### Timeout Issues

**Increase Timeout:**
```python
# Default is 30s
plan = _call_nvidia_for_plan(url, goal, steps, timeout=60)
```

**Check Network:**
```bash
curl -I https://integrate.api.nvidia.com/v1/chat/completions
```

---

## Best Practices

### 1. Always Handle Both Strategies
```python
plan = generate_ai_plan(url, goal, steps)

if plan['strategy'] == 'ai-generated':
    # AI successfully generated plan
    log_ai_success()
elif plan['strategy'] == 'deterministic-fallback':
    # Fallback was used
    log_fallback()
```

### 2. Set Reasonable max_steps
```python
# Good: Specific, achievable goals
plan = generate_ai_plan(url, 'Test login form', max_steps=3)

# Avoid: Too many steps, vague goals
plan = generate_ai_plan(url, 'Test everything', max_steps=20)
```

### 3. Provide Clear Goals
```python
# Good: Specific goals
"Test user authentication flow"
"Verify product search functionality"
"Test checkout process with valid payment"

# Avoid: Vague goals
"Test the site"
"Make sure it works"
```

### 4. Monitor Fallback Rate
```python
# Track which strategy is used
from collections import Counter

strategies = Counter()
for test in tests:
    plan = generate_ai_plan(test['url'], test['goal'], 5)
    strategies[plan['strategy']] += 1

print(f"AI Success Rate: {strategies['ai-generated'] / sum(strategies.values()) * 100}%")
```

### 5. Test Both Modes
```python
# Always test fallback behavior
@override_settings(NVIDIA_API_KEY='')
def test_fallback_works(self):
    plan = generate_ai_plan('https://example.com', 'Test', 3)
    self.assertEqual(plan['strategy'], 'deterministic-fallback')
```

---

## API Endpoints

### AI-Powered Endpoint
```
POST /api/planner/ai-plan/
```

**Features:**
- Uses NVIDIA NIM
- Automatic fallback
- Validates security
- Returns AI-generated or deterministic plan

### Deterministic Endpoint (Original)
```
POST /api/planner/plan/
```

**Features:**
- No AI, always deterministic
- Fast, reliable
- No external dependencies
- Unchanged behavior

---

## Common Patterns

### Pattern 1: Try AI, Fallback Explicit
```python
from planner.services import generate_ai_plan, generate_deterministic_plan

try:
    plan = generate_ai_plan(url, goal, steps)
    if plan['strategy'] == 'ai-generated':
        return plan
except Exception as e:
    logger.warning(f"AI failed: {e}")

# Explicit fallback
return generate_deterministic_plan(url, goal, steps)
```

### Pattern 2: Choose Based on Config
```python
from django.conf import settings

def get_plan(url, goal, steps):
    if settings.NVIDIA_API_KEY:
        return generate_ai_plan(url, goal, steps)
    else:
        return generate_deterministic_plan(url, goal, steps)
```

### Pattern 3: A/B Testing
```python
import random

def get_plan_ab_test(url, goal, steps):
    if random.random() < 0.5:
        # 50% AI
        plan = generate_ai_plan(url, goal, steps)
        plan['ab_group'] = 'ai'
    else:
        # 50% deterministic
        plan = generate_deterministic_plan(url, goal, steps)
        plan['ab_group'] = 'deterministic'
    return plan
```

---

## Performance Considerations

### Latency
- **AI mode**: 2-5 seconds (NVIDIA API call)
- **Deterministic mode**: <100ms (local generation)
- **Timeout**: 30 seconds max

### Recommendations
- Use AI for complex scenarios
- Use deterministic for quick tests
- Cache plans when possible
- Monitor API quota usage

---

## Support & Resources

### Documentation
- Main docs: `NVIDIA_AI_PLANNER_INTEGRATION_COMPLETE.md`
- Tests: `planner/test_ai_planner.py`
- Service: `planner/services.py`

### NVIDIA Resources
- API Docs: https://docs.nvidia.com/nim/
- Build Portal: https://build.nvidia.com/
- Model Catalog: https://build.nvidia.com/explore/discover

### Internal Contacts
- Architecture: `ARCHI.md`
- Settings: `config/settings.py`
- Tests: Run `python manage.py test planner --help`
