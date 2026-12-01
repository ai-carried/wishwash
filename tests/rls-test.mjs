// wishwash – Sicherheitstest über die Supabase-API (ohne Browser, ohne npm-Pakete)
//
// Prüft mit drei echten Konten (A = Wunschbesitzer, B und C = Familie):
//   * Der Besitzer bekommt den Übernehmenden NICHT von der API geliefert.
//   * Die Tabelle claims ist direkt weder lesbar noch beschreibbar.
//   * Übernehmen nur wenn frei, nicht den eigenen Wunsch.
//   * Zurückgeben/Übergeben nur durch den Übernehmenden.
//   * Fremde Wünsche lassen sich nicht ändern oder löschen.
//   * Ohne Anmeldung kommt nichts zurück.
//
// Aufruf (Node.js 18 oder neuer):
//   1. tests/test.env.example nach tests/test.env kopieren und ausfüllen
//   2. node tests/rls-test.mjs

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// --- test.env einlesen (falls vorhanden) ------------------------------
const envFile = join(dirname(fileURLToPath(import.meta.url)), 'test.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
function need(name) {
  const v = process.env[name];
  if (!v) { console.error(`Fehlende Variable: ${name} (siehe tests/test.env.example)`); process.exit(2); }
  return v;
}

const BASE = need('SUPABASE_URL').replace(/\/$/, '');
const KEY = need('SUPABASE_ANON_KEY');

// --- Mini-Client -------------------------------------------------------
const DOMAIN = process.env.USERNAME_DOMAIN || 'wishwash.local';
async function login(label, username, password) {
  const email = `${username.trim().toLowerCase()}@${DOMAIN}`;
  const r = await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`Login ${label} (${email}) fehlgeschlagen: ${j.error_description || j.msg || r.status}`);
  return { label, email, token: j.access_token, id: j.user.id };
}

async function api(user, method, path, body, headers = {}) {
  const h = { apikey: KEY, 'Content-Type': 'application/json', ...headers };
  if (user) h.Authorization = `Bearer ${user.token}`;
  const r = await fetch(`${BASE}/rest/v1/${path}`, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* kein JSON */ }
  return { status: r.status, ok: r.ok, json, text };
}
const rpc = (user, fn, args) => api(user, 'POST', `rpc/${fn}`, args);
const view = async (user, wishId) => {
  const r = await api(user, 'GET', `wish_list?id=eq.${wishId}&select=*`);
  return { ...r, row: Array.isArray(r.json) ? r.json[0] : undefined };
};

// --- Prüf-Helfer -------------------------------------------------------
let passed = 0, failed = 0;
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ✅ ${name}`); }
  else { failed++; console.log(`  ❌ ${name}${detail ? `\n     → ${detail}` : ''}`); }
}
const deniedWith = (res, code) => !res.ok && res.text.includes(code);
const short = res => `HTTP ${res.status}: ${res.text.slice(0, 200)}`;

// --- Testlauf ----------------------------------------------------------
const A = await login('A', need('TEST_A_USERNAME'), need('TEST_A_PASSWORD'));
const B = await login('B', need('TEST_B_USERNAME'), need('TEST_B_PASSWORD'));
const C = await login('C', need('TEST_C_USERNAME'), need('TEST_C_PASSWORD'));
console.log('🔐 Alle drei Testkonten angemeldet.\n');

const names = await api(C, 'GET', `profiles?select=id,display_name&id=in.(${A.id},${B.id},${C.id})`);
const nameOf = id => (names.json || []).find(p => p.id === id)?.display_name;
const bName = nameOf(B.id), cName = nameOf(C.id);
console.log(`   A = ${nameOf(A.id)}, B = ${bName}, C = ${cName}\n`);

let wishId = null;
try {
  console.log('1) Wunsch anlegen');
  const created = await api(A, 'POST', 'wishes',
    { title: '[TEST] Kuschelsocken', description: 'automatischer Test', link: 'https://example.com' },
    { Prefer: 'return=representation' });
  wishId = created.json?.[0]?.id;
  check('A legt einen Wunsch an', created.ok && wishId, short(created));
  if (!wishId) throw new Error('Ohne Testwunsch kann nicht weitergetestet werden.');
  check('owner_id wurde automatisch auf A gesetzt', created.json[0].owner_id === A.id);

  const spoof = await api(B, 'POST', 'wishes', { title: '[TEST] gefälscht', owner_id: A.id });
  check('B kann keinen Wunsch im Namen von A anlegen', !spoof.ok, short(spoof));

  console.log('\n2) Übernehmen');
  check('A kann den eigenen Wunsch NICHT übernehmen', deniedWith(await rpc(A, 'claim_wish', { p_wish_id: wishId }), 'OWN_WISH'));
  const claimB = await rpc(B, 'claim_wish', { p_wish_id: wishId });
  check('B übernimmt den freien Wunsch', claimB.ok, short(claimB));
  check('C kann den vergebenen Wunsch NICHT übernehmen', deniedWith(await rpc(C, 'claim_wish', { p_wish_id: wishId }), 'ALREADY_CLAIMED'));

  console.log('\n3) Ausblendung beim Besitzer (A)');
  const aView = await view(A, wishId);
  check('A sieht is_claimed = true', aView.row?.is_claimed === true, short(aView));
  check('A bekommt claimed_by = null', aView.row && aView.row.claimed_by === null);
  check('A bekommt claimed_by_name = null', aView.row && aView.row.claimed_by_name === null);
  check('Antwort an A enthält B\'s ID nirgends', !aView.text.includes(B.id));
  check('Antwort an A enthält B\'s Namen nirgends', !bName || !aView.text.includes(`"${bName}"`));

  const aFilter = await api(A, 'GET', `wish_list?id=eq.${wishId}&claimed_by=eq.${B.id}`);
  check('A kann nicht per Filter auf claimed_by raten', aFilter.ok && Array.isArray(aFilter.json) && aFilter.json.length === 0, short(aFilter));
  const aFilterName = await api(A, 'GET', `wish_list?id=eq.${wishId}&claimed_by_name=not.is.null`);
  check('A kann nicht per Filter auf claimed_by_name raten', aFilterName.ok && aFilterName.json?.length === 0, short(aFilterName));

  const aClaims = await api(A, 'GET', 'claims?select=*');
  check('A kann die Tabelle claims NICHT direkt lesen', !aClaims.ok || (Array.isArray(aClaims.json) && aClaims.json.length === 0), short(aClaims));
  const bClaims = await api(B, 'GET', 'claims?select=*');
  check('Auch B kann claims NICHT direkt lesen', !bClaims.ok || (Array.isArray(bClaims.json) && bClaims.json.length === 0), short(bClaims));

  console.log('\n4) Sichtbarkeit für andere (C)');
  const cView = await view(C, wishId);
  check('C sieht, dass B übernommen hat (ID)', cView.row?.claimed_by === B.id, short(cView));
  check('C sieht B\'s Namen', cView.row?.claimed_by_name === bName);

  console.log('\n5) Zurückgeben – nur durch den Übernehmenden');
  check('C kann NICHT zurückgeben', deniedWith(await rpc(C, 'release_wish', { p_wish_id: wishId }), 'NOT_CLAIMER'));
  check('A (Besitzer) kann NICHT zurückgeben', deniedWith(await rpc(A, 'release_wish', { p_wish_id: wishId }), 'NOT_CLAIMER'));

  console.log('\n6) Direkte Manipulation von claims');
  const insC = await api(C, 'POST', 'claims', { wish_id: wishId, user_id: C.id, role: 'collaborator' });
  check('C kann NICHT direkt in claims schreiben', !insC.ok, short(insC));
  const updB = await api(B, 'PATCH', `claims?wish_id=eq.${wishId}`, { user_id: C.id });
  check('B kann claims NICHT direkt ändern', !updB.ok, short(updB));
  const delA = await api(A, 'DELETE', `claims?wish_id=eq.${wishId}`);
  check('A kann claims NICHT direkt löschen', !delA.ok, short(delA));

  console.log('\n7) Übergeben');
  check('C kann NICHT übergeben (ist nicht Übernehmender)', deniedWith(await rpc(C, 'transfer_claim', { p_wish_id: wishId, p_to_user: C.id }), 'NOT_CLAIMER'));
  check('B kann NICHT an den Besitzer A übergeben', deniedWith(await rpc(B, 'transfer_claim', { p_wish_id: wishId, p_to_user: A.id }), 'OWN_WISH'));
  const tr = await rpc(B, 'transfer_claim', { p_wish_id: wishId, p_to_user: C.id });
  check('B übergibt an C', tr.ok, short(tr));
  const cView2 = await view(C, wishId);
  check('C ist jetzt der Übernehmende', cView2.row?.claimed_by === C.id && cView2.row?.claimed_by_name === cName);
  const aView2 = await view(A, wishId);
  check('A sieht weiterhin nur "vergeben", keinen Namen',
    aView2.row?.is_claimed === true && aView2.row?.claimed_by === null && !aView2.text.includes(C.id));
  check('B kann jetzt NICHT mehr zurückgeben', deniedWith(await rpc(B, 'release_wish', { p_wish_id: wishId }), 'NOT_CLAIMER'));

  console.log('\n8) Fremde Wünsche ändern/löschen');
  await api(B, 'PATCH', `wishes?id=eq.${wishId}`, { title: 'gehackt' });
  await api(B, 'DELETE', `wishes?id=eq.${wishId}`);
  const after = await view(A, wishId);
  check('B kann A\'s Wunsch weder ändern noch löschen', after.row?.title === '[TEST] Kuschelsocken', short(after));
  const ownerChange = await api(A, 'PATCH', `wishes?id=eq.${wishId}`, { owner_id: B.id });
  check('A kann den Besitzer des Wunsches nicht ändern', !ownerChange.ok, short(ownerChange));

  console.log('\n9) Ohne Anmeldung');
  const anonView = await api(null, 'GET', 'wish_list?select=id');
  check('Anonym: wish_list liefert nichts', !anonView.ok || anonView.json?.length === 0, short(anonView));
  const anonWishes = await api(null, 'GET', 'wishes?select=id');
  check('Anonym: wishes liefert nichts', !anonWishes.ok || anonWishes.json?.length === 0, short(anonWishes));
  const anonClaim = await rpc(null, 'claim_wish', { p_wish_id: wishId });
  check('Anonym: übernehmen nicht möglich', !anonClaim.ok, short(anonClaim));

  console.log('\n10) Zurückgeben');
  const rel = await rpc(C, 'release_wish', { p_wish_id: wishId });
  check('C gibt zurück', rel.ok, short(rel));
  const freeView = await view(B, wishId);
  check('Wunsch ist wieder frei', freeView.row?.is_claimed === false && freeView.row?.claimed_by === null);
} finally {
  if (wishId) {
    const del = await api(A, 'DELETE', `wishes?id=eq.${wishId}`);
    console.log(`\n🧹 Testwunsch ${del.ok ? 'gelöscht' : 'konnte nicht gelöscht werden: ' + short(del)}`);
  }
}

console.log(`\nErgebnis: ${passed} bestanden, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
