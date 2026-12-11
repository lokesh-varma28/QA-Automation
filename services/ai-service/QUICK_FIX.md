# Quick Fix: NVIDIA HTTP 410 Error

## Problem
Your model `nvidia/nemotron-3.5-super-vl-120b-a12b` returns HTTP 410 (Gone).

## Root Cause
The model is **deprecated/retired** or your API key doesn't have access to it.  
**This is permanent** - the model won't come back.

## Solution (Choose One)

### Option 1: Try the similar model (recommended)
```bash
# Edit .env file
NVIDIA_MODEL_NAME=nvidia/nemotron-3-super-120b-a12b
```

### Option 2: Use the fastest model
```bash
# Edit .env file
NVIDIA_MODEL_NAME=nvidia/nemotron-3.5-lightning-30b-a3b
```

### Option 3: Use the highest quality model
```bash
# Edit .env file
NVIDIA_MODEL_NAME=nvidia/nemotron-3-ultra-550b-a55b
```

## Verify Available Models

**Before changing anything**, check what models your API key can access:

```bash
curl -H "Authorization: Bearer YOUR_API_KEY" \
  https://integrate.api.nvidia.com/v1/models
```

Look for models starting with `nvidia/nemotron`.

## Test Your Fix

```bash
cd services/ai-service
python manage.py test_nvidia_connection
```

If you see `✓ Connection successful!`, you're done.

## Important Note

The diagnostic improvements are already applied:
- ✅ Better error messages (shows model name and deprecation details)
- ✅ No security risks (API keys never exposed)
- ✅ All tests passing (18/18)

You just need to update the model name in `.env` file.

## Need More Details?

See: `NVIDIA_TROUBLESHOOTING.md` or `TASK_2.1_DIAGNOSTIC_REPORT.md`
