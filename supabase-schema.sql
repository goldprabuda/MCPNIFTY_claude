-- Run this in Supabase SQL Editor (safe to re-run, all IF NOT EXISTS)

create table if not exists watchlist (
  id                bigint generated always as identity primary key,
  symbol            text unique not null,
  security_id       text not null,
  exchange_segment  text not null,
  instrument        text not null,
  eq_tolerance_pct  numeric default 0.15,
  risk_size_pct     numeric,
  lot_size          integer,
  active            boolean default true,
  added_by          text,
  created_at        timestamptz default now()
);

create table if not exists analysis_cache (
  symbol            text        not null,
  mode              text        not null,
  current_price     numeric,
  trend             text,
  primary_signal    jsonb,
  order_blocks      jsonb,
  liquidity         jsonb,
  premium_discount  jsonb,
  checklist         jsonb,
  recent_events     jsonb,
  narrative         text,
  updated_at        timestamptz default now(),
  primary key (symbol, mode)
);
create index if not exists analysis_cache_updated_idx on analysis_cache (updated_at desc);

create table if not exists trade_log (
  id           bigint generated always as identity primary key,
  symbol       text not null,
  direction    text not null,
  reason       text,
  entry_price  numeric not null,
  stop_price   numeric not null,
  target_price numeric not null,
  signal_at    timestamptz default now(),
  status       text default 'open',
  exit_price   numeric,
  exit_reason  text,
  return_pct   numeric,
  closed_at    timestamptz
);
create index if not exists trade_log_symbol_status_idx on trade_log (symbol, status);

-- Seed the 8 watchlist scrips (verified against Dhan live data)
insert into watchlist (symbol, security_id, exchange_segment, instrument, eq_tolerance_pct, lot_size, added_by)
values
  ('NIFTY',     '13',    'IDX_I',  'INDEX',  0.15, 75,   'seed'),
  ('BANKNIFTY', '25',    'IDX_I',  'INDEX',  0.15, 15,   'seed'),
  ('RELIANCE',  '2885',  'NSE_EQ', 'EQUITY', 0.30, 250,  'seed'),
  ('HDFCBANK',  '1333',  'NSE_EQ', 'EQUITY', 0.30, 550,  'seed'),
  ('TCS',       '11536', 'NSE_EQ', 'EQUITY', 0.30, 175,  'seed'),
  ('INFY',      '1594',  'NSE_EQ', 'EQUITY', 0.30, 300,  'seed'),
  ('ICICIBANK', '4963',  'NSE_EQ', 'EQUITY', 0.30, 700,  'seed'),
  ('KALYANKJIL','2955',  'NSE_EQ', 'EQUITY', 0.30, 3700, 'seed')
on conflict (symbol) do update set
  security_id       = excluded.security_id,
  exchange_segment  = excluded.exchange_segment,
  instrument        = excluded.instrument,
  eq_tolerance_pct  = excluded.eq_tolerance_pct,
  lot_size          = excluded.lot_size;

-- Set position sizes (adjust to your risk preference)
update watchlist set risk_size_pct = 1.0 where symbol in ('NIFTY','BANKNIFTY');
update watchlist set risk_size_pct = 0.5 where symbol in ('RELIANCE','HDFCBANK','TCS','INFY','ICICIBANK','KALYANKJIL');
