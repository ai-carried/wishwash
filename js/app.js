/* wishwash – Frontend-Logik (ohne Build-Schritt, ohne Framework)
 *
 * Wichtig: Das Frontend ist NICHT für die Sicherheit zuständig.
 * Wer was sehen und ändern darf, entscheidet die Datenbank (RLS, View
 * wish_list, RPC-Funktionen). Das Frontend zeigt nur an, was es bekommt.
 */
'use strict';

(function () {
  const cfg = window.WISHWASH_CONFIG || {};
  const BUCKET = 'wish-images';
  const TAB_KEY = 'wishwash.tab';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const VIEWS = ['loading', 'config', 'auth', 'recovery', 'app'];
  const showView = name => VIEWS.forEach(v => { $('#view-' + v).hidden = v !== name; });

  // ------------------------------------------------------------------
  // Konfiguration prüfen
  // ------------------------------------------------------------------
  const configured =
    typeof cfg.supabaseUrl === 'string' && /^https:\/\//.test(cfg.supabaseUrl) &&
    !cfg.supabaseUrl.includes('DEIN-PROJEKT') &&
    typeof cfg.supabaseAnonKey === 'string' && cfg.supabaseAnonKey.length > 20;

  if (!configured) { showView('config'); return; }
  if (!window.supabase) {
    $('#config-text').textContent = 'Die Supabase-Bibliothek konnte nicht geladen werden. Bitte prüfe deine Internetverbindung und lade die Seite neu.';
    showView('config');
    return;
  }

  // Den URL-Hash lesen, BEVOR supabase-js ihn verarbeitet und entfernt.
  const hashParams = new URLSearchParams(location.hash.slice(1));
  const hashError = hashParams.get('error_description') || hashParams.get('error');

  const state = {
    user: null,
    profiles: [],
    wishes: [],
    tab: readTab(),
    recovery: hashParams.get('type') === 'recovery',
    loadedFor: null,
    editing: null,
    transferring: null
  };

  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });

  const appUrl = () => location.origin + location.pathname;
  const me = () => (state.user ? state.user.id : null);

  // ------------------------------------------------------------------
  // Hilfsfunktionen
  // ------------------------------------------------------------------
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    // Strings werden als Textknoten eingefügt => kein HTML-Injection-Risiko.
    for (const c of children.flat()) if (c != null && c !== false) node.append(c);
    return node;
  }

  function button(label, onClick, cls = '') {
    return el('button', { type: 'button', class: 'btn ' + cls, onclick: onClick }, label);
  }

  function readTab() {
    try { return localStorage.getItem(TAB_KEY) || 'mine'; } catch (_) { return 'mine'; }
  }
  function saveTab(tab) {
    try { localStorage.setItem(TAB_KEY, tab); } catch (_) { /* egal */ }
  }

  function userError(message) {
    const e = new Error(message);
    e.userFacing = true;
    return e;
  }

  const ERRORS = {
    'Invalid login credentials': 'E-Mail oder Passwort ist falsch.',
    'Email not confirmed': 'Bitte bestätige zuerst deine E-Mail-Adresse (Link in der Mail).',
    'User already registered': 'Für diese E-Mail gibt es schon ein Konto.',
    'Database error saving new user': 'Diese E-Mail ist für wishwash nicht freigeschaltet. Bitte frag den Admin der Familie.',
    'EMAIL_NOT_ALLOWED': 'Diese E-Mail ist für wishwash nicht freigeschaltet. Bitte frag den Admin der Familie.',
    'New password should be different': 'Das neue Passwort muss sich vom alten unterscheiden.',
    'OWN_WISH': 'Eigene Wünsche kann man nicht übernehmen.',
    'ALREADY_CLAIMED': 'Zu spät – dieser Wunsch ist schon vergeben.',
    'NOT_CLAIMER': 'Das kann nur die Person, die den Wunsch übernommen hat.',
    'WISH_NOT_FOUND': 'Diesen Wunsch gibt es nicht mehr.',
    'USER_NOT_FOUND': 'Diese Person gibt es nicht.',
    'SAME_USER': 'Bitte wähle eine andere Person.',
    'NOT_AUTHENTICATED': 'Bitte melde dich erneut an.',
    'Failed to fetch': 'Keine Verbindung. Bitte prüfe dein Internet.'
  };

  function errText(err) {
    if (!err) return 'Unbekannter Fehler.';
    if (err.userFacing) return err.message;
    const m = String(err.message || err.error_description || err);
    for (const key of Object.keys(ERRORS)) if (m.includes(key)) return ERRORS[key];
    if (/password should be|at least \d+ characters/i.test(m)) return 'Das Passwort ist zu kurz (mind. 8 Zeichen).';
    if (/rate limit|too many/i.test(m)) return 'Zu viele Versuche. Bitte warte ein paar Minuten.';
    if (/JWT|session/i.test(m)) return 'Deine Sitzung ist abgelaufen. Bitte melde dich neu an.';
    return 'Fehler: ' + m;
  }

  let toastTimer;
  function toast(text, isError = false) {
    const t = $('#toast');
    t.textContent = text;
    t.className = 'toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, isError ? 5000 : 2600);
  }

  // Deaktiviert alle Buttons eines Formulars, solange eine Anfrage läuft.
  async function busy(form, fn) {
    const btns = $$('button', form);
    btns.forEach(b => { b.disabled = true; });
    try { await fn(); }
    catch (err) { toast(errText(err), true); }
    finally { btns.forEach(b => { b.disabled = false; }); }
  }

  const field = (form, name) => form.elements.namedItem(name);

  // Link normalisieren: "amazon.de/x" -> "https://amazon.de/x". false = ungültig.
  function normUrl(raw) {
    const v = String(raw || '').trim();
    if (!v) return null;
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v;
    try {
      const u = new URL(withScheme);
      return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.includes('.') ? u.href : false;
    } catch (_) {
      return false;
    }
  }
  const isHttpUrl = u => typeof u === 'string' && /^https?:\/\//i.test(u);
  function hostOf(u) {
    try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return 'Link'; }
  }

  // ------------------------------------------------------------------
  // Routing nach Anmeldestatus
  // ------------------------------------------------------------------
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'PASSWORD_RECOVERY') state.recovery = true;
    // Supabase empfiehlt, im Callback keine weiteren Supabase-Aufrufe direkt
    // abzuwarten – deshalb per setTimeout entkoppeln.
    setTimeout(() => route(session), 0);
  });

  async function route(session) {
    state.user = session ? session.user : null;

    if (!state.user) {
      state.loadedFor = null;
      state.wishes = [];
      state.profiles = [];
      showView('auth');
      if (hashError && !route.shownHashError) {
        route.shownHashError = true;
        authMsg('Der Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an.', 'error');
        history.replaceState(null, '', appUrl());
      }
      return;
    }

    if (state.recovery) { showView('recovery'); return; }

    showView('app');
    if (state.loadedFor !== state.user.id) {
      state.loadedFor = state.user.id;
      await loadAll();
    }
  }

  // ------------------------------------------------------------------
  // Anmeldung, Registrierung, Passwort vergessen
  // ------------------------------------------------------------------
  function authMsg(text, kind = 'info') {
    const m = $('#auth-msg');
    m.textContent = text || '';
    m.className = 'msg ' + kind;
    m.hidden = !text;
  }

  function setAuthTab(tab) {
    $$('[data-auth-panel]').forEach(f => { f.hidden = f.dataset.authPanel !== tab; });
    $$('.segmented [data-auth-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.authTab === tab)));
    $('.segmented').hidden = tab === 'forgot';
    authMsg('');
    const first = $(`[data-auth-panel="${tab}"] input`);
    if (first && window.matchMedia('(min-width: 640px)').matches) first.focus();
  }
  $$('[data-auth-tab]').forEach(b => b.addEventListener('click', () => setAuthTab(b.dataset.authTab)));

  $('#form-login').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f, async () => {
      const { error } = await sb.auth.signInWithPassword({
        email: field(f, 'email').value.trim(),
        password: field(f, 'password').value
      });
      if (error) authMsg(errText(error), 'error');
      else f.reset();
    });
  });

  $('#form-register').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f, async () => {
      const displayName = field(f, 'displayName').value.trim();
      const password = field(f, 'password').value;
      if (!displayName) return authMsg('Bitte gib deinen Namen ein.', 'error');
      if (password.length < 8) return authMsg('Das Passwort braucht mindestens 8 Zeichen.', 'error');

      const { data, error } = await sb.auth.signUp({
        email: field(f, 'email').value.trim(),
        password,
        options: { data: { display_name: displayName }, emailRedirectTo: appUrl() }
      });
      if (error) return authMsg(errText(error), 'error');
      f.reset();
      if (!data.session) {
        setAuthTab('login');
        authMsg('Fast geschafft! 📬 Wir haben dir eine E-Mail geschickt. Bitte bestätige deine Adresse über den Link – danach kannst du dich anmelden.', 'ok');
      }
    });
  });

  $('#form-forgot').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f, async () => {
      const { error } = await sb.auth.resetPasswordForEmail(field(f, 'email').value.trim(), { redirectTo: appUrl() });
      if (error) return authMsg(errText(error), 'error');
      authMsg('Wenn es ein Konto mit dieser E-Mail gibt, ist jetzt ein Link unterwegs. Schau auch im Spam-Ordner nach.', 'ok');
    });
  });

  // ------------------------------------------------------------------
  // Neues Passwort nach Reset-Link
  // ------------------------------------------------------------------
  function recoveryMsg(text, kind = 'error') {
    const m = $('#recovery-msg');
    m.textContent = text || '';
    m.className = 'msg ' + kind;
    m.hidden = !text;
  }

  $('#form-recovery').addEventListener('submit', e => {
    e.preventDefault();
    const f = e.currentTarget;
    busy(f, async () => {
      const p1 = field(f, 'password').value;
      const p2 = field(f, 'password2').value;
      if (p1.length < 8) return recoveryMsg('Das Passwort braucht mindestens 8 Zeichen.');
      if (p1 !== p2) return recoveryMsg('Die beiden Passwörter stimmen nicht überein.');

      const { error } = await sb.auth.updateUser({ password: p1 });
      if (error) return recoveryMsg(errText(error));

      f.reset();
      recoveryMsg('');
      state.recovery = false;
      history.replaceState(null, '', appUrl());
      toast('Passwort geändert. Frohe Weihnachten! 🎄');
      const { data } = await sb.auth.getSession();
      route(data.session);
    });
  });

  $('#btn-recovery-cancel').addEventListener('click', async () => {
    state.recovery = false;
    history.replaceState(null, '', appUrl());
    await sb.auth.signOut();
  });

  $('#btn-logout').addEventListener('click', () => sb.auth.signOut());

  // ------------------------------------------------------------------
  // Daten laden
  // ------------------------------------------------------------------
  async function loadAll() {
    const [p, w] = await Promise.all([
      sb.from('profiles').select('id, display_name').order('display_name'),
      sb.from('wish_list').select('*').order('created_at', { ascending: false })
    ]);
    if (p.error || w.error) { toast(errText(p.error || w.error), true); return; }
    state.profiles = p.data;
    state.wishes = w.data;
    render();
  }

  // Beim Zurückkehren in den Tab neu laden (andere könnten etwas übernommen haben).
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.user && !state.recovery && state.loadedFor) loadAll();
  });

  // ------------------------------------------------------------------
  // Darstellung
  // ------------------------------------------------------------------
  const profileName = id => (state.profiles.find(p => p.id === id) || {}).display_name || 'Unbekannt';

  function tabList() {
    const tabs = [
      { id: 'mine', label: '🎁 Meine Wünsche', count: state.wishes.filter(w => w.owner_id === me()).length },
      { id: 'gifts', label: '🎅 Ich schenke', count: state.wishes.filter(w => w.claimed_by === me()).length }
    ];
    state.profiles
      .filter(p => p.id !== me())
      .forEach(p => tabs.push({
        id: p.id,
        label: p.display_name,
        count: state.wishes.filter(w => w.owner_id === p.id).length
      }));
    return tabs;
  }

  function selectTab(id) {
    state.tab = id;
    saveTab(id);
    render();
    const active = $('#tabs [aria-current="true"]');
    if (active) active.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    window.scrollTo({ top: 0 });
  }

  function render() {
    $('#me-name').textContent = profileName(me());

    const tabs = tabList();
    if (!tabs.some(t => t.id === state.tab)) state.tab = 'mine';
    $('#tabs').replaceChildren(...tabs.map(t => el('button', {
      type: 'button',
      class: 'tab',
      'aria-current': t.id === state.tab ? 'true' : null,
      onclick: () => selectTab(t.id)
    }, t.label, el('span', { class: 'count' }, String(t.count)))));

    let items, title, sub, empty;
    if (state.tab === 'mine') {
      items = state.wishes.filter(w => w.owner_id === me());
      title = 'Meine Wünsche';
      sub = 'Du siehst nur, ob ein Wunsch vergeben ist – nie von wem. 🤫';
      empty = ['🎄', 'Noch keine Wünsche. Tippe auf „＋ Wunsch“, um loszulegen.'];
    } else if (state.tab === 'gifts') {
      items = state.wishes.filter(w => w.claimed_by === me());
      title = 'Ich schenke';
      sub = 'Diese Wünsche hast du übernommen.';
      empty = ['🎅', 'Du hast noch nichts übernommen. Schau bei den anderen vorbei!'];
    } else {
      const name = profileName(state.tab);
      items = state.wishes.filter(w => w.owner_id === state.tab);
      const free = items.filter(w => !w.is_claimed).length;
      title = 'Wünsche von ' + name;
      sub = items.length ? `${free} von ${items.length} noch frei` : '';
      empty = ['⛄', name + ' hat noch keine Wünsche eingetragen.'];
      // Freie Wünsche zuerst
      items = items.slice().sort((a, b) => Number(a.is_claimed) - Number(b.is_claimed));
    }

    $('#list-title').textContent = title;
    $('#list-sub').textContent = sub;
    $('#btn-add').hidden = state.tab !== 'mine';

    $('#list').replaceChildren(...(items.length
      ? items.map(card)
      : [el('div', { class: 'empty' }, el('span', { class: 'big', 'aria-hidden': 'true' }, empty[0]), empty[1])]));
  }

  function card(w) {
    const own = w.owner_id === me();
    const byMe = !own && w.claimed_by === me();

    const placeholder = () => el('div', { class: 'wish-media placeholder', 'aria-hidden': 'true' }, '🎁');
    let media = placeholder();
    if (isHttpUrl(w.image_url)) {
      media = el('img', { class: 'wish-media', src: w.image_url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
      media.addEventListener('error', () => media.replaceWith(placeholder()), { once: true });
    }

    let badge;
    if (!w.is_claimed) badge = el('span', { class: 'badge free' }, 'frei');
    else if (own) badge = el('span', { class: 'badge taken' }, 'vergeben');
    else if (byMe) badge = el('span', { class: 'badge mine' }, 'von dir übernommen');
    else badge = el('span', { class: 'badge taken' }, 'vergeben an ' + (w.claimed_by_name || 'jemanden'));

    const body = el('div', { class: 'wish-body' },
      el('h3', { class: 'wish-title' }, w.title),
      badge,
      state.tab === 'gifts' ? el('p', { class: 'wish-for' }, 'für ' + w.owner_name) : null,
      w.description ? el('p', { class: 'wish-desc' }, w.description) : null,
      isHttpUrl(w.link)
        ? el('a', { class: 'wish-link', href: w.link, target: '_blank', rel: 'noopener noreferrer' }, '🔗 ' + hostOf(w.link))
        : null
    );

    const actions = [];
    if (own) {
      actions.push(button('Bearbeiten', () => openWishDialog(w)), button('Löschen', () => deleteWish(w), 'ghost danger'));
    } else if (!w.is_claimed) {
      actions.push(button('🎁 Übernehmen', ev => claim(w, ev.currentTarget), 'primary'));
    } else if (byMe) {
      actions.push(button('Übergeben', () => openTransfer(w)), button('Zurückgeben', ev => release(w, ev.currentTarget), 'ghost'));
    }

    return el('article', { class: 'wish' + (w.is_claimed && !own && !byMe ? ' is-taken' : '') },
      media, body, actions.length ? el('div', { class: 'wish-actions' }, actions) : null);
  }

  // ------------------------------------------------------------------
  // Übernehmen / Zurückgeben / Übergeben (alles über RPC)
  // ------------------------------------------------------------------
  async function callRpc(fn, args, okText, btn) {
    if (btn) btn.disabled = true;
    try {
      const { error } = await sb.rpc(fn, args);
      if (error) toast(errText(error), true);
      else toast(okText);
    } catch (err) {
      toast(errText(err), true);
    } finally {
      if (btn) btn.disabled = false;
      await loadAll();
    }
  }

  const claim = (w, btn) => callRpc('claim_wish', { p_wish_id: w.id }, 'Übernommen! 🎅 Du findest ihn unter „Ich schenke“.', btn);

  function release(w, btn) {
    if (!confirm(`„${w.title}“ zurückgeben?\nDer Wunsch ist danach wieder frei.`)) return;
    callRpc('release_wish', { p_wish_id: w.id }, 'Zurückgegeben – der Wunsch ist wieder frei.', btn);
  }

  const dlgTransfer = $('#dlg-transfer');
  function openTransfer(w) {
    const options = state.profiles.filter(p => p.id !== me() && p.id !== w.owner_id);
    if (!options.length) { toast('Es gibt niemanden, an den du übergeben kannst.', true); return; }
    state.transferring = w;
    $('#transfer-wish').textContent = w.title;
    $('#transfer-to').replaceChildren(...options.map(p => el('option', { value: p.id }, p.display_name)));
    dlgTransfer.showModal();
  }

  $('#form-transfer').addEventListener('submit', e => {
    e.preventDefault();
    const w = state.transferring;
    const to = $('#transfer-to').value;
    if (!w || !to) return;
    busy(e.currentTarget, async () => {
      await callRpc('transfer_claim', { p_wish_id: w.id, p_to_user: to }, 'Übergeben an ' + profileName(to) + '. 🎁');
      dlgTransfer.close();
    });
  });

  // ------------------------------------------------------------------
  // Wunsch anlegen / bearbeiten / löschen
  // ------------------------------------------------------------------
  const dlgWish = $('#dlg-wish');
  const formWish = $('#form-wish');
  const fileInput = $('#wish-file');
  const preview = $('#img-preview');
  let pendingFile = null;
  let previewObjectUrl = null;

  function wishMsg(text) {
    const m = $('#wish-msg');
    m.textContent = text || '';
    m.hidden = !text;
  }

  function setPreview(src) {
    if (previewObjectUrl && src !== previewObjectUrl) { URL.revokeObjectURL(previewObjectUrl); previewObjectUrl = null; }
    if (src) { preview.src = src; preview.hidden = false; }
    else { preview.removeAttribute('src'); preview.hidden = true; }
    $('#btn-img-clear').hidden = !src;
  }
  preview.addEventListener('error', () => { preview.hidden = true; });

  function openWishDialog(w = null) {
    state.editing = w;
    pendingFile = null;
    formWish.reset();
    wishMsg('');
    $('#wish-dlg-title').textContent = w ? 'Wunsch bearbeiten' : 'Neuer Wunsch';
    field(formWish, 'title').value = w ? w.title : '';
    field(formWish, 'description').value = w ? (w.description || '') : '';
    field(formWish, 'link').value = w ? (w.link || '') : '';
    field(formWish, 'image_url').value = w ? (w.image_url || '') : '';
    setPreview(w && isHttpUrl(w.image_url) ? w.image_url : '');
    dlgWish.showModal();
    if (window.matchMedia('(min-width: 640px)').matches) field(formWish, 'title').focus();
  }
  $('#btn-add').addEventListener('click', () => openWishDialog());

  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { wishMsg('Bitte wähle eine Bilddatei.'); fileInput.value = ''; return; }
    pendingFile = file;
    field(formWish, 'image_url').value = '';
    previewObjectUrl = URL.createObjectURL(file);
    setPreview(previewObjectUrl);
  });

  field(formWish, 'image_url').addEventListener('input', ev => {
    pendingFile = null;
    fileInput.value = '';
    const u = normUrl(ev.target.value);
    setPreview(u || '');
  });

  $('#btn-img-clear').addEventListener('click', () => {
    pendingFile = null;
    fileInput.value = '';
    field(formWish, 'image_url').value = '';
    setPreview('');
  });

  // Fotos vom Handy verkleinern (max. 1200 px, JPEG) – spart Speicher und Ladezeit.
  async function shrinkImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(userError('Das Bild konnte nicht gelesen werden.'));
        i.src = url;
      });
      const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(userError('Das Bild konnte nicht verarbeitet werden.'))), 'image/jpeg', 0.85));
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function uploadImage(file) {
    const blob = await shrinkImage(file);
    const path = `${me()}/${crypto.randomUUID()}.jpg`;
    const { error } = await sb.storage.from(BUCKET).upload(path, blob, {
      contentType: 'image/jpeg', cacheControl: '31536000', upsert: false
    });
    if (error) throw error;
    return sb.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  // Löscht ein hochgeladenes Bild (nur eigene Uploads; Fehler werden ignoriert).
  function removeStoredImage(url) {
    const prefix = `${cfg.supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${BUCKET}/`;
    if (!isHttpUrl(url) || !url.startsWith(prefix)) return;
    const path = decodeURIComponent(url.slice(prefix.length).split('?')[0]);
    if (!path.startsWith(me() + '/')) return;
    sb.storage.from(BUCKET).remove([path]).catch(() => {});
  }

  formWish.addEventListener('submit', e => {
    e.preventDefault();
    busy(formWish, saveWish);
  });

  async function saveWish() {
    wishMsg('');
    const title = field(formWish, 'title').value.trim();
    if (!title) { wishMsg('Bitte gib dem Wunsch einen Namen.'); field(formWish, 'title').focus(); return; }

    const link = normUrl(field(formWish, 'link').value);
    if (link === false) { wishMsg('Der Link sieht nicht gültig aus.'); return; }

    let imageUrl = normUrl(field(formWish, 'image_url').value);
    if (imageUrl === false) { wishMsg('Der Bild-Link sieht nicht gültig aus.'); return; }

    let uploaded = null;
    if (pendingFile) {
      try { uploaded = imageUrl = await uploadImage(pendingFile); }
      catch (err) { wishMsg(errText(err)); return; }
    }

    const payload = {
      title,
      description: field(formWish, 'description').value.trim() || null,
      link,
      image_url: imageUrl
    };
    const old = state.editing;
    const { error } = old
      ? await sb.from('wishes').update(payload).eq('id', old.id)
      : await sb.from('wishes').insert(payload);

    if (error) {
      if (uploaded) removeStoredImage(uploaded);
      wishMsg(errText(error));
      return;
    }
    if (old && old.image_url && old.image_url !== imageUrl) removeStoredImage(old.image_url);

    pendingFile = null;
    dlgWish.close();
    toast(old ? 'Gespeichert. ✨' : 'Wunsch hinzugefügt! 🎄');
    await loadAll();
  }

  async function deleteWish(w) {
    if (!confirm(`„${w.title}“ wirklich löschen?`)) return;
    const { error } = await sb.from('wishes').delete().eq('id', w.id);
    if (error) { toast(errText(error), true); return; }
    removeStoredImage(w.image_url);
    toast('Gelöscht.');
    await loadAll();
  }

  // ------------------------------------------------------------------
  // Anzeigename ändern
  // ------------------------------------------------------------------
  const dlgProfile = $('#dlg-profile');
  const formProfile = $('#form-profile');
  $('#btn-profile').addEventListener('click', () => {
    field(formProfile, 'displayName').value = profileName(me());
    dlgProfile.showModal();
  });
  formProfile.addEventListener('submit', e => {
    e.preventDefault();
    busy(formProfile, async () => {
      const name = field(formProfile, 'displayName').value.trim();
      if (!name) return;
      const { error } = await sb.from('profiles').update({ display_name: name }).eq('id', me());
      if (error) { toast(errText(error), true); return; }
      dlgProfile.close();
      toast('Name gespeichert.');
      await loadAll();
    });
  });

  // ------------------------------------------------------------------
  // Dialoge: Abbrechen-Buttons und Klick auf den Hintergrund schließen
  // ------------------------------------------------------------------
  $$('[data-close]').forEach(b => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
})();
