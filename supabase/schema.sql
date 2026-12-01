-- =====================================================================
-- wishwash – Datenbank-Schema für Supabase
-- ---------------------------------------------------------------------
-- Einmal komplett im Supabase SQL Editor ausführen (frisches Projekt).
--
-- Sicherheitskonzept in Kurzform:
--   * profiles   : Anzeigenamen, für alle angemeldeten Mitglieder lesbar.
--   * wishes     : Wünsche, für alle lesbar, nur vom Besitzer änderbar.
--                  Enthält KEINE Information darüber, wer etwas übernimmt.
--   * claims     : Wer hat welchen Wunsch übernommen. Für Clients
--                  KOMPLETT GESPERRT (kein SELECT/INSERT/UPDATE/DELETE).
--   * wish_list  : View = einzige Leseschnittstelle für Übernahmen.
--                  Maskiert den Übernehmenden, wenn der Leser der
--                  Besitzer des Wunsches ist.
--   * claim_wish / release_wish / transfer_claim:
--                  RPC-Funktionen, die alle Schreibregeln serverseitig
--                  prüfen. Nur darüber lassen sich Übernahmen ändern.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1) Freigabeliste: Nur diese E-Mail-Adressen dürfen ein Konto anlegen.
--    (Das Repo und der anon-Key sind öffentlich – ohne diese Liste
--     könnte sich jeder registrieren und eure Wünsche sehen.)
-- ---------------------------------------------------------------------
create table public.allowed_emails (
  email        text primary key check (email = lower(email)),
  display_name text check (char_length(btrim(display_name)) between 1 and 40),  -- Startname fürs Profil
  added_at     timestamptz not null default now()
);
alter table public.allowed_emails enable row level security;  -- keine Policies => nur Admin
revoke all on public.allowed_emails from anon, authenticated;


-- ---------------------------------------------------------------------
-- 2) Profile (Anzeigename je Benutzer)
-- ---------------------------------------------------------------------
create table public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(btrim(display_name)) between 1 and 40),
  created_at   timestamptz not null default now()
);
alter table public.profiles enable row level security;

create policy profiles_select_members on public.profiles
  for select to authenticated using (true);
create policy profiles_update_own on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;   -- nur der Name ist änderbar

-- Legt beim Registrieren automatisch ein Profil an – und blockiert
-- Registrierungen von E-Mail-Adressen, die nicht freigeschaltet sind.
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

  -- Name: aus der Freigabeliste, sonst aus den Metadaten, sonst Teil vor dem @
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

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();


-- ---------------------------------------------------------------------
-- 3) Wünsche
-- ---------------------------------------------------------------------
create table public.wishes (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 120),
  description text check (char_length(description) <= 2000),
  link        text check (link ~* '^https?://' and char_length(link) <= 2000),
  image_url   text check (image_url ~* '^https?://' and char_length(image_url) <= 2000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index wishes_owner_idx on public.wishes(owner_id);

alter table public.wishes enable row level security;

create policy wishes_select_members on public.wishes
  for select to authenticated using (true);
create policy wishes_insert_own on public.wishes
  for insert to authenticated with check (owner_id = auth.uid());
create policy wishes_update_own on public.wishes
  for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy wishes_delete_own on public.wishes
  for delete to authenticated using (owner_id = auth.uid());

-- Spaltenrechte: owner_id kommt immer aus auth.uid() und ist nicht änderbar.
revoke all on public.wishes from anon, authenticated;
grant select, delete on public.wishes to authenticated;
grant insert (title, description, link, image_url) on public.wishes to authenticated;
grant update (title, description, link, image_url) on public.wishes to authenticated;

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;

create trigger wishes_touch_updated_at
  before update on public.wishes
  for each row execute function public.touch_updated_at();


-- ---------------------------------------------------------------------
-- 4) Übernahmen (claims)
--
--    Erweiterbar für mehrere Kollaboratoren:
--    Pro Wunsch gibt es höchstens EINE Zeile mit role = 'lead'
--    (= "der Übernehmende"). Später können beliebig viele Zeilen mit
--    role = 'collaborator' dazukommen – ohne Tabellenumbau.
-- ---------------------------------------------------------------------
create table public.claims (
  id         uuid primary key default gen_random_uuid(),
  wish_id    uuid not null references public.wishes(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  role       text not null default 'lead' check (role in ('lead', 'collaborator')),
  created_at timestamptz not null default now(),
  unique (wish_id, user_id)                -- jede Person max. einmal je Wunsch
);
-- Garantiert in der Datenbank: ein Wunsch hat höchstens einen Übernehmenden.
create unique index claims_one_lead_per_wish on public.claims(wish_id) where role = 'lead';
create index claims_user_idx on public.claims(user_id);

-- RLS an, aber KEINE Policies + keine Rechte => Clients können die Tabelle
-- weder lesen noch schreiben. Zugriff nur über View und RPC-Funktionen.
alter table public.claims enable row level security;
revoke all on public.claims from anon, authenticated;


-- ---------------------------------------------------------------------
-- 5) View wish_list – die einzige Leseschnittstelle für Übernahmen
--
--    Die View läuft mit den Rechten ihres Eigentümers (postgres) und darf
--    daher claims lesen. auth.uid() liefert trotzdem den anfragenden
--    Benutzer. Für den Besitzer eines Wunsches werden claimed_by und
--    claimed_by_name auf NULL gesetzt – er bekommt nur is_claimed.
--
--    Hinweis: Der Supabase-Linter meldet "Security Definer View".
--    Das ist hier ABSICHT; die Maskierung passiert in der View selbst.
-- ---------------------------------------------------------------------
create view public.wish_list
with (security_barrier = true)
as
select
  w.id,
  w.owner_id,
  op.display_name                    as owner_name,
  w.title,
  w.description,
  w.link,
  w.image_url,
  w.created_at,
  w.updated_at,
  (c.id is not null)                 as is_claimed,
  case when w.owner_id = auth.uid() then null else c.user_id end        as claimed_by,
  case when w.owner_id = auth.uid() then null else cp.display_name end  as claimed_by_name
from public.wishes w
join public.profiles op      on op.id = w.owner_id
left join public.claims c    on c.wish_id = w.id and c.role = 'lead'
left join public.profiles cp on cp.id = c.user_id
where auth.uid() is not null;        -- nicht angemeldet => keine Zeilen

revoke all on public.wish_list from anon, authenticated;
grant select on public.wish_list to authenticated;


-- ---------------------------------------------------------------------
-- 6) Schreib-Funktionen (RPC) – alle Regeln werden hier geprüft.
--    Die Fehlertexte (z. B. ALREADY_CLAIMED) übersetzt das Frontend.
-- ---------------------------------------------------------------------

-- Übernehmen: nur wenn frei und nicht der eigene Wunsch.
create or replace function public.claim_wish(p_wish_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;

  -- Zeilensperre: gleichzeitige Übernahmen desselben Wunsches laufen nacheinander.
  select w.owner_id into v_owner from public.wishes w where w.id = p_wish_id for update;
  if not found then
    raise exception 'WISH_NOT_FOUND';
  end if;
  if v_owner = auth.uid() then
    raise exception 'OWN_WISH';
  end if;
  if exists (select 1 from public.claims c where c.wish_id = p_wish_id and c.role = 'lead') then
    raise exception 'ALREADY_CLAIMED';
  end if;

  insert into public.claims (wish_id, user_id, role) values (p_wish_id, auth.uid(), 'lead');
exception
  when unique_violation then
    raise exception 'ALREADY_CLAIMED';
end;
$$;

-- Zurückgeben: nur der aktuelle Übernehmende.
create or replace function public.release_wish(p_wish_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;

  delete from public.claims c
   where c.wish_id = p_wish_id and c.role = 'lead' and c.user_id = auth.uid();
  if not found then
    raise exception 'NOT_CLAIMER';
  end if;
  -- Später (Kollaboratoren): hier ggf. einen collaborator zum lead befördern.
end;
$$;

-- Übergeben: nur der aktuelle Übernehmende, nicht an den Besitzer.
create or replace function public.transfer_claim(p_wish_id uuid, p_to_user uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null then
    raise exception 'NOT_AUTHENTICATED';
  end if;
  if p_to_user is null or p_to_user = auth.uid() then
    raise exception 'SAME_USER';
  end if;

  select w.owner_id into v_owner from public.wishes w where w.id = p_wish_id for update;
  if not found then
    raise exception 'WISH_NOT_FOUND';
  end if;
  if not exists (select 1 from public.claims c
                  where c.wish_id = p_wish_id and c.role = 'lead' and c.user_id = auth.uid()) then
    raise exception 'NOT_CLAIMER';
  end if;
  if p_to_user = v_owner then
    raise exception 'OWN_WISH';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_to_user) then
    raise exception 'USER_NOT_FOUND';
  end if;

  -- Falls die Zielperson (später) schon Kollaborator ist, wird sie zum lead.
  delete from public.claims c
   where c.wish_id = p_wish_id and c.user_id = p_to_user and c.role = 'collaborator';

  update public.claims c
     set user_id = p_to_user, created_at = now()
   where c.wish_id = p_wish_id and c.role = 'lead' and c.user_id = auth.uid();
end;
$$;

revoke execute on function public.claim_wish(uuid)           from public, anon;
revoke execute on function public.release_wish(uuid)         from public, anon;
revoke execute on function public.transfer_claim(uuid, uuid) from public, anon;
grant  execute on function public.claim_wish(uuid)           to authenticated;
grant  execute on function public.release_wish(uuid)         to authenticated;
grant  execute on function public.transfer_claim(uuid, uuid) to authenticated;


-- ---------------------------------------------------------------------
-- 7) Bild-Uploads (Supabase Storage)
--    Öffentlicher Bucket: Bilder sind über ihre (zufällige) URL abrufbar.
--    Hochladen/Löschen nur im eigenen Ordner <user-id>/...
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wish-images', 'wish-images', true, 5242880,
        array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do nothing;

create policy wish_images_insert_own on storage.objects
  for insert to authenticated
  with check (bucket_id = 'wish-images' and (storage.foldername(name))[1] = auth.uid()::text);

create policy wish_images_update_own on storage.objects
  for update to authenticated
  using      (bucket_id = 'wish-images' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'wish-images' and (storage.foldername(name))[1] = auth.uid()::text);

create policy wish_images_delete_own on storage.objects
  for delete to authenticated
  using (bucket_id = 'wish-images' and (storage.foldername(name))[1] = auth.uid()::text);


-- PostgREST soll das neue Schema sofort kennen.
notify pgrst, 'reload schema';


-- ---------------------------------------------------------------------
-- 8) Familienmitglieder freischalten (Beispiel – anpassen & ausführen)
--    Danach im Dashboard: Authentication → Users → Add user
--    (gleiche E-Mail, Startpasswort, "Auto Confirm User" anhaken).
-- ---------------------------------------------------------------------
--    Login per Benutzername: "MMuster" => interne Adresse "mmuster@wishwash.local"
-- insert into public.allowed_emails (email, display_name) values
--   ('mmuster@wishwash.local', 'Max Muster'),
--   ('oma@wishwash.local',     'Oma Rosi');
