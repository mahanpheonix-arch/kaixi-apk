-- Kaixi v2.1 — agent tables (run once in Supabase SQL editor)
create extension if not exists pgcrypto;

create table if not exists ai_files (
  id uuid primary key default gen_random_uuid(),
  session_id text,
  name text not null,
  mime text not null,
  size int not null,
  content text,
  created_at timestamptz default now()
);
create index if not exists ai_files_session_idx on ai_files (session_id, created_at desc);

create table if not exists ai_agent_sessions (
  session_id text primary key,
  state jsonb not null default '{}'::jsonb,
  trace jsonb not null default '[]'::jsonb,
  skill_step int default 0,
  updated_at timestamptz default now()
);
create index if not exists ai_agent_sessions_updated_idx on ai_agent_sessions (updated_at);

alter table ai_providers add column if not exists vision boolean default false;

-- Server uses the service key (bypasses RLS); keep anon locked out.
alter table ai_files enable row level security;
alter table ai_agent_sessions enable row level security;
