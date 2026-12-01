-- =====================================================================
-- Migration 01: Konten werden vom Admin angelegt (ohne Mail-Versand)
-- ---------------------------------------------------------------------
-- Nur ausführen, wenn schema.sql VOR dieser Änderung schon gelaufen ist.
-- (Ein frisches Projekt braucht nur schema.sql – dort ist das enthalten.)
-- Darf mehrfach ausgeführt werden.
-- =====================================================================

-- Startname je freigeschalteter E-Mail
alter table public.allowed_emails
  add column if not exists display_name text
  check (char_length(btrim(display_name)) between 1 and 40);

-- Profil-Trigger: Name aus der Freigabeliste übernehmen
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
begin
  select a.display_name into v_name from public.allowed_emails a where a.email = lower(new.email);
  if not found then
    raise exception 'EMAIL_NOT_ALLOWED';
  end if;

  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(coalesce(nullif(btrim(v_name), ''),
                  nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
                  split_part(new.email, '@', 1)), 40)
  );
  return new;
end;
$$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
