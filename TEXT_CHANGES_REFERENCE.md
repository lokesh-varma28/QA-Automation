# Text Changes Reference — Part 2B.1

Quick reference for all customer-friendly text improvements.

---

## Form Heading & Description

**BEFORE:**
```
Launch Test Run

Submit websiteUrl and testGoal to POST /api/v1/test-runs 
(Django AI planner + Playwright Chromium worker).
```

**AFTER:**
```
Analyze Your Website

AutoQA checks for accessibility issues, broken links, navigation 
problems, and usability concerns. Enter your website URL to get started.
```

---

## Field Labels

| Element | Before | After |
|---------|--------|-------|
| URL Label | Website URL | Website URL |
| URL Hint | Public http:// or https:// URL | Your website address |
| URL Placeholder | `https://example.com/login` | `https://www.yoursite.com` |
| Goal Label | Test goal | What would you like to check? |
| Goal Placeholder | "e.g., Verify login form validation..." | "Describe what you want to test. For example: Check the login page..." |
| Templates Label | Templates: | Quick templates: |

---

## Buttons

| Button | Before | After |
|--------|--------|-------|
| Primary (idle) | Create Test Run | Analyze Website |
| Primary (submitting) | Generating Test Plan... | Analyzing Website... |
| Secondary | Clear | Clear |
| Settings Link | Inspect API routes | Advanced settings |
| Success Action | Inspect Full Run Details | View Full Report |
| History Link (error) | Open Test History | View History |
| History Link (success) | View in Test History | View All Analyses |
| JSON Toggle (show) | Show Raw JSON | Show Technical Details |
| JSON Toggle (hide) | Hide Raw JSON | Hide Technical Details |

---

## URL Validation Errors

| Scenario | Before | After |
|----------|--------|-------|
| Empty | Enter a target website URL to test (e.g. https://app.example.com). | Please enter your website URL (e.g., https://www.yoursite.com) |
| Too long | Website URL must be at most 2048 characters. | Website URL is too long (maximum 2048 characters) |
| Spaces | Website URL cannot contain spaces, control characters, or backslashes. | Website URL cannot contain spaces or special control characters |
| Bad format | Invalid URL format. Example: https://staging.example.com/login | Invalid URL format. Please use https://www.yoursite.com |
| Non-web protocol | Only http:// and https:// URLs are supported. | Only standard web URLs (http:// or https://) are supported |
| With credentials | Website URL must not contain embedded credentials. | Website URL cannot contain username or password |
| Invalid domain | Enter a valid domain name or localhost URL. | Please enter a valid website address |

---

## Goal Validation Errors

| Scenario | Before | After |
|----------|--------|-------|
| Too short | Describe the user flow or assertion goal (at least 8 characters). | Please describe what you'd like to check (at least 8 characters) |
| Too long | Test goal must be at most 500 characters. | Description is too long (maximum 500 characters) |
| Bad chars | Test goal must not contain invalid control characters. | Description contains invalid characters |

---

## Error States

| Type | Before | After |
|------|--------|-------|
| Timeout | Request Timed Out | Analysis Timed Out |
| Network | NestJS API Unreachable | Connection Error |
| HTTP Error | Request Failed (HTTP 400) | Analysis Failed (HTTP 400) |
| Generic | Test Run Request Failed | Analysis Failed |

---

## Success States

| Status | Before | After |
|--------|--------|-------|
| Running | Test Run Dispatched to Playwright | Website Analysis In Progress |
| Passed | Test Run Passed | Analysis Complete |
| Planned | Test Plan Generated | Analysis Started |
| Created | Test Run Created | Analysis Created |

---

## Success Message Body

**BEFORE:**
```
Backend persisted run run-abc-123 in running status. 
Playwright Chromium checks are executing asynchronously 
and update automatically in the dashboard.
```

**AFTER:**
```
AutoQA is analyzing your website. This typically takes 15-30 seconds. 
Results will appear automatically below.
```

---

## Field Labels in Success/Error

| Field | Before | After |
|-------|--------|-------|
| URL | Target URL | Website |
| Goal | Test Goal | Test Focus |
| Timestamp | Created / Planned | Started |
| Plan | Planner Output | Test Plan |
| Run ID | Persisted failed run ID: | Run ID: |

---

## Goal Templates

| Label | Before | After |
|-------|--------|-------|
| Template 1 | Auth & Login Flow | Login Page |
| Template 2 | Checkout & Cart Totals | Shopping Cart |
| Template 3 | Mobile Responsive Audit | Mobile View |

---

## Template Goals

### Template 1: Login Page

**BEFORE:**
```
Verify login form validation, invalid credential error banner, 
and successful redirect after sign in.
```

**AFTER:**
```
Check the login form works correctly with validation, error 
messages, and successful sign-in.
```

### Template 2: Shopping Cart

**BEFORE:**
```
Add an item to cart, apply a discount code, update item quantity, 
and verify order totals recalculate cleanly.
```

**AFTER:**
```
Test adding items to cart, applying discounts, and updating 
quantities to ensure prices calculate correctly.
```

### Template 3: Mobile View

**BEFORE:**
```
Check navigation drawer, primary call-to-action visibility, and 
absence of horizontal overflow at 390px width.
```

**AFTER:**
```
Check the site works well on mobile screens, with accessible 
navigation and no layout issues.
```

---

## API Connection Warning

**BEFORE:**
```
Note: Last health check reported the NestJS API offline. 
Submitting will still attempt POST /test-runs.
```

**AFTER:**
```
Note: Connection check reported an issue, but we'll still 
attempt to analyze your website.
```

---

## Sidebar Panel

**BEFORE:**
```
Milestone 4 Pipeline Scope
Live NestJS + Django planning + Playwright execution boundaries

✓ Input Validation & SSRF Guard — Active (Client + API + Worker)
✓ Test Plan Creation — Live (POST /api/v1/test-runs)
✓ AI Test Planner — Live (Django REST Framework)
✓ Playwright Browser Execution — Live (Headless Chromium Worker)
○ Run Storage — In-Memory (NestJS Session)
```

**AFTER:**
```
How AutoQA Works
Automated website testing in three simple steps

1. AI Planning — Creates a test plan based on your goal
2. Browser Testing — Runs automated checks in real browser
3. Issue Detection — Finds accessibility and usability problems
4. Detailed Report — Get clear, actionable recommendations
```

---

## New Content (Added)

### Time Expectation Notice
```
ℹ️ The analysis may take 15-30 seconds. AutoQA will inspect your 
website and generate a detailed report with findings and recommendations.
```

---

## Summary Statistics

- **40+** UI text changes
- **10+** validation message improvements
- **3** template redesigns
- **8** button label updates
- **6** status title updates
- **1** new info notice
- **1** sidebar replacement

All changes preserve functionality while improving customer experience.
