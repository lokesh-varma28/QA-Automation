# Database Setup Guide - Milestone 6A

## Overview

AutoQA supports two persistence modes:
1. **In-Memory Storage** (Default): Fast, ephemeral storage for development
2. **PostgreSQL with Prisma** (Production): Durable, relational database persistence

The API automatically selects the appropriate repository based on the `DATABASE_URL` environment variable.

## Quick Start (Development - No Database)

By default, AutoQA uses in-memory storage. No configuration needed:

```bash
cd services/api
pnpm install
pnpm start:dev
```

All test runs are stored in process memory and cleared on restart.

## PostgreSQL Setup (Production)

### Prerequisites

- PostgreSQL 12+ server running and accessible
- Database credentials with CREATE/DROP table permissions

### Step 1: Create Database

```sql
CREATE DATABASE autoqa;
CREATE USER autoqa_user WITH ENCRYPTED PASSWORD 'your_secure_password';
GRANT ALL PRIVILEGES ON DATABASE autoqa TO autoqa_user;
```

### Step 2: Configure Environment

Create or update `.env` file in the project root:

```bash
# PostgreSQL Connection
DATABASE_URL="postgresql://autoqa_user:your_secure_password@localhost:5432/autoqa"

# Other required variables (see .env.example)
PORT=4000
CORS_ORIGIN=http://localhost:5173
# ... etc
```

**Important**: Never commit the `.env` file to version control. It's already in `.gitignore`.

### Step 3: Run Migrations

Apply the database schema:

```bash
cd services/api
npx prisma migrate deploy
```

This creates the following tables:
- `test_runs` - Core test run records
- `test_steps` - Individual execution steps
- `test_assertions` - Validation assertions

### Step 4: Verify Connection

Start the API server:

```bash
pnpm start:dev
```

Check logs for successful Prisma connection. If DATABASE_URL is invalid, the API falls back to in-memory storage with a warning.

## Schema Overview

### TestRun Model

| Field | Type | Description |
|-------|------|-------------|
| id | String (CUID) | Primary key |
| goal | Text | Test objective description |
| targetUrl | String (2048) | Website URL being tested |
| status | String (50) | Current status (queued, planning, running, passed, failed) |
| createdAt | DateTime | Creation timestamp |
| startedAt | DateTime? | Execution start time |
| completedAt | DateTime? | Completion time |
| error | Text? | JSON-encoded error details |

**Indexes**: `status`, `createdAt`

### TestStep Model

| Field | Type | Description |
|-------|------|-------------|
| id | String (CUID) | Primary key |
| testRunId | String | Foreign key to test_runs |
| stepNumber | Int | Sequential step number |
| action | String (100) | Action type (click, type, navigate, etc.) |
| target | Text? | Element selector or target |
| value | Text? | Input value for action |
| timestamp | DateTime | When step executed |
| status | String (50) | Step result (passed, failed, skipped) |
| error | Text? | Error message if failed |
| screenshot | Text? | Screenshot filename if captured |

**Indexes**: `testRunId`, `stepNumber`

### TestAssertion Model

| Field | Type | Description |
|-------|------|-------------|
| id | String (CUID) | Primary key |
| testRunId | String | Foreign key to test_runs |
| type | String (100) | Assertion type |
| expected | Text | Expected value |
| actual | Text? | Actual value encountered |
| passed | Boolean | Whether assertion passed |
| message | Text? | Detailed result message |
| timestamp | DateTime | When assertion evaluated |

**Indexes**: `testRunId`, `passed`

## Prisma CLI Commands

### Generate TypeScript Client

After schema changes:

```bash
npx prisma generate
```

### Create Migration

After schema modifications:

```bash
npx prisma migrate dev --name describe_your_changes
```

### View Database

Launch Prisma Studio GUI:

```bash
npx prisma studio
```

### Reset Database (⚠️ Destructive)

Drop all tables and re-apply migrations:

```bash
npx prisma migrate reset
```

## Development vs Production

### Development Mode
- `DATABASE_URL` optional
- Falls back to in-memory storage if not set
- Fast restarts, no database management needed
- Data lost on server restart

### Production Mode
- `DATABASE_URL` required
- Persistent storage across restarts
- Supports horizontal scaling (shared database)
- Requires database backups and monitoring

## Connection Pooling (Future)

For high-load production deployments, consider:

1. **Prisma Data Proxy**: Managed connection pooling
2. **PgBouncer**: External connection pooler
3. **Connection Limits**: Configure in Prisma schema:

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
  connectionLimit = 10
}
```

## Troubleshooting

### "Can't reach database server"

**Cause**: DATABASE_URL is set but PostgreSQL is not running or unreachable.

**Solutions**:
1. Start PostgreSQL: `sudo systemctl start postgresql` (Linux) or `brew services start postgresql@14` (macOS)
2. Check connection string format: `postgresql://user:password@host:port/database`
3. Verify firewall rules allow connections
4. Remove DATABASE_URL to use in-memory storage

### "Migration failed"

**Cause**: Schema mismatch or permission issues.

**Solutions**:
1. Check database user permissions
2. Run `npx prisma migrate reset` (dev only)
3. Manually resolve schema conflicts
4. Check Prisma logs: `npx prisma migrate resolve`

### Tests Failing with Database Errors

**Cause**: Tests use InMemoryTestRunsRepository by default.

**Solution**: This is expected. Integration tests requiring a real database are skipped automatically when DATABASE_URL is not configured. To run them:

```bash
TEST_DATABASE_URL="postgresql://localhost:5432/autoqa_test" pnpm test
```

## Security Best Practices

1. **Never commit DATABASE_URL**: Use `.env` files (gitignored) or environment secrets
2. **Use strong passwords**: Minimum 32 characters for production
3. **Restrict database user permissions**: Only grant necessary privileges
4. **Enable SSL/TLS**: Add `?sslmode=require` to connection string
5. **Rotate credentials regularly**: Update passwords quarterly
6. **Monitor access logs**: Track suspicious queries

## Migration to PostgreSQL (Existing Deployments)

If upgrading from in-memory to PostgreSQL:

1. **Backup**: Export any critical test run data (if available)
2. **Configure**: Set DATABASE_URL in production environment
3. **Migrate**: Run `npx prisma migrate deploy`
4. **Verify**: Check API logs for successful Prisma connection
5. **Monitor**: Ensure no performance degradation

**Note**: Historical in-memory data is not automatically migrated. The database starts empty.

## Next Steps (Milestone 6B+)

Future enhancements planned:
- Redis for session/cache layer
- BullMQ for job queue persistence
- Database read replicas for scaling
- Automated backup procedures
- Query optimization and indexing strategy

## Support

For database-related issues:
1. Check Prisma documentation: https://www.prisma.io/docs
2. Review AutoQA architecture docs: `docs/architecture.md`
3. Inspect Prisma schema: `services/api/prisma/schema.prisma`
4. Check migration history: `services/api/prisma/migrations/`
