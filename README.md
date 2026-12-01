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

### 2. Familienmitglieder freischalten

Im SQL Editor:

```sql
insert into public.allowed_emails (email) values
  ('mama@example.com'),
  ('papa@example.com');
```

E-Mails immer **kleingeschrieben** eintragen. Ohne Eintrag schlägt die Registrierung mit „nicht freigeschaltet“ fehl.

> **Warum?** Repo und anon-Key sind öffentlich. Ohne Freigabeliste könnte sich jeder registrieren und eure Wünsche lesen.

### 3. E-Mail-Versand einrichten (wichtig für Passwort-Reset!)

Der eingebaute Mailversand von Supabase ist nur zum Ausprobieren gedacht. Er schickt **nur an Mitglieder deines Supabase-Teams** und nur wenige Mails pro Stunde.

Für die Familie richtest du deshalb einen eigenen SMTP-Anbieter ein, z. B. **Resend** oder **Brevo** (beide haben einen kostenlosen Tarif):

- **Authentication → Emails → SMTP Settings** → *Enable custom SMTP* → Zugangsdaten des Anbieters eintragen.
- Optional unter **Authentication → Emails → Templates** die Texte auf Deutsch ändern, z. B. „Passwort zurücksetzen: Klicke hier …“. Den Platzhalter `{{ .ConfirmationURL }}` dabei unbedingt stehen lassen.

### 4. Auth-Einstellungen

Unter **Authentication → Sign In / Providers**:
- **Email** aktiviert lassen, **Confirm email** an.
- Mindestlänge für Passwörter auf **8** setzen (die App verlangt ebenfalls 8).

Unter **Authentication → URL Configuration**:
- **Site URL:** `https://<dein-github-name>.github.io/wishwash/`
- **Redirect URLs** (beide eintragen):
  - `https://<dein-github-name>.github.io/wishwash/**`
  - `http://localhost:8080/**` (für lokale Tests)

*Hierher leitet Supabase nach Klick auf einen Bestätigungs- oder Reset-Link weiter. Fehlt die URL, landet man auf der falschen Seite.*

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

1. Drei Test-Adressen in `allowed_emails` eintragen.
   Tipp: Bei Gmail funktionieren Plus-Adressen wie `deinname+a@gmail.com`, `deinname+b@gmail.com` und `deinname+c@gmail.com`. Alle Mails landen dann im selben Postfach.
2. In der App unter **Registrieren** drei Konten anlegen (z. B. „Anna“, „Ben“, „Clara“) und jeweils den Bestätigungslink klicken.
   *Alternative ohne Mail:* **Authentication → Users → Add user** mit Häkchen bei *Auto Confirm User*. Den Anzeigenamen setzt man dann in der App über 👤.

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
- [ ] **Passwort vergessen** → Mail kommt an → Link öffnet „Neues Passwort“ → Login mit neuem Passwort klappt
- [ ] Registrierung mit einer **nicht freigeschalteten** Adresse wird abgelehnt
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

- **Neues Familienmitglied:** E-Mail in `allowed_emails` eintragen und den Link zur Seite schicken.
- **Konto löschen:** **Authentication → Users** → Benutzer löschen. Profil, Wünsche und Übernahmen werden automatisch mitgelöscht.
- **Bilder:** Hochgeladene Fotos werden im Browser auf max. 1200 px verkleinert und im öffentlichen Bucket `wish-images` gespeichert. Sie sind über ihre zufällige URL abrufbar, aber nicht auflistbar.
- **Neue Version von `supabase-js`:** die Versionsnummer in `index.html` anpassen.
