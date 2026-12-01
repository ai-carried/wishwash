# 🎄 wishwash – die Familien-Wunschliste

Jedes Familienmitglied pflegt seine eigene Wunschliste. Die anderen können Wünsche **übernehmen**. Wer sich etwas wünscht, sieht nur, *ob* ein Wunsch vergeben ist, aber nie, *von wem*.

- **Frontend:** reines HTML/CSS/JavaScript ohne Build-Schritt, gehostet auf GitHub Pages
- **Backend:** Supabase (Postgres, Auth, Row Level Security, Storage)
- **Einzige Abhängigkeit:** [`supabase-js`](https://github.com/supabase/supabase-js) per CDN, fest auf Version `2.49.4`

```
index.html            Seite (alle Ansichten und Dialoge)
css/style.css         Design (mobile-first, Hell-/Dunkelmodus)
js/config.js          ⚙️  Supabase-URL + öffentlicher anon-Key (Platzhalter!)
js/app.js             App-Logik
supabase/schema.sql   Datenbank: Tabellen, RLS, View, Funktionen, Storage
tests/rls-test.mjs    Automatischer Sicherheitstest über die API
```

---

## Sicherheitskonzept: Warum der Besitzer den Namen nicht sehen kann

Die Ausblendung passiert **in der Datenbank**, nicht im Browser. Selbst wer die API direkt mit `curl` abfragt, bekommt den Namen nicht.

| Objekt | Wer darf was |
|---|---|
| `profiles` | Angemeldete lesen alle Namen und ändern nur den eigenen. |
| `wishes` | Angemeldete lesen alle Wünsche. Nur der Besitzer legt an, ändert und löscht. Die Tabelle enthält **keine** Übernahme-Infos. |
| `claims` | Wer welchen Wunsch übernommen hat. **Für die App komplett gesperrt:** kein SELECT, INSERT, UPDATE oder DELETE. |
| `wish_list` (View) | Die einzige Leseschnittstelle für Übernahmen. Liefert `is_claimed` an alle, setzt aber `claimed_by` und `claimed_by_name` auf `NULL`, wenn der Leser der Besitzer ist. |
| `claim_wish()` | Übernehmen. Prüft auf dem Server: angemeldet, nicht der eigene Wunsch, Wunsch ist noch frei. |
| `release_wish()` | Zurückgeben. Nur die Person, die übernommen hat. |
| `transfer_claim()` | Übergeben. Nur die Person, die übernommen hat. Nicht an den Besitzer. |
| `allowed_emails` | Freigabeliste. Nur diese Adressen können sich registrieren. |

Weitere Sicherungen:

- Ein **eindeutiger Teilindex** garantiert, dass es pro Wunsch nur einen Übernehmenden gibt. Das gilt auch, wenn zwei Personen gleichzeitig klicken.
- **Spaltenrechte:** `owner_id` wird immer aus dem Login gesetzt und lässt sich nicht ändern.
- Der Supabase-Linter meldet für `wish_list` eine **„Security Definer View“**. Das ist hier **Absicht**: Die View darf `claims` lesen und maskiert selbst.

### Vorbereitet für mehrere Kollaboratoren

Die Tabelle `claims` hat eine Spalte `role` mit den Werten `'lead'` oder `'collaborator'`. Heute gibt es nur `lead` (den Übernehmenden). Später kommen weitere Zeilen mit `role = 'collaborator'` dazu, etwa über eine neue Funktion `join_claim()`. Tabellen müssen dafür nicht umgebaut werden. Die Bedingung `unique (wish_id, user_id)` verhindert Doppeleinträge, der Teilindex stellt weiterhin genau einen `lead` sicher.

---

## Setup Schritt für Schritt

### 1. Supabase-Projekt anlegen

1. Auf [supabase.com](https://supabase.com) ein kostenloses Projekt erstellen (Region z. B. Frankfurt).
2. **SQL Editor → New query**: den kompletten Inhalt von `supabase/schema.sql` einfügen und **Run** klicken.
   *Damit entstehen alle Tabellen, Regeln, Funktionen und der Bild-Bucket `wish-images`.*

> Hast du `schema.sql` schon **vor** der Umstellung auf Admin-Konten ausgeführt? Dann zusätzlich einmal `supabase/migration-01-admin-konten.sql` ausführen.

### 2. Auth-Einstellungen: ohne Mail-Versand

wishwash verschickt **keine Mails**. Der Admin legt die Konten an, und jeder ändert sein Passwort danach selbst in der App unter 👤.

Unter **Authentication → Sign In / Providers**:
- **Email** aktiviert lassen.
- **Allow new users to sign up** → **aus**. Neue Konten entstehen dann nur noch über das Dashboard.
- Mindestlänge für Passwörter auf **8** setzen (die App verlangt ebenfalls 8).
- **Secure password change** aus lassen. Sonst verlangt Supabase beim Passwortwechsel eine Bestätigungsmail.

### 3. Familienmitglied anlegen (pro Person ca. 1 Minute)

Angemeldet wird mit **Benutzername + Passwort**, z. B. `MMuster`. Supabase braucht intern eine E-Mail. Die App hängt deshalb automatisch `@wishwash.local` an (einstellbar über `usernameDomain` in `js/config.js`):

| Benutzername (tippt die Person ein) | interne Adresse (trägst du in Supabase ein) |
|---|---|
| `MMuster` | `mmuster@wishwash.local` |

Groß- und Kleinschreibung ist beim Benutzernamen egal. Erlaubt sind Buchstaben ohne Umlaute, Ziffern sowie `.`, `-` und `_`.

**a) Freischalten mit Anzeigename** im SQL Editor (interne Adresse **kleingeschrieben**):
```sql
insert into public.allowed_emails (email, display_name) values
  ('mmuster@wishwash.local', 'Max Muster');
```

**b) Konto anlegen:** **Authentication → Users → Add user → Create new user**
- E-Mail: `mmuster@wishwash.local`, ein Startpasswort, ✅ **Auto Confirm User**

**c) Benutzername und Startpasswort persönlich weitergeben.** Die Person meldet sich an und ändert das Passwort unter 👤.

> Wer im Login-Feld ein `@` eintippt, meldet sich mit einer normalen E-Mail-Adresse an. So funktionieren auch Konten, die mit einer echten E-Mail angelegt wurden.

> **Warum die Freigabeliste?** Repo und anon-Key sind öffentlich. Die Liste ist eine zweite Sicherung, falls die Registrierung versehentlich wieder eingeschaltet wird.

**Passwort vergessen?** Dann setzt du es im SQL Editor neu und gibst es der Person weiter:
```sql
update auth.users
set encrypted_password = extensions.crypt('Neues-Startpasswort-1', extensions.gen_salt('bf'))
where email = 'mmuster@wishwash.local';
```

### 4. URL-Einstellungen

Unter **Authentication → URL Configuration**:
- **Site URL:** `https://<dein-github-name>.github.io/wishwash/`
- **Redirect URLs:** `https://<dein-github-name>.github.io/wishwash/**` und `http://localhost:8080/**`

*Ohne Mail-Versand werden diese Einstellungen kaum gebraucht. Sie sind aber nötig, falls du später doch Mails einrichtest, zum Beispiel über Brevo.*

### 5. `js/config.js` ausfüllen

Unter **Project Settings → API** (bzw. **API Keys**) findest du:
- die **Project URL** → `supabaseUrl`
- den **anon public** oder **publishable** Key → `supabaseAnonKey`

> ⚠️ Niemals den `service_role`- oder `secret`-Key eintragen! Der anon-Key ist öffentlich und darf ins Repo, weil RLS den Zugriff schützt.

### 6. Lokal starten

Die Seite braucht einen kleinen Webserver. `file://` funktioniert nicht für Login-Links. Eine der beiden Varianten reicht:

```powershell
# mit Python
python -m http.server 8080

# oder mit Node.js
npx --yes serve -l 8080 .
```

Dann im Browser <http://localhost:8080> öffnen.

---

## Testlauf (vor dem Deployment)

### A) Drei Testkonten anlegen

Wie in Schritt 3 oben: drei Adressen mit Namen (z. B. „Anna“, „Ben“, „Clara“) in `allowed_emails` eintragen und im Dashboard mit *Auto Confirm User* anlegen. Bei Gmail funktionieren Plus-Adressen wie `deinname+ben@gmail.com`. Supabase behandelt sie als eigene Konten.

### B) Automatischer Sicherheitstest (API)

```powershell
copy tests\test.env.example tests\test.env
# tests\test.env öffnen und URL, anon-Key sowie die 3 Konten eintragen
node tests\rls-test.mjs
```

Das Skript legt mit Konto A einen Testwunsch an. Dann prüft es per API: B übernimmt, **A bekommt weder ID noch Namen von B**, C kann nicht übernehmen oder zurückgeben, direkte Zugriffe auf `claims` werden abgelehnt, B übergibt an C, Anonyme sehen nichts. Am Ende löscht es den Testwunsch wieder. Erwartet wird: `… bestanden, 0 fehlgeschlagen`.

### C) Manuelle Checkliste im Browser

Am besten mit zwei Browsern bzw. einem privaten Fenster:

- [ ] **Anmelden** mit Konto A
- [ ] **Wunsch anlegen** mit Name, Beschreibung, Link und Bild (einmal als Upload, einmal als URL)
- [ ] Wunsch **bearbeiten** und **löschen**
- [ ] Mit Konto B: Tab „Anna“ → **Übernehmen** → erscheint unter „🎅 Ich schenke“
- [ ] Mit Konto C: sieht „vergeben an Ben“, hat keinen Übernehmen-Button
- [ ] Mit Konto A: sieht bei „Meine Wünsche“ nur **„vergeben“**, keinen Namen
- [ ] Mit Konto B: **Übergeben** an Clara → C sieht „von dir übernommen“
- [ ] Mit Konto C: **Zurückgeben** → Wunsch ist wieder „frei“
- [ ] 👤 → **Passwort ändern** → abmelden → Login mit neuem Passwort klappt, mit altem nicht mehr
- [ ] 👤 → **Anzeigename ändern** → andere Konten sehen den neuen Namen
- [ ] **Passwort-Reset durch Admin** per SQL (siehe Schritt 3) → Login mit dem neuen Startpasswort klappt
- [ ] Optional: Entwicklertools (F12) → Netzwerk → als A die Anfrage `wish_list` ansehen. `claimed_by` ist `null`.

---

## Deployment auf GitHub Pages

```powershell
cd E:\HWZ\wishwash
git init
git add .
git commit -m "wishwash: erste Version"
git branch -M main
# Auf github.com ein neues, öffentliches Repository "wishwash" anlegen (ohne README), dann:
git remote add origin https://github.com/<dein-github-name>/wishwash.git
git push -u origin main
```

Danach auf GitHub: **Settings → Pages → Build and deployment → Source: „Deploy from a branch“ → Branch `main` / `/ (root)` → Save**.

Nach etwa einer Minute ist die App unter `https://<dein-github-name>.github.io/wishwash/` erreichbar. Diese URL muss als **Site URL** und **Redirect URL** in Supabase stehen (Schritt 4).

> Die leere Datei `.nojekyll` sorgt dafür, dass GitHub die Dateien unverändert ausliefert.

---

## Betrieb

- **Neues Familienmitglied:** siehe Setup-Schritt 3, also freischalten, im Dashboard anlegen und das Startpasswort weitergeben.
- **Konto löschen:** **Authentication → Users** → Benutzer löschen. Profil, Wünsche und Übernahmen werden automatisch mitgelöscht.
- **Bilder:** Hochgeladene Fotos werden im Browser auf max. 1200 px verkleinert und im öffentlichen Bucket `wish-images` gespeichert. Sie sind über ihre zufällige URL abrufbar, aber nicht auflistbar.
- **Neue Version von `supabase-js`:** die Versionsnummer in `index.html` anpassen.
