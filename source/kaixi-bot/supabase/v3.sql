-- Kaixi v3 — conversations, messages, synced settings, agent cancel flag.
-- Idempotent: safe to run more than once (Supabase SQL editor).
-- Requires agent.sql (v2.1) to have been run first.
create extension if not exists pgcrypto;

-- Multiple conversations with titles (rename / pin / archive / delete).
create table if not exists ai_conversations (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'گفتگوی جدید',
  pinned boolean not null default false,
  archived boolean not null default false,
  last_preview text default '',
  message_count int not null default 0,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table ai_conversations add column if not exists pinned boolean not null default false;
alter table ai_conversations add column if not exists archived boolean not null default false;
alter table ai_conversations add column if not exists last_preview text default '';
alter table ai_conversations add column if not exists message_count int not null default 0;
create index if not exists ai_conversations_list_idx on ai_conversations (archived, pinned desc, updated_at desc);

-- Messages of a conversation. meta holds the agent trace, attachments,
-- saved files, image file id, stopped/edited flags.
create table if not exists ai_messages (
  id bigserial primary key,
  conversation_id uuid not null references ai_conversations(id) on delete cascade,
  role text not null,
  content text not null default '',
  meta jsonb not null default '{}'::jsonb,
  feedback smallint not null default 0,
  created_at timestamptz default now()
);
alter table ai_messages add column if not exists meta jsonb not null default '{}'::jsonb;
alter table ai_messages add column if not exists feedback smallint not null default 0;
create index if not exists ai_messages_conv_idx on ai_messages (conversation_id, id desc);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ai_messages_role_chk') then
    alter table ai_messages add constraint ai_messages_role_chk check (role in ('user', 'assistant', 'system'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'ai_messages_feedback_chk') then
    alter table ai_messages add constraint ai_messages_feedback_chk check (feedback between -1 and 1);
  end if;
end $$;

-- Fast ILIKE search over titles and message text.
create extension if not exists pg_trgm;
create index if not exists ai_messages_content_trgm on ai_messages using gin (content gin_trgm_ops);
create index if not exists ai_conversations_title_trgm on ai_conversations using gin (title gin_trgm_ops);

-- Synced app preferences (name, mode, streaming, send-on-enter, haptics, auto title, theme).
alter table ai_bot_settings add column if not exists app_prefs jsonb default '{}'::jsonb;

-- Stop button: the agent loop checks this flag between steps.
alter table ai_agent_sessions add column if not exists cancelled boolean default false;

-- Server uses the service key (bypasses RLS); keep anon locked out.
alter table ai_conversations enable row level security;
alter table ai_messages enable row level security;
