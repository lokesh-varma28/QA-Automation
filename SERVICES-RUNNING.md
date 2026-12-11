# AutoQA Services — All Running ✅

**Status:** All 4 services successfully started  
**Date:** December 5, 2026, 12:08 PM

---

## 🌐 Service URLs

### 1. **React Dashboard** (Frontend)
**URL:** http://localhost:5173/  
**Status:** ✅ Running  
**Tech:** React 19 + Vite + TypeScript  
**Terminal ID:** 34

**What to do:**
1. Open http://localhost:5173/ in your browser
2. Click "Analyze Your First Website"
3. Enter your actual website URL (e.g., https://yoursite.com)
4. Select a goal template or write your own
5. Click "Analyze Website"

---

### 2. **NestJS API Gateway** (Backend)
**URL:** http://localhost:4000/api/v1  
**Health Check:** http://localhost:4000/api/v1/health  
**Status:** ✅ Running  
**Tech:** NestJS 12 + Prisma + PostgreSQL  
**Terminal ID:** 33

**Database:** ✅ Connected to Supabase PostgreSQL  
**Repository:** PrismaTestRunsRepository (production mode)

---

### 3. **Django AI Planner** (AI Service)
**URL:** http://127.0.0.1:8001/  
**Endpoint:** http://127.0.0.1:8001/api/v1/planner/plan/  
**Status:** ✅ Running  
**Tech:** Django 6.1.3 + Django REST Framework  
**Terminal ID:** 28

**Provider:** NVIDIA NIM (configured)  
**Fallback:** Deterministic planner available

---

### 4. **Playwright Automation Worker**
**URL:** http://127.0.0.1:4100  
**Status:** ✅ Running  
**Tech:** Node.js + Express + Playwright Chromium  
**Terminal ID:** 32

**Mode:** Headless Chromium  
**Concurrency:** 1 job at a time  
**Security:** SSRF protection enabled

---

## 🔄 Service Communication Flow

```
User Browser (localhost:5173)
       ↓
React Dashboard
       ↓
NestJS API (localhost:4000/api/v1)
       ↓ POST /test-runs
       ├→ Django AI Planner (127.0.0.1:8001) — Generate test plan
       └→ Automation Worker (127.0.0.1:4100) — Execute in Chromium
              ↓
       Returns execution results to NestJS
              ↓
       Saved to PostgreSQL (Supabase)
              ↓
       Displayed in React Dashboard
```

---

## 📋 Terminal Process IDs

| Service | Terminal ID | Status | Command |
|---------|-------------|--------|---------|
| Django AI | 28 | ✅ Running | `.venv\Scripts\python.exe manage.py runserver 8001` |
| Automation Worker | 32 | ✅ Running | `npm run dev` (tsx watch) |
| NestJS API | 33 | ✅ Running | `npm run start:dev` (nest start --watch) |
| React Dashboard | 34 | ✅ Running | `npm run dev` (vite) |

---

## 🎯 Quick Test

**Open in your browser:**  
👉 **http://localhost:5173/**

**You should see:**
- AutoQA dashboard
- "Getting Started with AutoQA" section
- "Analyze Your First Website" button
- Empty "Recent Website Audits" (no sample data)

**Test the platform:**
1. Click "Analyze Your First Website"
2. Enter: `https://www.example.com` (or your own website)
3. Click a goal template (e.g., "Mobile View")
4. Click "Analyze Website"
5. Watch the analysis run in real-time
6. View the report with findings and screenshots

---

## 🛠️ Managing Services

### Stop All Services
```powershell
# Using Kiro tool (from agent):
control_pwsh_process --action stop --terminalId 28
control_pwsh_process --action stop --terminalId 32
control_pwsh_process --action stop --terminalId 33
control_pwsh_process --action stop --terminalId 34
```

### Restart a Specific Service

**Example: Restart NestJS API**
```powershell
# Stop
control_pwsh_process --action stop --terminalId 33

# Wait 2 seconds

# Start
cd c:\Users\lokes\Desktop\AutoQA\services\api
npm run start:dev
```

---

## ✅ Verification Checklist

- [x] Django AI Planner running on port 8001
- [x] Automation Worker running on port 4100
- [x] NestJS API running on port 4000
- [x] React Dashboard running on port 5173
- [x] NestJS connected to PostgreSQL (Supabase)
- [x] No example.com URLs in customer-facing code
- [x] Goal presets contain only testing instructions
- [x] URL field starts empty (users must enter real website)

---

## 📊 Database Status

**Connection:** ✅ Supabase PostgreSQL  
**Mode:** Production (PrismaTestRunsRepository)  
**Records:** 0 (empty database, ready for real audits)  
**Tables:** test_runs, test_steps, test_assertions

---

## 🔐 Security Notes

- All services running on localhost (not exposed to network)
- SSRF protection active in NestJS and Worker
- Worker uses development fallback shared secret (fine for local dev)
- PostgreSQL connection uses pooled connection (port 6543)
- No example URLs in customer-facing code (M6C.9.2 complete)

---

## 📱 Mobile/Network Access

To access from other devices on your network:

1. **Find your local IP:**
   ```powershell
   ipconfig | findstr IPv4
   ```

2. **Start Vite with --host flag:**
   ```powershell
   cd apps\web
   npm run dev -- --host
   ```

3. **Access from mobile:**
   ```
   http://YOUR_LOCAL_IP:5173/
   ```

---

## 🎉 You're Ready!

**Main Dashboard:** http://localhost:5173/

All services are running with:
- ✅ Real-data-only architecture
- ✅ No sample/demo data
- ✅ PostgreSQL persistence
- ✅ AI-powered test planning
- ✅ Chromium automation
- ✅ Full accessibility & usability checks

**Happy testing! 🚀**
