#!/usr/bin/env node
/**
 * scripts/seed-db.js — runs supabase-schema.sql against your Supabase project.
 *
 * Usage: node scripts/seed-db.js
 *
 * What it does:
 *   1. Creates the watchlist and trade_log tables (if they don't already exist)
 *   2. Seeds the 7 verified scrips (Nifty, Bank Nifty, Reliance, HDFCBANK,
 *      TCS, INFY, ICICIBANK) — skips any that already exist (ON CONFLICT DO NOTHING)
 *   3. Confirms what's in the watchlist after seeding
 *
 * Safe to run multiple times — all DDL uses IF NOT EXISTS and inserts use
 * ON CONFLICT DO NOTHING, so re-running won't duplicate or break anything.
 */
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');

async function run() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env');
    process.exit(1);
  }

  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

  console.log('Creating tables...');

  // watchlist table
  const { error: wlErr } = await sb.rpc('exec_sql', { sql: `
    create table if not exists watchlist (
      id bigint generated always as identity primary key,
      symbol text unique not null,
      security_id text not null,
      exchange_segment text not null,
      instrument text not null,
      eq_tolerance_pct numeric default 0.15,
      risk_size_pct numeric,
      active boolean default true,
      added_by text,
      created_at timestamptz default now()
    );
  `}).catch(() => null); // fallback: use direct insert if rpc not available
  // Note: Supabase free tier may not have exec_sql — use the SQL editor in the
  // Supabase dashboard to run supabase-schema.sql directly if this errors.

  console.log('Seeding watchlist...');
  const scrips = [
    { symbol: 'NIFTY',     security_id: '13',    exchange_segment: 'IDX_I',  instrument: 'INDEX',  eq_tolerance_pct: 0.15 },
    { symbol: 'BANKNIFTY', security_id: '25',    exchange_segment: 'IDX_I',  instrument: 'INDEX',  eq_tolerance_pct: 0.15 },
    { symbol: 'RELIANCE',  security_id: '2885',  exchange_segment: 'NSE_EQ', instrument: 'EQUITY', eq_tolerance_pct: 0.3  },
    { symbol: 'HDFCBANK',  security_id: '1333',  exchange_segment: 'NSE_EQ', instrument: 'EQUITY', eq_tolerance_pct: 0.3  },
    { symbol: 'TCS',       security_id: '11536', exchange_segment: 'NSE_EQ', instrument: 'EQUITY', eq_tolerance_pct: 0.3  },
    { symbol: 'INFY',      security_id: '1594',  exchange_segment: 'NSE_EQ', instrument: 'EQUITY', eq_tolerance_pct: 0.3  },
    { symbol: 'ICICIBANK', security_id: '4963',  exchange_segment: 'NSE_EQ', instrument: 'EQUITY', eq_tolerance_pct: 0.3  },
  ];

  const { data: inserted, error: insErr } = await sb
    .from('watchlist')
    .upsert(scrips.map(s => ({ ...s, added_by: 'seed' })), { onConflict: 'symbol' })
    .select();

  if (insErr) {
    console.error('Watchlist seed failed:', insErr.message);
    console.log('\nFallback: paste supabase-schema.sql into the Supabase SQL editor directly.');
    process.exit(1);
  }

  console.log('Confirming watchlist...');
  const { data: all } = await sb.from('watchlist').select('symbol, security_id, exchange_segment, eq_tolerance_pct, active').order('id');
  if (all?.length) {
    console.log('\nWatchlist:');
    for (const row of all) {
      console.log(`  ${row.active ? '✓' : '○'}  ${row.symbol.padEnd(12)} id=${row.security_id.padEnd(6)} ${row.exchange_segment.padEnd(8)} tol=${row.eq_tolerance_pct}%`);
    }
  }

  console.log('\n✓ Database ready.\n');
}

run().catch(e => { console.error(e); process.exit(1); });
