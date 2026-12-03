-- Translator v1 schema: per-user OpenAI key (BYOK) stored in Supabase Vault.
-- Conversations are not stored server-side in v1; they live in the browser's memory only.

create extension if not exists supabase_vault with schema vault;

-- ── OpenAI key (BYOK) ───────────────────────────────────────────────────────
-- The key itself lives encrypted in vault.secrets. This table only keeps a pointer
-- and the last 4 characters so the UI can show which key is saved.
create table public.api_keys (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  secret_id   uuid not null,
  last4       text not null,
  updated_at  timestamptz not null default now()
);

alter table public.api_keys enable row level security;

create policy "own key metadata: select" on public.api_keys
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.api_keys from anon;
revoke insert, update, delete on public.api_keys from authenticated;

create or replace function public.set_openai_key(p_key text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_secret_id uuid;
  v_key text := btrim(p_key);
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  if v_key is null or length(v_key) < 20 or left(v_key, 3) <> 'sk-' then
    raise exception 'invalid key format';
  end if;

  select secret_id into v_secret_id from public.api_keys where user_id = v_uid;

  if v_secret_id is null then
    v_secret_id := vault.create_secret(v_key, 'openai_key:' || v_uid::text, 'OpenAI key for translator user');
  else
    perform vault.update_secret(v_secret_id, v_key);
  end if;

  insert into public.api_keys (user_id, secret_id, last4, updated_at)
  values (v_uid, v_secret_id, right(v_key, 4), now())
  on conflict (user_id) do update
    set secret_id = excluded.secret_id, last4 = excluded.last4, updated_at = now();

  return right(v_key, 4);
end;
$$;

create or replace function public.delete_openai_key()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_secret_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated';
  end if;
  delete from public.api_keys where user_id = v_uid returning secret_id into v_secret_id;
  if v_secret_id is not null then
    delete from vault.secrets where id = v_secret_id;
  end if;
end;
$$;

-- Only the Edge Function (service role) may read a decrypted key.
create or replace function public.get_openai_key(p_user_id uuid)
returns text
language sql
security definer
set search_path = ''
as $$
  select ds.decrypted_secret
  from public.api_keys k
  join vault.decrypted_secrets ds on ds.id = k.secret_id
  where k.user_id = p_user_id;
$$;

revoke execute on function public.set_openai_key(text) from public, anon;
revoke execute on function public.delete_openai_key() from public, anon;
revoke execute on function public.get_openai_key(uuid) from public, anon, authenticated;
grant execute on function public.set_openai_key(text) to authenticated;
grant execute on function public.delete_openai_key() to authenticated;
grant execute on function public.get_openai_key(uuid) to service_role;
