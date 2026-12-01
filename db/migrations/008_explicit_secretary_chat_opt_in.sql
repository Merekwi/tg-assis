-- A secretary chat must never auto-reply merely because Telegram delivered an update.
-- The owner must save a persona for that exact chat and explicitly enable its reply switch.
alter table chat_settings alter column enabled set default false;

update chat_settings cs
set enabled = false
where not exists (
  select 1
  from chat_ai_profiles p
  where p.user_id = cs.user_id
    and p.chat_id = cs.chat_id
    and p.enabled = true
);
