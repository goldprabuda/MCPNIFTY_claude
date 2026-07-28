create table if not exists watchlist (
  id bigint generated always as identity primary key,
  symbol text unique not null,               -- e.g. 'NIFTY', 'RELIANCE', 'XAUUSD'
  security_id text not null,                 -- Dhan securityId, e.g. '13' for Nifty 50 index
  exchange_segment text not null,            -- e.g. 'IDX_I', 'NSE_EQ', 'NSE_FNO'
  instrument text not null,                  -- e.g. 'INDEX', 'EQUITY', 'FUTIDX'
  eq_tolerance_pct numeric default 0.15,     -- EQH/EQL clustering tolerance (%). Tighter for indices, looser for volatile single stocks.
  risk_size_pct numeric,                     -- position size as % of capital for this scrip. NULL until you deliberately set it — the risk checklist gate stays 'fail' until it's defined.
  active boolean default true,
  added_by text,                             -- telegram user id / username
  created_at timestamptz default now()
);

-- example seed rows — every one verified live against Dhan before adding.
-- Indices get a tighter EQH/EQL tolerance (0.15%); single stocks get a looser
-- one (0.3%) since they swing wider in percentage terms than the index itself.
insert into watchlist (symbol, security_id, exchange_segment, instrument, eq_tolerance_pct, added_by)
values
  ('NIFTY', '13', 'IDX_I', 'INDEX', 0.15, 'seed'),
  ('BANKNIFTY', '25', 'IDX_I', 'INDEX', 0.15, 'seed'),
  ('RELIANCE', '2885', 'NSE_EQ', 'EQUITY', 0.3, 'seed'),
  ('HDFCBANK', '1333', 'NSE_EQ', 'EQUITY', 0.3, 'seed'),
  ('TCS', '11536', 'NSE_EQ', 'EQUITY', 0.3, 'seed'),
  ('INFY', '1594', 'NSE_EQ', 'EQUITY', 0.3, 'seed'),
  ('ICICIBANK', '4963', 'NSE_EQ', 'EQUITY', 0.3, 'seed')
on conflict (symbol) do nothing;

-- Forward paper-trading log for the primary signal (src/primarySignal.js).
-- Every time the stress-tested signal fires live, it gets logged here
-- BEFORE the outcome is known, then closed out by checkOpenTrades() once
-- price hits the stop or target. This is what turns "backtest looked
-- promising" into real forward evidence — see backtest/stress_test_output.txt,
-- especially the fold-5 caveat (most recent year's edge was much weaker),
-- for why live tracking matters more here than another round of backtesting.
create table if not exists trade_log (
  id bigint generated always as identity primary key,
  symbol text not null,
  direction text not null,              -- 'long' | 'short'
  reason text,                          -- e.g. 'Swept EQL 24120, EMA10/30 confirms uptrend'
  entry_price numeric not null,
  stop_price numeric not null,
  target_price numeric not null,
  signal_at timestamptz default now(),
  status text default 'open',           -- 'open' | 'closed'
  exit_price numeric,
  exit_reason text,                     -- 'stop' | 'target'
  return_pct numeric,                   -- ((exit_price - entry_price) / entry_price) * 100, direction-adjusted. Written on close.
  closed_at timestamptz
);

create index if not exists trade_log_symbol_status_idx on trade_log (symbol, status);
