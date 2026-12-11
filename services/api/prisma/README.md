# Prisma Configuration for Supabase

This directory contains the Prisma schema and migrations for AutoQA's PostgreSQL database hosted on Supabase.

## Connection Configuration

### Two Connection Strings

Supabase requires **two connection strings** for optimal Prisma integration:

1. **`DATABASE_URL`** - Pooled connection (Transaction mode, port 6543)
   - Used by the application at runtime
   - Handles concurrent queries efficiently
   - Uses PgBouncer pooler in transaction mode
   - Format: `postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres?pgbouncer=true`

2. **`DIRECT_URL`** - Direct connection (Session mode, port 5432)
   - Used by Prisma CLI for migrations and schema operations
   - Required for DDL operations (CREATE, ALTER, DROP)
   - Bypasses connection pooler
   - Format: `postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:5432/postgres`

### Why Two URLs?

Prisma migrations require session-level features (prepared statements, DDL transactions) that are not compatible with PgBouncer's transaction mode. The `directUrl` field in `schema.prisma` tells Prisma CLI to use the direct connection for migrations while the app uses the pooled connection.

## Environment Setup

### For NestJS Application (Runtime)

The application loads environment variables from the workspace root `.env` file:

```
DATABASE_URL=postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:6543/postgres?pgbouncer=true
DIRECT_URL=postgresql://postgres.[ref]:[password]@aws-0-[region].pooler.supabase.com:5432/postgres
```

`ConfigModule.forRoot()` in `src/app.module.ts` loads from `['../../.env', '.env']`.

### For Prisma CLI (Migrations, Generate, Studio)

Prisma CLI looks for `.env` files in this order:
1. `services/api/prisma/.env` (this directory)
2. `services/api/.env`
3. Environment variables

**Option A**: Copy values to `services/api/prisma/.env` (created but empty)

**Option B**: Run Prisma commands from workspace root:
```powershell
npx prisma validate --schema services/api/prisma/schema.prisma
npx prisma migrate dev --schema services/api/prisma/schema.prisma
npx prisma generate --schema services/api/prisma/schema.prisma
```

**Option C**: Create `services/api/.env` with both URLs

## Prisma Version

- **Prisma**: 5.22.0
- **@prisma/client**: 5.22.0
- **directUrl** support: ✅ Available since Prisma 2.26.0

The `directUrl` field in `datasource db` block is fully supported.

## Schema Validation

To validate the schema configuration:

```powershell
# From services/api:
npx prisma validate

# From workspace root:
npx prisma validate --schema services/api/prisma/schema.prisma
```

Expected output: `The schema at prisma\schema.prisma is valid 🚀`

## Common Commands

```powershell
# Generate Prisma Client (after schema changes)
npx prisma generate

# Create a new migration
npx prisma migrate dev --name describe_your_changes

# Apply migrations to database
npx prisma migrate deploy

# Open Prisma Studio (database GUI)
npx prisma studio

# Reset database (⚠️ destructive - deletes all data)
npx prisma migrate reset
```

## Migration History

```
20261128000000_init                         - Initial schema (TestRun, TestStep, TestAssertion)
20261204052416_add_jsonb_persistence_fields - Added plannerOutput, executionResult, statusHistory
```

## Security Notes

- Never commit `.env` files with actual credentials
- Keep `DATABASE_URL` and `DIRECT_URL` in sync (same credentials, different ports/params)
- In production, `DATABASE_URL` is required (validated by `envSchema` in `src/config/env.validation.ts`)
- The direct connection URL should use the same authentication as the pooled URL

## Troubleshooting

### "Environment variable not found: DIRECT_URL"

Prisma CLI cannot find the environment variable. Solutions:
1. Add values to `services/api/prisma/.env`
2. Run commands with `--schema` from root where `.env` exists
3. Set environment variables in your shell session

### "Migration failed: prepared statement already exists"

You're using the pooled URL for migrations. Ensure `DIRECT_URL` points to port 5432 (session mode), not 6543.

### "Connection timeout" or "Connection refused"

- Check Supabase project is active (not paused)
- Verify password and project reference in connection strings
- Confirm firewall/network allows PostgreSQL connections
- Check Supabase dashboard for connection pooler status

## References

- [Prisma with Supabase](https://supabase.com/docs/guides/integrations/prisma)
- [Prisma Connection URLs](https://www.prisma.io/docs/reference/database-reference/connection-urls)
- [PgBouncer Transaction Mode](https://www.pgbouncer.org/features.html)
