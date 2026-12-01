-- =====================================================================
-- wishwash – RESET: alles löschen für einen sauberen Neuanfang
-- ---------------------------------------------------------------------
-- ⚠️  LÖSCHT ALLE LOGIN-KONTEN, PROFILE, WÜNSCHE UND ÜBERNAHMEN.
--     Nicht rückgängig zu machen!
--
-- Ablauf:
--   1. Dieses Skript im SQL Editor ausführen.
--   2. Danach schema.sql komplett ausführen.
--   3. Mitglieder mit admin_create_member(...) anlegen.
--
-- Entfernt auch Reste älterer Versionen (z. B. allowed_emails).
-- Darf mehrfach ausgeführt werden.
-- =====================================================================

-- Trigger auf auth.users zuerst entfernen
drop trigger if exists on_auth_user_created on auth.users;

-- Alle Login-Konten löschen (auch alte Konten mit echter E-Mail)
delete from auth.users;

-- View und Funktionen
drop view if exists public.wish_list;
drop function if exists public.claim_wish(uuid);
drop function if exists public.release_wish(uuid);
drop function if exists public.transfer_claim(uuid, uuid);
drop function if exists public.admin_create_member(text, text, text);
drop function if exists public.admin_set_password(text, text);
drop function if exists public.admin_delete_member(text);
drop function if exists public.member_login_email(text);
drop function if exists public.handle_new_user() cascade;
drop function if exists public.touch_updated_at() cascade;

-- Tabellen
drop table if exists public.claims cascade;
drop table if exists public.wishes cascade;
drop table if exists public.profiles cascade;
drop table if exists public.allowed_emails cascade;

-- Storage-Regeln (der Bucket "wish-images" bleibt; alte Bilder darin
-- kannst du im Dashboard unter Storage → wish-images löschen)
drop policy if exists wish_images_insert_own on storage.objects;
drop policy if exists wish_images_update_own on storage.objects;
drop policy if exists wish_images_delete_own on storage.objects;

notify pgrst, 'reload schema';
