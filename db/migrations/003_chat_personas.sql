alter table chat_settings add column if not exists chat_title text;
create table if not exists chat_ai_profiles (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references app_users(id) on delete cascade,
 chat_id bigint not null,
 name text not null default 'Мой персонаж',
 persona text not null default '',
 topic text not null default 'Непринуждённое общение',
 goal text not null default 'Поддерживать естественный и уважительный диалог',
 personality text not null default 'Дружелюбный, тактичный',
 style text not null default 'Кратко и естественно',
 language text not null default 'ru',
 autonomy text not null default 'mixed' check(autonomy in ('manual','mixed','automatic')),
 enabled boolean not null default true,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(user_id,chat_id)
);
create index if not exists chat_ai_profiles_user_idx on chat_ai_profiles(user_id);
