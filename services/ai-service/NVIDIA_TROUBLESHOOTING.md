# NVIDIA NIM API Troubleshooting Guide

## HTTP 410 Error: Model Deprecated

### What is HTTP 410?

HTTP 410 "Gone" is NVIDIA's standard response code when a model has been:
- **Retired/End-of-life**: The model is permanently unavailable
- **Deprecated**: Replaced by a newer version
- **Access restricted**: Not available with your API key tier

**Key distinction**: Unlike temporary errors (429, 500), HTTP 410 is **permanent** and the model will never return.

### Current Issue

The model `nvidia/nemotron-3.5-super-vl-120b-a12b` is returning HTTP 410, which means:
1. The model may have been retired or replaced
2. Your API key may not have access to this specific model
3. The model ID may have changed or been deprecated

### Diagnostic Improvements Made

The following changes have been implemented to improve error diagnostics:

1. **New Exception Type**: `NvidiaModelDeprecatedError` 
   - Specifically handles HTTP 410 responses
   - Provides clear indication that the issue is permanent

2. **Enhanced Error Reporting**
   - Extracts `message`, `type`, and `code` from NVIDIA error responses
   - Displays sanitized error details (no API keys exposed)
   - Includes model name in error messages

3. **Management Command Updates**
   - `python manage.py test_nvidia_connection` now provides:
     - Clear HTTP 410 diagnosis
     - List of common replacement models
     - Actionable troubleshooting steps

4. **Comprehensive Tests**
   - Added tests for HTTP 410 handling
   - Verified error detail extraction
   - Ensured security (API keys never exposed)

### How to Verify Available Models

**Option 1: Use the NVIDIA API (Recommended)**

```bash
# List all models available to your API key
curl -H "Authorization: Bearer YOUR_API_KEY" \
  https://integrate.api.nvidia.com/v1/models
```

**Option 2: Check NVIDIA Build Platform**

Visit: https://build.nvidia.com/explore/discover

**Option 3: Check NVIDIA API Documentation**

Visit: https://docs.api.nvidia.com/nim/reference/

### Recommended Replacement Models

Based on NVIDIA's current catalog (as of investigation date), consider these alternatives:

#### For Vision-Language Tasks (Replacement for nemotron-3.5-super-vl-120b-a12b):

1. **nvidia/nemotron-3-ultra-550b-a55b**
   - Largest, highest quality
   - 550B total parameters, 55B active
   - Best for complex vision-language tasks

2. **nvidia/nemotron-3-super-120b-a12b**
   - 120B total parameters, 12B active
   - Good balance of speed and quality
   - Similar size to your current model

3. **nvidia/nemotron-3.5-lightning-30b-a3b**
   - Faster, more efficient
   - 30B total parameters, 3B active
   - Good for high-throughput scenarios

#### Important Configuration for Reasoning Models

If you switch to any Nemotron 3+ model, you may need to disable reasoning mode:

```python
payload = {
    'model': 'nvidia/nemotron-3-super-120b-a12b',
    'messages': [...],
    'chat_template_kwargs': {
        'enable_thinking': False  # Important: Disable reasoning to avoid token overhead
    }
}
```

**Why?** These models enable reasoning by default, which:
- Consumes more tokens (hundreds vs. tens)
- Takes longer to respond
- May exhaust your `max_tokens` budget with reasoning, leaving no room for the actual answer

### Troubleshooting Steps

1. **Verify your API key has access**
   ```bash
   cd services/ai-service
   python manage.py test_nvidia_connection
   ```

2. **List available models**
   ```bash
   curl -H "Authorization: Bearer YOUR_API_KEY" \
     https://integrate.api.nvidia.com/v1/models | python -m json.tool
   ```

3. **Update your model in `.env`**
   ```env
   NVIDIA_MODEL_NAME=nvidia/nemotron-3-super-120b-a12b
   ```

4. **Test the new model**
   ```bash
   python manage.py test_nvidia_connection
   ```

### Response Body Handling

The service now extracts and displays:
- `error.message`: Human-readable error description
- `error.type`: Error category (e.g., `model_deprecated`)
- `error.code`: Machine-readable error code (e.g., `gone`)

Example HTTP 410 response from NVIDIA:
```json
{
  "error": {
    "message": "Model nvidia/nemotron-3.5-super-vl-120b-a12b has reached end of life on 2026-08-26",
    "type": "model_deprecated",
    "code": "gone"
  }
}
```

### Security Notes

The diagnostic improvements maintain strict security:
- ✅ API keys are **never** logged or displayed
- ✅ Request headers are **never** printed
- ✅ Full request objects are **never** shown
- ✅ Only sanitized error messages from NVIDIA are displayed

### References

- **NVIDIA Forums**: [Model Retirements and HTTP 410](https://forums.developer.nvidia.com/t/nvidia-nim-model-retirements-what-a-410-gone-does-to-a-fallback-chain-and-how-we-survive-it-now/383950)
- **NVIDIA Build Platform**: https://build.nvidia.com/
- **NVIDIA API Docs**: https://docs.api.nvidia.com/nim/reference/

### Code Changes Summary

**Files Modified:**
1. `planner/nvidia_service.py`
   - Added `NvidiaModelDeprecatedError` exception
   - Enhanced error extraction (message, type, code)
   - Added HTTP 410 specific handling

2. `planner/management/commands/test_nvidia_connection.py`
   - Added `NvidiaModelDeprecatedError` handler
   - Provides actionable guidance for model deprecation

3. `planner/test_nvidia_service.py`
   - Added test for HTTP 410 handling
   - Added test for error detail extraction
   - All tests pass (18 total)

**All changes are backward-compatible and maintain security standards.**
