/**
 * M6C.7 Post-Migration Verification Script
 * 
 * Verifies that the database schema was created correctly after migration deployment.
 * This script performs comprehensive read-only checks to validate schema structure.
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.DATABASE_URL,
    },
  },
});

// Expected schema structure
const EXPECTED_STRUCTURE = {
  tables: ['test_runs', 'test_steps', 'test_assertions', '_prisma_migrations'],
  test_runs: {
    columns: 13,
    requiredColumns: [
      'id', 'goal', 'target_url', 'status', 'created_at', 'updated_at',
      'planned_at', 'started_at', 'completed_at', 'error',
      'planner_output', 'execution_result', 'status_history'
    ],
  },
  test_steps: {
    columns: 10,
    requiredColumns: [
      'id', 'test_run_id', 'step_number', 'action', 'target', 'value',
      'timestamp', 'status', 'error', 'screenshot'
    ],
  },
  test_assertions: {
    columns: 8,
    requiredColumns: [
      'id', 'test_run_id', 'type', 'expected', 'actual', 'passed',
      'message', 'timestamp'
    ],
  },
  indexes: {
    test_runs: ['test_runs_status_idx', 'test_runs_created_at_idx', 'test_runs_planner_output_idx', 'test_runs_execution_result_idx'],
    test_steps: ['test_steps_test_run_id_idx', 'test_steps_step_number_idx'],
    test_assertions: ['test_assertions_test_run_id_idx', 'test_assertions_passed_idx'],
  },
  foreignKeys: 2,
  migrations: 2,
};

async function main() {
  console.log('='.repeat(80));
  console.log('AutoQA M6C.7 — Post-Migration Verification');
  console.log('='.repeat(80));
  console.log('');

  let errors = [];
  let warnings = [];

  try {
    // Test connection
    console.log('📡 Testing database connection...');
    await prisma.$queryRaw`SELECT 1 as connected`;
    console.log('✅ Database connection successful\n');

    // 1. VERIFY TABLES EXIST
    console.log('📋 TABLE EXISTENCE VERIFICATION');
    console.log('-'.repeat(80));
    const tables = await prisma.$queryRaw`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('test_runs', 'test_steps', 'test_assertions', '_prisma_migrations')
      ORDER BY table_name
    `;

    const tableNames = tables.map(t => t.table_name);
    
    for (const expectedTable of EXPECTED_STRUCTURE.tables) {
      const exists = tableNames.includes(expectedTable);
      console.log(`${exists ? '✅' : '❌'} ${expectedTable}: ${exists ? 'EXISTS' : 'MISSING'}`);
      if (!exists) {
        errors.push(`Table ${expectedTable} is missing`);
      }
    }
    console.log('');

    if (tableNames.length !== EXPECTED_STRUCTURE.tables.length) {
      warnings.push(`Expected ${EXPECTED_STRUCTURE.tables.length} tables, found ${tableNames.length}`);
    }

    // 2. VERIFY COLUMN STRUCTURE
    console.log('📐 COLUMN STRUCTURE VERIFICATION');
    console.log('-'.repeat(80));
    
    for (const [tableName, expectedStructure] of Object.entries(EXPECTED_STRUCTURE).filter(([k]) => k !== 'tables' && k !== 'indexes' && k !== 'foreignKeys' && k !== 'migrations')) {
      if (!tableNames.includes(tableName)) continue;

      const columns = await prisma.$queryRaw`
        SELECT 
          column_name,
          data_type,
          is_nullable,
          column_default
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ${tableName}
        ORDER BY ordinal_position
      `;

      console.log(`\n${tableName}:`);
      console.log(`  Total columns: ${columns.length} (expected: ${expectedStructure.columns})`);
      
      if (columns.length !== expectedStructure.columns) {
        warnings.push(`${tableName}: Expected ${expectedStructure.columns} columns, found ${columns.length}`);
      }

      // Check required columns
      const foundColumns = columns.map(c => c.column_name);
      const missingColumns = expectedStructure.requiredColumns.filter(rc => !foundColumns.includes(rc));
      
      if (missingColumns.length > 0) {
        console.log(`  ❌ Missing columns: ${missingColumns.join(', ')}`);
        errors.push(`${tableName}: Missing columns ${missingColumns.join(', ')}`);
      } else {
        console.log(`  ✅ All required columns present`);
      }

      // List all columns
      console.log(`  Columns:`);
      for (const col of columns) {
        const nullable = col.is_nullable === 'YES' ? 'NULL' : 'NOT NULL';
        const hasDefault = col.column_default ? ' (has default)' : '';
        console.log(`    - ${col.column_name}: ${col.data_type} ${nullable}${hasDefault}`);
      }
    }
    console.log('');

    // 3. VERIFY JSONB COLUMNS
    console.log('🗄️  JSONB COLUMN VERIFICATION');
    console.log('-'.repeat(80));
    const jsonbColumns = await prisma.$queryRaw`
      SELECT 
        column_name,
        data_type,
        is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'test_runs'
        AND data_type = 'jsonb'
      ORDER BY column_name
    `;

    const expectedJsonbColumns = ['execution_result', 'planner_output', 'status_history'];
    console.log(`Expected JSONB columns: ${expectedJsonbColumns.length}`);
    console.log(`Found JSONB columns: ${jsonbColumns.length}`);
    
    for (const col of jsonbColumns) {
      const isExpected = expectedJsonbColumns.includes(col.column_name);
      console.log(`  ${isExpected ? '✅' : '⚠️'} ${col.column_name}: jsonb ${col.is_nullable === 'YES' ? 'NULL' : 'NOT NULL'}`);
    }

    const foundJsonbNames = jsonbColumns.map(c => c.column_name);
    const missingJsonb = expectedJsonbColumns.filter(ec => !foundJsonbNames.includes(ec));
    if (missingJsonb.length > 0) {
      errors.push(`Missing JSONB columns: ${missingJsonb.join(', ')}`);
    }
    console.log('');

    // 4. VERIFY INDEXES
    console.log('🔑 INDEX VERIFICATION');
    console.log('-'.repeat(80));
    const indexes = await prisma.$queryRaw`
      SELECT 
        tablename,
        indexname,
        indexdef
      FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename IN ('test_runs', 'test_steps', 'test_assertions')
      ORDER BY tablename, indexname
    `;

    const indexesByTable = indexes.reduce((acc, idx) => {
      if (!acc[idx.tablename]) {
        acc[idx.tablename] = [];
      }
      acc[idx.tablename].push(idx);
      return acc;
    }, {});

    for (const [tableName, expectedIndexes] of Object.entries(EXPECTED_STRUCTURE.indexes)) {
      const foundIndexes = indexesByTable[tableName] || [];
      const foundIndexNames = foundIndexes.map(i => i.indexname);
      
      console.log(`\n${tableName}:`);
      console.log(`  Total indexes: ${foundIndexes.length} (including PK)`);
      
      for (const expectedIndex of expectedIndexes) {
        const exists = foundIndexNames.includes(expectedIndex);
        console.log(`    ${exists ? '✅' : '❌'} ${expectedIndex}`);
        if (!exists) {
          errors.push(`${tableName}: Missing index ${expectedIndex}`);
        }
      }
    }

    // Check for GIN indexes
    console.log('\n  GIN Indexes (JSONB optimization):');
    const ginIndexes = indexes.filter(idx => idx.indexdef.includes('USING gin'));
    if (ginIndexes.length > 0) {
      for (const idx of ginIndexes) {
        console.log(`    ✅ ${idx.indexname} (${idx.tablename})`);
      }
    } else {
      warnings.push('No GIN indexes found for JSONB columns');
    }
    console.log('');

    // 5. VERIFY FOREIGN KEYS
    console.log('🔗 FOREIGN KEY VERIFICATION');
    console.log('-'.repeat(80));
    const foreignKeys = await prisma.$queryRaw`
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

    console.log(`Expected foreign keys: ${EXPECTED_STRUCTURE.foreignKeys}`);
    console.log(`Found foreign keys: ${foreignKeys.length}`);
    console.log('');

    if (foreignKeys.length !== EXPECTED_STRUCTURE.foreignKeys) {
      warnings.push(`Expected ${EXPECTED_STRUCTURE.foreignKeys} foreign keys, found ${foreignKeys.length}`);
    }

    for (const fk of foreignKeys) {
      const isCascade = fk.on_delete_action === 'CASCADE';
      console.log(`  ${isCascade ? '✅' : '⚠️'} ${fk.constraint_name}`);
      console.log(`     ${fk.from_table} → ${fk.to_table}`);
      console.log(`     ON DELETE ${fk.on_delete_action}`);
      
      if (!isCascade) {
        warnings.push(`Foreign key ${fk.constraint_name} is not CASCADE`);
      }
    }
    console.log('');

    // 6. VERIFY MIGRATION HISTORY
    console.log('📜 MIGRATION HISTORY VERIFICATION');
    console.log('-'.repeat(80));
    const migrations = await prisma.$queryRaw`
      SELECT 
        id,
        checksum,
        finished_at,
        migration_name,
        started_at,
        applied_steps_count,
        logs
      FROM _prisma_migrations
      ORDER BY started_at
    `;

    console.log(`Expected migrations: ${EXPECTED_STRUCTURE.migrations}`);
    console.log(`Found migrations: ${migrations.length}`);
    console.log('');

    if (migrations.length !== EXPECTED_STRUCTURE.migrations) {
      errors.push(`Expected ${EXPECTED_STRUCTURE.migrations} migrations, found ${migrations.length}`);
    }

    for (const migration of migrations) {
      const isComplete = migration.finished_at !== null;
      const hasSteps = migration.applied_steps_count > 0;
      
      console.log(`  ${isComplete ? '✅' : '❌'} ${migration.migration_name}`);
      console.log(`     Started:  ${new Date(migration.started_at).toISOString()}`);
      console.log(`     Finished: ${isComplete ? new Date(migration.finished_at).toISOString() : '❌ NOT FINISHED'}`);
      console.log(`     Steps:    ${migration.applied_steps_count} ${hasSteps ? '✅' : '❌'}`);
      
      if (!isComplete) {
        errors.push(`Migration ${migration.migration_name} did not finish`);
      }
      if (!hasSteps) {
        errors.push(`Migration ${migration.migration_name} has 0 applied steps`);
      }
    }
    console.log('');

    // 7. VERIFY RECORD COUNTS (should be empty after migration)
    console.log('📊 DATA VERIFICATION');
    console.log('-'.repeat(80));
    const testRunsCount = await prisma.$queryRaw`SELECT COUNT(*) as count FROM test_runs`;
    const testStepsCount = await prisma.$queryRaw`SELECT COUNT(*) as count FROM test_steps`;
    const testAssertionsCount = await prisma.$queryRaw`SELECT COUNT(*) as count FROM test_assertions`;

    console.log(`test_runs:        ${testRunsCount[0].count} record(s) ${testRunsCount[0].count === 0n ? '✅' : '⚠️'}`);
    console.log(`test_steps:       ${testStepsCount[0].count} record(s) ${testStepsCount[0].count === 0n ? '✅' : '⚠️'}`);
    console.log(`test_assertions:  ${testAssertionsCount[0].count} record(s) ${testAssertionsCount[0].count === 0n ? '✅' : '⚠️'}`);
    
    if (testRunsCount[0].count > 0 || testStepsCount[0].count > 0 || testAssertionsCount[0].count > 0) {
      warnings.push('Tables contain data (expected to be empty after fresh migration)');
    }
    console.log('');

    // 8. CHECK PRIMARY KEYS
    console.log('🔐 PRIMARY KEY VERIFICATION');
    console.log('-'.repeat(80));
    const primaryKeys = await prisma.$queryRaw`
      SELECT 
        tc.table_name,
        kcu.column_name,
        tc.constraint_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu 
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
        AND tc.table_schema = 'public'
        AND tc.table_name IN ('test_runs', 'test_steps', 'test_assertions')
      ORDER BY tc.table_name
    `;

    for (const pk of primaryKeys) {
      console.log(`  ✅ ${pk.table_name}.${pk.column_name} (${pk.constraint_name})`);
    }

    if (primaryKeys.length !== 3) {
      errors.push(`Expected 3 primary keys, found ${primaryKeys.length}`);
    }
    console.log('');

    // FINAL SUMMARY
    console.log('='.repeat(80));
    console.log('VERIFICATION SUMMARY');
    console.log('='.repeat(80));
    console.log('');

    if (errors.length === 0 && warnings.length === 0) {
      console.log('✅ ✅ ✅ ALL CHECKS PASSED ✅ ✅ ✅');
      console.log('');
      console.log('Database schema verification complete:');
      console.log(`  ✅ ${EXPECTED_STRUCTURE.tables.length} tables created`);
      console.log(`  ✅ All required columns present`);
      console.log(`  ✅ ${EXPECTED_STRUCTURE.migrations} migrations applied successfully`);
      console.log(`  ✅ Foreign keys with CASCADE configured`);
      console.log(`  ✅ Indexes including GIN for JSONB`);
      console.log(`  ✅ Primary keys on all tables`);
      console.log('');
      console.log('Status: ✅ VERIFIED');
      console.log('');
      process.exit(0);
    } else {
      if (errors.length > 0) {
        console.log(`❌ ${errors.length} ERROR(S) FOUND:`);
        for (const error of errors) {
          console.log(`   ❌ ${error}`);
        }
        console.log('');
      }

      if (warnings.length > 0) {
        console.log(`⚠️  ${warnings.length} WARNING(S):`);
        for (const warning of warnings) {
          console.log(`   ⚠️  ${warning}`);
        }
        console.log('');
      }

      if (errors.length > 0) {
        console.log('Status: ❌ NEEDS ATTENTION');
        console.log('');
        process.exit(1);
      } else {
        console.log('Status: ⚠️  VERIFIED WITH WARNINGS');
        console.log('');
        process.exit(0);
      }
    }

  } catch (error) {
    console.error('');
    console.error('❌ VERIFICATION FAILED');
    console.error('='.repeat(80));
    console.error('');
    console.error('Error:', error instanceof Error ? error.message : String(error));
    console.error('');
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
