// Chat di famiglia: app nel browser.
// Tutta la cifratura avviene qui. Il server riceve solo testo cifrato.
//
// Schema crittografico (Web Crypto API, nessuna libreria esterna):
// - ogni persona ha una coppia di chiavi ECDH P-256 creata nel browser;
//   la chiave privata non è esportabile e resta in IndexedDB;
// - per ogni coppia di persone si ricava una chiave comune
//   (ECDH -> HKDF-SHA-256 -> AES-GCM 256 bit);
// - ogni messaggio viene cifrato separatamente per ciascun destinatario
//   (compreso chi lo scrive), con AES-GCM e un IV casuale;
// - id del messaggio, mittente, conversazione e destinatario sono legati
//   al testo cifrato (dati autenticati), così il server non può spostarli.

'use strict';

const FAMILY = 'famiglia';
const $ = (id) => document.getElementById(id);
const enc = new TextEncoder();
const dec = new TextDecoder();

const state = {
  token: localStorage.getItem('cf_token'),
  me: null,
  keys: null, // { privateKey, publicKey }
  users: new Map(), // id -> utente
  messages: new Map(), // conversazione -> [messaggi in chiaro]
  seen: new Set(),
  lastTs: 0,
  current: FAMILY,
  unread: new Map(),
  sharedKeys: new Map(),
  changedKeys: new Set(),
};

// ---------------------------------------------------------------------------
// Base64

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ---------------------------------------------------------------------------
// IndexedDB per la chiave privata (non esportabile)

function idb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('chat-famiglia', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('keys');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const r = db.transaction('keys').objectStore('keys').get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function idbPut(key, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClear() {
  const db = await idb();
  return new Promise((resolve) => {
    const tx = db.transaction('keys', 'readwrite');
    tx.objectStore('keys').clear();
    tx.oncomplete = () => resolve();
  });
}

// ---------------------------------------------------------------------------
// Crittografia

async function importPublic(jwk) {
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, ext: true }, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
}

async function sharedKeyWith(user) {
  const cacheKey = `${user.id}:${user.publicKey.x}:${user.publicKey.y}`;
  if (state.sharedKeys.has(cacheKey)) return state.sharedKeys.get(cacheKey);
  const pub = await importPublic(user.publicKey);
  const bits = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, state.keys.privateKey, 256);
  const hk = await crypto.subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const ids = [state.me.id, user.id].sort().join('|');
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('chat-famiglia v1'), info: enc.encode(ids) },
    hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
  state.sharedKeys.set(cacheKey, key);
  return key;
}

const aad = (id, from, conversation, recipient) => enc.encode(`${id}|${from}|${conversation}|${recipient}`);

async function encryptFor(user, msgId, conversation, plaintext) {
  const key = await sharedKeyWith(user);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(msgId, state.me.id, conversation, user.id) }, key, plaintext);
  return { iv: b64(iv), ct: b64(ct) };
}

async function decryptMessage(m) {
  const sender = state.users.get(m.from);
  if (!sender) return null;
  const key = await sharedKeyWith(sender);
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(m.iv), additionalData: aad(m.id, m.from, m.conversation, state.me.id) },
    key, unb64(m.ct),
  );
  return JSON.parse(dec.decode(pt));
}

async function keyFingerprint(jwk) {
  return b64(await crypto.subtle.digest('SHA-256', enc.encode(`${jwk.x}.${jwk.y}`)));
}

// Codice di sicurezza della coppia: uguale sui due dispositivi
async function safetyCode(a, b) {
  const parts = [a, b].map((u) => `${u.publicKey.x}.${u.publicKey.y}`).sort().join('|');
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(parts)));
  const groups = [];
  for (let i = 0; i < 6; i++) {
    const n = ((h[i * 4] << 24) | (h[i * 4 + 1] << 16) | (h[i * 4 + 2] << 8) | h[i * 4 + 3]) >>> 0;
    groups.push(String(n % 100000).padStart(5, '0'));
  }
  return groups.join(' ');
}

// ---------------------------------------------------------------------------
// Rete

async function apiCall(method, path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `Errore ${r.status}`), { status: r.status, code: data.code });
  return data;
}

// ---------------------------------------------------------------------------
// Avvio

function show(screen) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== screen;
}

async function start() {
  const m = /invito=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    if (state.token && (await idbGet('me'))) {
      history.replaceState(null, '', location.pathname);
      alert('Hai già un account su questo dispositivo: l\'invito non serve.');
    } else {
      show('screen-register');
      $('register-form').onsubmit = (e) => { e.preventDefault(); register(m[1]); };
      $('register-name').focus();
      return;
    }
  }
  if (!state.token) return show('screen-noinvite');
  state.keys = await idbGet('me');
  if (!state.keys) return show('screen-noinvite');
  try {
    state.me = await apiCall('GET', '/api/me');
  } catch (e) {
    if (e.status === 401) { localStorage.removeItem('cf_token'); return show('screen-noinvite'); }
    $('status').textContent = 'Server non raggiungibile, riprovo…';
    setTimeout(start, 5000);
    return;
  }
  await enterMain();
}

async function register(invite) {
  const btn = $('register-form').querySelector('button');
  btn.disabled = true;
  $('register-error').textContent = '';
  try {
    const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const pub = await crypto.subtle.exportKey('jwk', keys.publicKey);
    const res = await apiCall('POST', '/api/register', { invite, name: $('register-name').value, publicKey: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y } });
    await idbPut('me', keys);
    state.token = res.token;
    localStorage.setItem('cf_token', res.token);
    state.keys = keys;
    state.me = res.user;
    history.replaceState(null, '', location.pathname);
    await enterMain();
  } catch (e) {
    $('register-error').textContent = e.message;
    btn.disabled = false;
  }
}

async function enterMain() {
  show('screen-main');
  $('me-label').textContent = `Sei collegato come ${state.me.name}${state.me.isAdmin ? ' (amministratore)' : ''}`;
  bindUi();
  await loadUsers();
  await catchUp();
  openConversation(FAMILY);
  listen();
}

// ---------------------------------------------------------------------------
// Utenti e verifica delle chiavi (fiducia al primo contatto)

async function loadUsers() {
  const list = await apiCall('GET', '/api/users');
  const known = JSON.parse(localStorage.getItem('cf_known') || '{}');
  state.users = new Map(list.map((u) => [u.id, u]));
  state.changedKeys.clear();
  for (const u of list) {
    const fp = await keyFingerprint(u.publicKey);
    if (!known[u.id]) known[u.id] = fp;
    else if (known[u.id] !== fp) state.changedKeys.add(u.id);
  }
  localStorage.setItem('cf_known', JSON.stringify(known));
  if (!state.users.get(state.me.id) || state.users.get(state.me.id).removed) { await forgetDevice(); return; }
  if (state.current !== FAMILY && !activeUsers().some((u) => u.id === state.current)) state.current = FAMILY;
  renderConversations();
  renderHeader();
}

async function acceptKey(userId) {
  const known = JSON.parse(localStorage.getItem('cf_known') || '{}');
  known[userId] = await keyFingerprint(state.users.get(userId).publicKey);
  localStorage.setItem('cf_known', JSON.stringify(known));
  state.changedKeys.delete(userId);
  renderHeader();
  renderConversations();
}

// ---------------------------------------------------------------------------
// Messaggi

async function catchUp() {
  const list = await apiCall('GET', `/api/messages?since=${state.lastTs}`);
  for (const m of list) await addMessage(m, false);
  renderMessages();
}

async function addMessage(m, live) {
  if (state.seen.has(m.id)) return;
  state.seen.add(m.id);
  state.lastTs = Math.max(state.lastTs, m.ts);
  let body;
  try { body = await decryptMessage(m); } catch { body = null; }
  // Conversazione dal mio punto di vista: famiglia, oppure l'altra persona
  const conv = m.conversation === FAMILY ? FAMILY : (m.from === state.me.id ? m.conversation : m.from);
  if (!state.messages.has(conv)) state.messages.set(conv, []);
  state.messages.get(conv).push({ id: m.id, ts: m.ts, from: m.from, text: body ? String(body.text) : null });
  if (live && m.from !== state.me.id && conv !== state.current) {
    state.unread.set(conv, (state.unread.get(conv) || 0) + 1);
    renderConversations();
  }
  if (live && m.from !== state.me.id && document.hidden) {
    state.unread.set('_title', (state.unread.get('_title') || 0) + 1);
    document.title = `(${state.unread.get('_title')}) Chat di famiglia`;
  }
}

async function sendMessage(text, retry = true) {
  const conversation = state.current;
  const id = crypto.randomUUID();
  const recipients = conversation === FAMILY ? activeUsers() : [state.users.get(state.me.id), state.users.get(conversation)];
  const plaintext = enc.encode(JSON.stringify({ text }));
  const payloads = {};
  for (const u of recipients) payloads[u.id] = await encryptFor(u, id, conversation, plaintext);
  try {
    await apiCall('POST', '/api/messages', { id, conversation, payloads });
  } catch (e) {
    if (e.code === 'recipients' && retry) { await loadUsers(); return sendMessage(text, false); }
    throw e;
  }
}

// Ascolto in tempo reale, con riconnessione automatica
async function listen() {
  let delay = 1000;
  for (;;) {
    try {
      const r = await fetch('/api/events', { headers: { Authorization: `Bearer ${state.token}` } });
      if (r.status === 401) { await forgetDevice(); return; }
      if (!r.ok || !r.body) throw new Error('stream');
      setStatus('');
      delay = 1000;
      await loadUsers();
      await catchUp();
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of chunk.split('\n')) {
            if (line.startsWith('data: ')) await handleEvent(JSON.parse(line.slice(6)));
          }
        }
      }
    } catch { /* riprova sotto */ }
    setStatus('Connessione persa, riprovo…');
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 2, 30000);
  }
}

async function handleEvent(ev) {
  if (ev.type === 'message') {
    await addMessage(ev.message, true);
    renderMessages();
  } else if (ev.type === 'users') {
    await loadUsers();
  }
}

// ---------------------------------------------------------------------------
// Interfaccia

const activeUsers = () => [...state.users.values()].filter((u) => !u.removed);
const nameOf = (id) => { const u = state.users.get(id); return u ? u.name + (u.removed ? ' (rimosso)' : '') : 'Persona sconosciuta'; };
const convTitle = (c) => (c === FAMILY ? '👨‍👩‍👧‍👦 Famiglia' : nameOf(c));

function setStatus(t) { $('status').textContent = t; }

function renderConversations() {
  const ul = $('conversations');
  ul.textContent = '';
  const convs = [FAMILY, ...activeUsers().filter((u) => u.id !== state.me.id).sort((a, b) => a.name.localeCompare(b.name)).map((u) => u.id)];
  for (const c of convs) {
    const li = document.createElement('li');
    li.className = c === state.current ? 'active' : '';
    const label = document.createElement('span');
    label.textContent = convTitle(c) + (state.changedKeys.has(c) ? ' ⚠️' : '');
    li.append(label);
    const n = state.unread.get(c);
    if (n) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = n; li.append(b); }
    li.onclick = () => openConversation(c);
    ul.append(li);
  }
}

function renderHeader() {
  const c = state.current;
  $('chat-title').textContent = convTitle(c);
  $('btn-verify').hidden = c === FAMILY;
  const changed = c === FAMILY ? [...state.changedKeys] : (state.changedKeys.has(c) ? [c] : []);
  $('key-warning').hidden = !changed.length;
  if (changed.length) {
    $('key-warning-text').textContent = `Attenzione: la chiave di ${changed.map(nameOf).join(', ')} è cambiata. Può essere un nuovo dispositivo oppure un tentativo di intercettazione. Verifica il codice di sicurezza prima di scrivere cose riservate.`;
    $('btn-accept-key').onclick = () => changed.forEach(acceptKey);
  }
}

function openConversation(c) {
  state.current = c;
  state.unread.delete(c);
  document.body.classList.add('in-chat');
  renderConversations();
  renderHeader();
  renderMessages();
  $('composer-input').focus();
}

const fmtTime = new Intl.DateTimeFormat('it-IT', { hour: '2-digit', minute: '2-digit' });
const fmtDay = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });

function renderMessages() {
  const box = $('messages');
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  box.textContent = '';
  const list = (state.messages.get(state.current) || []).slice().sort((a, b) => a.ts - b.ts);
  if (!list.length) {
    const p = document.createElement('p');
    p.className = 'empty muted';
    p.textContent = state.current === FAMILY
      ? 'Nessun messaggio. Qui scrivete tutti insieme.'
      : `Conversazione privata con ${nameOf(state.current)}. Solo voi due potete leggerla.`;
    box.append(p);
  }
  let lastDay = '';
  for (const m of list) {
    const day = fmtDay.format(m.ts);
    if (day !== lastDay) {
      const d = document.createElement('div');
      d.className = 'day';
      d.textContent = day;
      box.append(d);
      lastDay = day;
    }
    const mine = m.from === state.me.id;
    const div = document.createElement('div');
    div.className = `msg ${mine ? 'mine' : ''}`;
    if (!mine && state.current === FAMILY) {
      const who = document.createElement('div');
      who.className = 'who';
      who.textContent = nameOf(m.from);
      div.append(who);
    }
    const text = document.createElement('div');
    text.className = 'text';
    if (m.text === null) { text.textContent = '🔒 Messaggio non decifrabile'; text.classList.add('muted'); }
    else text.textContent = m.text;
    const time = document.createElement('div');
    time.className = 'time';
    time.textContent = fmtTime.format(m.ts);
    div.append(text, time);
    box.append(div);
  }
  if (atBottom || list.length && list[list.length - 1].from === state.me.id) box.scrollTop = box.scrollHeight;
}

async function renderPeople() {
  const ul = $('people-list');
  ul.textContent = '';
  for (const u of activeUsers().sort((a, b) => a.name.localeCompare(b.name))) {
    const li = document.createElement('li');
    const s = document.createElement('span');
    s.textContent = u.name + (u.id === state.me.id ? ' (tu)' : '') + (u.isAdmin ? ' · amministratore' : '');
    li.append(s);
    if (state.me.isAdmin && u.id !== state.me.id) {
      const b = document.createElement('button');
      b.className = 'danger small-btn';
      b.textContent = 'Rimuovi';
      b.onclick = async () => {
        if (!confirm(`Rimuovere ${u.name} dalla chat? Non potrà più leggere né scrivere, e la vostra conversazione privata sarà cancellata.`)) return;
        try { await apiCall('DELETE', `/api/users/${u.id}`); await loadUsers(); renderPeople(); } catch (e) { alert(e.message); }
      };
      li.append(b);
    }
    ul.append(li);
  }
  $('admin-tools').hidden = !state.me.isAdmin;
}

async function forgetDevice() {
  localStorage.removeItem('cf_token');
  localStorage.removeItem('cf_known');
  await idbClear();
  location.replace(location.pathname);
}

let uiBound = false;
function bindUi() {
  if (uiBound) return;
  uiBound = true;

  const input = $('composer-input');
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 160) + 'px'; };
  input.addEventListener('input', autosize);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); $('composer').requestSubmit(); }
  });
  $('composer').onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const btn = $('composer').querySelector('button');
    btn.disabled = true;
    try {
      await sendMessage(text);
      input.value = '';
      autosize();
    } catch (err) {
      setStatus(`Messaggio non inviato: ${err.message}`);
    } finally {
      btn.disabled = false;
      input.focus();
    }
  };

  $('btn-back').onclick = () => document.body.classList.remove('in-chat');
  $('btn-people').onclick = () => { renderPeople(); $('invite-box').hidden = true; $('dlg-people').showModal(); };
  $('btn-invite').onclick = async () => {
    try {
      const { code } = await apiCall('POST', '/api/invites');
      $('invite-link').value = `${location.origin}/#invito=${code}`;
      $('invite-box').hidden = false;
      $('invite-link').select();
    } catch (e) { alert(e.message); }
  };
  $('btn-copy').onclick = async () => {
    try { await navigator.clipboard.writeText($('invite-link').value); $('btn-copy').textContent = 'Copiato ✓'; }
    catch { $('invite-link').select(); document.execCommand('copy'); }
    setTimeout(() => { $('btn-copy').textContent = 'Copia'; }, 2000);
  };
  $('btn-verify').onclick = async () => {
    const other = state.users.get(state.current);
    $('verify-name').textContent = other.name;
    $('verify-code').textContent = await safetyCode(state.me, other);
    $('dlg-verify').showModal();
  };
  $('btn-delete-me').onclick = async () => {
    if (!confirm('Eliminare il tuo account? Perderai l\'accesso a tutti i messaggi e servirà un nuovo invito per rientrare.')) return;
    try { await apiCall('DELETE', `/api/users/${state.me.id}`); await forgetDevice(); } catch (e) { alert(e.message); }
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { state.unread.delete('_title'); document.title = 'Chat di famiglia'; }
  });
}

if (!window.isSecureContext || !crypto.subtle) {
  document.body.textContent = 'Questa chat funziona solo su una connessione sicura (https) oppure su localhost.';
} else {
  start().catch((e) => { console.error(e); setStatus(`Errore: ${e.message}`); });
}
