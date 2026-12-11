# NVIDIA API Access Testing

## Overview

The `test_nvidia_access` management command verifies NVIDIA API authentication and model availability by querying the models endpoint.

## Usage

```bash
python manage.py test_nvidia_access [--timeout TIMEOUT]
```

### Options

- `--timeout`: Request timeout in seconds (default: 10)

## What It Tests

1. **Authentication**: Verifies that the configured API key is valid
2. **API Access**: Confirms that the endpoint is reachable
3. **Model Availability**: Checks if the configured model is in the available models list

## Output Format

The command prints exactly these items:

```
Status: <HTTP_STATUS_CODE>
Authentication: <Succeeded|Failed (reason)>
Model '<MODEL_NAME>': <Present|Absent|Skipped (reason)>
Error: <sanitized_error_message>  # Only shown on failure
```

### Example Outputs

#### Success Case
```
Status: 200
Authentication: Succeeded
Model 'nvidia/nemotron-3.5-super-vl-120b-a12b': Present
```

#### HTTP 403 Forbidden
```
Status: 403
Authentication: Failed (Access forbidden)
Error: Model access requires subscription
```

#### HTTP 401 Unauthorized
```
Status: 401
Authentication: Failed (Invalid API key)
Error: Invalid authentication credentials
```

#### Network Timeout
```
Status: Network error
Authentication: Failed (Network timeout or unreachable)
Error: Request timed out after 10 seconds
```

#### Missing Configuration
```
Error: NVIDIA_API_KEY not configured
```

## Configuration

The command reads from Django settings:

- `NVIDIA_API_KEY`: Required. API key from https://build.nvidia.com/
- `NVIDIA_BASE_URL`: Required. Defaults to `https://integrate.api.nvidia.com/v1`
- `NVIDIA_MODEL_NAME`: Optional. If set, checks if model is available

## Security

- Never prints or logs the API key
- Never exposes the Authorization header
- Sanitizes error messages to remove sensitive data
- Limits error message length to 200 characters

## Testing

Run the unit tests:

```bash
python manage.py test planner.tests_management_commands
```

The test suite includes:
- ✓ HTTP 200 with configured model present
- ✓ HTTP 200 with configured model absent
- ✓ HTTP 401 Unauthorized
- ✓ HTTP 403 Forbidden
- ✓ Network timeout
- ✓ Malformed JSON response
- ✓ Missing API key
- ✓ Missing base URL
- ✓ Model check skipped when not configured
- ✓ Various error response formats

## Comparison with `test_nvidia_connection`

| Feature | `test_nvidia_access` | `test_nvidia_connection` |
|---------|---------------------|-------------------------|
| Endpoint | GET /models | POST /chat/completions |
| Purpose | Verify auth & model availability | Test full API functionality |
| Makes LLM call | No | Yes (simple prompt) |
| Uses tokens | No | Yes (minimal) |
| Output | Status, auth, model check | Full response with tokens |
| Use case | Diagnose 403 errors | Verify working integration |

## Troubleshooting HTTP 403

If you receive HTTP 403 Forbidden, the model may require:

1. A paid NVIDIA AI Enterprise subscription
2. Different account tier (free vs paid)
3. Geographic or organizational access
4. Model moved to different access tier

**Recommended Actions:**

1. Visit https://build.nvidia.com/explore/discover
2. Check if model shows "Free" or "Subscription Required"
3. Try a different model marked as "Free"
4. Verify your NVIDIA account status and tier
5. Use this command to list all accessible models

## Implementation Details

**Location:** `services/ai-service/planner/management/commands/test_nvidia_access.py`

**Key Features:**
- Uses `urllib.request` for HTTP requests (consistent with existing code)
- Handles multiple error response formats from NVIDIA API
- Comprehensive exception handling for network errors, timeouts, and malformed JSON
- Mocked unit tests for all error scenarios
- No external dependencies beyond Django and Python stdlib

**Tests Location:** `services/ai-service/planner/tests_management_commands.py`

**Test Coverage:**
- 11 unit tests covering all success and error paths
- All tests use mocking to avoid real API calls
- Tests verify exact output format
- Tests confirm credentials are never exposed
