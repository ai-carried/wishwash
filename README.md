# 🎄 wishwash – die Familien-Wunschliste

Jedes Familienmitglied pflegt seine eigene Wunschliste. Die anderen können Wünsche **übernehmen**. Wer sich etwas wünscht, sieht nur, *ob* ein Wunsch vergeben ist, aber nie, *von wem*.

- **Login:** nur Benutzername und Passwort, keine E-Mails
- **Frontend:** reines HTML/CSS/JavaScript, gehostet auf GitHub Pages
- **Backend:** Supabase (Postgres, Auth, Row Level Security, Storage)
- **Einzige Abhängigkeit:** `supabase-js` per CDN, fest auf Version `2.49.4`

```
index.html             Seite (Login, Listen, Dialoge)
css/style.css          Design (mobile-first, Hell-/Dunkelmodus)
js/config.js           Supabase-URL + öffentlicher Key
js/app.js              App-Logik
supabase/schema.sql    Datenbank: Tabellen, RLS, View, Funktionen, Konten-Verwaltung
supabase/reset.sql     Alles löschen für einen Neuanfang
tests/rls-test.mjs     Optionaler Sicherheitstest über die API
```

---

## Setup

### 1. Datenbank aufbauen

Im Supabase-Dashboard → **SQL Editor**:
1. *(Nur bei einem Neuanfang)* Inhalt von `supabase/reset.sql` ausführen. ⚠️ Löscht alle Konten und Daten.
2. Inhalt von `supabase/schema.sql` ausführen.

### 2. Auth-Einstellungen

**Authentication → Sign In / Providers**:
- **Allow new users to sign up** → **aus**. Konten entstehen nur über den Admin.
- **Secure password change** → aus lassen.
- **Email** als Provider aktiviert lassen. Supabase braucht ihn intern, es werden aber keine Mails verschickt.

### 3. `js/config.js`

Project URL und anon- bzw. publishable Key eintragen (**Project Settings → API**).
⚠️ Niemals den `service_role`- oder `secret`-Key eintragen!

### 4. Auf GitHub Pages veröffentlichen

```powershell
git add -A
git commit -m "Update"
git push
```
Einmalig: **Settings → Pages → Deploy from a branch → `main` / `(root)`**.
Die App läuft dann unter `https://<github-name>.github.io/wishwash/`.

Nach jedem Update in `index.html` die Versionsnummer `?v=…` erhöhen, damit Browser keine alten Dateien aus dem Cache laden.

---

## Mitglieder verwalten (SQL Editor)

```sql
-- Neues Mitglied: Benutzername, Anzeigename, Startpasswort (mind. 8 Zeichen)
select public.admin_create_member('MMuster', 'Max Muster', 'Start-Passwort-1');

-- Passwort vergessen → neues Startpasswort setzen
select public.admin_set_password('MMuster', 'Neues-Passwort-1');

-- Mitglied löschen (inkl. seiner Wünsche und Übernahmen)
select public.admin_delete_member('MMuster');

-- Übersicht
select username, display_name from public.profiles order by username;
```

- Für Benutzernamen gelten Buchstaben a–z ohne Umlaute, Ziffern sowie `.`, `-` und `_`. Groß- und Kleinschreibung spielt keine Rolle.
- Benutzername und Startpasswort gibst du persönlich weiter. Jeder ändert sein Passwort und seinen Anzeigenamen danach selbst in der App unter 👤.
- Die `admin_*`-Funktionen sind für die App gesperrt und laufen nur im SQL Editor.
- **Technischer Hintergrund:** Supabase Auth braucht intern ein E-Mail-Feld. Dort steht automatisch `<benutzername>@wishwash.local`. Diese Adresse sieht niemand, und an sie wird nie eine Mail geschickt.

---

## Sicherheitskonzept

Die Ausblendung passiert **in der Datenbank**, nicht im Browser. Auch wer die API direkt abfragt, bekommt den Namen des Übernehmenden als Besitzer nie zu sehen.

| Objekt | Wer darf was |
|---|---|
| `profiles` | Mitglieder lesen alle Namen und ändern nur den eigenen Anzeigenamen. |
| `wishes` | Mitglieder lesen alle Wünsche. Nur der Besitzer legt an, ändert und löscht. Die Tabelle enthält **keine** Übernahme-Infos. |
| `claims` | Wer was übernommen hat. **Für die App komplett gesperrt.** |
| `wish_list` (View) | Einzige Leseschnittstelle für Übernahmen. Setzt `claimed_by` und `claimed_by_name` auf `NULL`, wenn der Leser der Besitzer ist. |
| `claim_wish()` | Übernehmen. Nur wenn der Wunsch frei ist und nicht dem Übernehmenden selbst gehört. |
| `release_wish()` | Zurückgeben. Nur die Person, die übernommen hat. |
| `transfer_claim()` | Übergeben. Nur die Person, die übernommen hat, und nicht an den Besitzer. |

- Ein eindeutiger Teilindex garantiert, dass es pro Wunsch nur einen Übernehmenden gibt. Das gilt auch bei gleichzeitigen Klicks.
- Neue Login-Konten bekommen nur dann ein Profil, wenn `admin_create_member()` sie als Mitglied markiert hat. Das ist eine zweite Sicherung, falls die Registrierung versehentlich wieder eingeschaltet wird.
- Der Supabase-Linter meldet für `wish_list` eine „Security Definer View“. Das ist **Absicht**.

### Vorbereitet: mehrere Kollaboratoren

Die Tabelle `claims` hat eine Spalte `role` mit den Werten `'lead'` oder `'collaborator'`. Heute gibt es nur den `lead`. Weitere Personen kommen später als `collaborator`-Zeilen dazu, ohne Tabellenumbau.

---

## Optional: Sicherheitstest

`tests/test.env.example` nach `tests/test.env` kopieren und drei Testkonten eintragen, die vorher mit `admin_create_member` angelegt wurden. Dann `node tests/rls-test.mjs` ausführen. Der Test prüft über die API unter anderem, dass der Besitzer den Übernehmenden nicht sieht.
