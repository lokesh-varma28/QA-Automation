# Supabase + Prisma Configuration Summary

**Status**: ✅ Configured and validated  
**Date**: 2026-12-04  
**Prisma Version**: 5.22.0

## Changes Made

### 1. Updated Prisma Schema

**File**: `services/api/prisma/schema.prisma`

```prisma
datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")
  directUrl = env("DIRECT_URL")  // ← Added for Supabase pooler support
}
```

The `directUrl` field tells Prisma CLI to use a direct database connection for migrations, while the application uses the pooled connection at runtime.

### 2. Updated Environment Validation

**File**: `services/api/src/config/env.validation.ts`

Added `DIRECT_URL` validation to the Zod schema:

```typescript
DIRECT_URL: z
  .string()
  .trim()
  .optional()
  .refine(
    (value) => {
      if (!value) return true;
      return /^postgresql:\/\/.+:.+@.+:\d+\/.+$/.test(value);
    },
    {
      message: 'DIRECT_URL must be a valid PostgreSQL connection string',
    },
  )
```

### 3. Created Prisma Environment File

**File**: `services/api/prisma/.env` (template created, needs values)

This file is read by Prisma CLI tools (`migrate`, `generate`, `studio`, etc.). Copy `DATABASE_URL` and `DIRECT_URL` values from the workspace root `.env` to this file.

### 4. Documentation

Created comprehensive documentation:

- **`services/api/prisma/README.md`**: Complete Prisma setup guide
- **`services/api/SUPABASE_SETUP.md`**: This summary document
- Updated **`services/api/README.md`**: Added database section

### 5. Database Scripts

**File**: `services/api/package.json`

Added npm scripts for database operations:

```json
{
  "db:verify": "tsx scripts/verify-db-config.ts",
  "db:generate": "prisma generate",
  "db:validate": "prisma validate",
  "db:migrate": "prisma migrate dev",
  "db:deploy": "prisma migrate deploy",
  "db:studio": "prisma studio"
}
```

**File**: `services/api/scripts/verify-db-config.ts`

Created verification script that checks environment configuration without exposing credentials.

## Connection String Reference

### DATABASE_URL (Application Runtime)

**Purpose**: Used by NestJS application for queries  
**Mode**: Transaction pooling via PgBouncer  
**Port**: 6543

**Format**:
```
postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres?pgbouncer=true
```

**Usage**:
- Read by `PrismaService` at runtime
- Loaded from root `.env` via `ConfigModule.forRoot()`
- Efficient connection pooling for concurrent requests
- Transaction-scoped statements only

### DIRECT_URL (Prisma CLI)

**Purpose**: Used by Prisma CLI for migrations and schema operations  
**Mode**: Direct session connection  
**Port**: 5432

**Format**:
```
postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:5432/postgres
```

**Usage**:
- Read by Prisma CLI from `services/api/prisma/.env`
- Supports prepared statements and DDL operations
- Required for `prisma migrate`, `prisma db push`, etc.
- Bypasses PgBouncer pooler

## Environment Setup Checklist

- [x] Root `.env` has `DATABASE_URL` and `DIRECT_URL` configured
- [x] Prisma schema updated with `directUrl` field
- [x] Environment validation includes `DIRECT_URL`
- [x] Prisma schema validated (`npx prisma validate` ✅)
- [x] Prisma Client generated (`npx prisma generate` ✅)
- [ ] Copy connection strings to `services/api/prisma/.env` (manual step)
- [ ] Test database connection (run application)
- [ ] Apply existing migrations to Supabase database

## Next Steps

### 1. Configure Prisma CLI Environment

Option A - Copy to `services/api/prisma/.env`:
```bash
# Edit services/api/prisma/.env and paste the two connection strings
```

Option B - Run from workspace root:
```bash
npx prisma validate --schema services/api/prisma/schema.prisma
npx prisma migrate deploy --schema services/api/prisma/schema.prisma
```

### 2. Apply Migrations to Supabase

```bash
cd services/api
npm run db:deploy
```

This will apply the existing migrations to your Supabase database:
- `20261128000000_init` - Initial schema
- `20261204052416_add_jsonb_persistence_fields` - JSONB fields

### 3. Verify Database Connection

```bash
# Check configuration
npm run db:verify

# Start the API
npm run start:dev
```

The application will:
- Load `DATABASE_URL` from root `.env`
- Connect to Supabase via pooler (port 6543)
- Create `PrismaService` with connection
- Log connection status to console

### 4. Test with Prisma Studio

```bash
npm run db:studio
```

Opens a browser-based GUI to view and edit database records.

## Prisma Version Compatibility

**Current**: Prisma 5.22.0  
**`directUrl` Support**: ✅ Yes (since 2.26.0)  
**Supabase Compatibility**: ✅ Fully supported

The `directUrl` field is well-established and stable in Prisma 5.x. It's the recommended approach for using Prisma with Supabase's connection pooler.

## Migration History

```
services/api/prisma/migrations/
├── 20261128000000_init/
│   └── migration.sql          (TestRun, TestStep, TestAssertion tables)
└── 20261204052416_add_jsonb_persistence_fields/
    └── migration.sql          (plannerOutput, executionResult, statusHistory)
```

## Security Notes

✅ `.env` files are in `.gitignore`  
✅ No credentials exposed in code or documentation  
✅ Environment validation enforces connection string format  
✅ Verification script masks credential values

## Troubleshooting

### "Environment variable not found: DIRECT_URL"

**Cause**: Prisma CLI cannot find the environment variable  
**Solution**: Copy connection strings to `services/api/prisma/.env`

### "Migration failed: prepared statement already exists"

**Cause**: Using pooled URL (port 6543) for migrations  
**Solution**: Ensure `DIRECT_URL` uses port 5432 (session mode)

### Application connects but Prisma Studio fails

**Cause**: Prisma Studio reads from local `.env`, app reads from root `.env`  
**Solution**: Copy connection strings to `services/api/prisma/.env`

## References

- [Prisma with Supabase](https://supabase.com/docs/guides/integrations/prisma)
- [Prisma Connection URLs](https://www.prisma.io/docs/reference/database-reference/connection-urls)
- [Prisma `directUrl` Documentation](https://www.prisma.io/docs/concepts/components/prisma-schema/data-sources#directurl)
- [PgBouncer Transaction Mode](https://www.pgbouncer.org/features.html)
- [Supabase Connection Pooler](https://supabase.com/docs/guides/database/connecting-to-postgres#connection-pooler)

---

**Configuration verified**: Schema validated ✅ | Client generated ✅  
**Next action required**: Copy connection strings to `services/api/prisma/.env` and run `npm run db:deploy`
