#!/usr/bin/env tsx
/**
 * Verify Prisma Database Configuration
 * 
 * Checks that DATABASE_URL and DIRECT_URL are properly configured
 * without exposing credential values.
 */

import { config } from 'dotenv';
import { resolve } from 'path';

// Load from root .env and local .env
config({ path: resolve(process.cwd(), '../../.env') });
config({ path: resolve(process.cwd(), '.env') });
config({ path: resolve(process.cwd(), 'prisma/.env') });

interface ConfigCheck {
  variable: string;
  defined: boolean;
  format: 'valid' | 'invalid' | 'unknown';
  message: string;
}

function checkConnectionString(name: string): ConfigCheck {
  const value = process.env[name];
  
  if (!value || value.trim().length === 0) {
    return {
      variable: name,
      defined: false,
      format: 'unknown',
      message: `❌ ${name} is not defined`,
    };
  }

  // Basic PostgreSQL connection string validation
  const isPostgres = value.startsWith('postgresql://');
  const hasAuth = value.includes(':') && value.includes('@');
  const hasHost = value.match(/@[^/]+\//);
  
  if (!isPostgres) {
    return {
      variable: name,
      defined: true,
      format: 'invalid',
      message: `⚠️  ${name} is defined but does not start with 'postgresql://'`,
    };
  }

  if (!hasAuth || !hasHost) {
    return {
      variable: name,
      defined: true,
      format: 'invalid',
      message: `⚠️  ${name} format appears invalid (missing auth or host)`,
    };
  }

  // Check for Supabase-specific patterns
  const isSupabase = value.includes('.supabase.com');
  const hasPooler = value.includes('.pooler.supabase.com');
  const port = value.match(/:(\d+)\//)?.[1];
  const hasPgBouncer = value.includes('pgbouncer=true');

  let details = '';
  if (isSupabase) {
    details += ' (Supabase)';
    if (name === 'DATABASE_URL') {
      if (hasPooler && port === '6543' && hasPgBouncer) {
        details += ' ✓ Transaction mode pooler';
      } else if (!hasPooler) {
        details += ' ⚠️  Consider using pooler for production';
      } else if (port !== '6543') {
        details += ` ⚠️  Expected port 6543, found ${port}`;
      }
    } else if (name === 'DIRECT_URL') {
      if (hasPooler && port === '5432') {
        details += ' ✓ Session mode direct';
      } else if (port === '6543') {
        details += ' ⚠️  Should use port 5432 for migrations';
      }
    }
  }

  return {
    variable: name,
    defined: true,
    format: 'valid',
    message: `✅ ${name} is configured${details}`,
  };
}

function main() {
  console.log('🔍 Verifying Prisma Database Configuration\n');

  const checks: ConfigCheck[] = [
    checkConnectionString('DATABASE_URL'),
    checkConnectionString('DIRECT_URL'),
  ];

  checks.forEach((check) => {
    console.log(check.message);
  });

  const allDefined = checks.every((c) => c.defined);
  const allValid = checks.every((c) => c.format === 'valid');

  console.log('\n' + '─'.repeat(60));

  if (allDefined && allValid) {
    console.log('✅ Database configuration is valid');
    console.log('\nNext steps:');
    console.log('  1. Run: npx prisma validate');
    console.log('  2. Run: npx prisma generate');
    console.log('  3. Apply migrations: npx prisma migrate deploy');
    process.exit(0);
  } else if (allDefined) {
    console.log('⚠️  Database configuration has warnings');
    console.log('\nReview the warnings above and update your .env file if needed.');
    process.exit(0);
  } else {
    console.log('❌ Database configuration is incomplete');
    console.log('\nRequired environment variables:');
    console.log('  DATABASE_URL - Pooled connection (transaction mode, port 6543)');
    console.log('  DIRECT_URL   - Direct connection (session mode, port 5432)');
    console.log('\nSee prisma/README.md for setup instructions.');
    process.exit(1);
  }
}

main();
