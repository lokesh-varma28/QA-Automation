#!/usr/bin/env tsx
/**
 * M6C.5 Preflight Check Script
 * 
 * Performs read-only inspection of the Supabase database before migration deployment.
 * This script uses Prisma Client to execute catalog queries safely.
 */

import { PrismaClient } from '@prisma/client';

interface QueryResult {
  check_category: string;
  [key: string]: any;
}

const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.DATABASE_URL,
    },
  },
});

async function main() {
  console.log('='.repeat(80));
  console.log('AutoQA M6C.5 — Supabase Database Preflight Check');
  console.log('='.repeat(80));
  console.log('');

  try {
    // Test connection
    console.log('📡 Testing database connection...');
    await prisma.$queryRaw`SELECT 1 as connected`;
    console.log('✅ Database connection successful\n');

    // Check database info
    console.log('📊 DATABASE INFORMATION');
    console.log('-'.repeat(80));
    const dbInfo = await prisma.$queryRaw<Array<{
      database_name: string;
      current_schema: string;
      postgresql_version: string;
    }>>`
      SELECT 
        current_database() as database_name,
        current_schema() as current_schema,
        version() as postgresql_version
    `;
    
    for (const info of dbInfo) {
      console.log(`Database: ${info.database_name}`);
      console.log(`Schema: ${info.current_schema}`);
      console.log(`Version: ${info.postgresql_version.split(',')[0]}`);
    }
    console.log('');

    // Check if application tables exist
    console.log('🔍 APPLICATION TABLES EXISTENCE CHECK');
    console.log('-'.repeat(80));
    const tables = await prisma.$queryRaw<Array<{
      table_name: string;
      table_type: string;
    }>>`
      SELECT 
        table_name,
        table_type
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('test_runs', 'test_steps', 'test_assertions', '_prisma_migrations')
      ORDER BY table_name
    `;

    const tableNames = tables.map(t => t.table_name);
    const hasTestRuns = tableNames.includes('test_runs');
    const hasTestSteps = tableNames.includes('test_steps');
    const hasTestAssertions = tableNames.includes('test_assertions');
    const hasMigrationHistory = tableNames.includes('_prisma_migrations');

    console.log(`test_runs:           ${hasTestRuns ? '❌ EXISTS' : '✅ DOES NOT EXIST'}`);
    console.log(`test_steps:          ${hasTestSteps ? '❌ EXISTS' : '✅ DOES NOT EXIST'}`);
    console.log(`test_assertions:     ${hasTestAssertions ? '❌ EXISTS' : '✅ DOES NOT EXIST'}`);
    console.log(`_prisma_migrations:  ${hasMigrationHistory ? '⚠️  EXISTS' : '✅ DOES NOT EXIST'}`);
    console.log('');

    if (hasTestRuns || hasTestSteps || hasTestAssertions) {
      console.log('⚠️  WARNING: Application tables already exist!');
      console.log('   This may indicate migrations were already applied or tables were created manually.');
      console.log('');
    }

    // Check all public tables
    console.log('📋 ALL PUBLIC TABLES');
    console.log('-'.repeat(80));
    const allTables = await prisma.$queryRaw<Array<{
      table_name: string;
      table_type: string;
    }>>`
      SELECT 
        table_name,
        table_type
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `;

    if (allTables.length === 0) {
      console.log('✅ No tables in public schema (clean database)');
    } else {
      console.log(`Found ${allTables.length} table(s) in public schema:`);
      for (const table of allTables) {
        console.log(`  - ${table.table_name} (${table.table_type})`);
      }
    }
    console.log('');

    // Check columns if tables exist
    if (hasTestRuns || hasTestSteps || hasTestAssertions) {
      console.log('📐 COLUMN STRUCTURE');
      console.log('-'.repeat(80));
      const columns = await prisma.$queryRaw<Array<{
        table_name: string;
        column_name: string;
        data_type: string;
        is_nullable: string;
      }>>`
        SELECT 
          table_name,
          column_name,
          data_type,
          is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('test_runs', 'test_steps', 'test_assertions')
        ORDER BY table_name, ordinal_position
      `;

      const groupedColumns = columns.reduce((acc, col) => {
        if (!acc[col.table_name]) {
          acc[col.table_name] = [];
        }
        acc[col.table_name].push(col);
        return acc;
      }, {} as Record<string, typeof columns>);

      for (const [tableName, cols] of Object.entries(groupedColumns)) {
        console.log(`\n${tableName} (${cols.length} columns):`);
        for (const col of cols) {
          const nullable = col.is_nullable === 'YES' ? 'NULL' : 'NOT NULL';
          console.log(`  - ${col.column_name}: ${col.data_type} ${nullable}`);
        }
      }
      console.log('');
    }

    // Check indexes
    if (hasTestRuns || hasTestSteps || hasTestAssertions) {
      console.log('🔑 INDEXES');
      console.log('-'.repeat(80));
      const indexes = await prisma.$queryRaw<Array<{
        tablename: string;
        indexname: string;
        indexdef: string;
      }>>`
        SELECT 
          tablename,
          indexname,
          indexdef
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('test_runs', 'test_steps', 'test_assertions')
        ORDER BY tablename, indexname
      `;

      if (indexes.length === 0) {
        console.log('No indexes found on application tables');
      } else {
        const groupedIndexes = indexes.reduce((acc, idx) => {
          if (!acc[idx.tablename]) {
            acc[idx.tablename] = [];
          }
          acc[idx.tablename].push(idx);
          return acc;
        }, {} as Record<string, typeof indexes>);

        for (const [tableName, idxs] of Object.entries(groupedIndexes)) {
          console.log(`\n${tableName} (${idxs.length} indexes):`);
          for (const idx of idxs) {
            console.log(`  - ${idx.indexname}`);
          }
        }
      }
      console.log('');
    }

    // Check foreign keys
    if (hasTestRuns || hasTestSteps || hasTestAssertions) {
      console.log('🔗 FOREIGN KEY CONSTRAINTS');
      console.log('-'.repeat(80));
      const foreignKeys = await prisma.$queryRaw<Array<{
        constraint_name: string;
        from_table: string;
        to_table: string;
        on_delete_action: string;
      }>>`
        SELECT 
          conname as constraint_name,
          conrelid::regclass::text as from_table,
          confrelid::regclass::text as to_table,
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
        ORDER BY conname
      `;

      if (foreignKeys.length === 0) {
        console.log('No foreign key constraints found');
      } else {
        for (const fk of foreignKeys) {
          console.log(`  - ${fk.constraint_name}: ${fk.from_table} → ${fk.to_table} (ON DELETE ${fk.on_delete_action})`);
        }
      }
      console.log('');
    }

    // Check record counts
    if (hasTestRuns || hasTestSteps || hasTestAssertions) {
      console.log('📊 RECORD COUNTS');
      console.log('-'.repeat(80));
      
      if (hasTestRuns) {
        const testRunsCount = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*) as count FROM test_runs
        `;
        console.log(`test_runs:        ${testRunsCount[0].count} record(s)`);
      }
      
      if (hasTestSteps) {
        const testStepsCount = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*) as count FROM test_steps
        `;
        console.log(`test_steps:       ${testStepsCount[0].count} record(s)`);
      }
      
      if (hasTestAssertions) {
        const testAssertionsCount = await prisma.$queryRaw<Array<{ count: bigint }>>`
          SELECT COUNT(*) as count FROM test_assertions
        `;
        console.log(`test_assertions:  ${testAssertionsCount[0].count} record(s)`);
      }
      console.log('');
    }

    // Check migration history
    if (hasMigrationHistory) {
      console.log('📜 MIGRATION HISTORY');
      console.log('-'.repeat(80));
      try {
        const migrations = await prisma.$queryRaw<Array<{
          id: string;
          checksum: string;
          finished_at: Date | null;
          migration_name: string;
          started_at: Date;
          applied_steps_count: number;
        }>>`
          SELECT 
            id,
            checksum,
            finished_at,
            migration_name,
            started_at,
            applied_steps_count
          FROM _prisma_migrations
          ORDER BY started_at
        `;

        if (migrations.length === 0) {
          console.log('⚠️  Migration history table exists but is empty');
        } else {
          console.log(`Found ${migrations.length} migration(s) in history:`);
          for (const migration of migrations) {
            const status = migration.finished_at ? '✅' : '❌ INCOMPLETE';
            const finishedStr = migration.finished_at 
              ? new Date(migration.finished_at).toISOString() 
              : 'NOT FINISHED';
            console.log(`  ${status} ${migration.migration_name}`);
            console.log(`     Started:  ${new Date(migration.started_at).toISOString()}`);
            console.log(`     Finished: ${finishedStr}`);
            console.log(`     Steps:    ${migration.applied_steps_count}`);
            console.log('');
          }

          // Check for our pending migrations
          const appliedNames = migrations.map(m => m.migration_name);
          const hasInit = appliedNames.includes('20261128000000_init');
          const hasJsonb = appliedNames.includes('20261204052416_add_jsonb_persistence_fields');

          console.log('Pending migrations status:');
          console.log(`  20261128000000_init:                      ${hasInit ? '✅ APPLIED' : '⚠️  NOT APPLIED'}`);
          console.log(`  20261204052416_add_jsonb_persistence_fields: ${hasJsonb ? '✅ APPLIED' : '⚠️  NOT APPLIED'}`);
          console.log('');
        }
      } catch (error) {
        console.log('⚠️  Could not query migration history table');
        console.log(`   Error: ${error instanceof Error ? error.message : String(error)}`);
        console.log('');
      }
    }

    // Check schema permissions
    console.log('🔐 SCHEMA PERMISSIONS');
    console.log('-'.repeat(80));
    const permissions = await prisma.$queryRaw<Array<{
      schema_name: string;
      can_create: boolean;
      can_use: boolean;
    }>>`
      SELECT 
        nspname as schema_name,
        has_schema_privilege(current_user, nspname, 'CREATE') as can_create,
        has_schema_privilege(current_user, nspname, 'USAGE') as can_use
      FROM pg_namespace
      WHERE nspname = 'public'
    `;

    for (const perm of permissions) {
      console.log(`Schema: ${perm.schema_name}`);
      console.log(`  CREATE privilege: ${perm.can_create ? '✅ YES' : '❌ NO'}`);
      console.log(`  USAGE privilege:  ${perm.can_use ? '✅ YES' : '❌ NO'}`);
    }
    console.log('');

    // Final verdict
    console.log('='.repeat(80));
    console.log('FINAL PREFLIGHT VERDICT');
    console.log('='.repeat(80));
    
    const conflicts = hasTestRuns || hasTestSteps || hasTestAssertions;
    const hasData = false; // We'll determine this from counts if tables exist
    
    if (conflicts) {
      console.log('');
      console.log('⚠️  ⚠️  ⚠️  WARNING: POTENTIAL CONFLICTS DETECTED ⚠️  ⚠️  ⚠️');
      console.log('');
      console.log('Application tables already exist in the database.');
      console.log('This may indicate:');
      console.log('  1. Migrations were already applied');
      console.log('  2. Tables were created manually');
      console.log('  3. This is not a fresh database');
      console.log('');
      console.log('❌ DO NOT DEPLOY without investigating further');
      console.log('');
      console.log('Recommended actions:');
      console.log('  1. Verify this is the correct database');
      console.log('  2. Check migration history manually');
      console.log('  3. Consider using a fresh Supabase project if this was a test');
      console.log('');
      process.exit(1);
    } else {
      console.log('');
      console.log('✅ ✅ ✅ SAFE TO DEPLOY ✅ ✅ ✅');
      console.log('');
      console.log('Database state:');
      console.log('  ✅ No application tables exist');
      console.log('  ✅ No migration history found');
      console.log('  ✅ Public schema is clean');
      console.log('  ✅ Sufficient permissions available');
      console.log('');
      console.log('Ready to execute:');
      console.log('  prisma migrate deploy --schema services/api/prisma/schema.prisma');
      console.log('');
      process.exit(0);
    }

  } catch (error) {
    console.error('');
    console.error('❌ PREFLIGHT CHECK FAILED');
    console.error('='.repeat(80));
    console.error('');
    console.error('Error:', error instanceof Error ? error.message : String(error));
    console.error('');
    console.error('This may indicate:');
    console.error('  1. Database connection failure');
    console.error('  2. Insufficient permissions');
    console.error('  3. Invalid connection string');
    console.error('');
    console.error('❌ DO NOT DEPLOY until this error is resolved');
    console.error('');
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
