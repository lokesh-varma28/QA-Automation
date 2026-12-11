-- AutoQA M6C.5 Preflight Check
-- Read-only catalog queries to inspect database state before migration

-- ============================================================================
-- 1. CHECK APPLICATION TABLES EXISTENCE
-- ============================================================================
SELECT 
  'Application Tables Existence Check' as check_category,
  table_name,
  table_type,
  CASE 
    WHEN table_name IN ('test_runs', 'test_steps', 'test_assertions') THEN 'APPLICATION_TABLE'
    WHEN table_name = '_prisma_migrations' THEN 'MIGRATION_HISTORY'
    ELSE 'OTHER'
  END as table_category
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('test_runs', 'test_steps', 'test_assertions', '_prisma_migrations')
ORDER BY table_name;

-- ============================================================================
-- 2. CHECK ALL PUBLIC TABLES (detect conflicts)
-- ============================================================================
SELECT 
  'All Public Tables' as check_category,
  table_name,
  table_type
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;

-- ============================================================================
-- 3. CHECK COLUMNS IF TABLES EXIST
-- ============================================================================
SELECT 
  'Column Structure Check' as check_category,
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('test_runs', 'test_steps', 'test_assertions')
ORDER BY table_name, ordinal_position;

-- ============================================================================
-- 4. CHECK INDEXES IF TABLES EXIST
-- ============================================================================
SELECT 
  'Index Check' as check_category,
  schemaname,
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('test_runs', 'test_steps', 'test_assertions')
ORDER BY tablename, indexname;

-- ============================================================================
-- 5. CHECK FOREIGN KEY CONSTRAINTS
-- ============================================================================
SELECT 
  'Foreign Key Check' as check_category,
  conname as constraint_name,
  conrelid::regclass as from_table,
  confrelid::regclass as to_table,
  CASE confdeltype
    WHEN 'a' THEN 'NO ACTION'
    WHEN 'r' THEN 'RESTRICT'
    WHEN 'c' THEN 'CASCADE'
    WHEN 'n' THEN 'SET NULL'
    WHEN 'd' THEN 'SET DEFAULT'
  END as on_delete_action
FROM pg_constraint
WHERE contype = 'f'
  AND connamespace = 'public'::regnamespace
ORDER BY conname;

-- ============================================================================
-- 6. CHECK RECORD COUNTS IF TABLES EXIST
-- ============================================================================
-- Note: This section will be executed conditionally via psql meta-commands
-- Cannot use dynamic SQL in plain SQL file, will execute separately

-- ============================================================================
-- 7. CHECK MIGRATION HISTORY IF EXISTS
-- ============================================================================
-- Note: This will error if _prisma_migrations doesn't exist, but that's expected
SELECT 
  'Migration History Check' as check_category,
  id,
  checksum,
  finished_at,
  migration_name,
  started_at,
  applied_steps_count
FROM _prisma_migrations
ORDER BY started_at;

-- ============================================================================
-- 8. CHECK POSTGRESQL VERSION AND DATABASE INFO
-- ============================================================================
SELECT 
  'Database Info' as check_category,
  current_database() as database_name,
  current_schema() as current_schema,
  version() as postgresql_version;

-- ============================================================================
-- 9. CHECK DATABASE SIZE
-- ============================================================================
SELECT 
  'Database Size' as check_category,
  pg_database.datname as database_name,
  pg_size_pretty(pg_database_size(pg_database.datname)) as size
FROM pg_database
WHERE datname = current_database();

-- ============================================================================
-- 10. CHECK SCHEMA PERMISSIONS
-- ============================================================================
SELECT 
  'Schema Permissions' as check_category,
  nspname as schema_name,
  has_schema_privilege(current_user, nspname, 'CREATE') as can_create,
  has_schema_privilege(current_user, nspname, 'USAGE') as can_use
FROM pg_namespace
WHERE nspname = 'public';
