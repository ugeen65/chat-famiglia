#!/usr/bin/env node
// Chat di famiglia: server minimale, senza dipendenze esterne.
// Il server NON vede mai il testo dei messaggi: riceve e conserva solo dati
// già cifrati nel browser di chi scrive (cifratura end-to-end).

'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const PUBLIC_DIR = path.join(__dirname, 'public');

const DB_FILE = path.join(DATA_DIR, 'db.json');
const MSG_FILE = path.join(DATA_DIR, 'messages.jsonl');

const INVITE_TTL_MS = 3 * 24 * 60 * 60 * 1000; // un invito vale 3 giorni
const MAX_BODY = 512 * 1024;
const MAX_CIPHERTEXT = 64 * 1024; // per destinatario
const MAX_NAME = 40;
const HISTORY_LIMIT = 2000; // messaggi inviati al client all'avvio
const FAMILY = 'famiglia';

// ---------------------------------------------------------------------------
// Archivio su file

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

let db = { users: {}, invites: {} };
if (fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));

let messages = [];
if (fs.existsSync(MSG_FILE)) {
  for (const line of fs.readFileSync(MSG_FILE, 'utf8').split('\n')) {
    if (line.trim()) messages.push(JSON.parse(line));
  }
}

function saveDb() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}

function rewriteMessages() {
  const tmp = MSG_FILE + '.tmp';
  fs.writeFileSync(tmp, messages.map((m) => JSON.stringify(m) + '\n').join(''), { mode: 0o600 });
  fs.renameSync(tmp, MSG_FILE);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomCode = () => crypto.randomBytes(24).toString('base64url');

function createInvite(createdBy) {
  const code = randomCode();
  db.invites[sha256(code)] = { createdBy, expiresAt: Date.now() + INVITE_TTL_MS };
  saveDb();
  return code;
}

function pruneInvites() {
  const now = Date.now();
  let changed = false;
  for (const [k, inv] of Object.entries(db.invites)) {
    if (inv.expiresAt < now) { delete db.invites[k]; changed = true; }
  }
  if (changed) saveDb();
}

const publicUser = (u) => ({ id: u.id, name: u.name, publicKey: u.publicKey, isAdmin: !!u.isAdmin, removed: !!u.removed, createdAt: u.createdAt });
const activeUsers = () => Object.values(db.users).filter((u) => !u.removed);

// ---------------------------------------------------------------------------
// Utilità HTTP

function send(res, status, body) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('Richiesta troppo grande'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('JSON non valido'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function authUser(req) {
  const h = req.headers.authorization || '';
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) return null;
  const hash = sha256(m[1]);
  return activeUsers().find((u) => u.tokenHash === hash) || null;
}

function isValidPublicKey(jwk) {
  if (!jwk || typeof jwk !== 'object') return false;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.d !== undefined) return false;
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') return false;
  try { crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }, format: 'jwk' }); return true; }
  catch { return false; }
}

const isB64 = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && /^[A-Za-z0-9+/=_-]+$/.test(s);

// Restituisce il messaggio con il solo "pezzo" cifrato per quell'utente
function viewFor(msg, userId) {
  const p = msg.payloads[userId];
  if (!p) return null;
  return { id: msg.id, ts: msg.ts, from: msg.from, conversation: msg.conversation, iv: p.iv, ct: p.ct };
}

function canSee(msg, userId) { return !!msg.payloads[userId]; }

// ---------------------------------------------------------------------------
// Notifiche in tempo reale (Server-Sent Events)

const streams = new Map(); // userId -> Set(res)

function pushTo(userId, event) {
  const set = streams.get(userId);
  if (!set) return;
  const line = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of set) res.write(line);
}

function pushAll(event) { for (const id of streams.keys()) pushTo(id, event); }

setInterval(() => {
  for (const set of streams.values()) for (const res of set) res.write(': ping\n\n');
}, 25000).unref();

// ---------------------------------------------------------------------------
// API

async function api(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/register' && method === 'POST') {
    const body = await readJson(req);
    pruneInvites();
    const key = typeof body.invite === 'string' ? sha256(body.invite) : '';
    const inv = db.invites[key];
    if (!inv) return send(res, 403, { error: 'Invito non valido, già usato o scaduto.' });
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, MAX_NAME) : '';
    if (!name) return send(res, 400, { error: 'Scrivi il tuo nome.' });
    if (!isValidPublicKey(body.publicKey)) return send(res, 400, { error: 'Chiave pubblica non valida.' });
    if (activeUsers().some((u) => u.name.toLowerCase() === name.toLowerCase())) {
      return send(res, 409, { error: 'Questo nome è già usato: scegline un altro.' });
    }

    delete db.invites[key]; // ogni invito si usa una volta sola
    const token = randomCode();
    const isFirst = activeUsers().length === 0;
    const user = {
      id: crypto.randomUUID(),
      name,
      publicKey: { kty: 'EC', crv: 'P-256', x: body.publicKey.x, y: body.publicKey.y },
      tokenHash: sha256(token),
      isAdmin: isFirst || inv.createdBy === 'bootstrap',
      invitedBy: inv.createdBy,
      createdAt: Date.now(),
    };
    db.users[user.id] = user;
    saveDb();
    pushAll({ type: 'users' });
    return send(res, 200, { token, user: publicUser(user) });
  }

  const me = authUser(req);
  if (!me) return send(res, 401, { error: 'Non autorizzato.' });

  if (p === '/api/me' && method === 'GET') return send(res, 200, publicUser(me));

  if (p === '/api/users' && method === 'GET') {
    return send(res, 200, Object.values(db.users).map(publicUser));
  }

  if (p === '/api/invites' && method === 'POST') {
    if (!me.isAdmin) return send(res, 403, { error: 'Solo l\'amministratore può invitare.' });
    pruneInvites();
    const code = createInvite(me.id);
    return send(res, 200, { code, expiresAt: db.invites[sha256(code)].expiresAt });
  }

  const del = /^\/api\/users\/([0-9a-f-]{36})$/.exec(p);
  if (del && method === 'DELETE') {
    const target = db.users[del[1]];
    if (target && target.removed) return send(res, 404, { error: 'Utente non trovato.' });
    const self = del[1] === me.id;
    if (!target) return send(res, 404, { error: 'Utente non trovato.' });
    if (!me.isAdmin && !self) return send(res, 403, { error: 'Solo l\'amministratore può rimuovere persone.' });
    if (target.isAdmin && activeUsers().filter((u) => u.isAdmin).length === 1) {
      return send(res, 400, { error: 'Non puoi rimuovere l\'unico amministratore.' });
    }
    // Teniamo nome e chiave pubblica per poter ancora leggere i suoi vecchi
    // messaggi nel gruppo, ma l'accesso viene revocato per sempre.
    target.removed = true;
    target.tokenHash = null;
    target.isAdmin = false;
    saveDb();
    // Cancella anche i messaggi diretti con quella persona e le sue copie cifrate
    messages = messages
      .filter((m) => m.from !== target.id || m.conversation === FAMILY)
      .filter((m) => m.conversation !== target.id)
      .map((m) => { delete m.payloads[target.id]; return m; });
    rewriteMessages();
    for (const r of streams.get(target.id) || []) r.end();
    streams.delete(target.id);
    pushAll({ type: 'users' });
    return send(res, 200, { ok: true });
  }

  if (p === '/api/messages' && method === 'GET') {
    const since = Number(url.searchParams.get('since') || 0);
    const mine = messages.filter((m) => m.ts > since && canSee(m, me.id)).slice(-HISTORY_LIMIT);
    return send(res, 200, mine.map((m) => viewFor(m, me.id)));
  }

  if (p === '/api/messages' && method === 'POST') {
    const body = await readJson(req);
    const conversation = body.conversation;
    const payloads = body.payloads;
    if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.id) || messages.some((m) => m.id === body.id)) {
      return send(res, 400, { error: 'Identificativo del messaggio non valido.' });
    }
    if (!payloads || typeof payloads !== 'object') return send(res, 400, { error: 'Messaggio non valido.' });

    let expected;
    if (conversation === FAMILY) expected = activeUsers().map((u) => u.id);
    else if (typeof conversation === 'string' && db.users[conversation] && !db.users[conversation].removed && conversation !== me.id) expected = [me.id, conversation];
    else return send(res, 400, { error: 'Conversazione sconosciuta.' });

    const got = Object.keys(payloads);
    const missing = expected.filter((id) => !got.includes(id));
    const extra = got.filter((id) => !expected.includes(id));
    if (missing.length || extra.length) {
      // Di solito succede se qualcuno è stato appena aggiunto o rimosso: il client riprova.
      return send(res, 409, { error: 'L\'elenco delle persone è cambiato, riprova.', code: 'recipients' });
    }
    const clean = {};
    for (const id of expected) {
      const x = payloads[id];
      if (!x || !isB64(x.iv, 64) || !isB64(x.ct, MAX_CIPHERTEXT)) return send(res, 400, { error: 'Messaggio non valido.' });
      clean[id] = { iv: x.iv, ct: x.ct };
    }
    const msg = { id: body.id, ts: Date.now(), from: me.id, conversation, payloads: clean };
    if (messages.length && msg.ts <= messages[messages.length - 1].ts) msg.ts = messages[messages.length - 1].ts + 1;
    messages.push(msg);
    fs.appendFileSync(MSG_FILE, JSON.stringify(msg) + '\n', { mode: 0o600 });
    for (const id of expected) pushTo(id, { type: 'message', message: viewFor(msg, id) });
    return send(res, 200, { id: msg.id, ts: msg.ts });
  }

  if (p === '/api/events' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    });
    res.write(': connesso\n\n');
    if (!streams.has(me.id)) streams.set(me.id, new Set());
    streams.get(me.id).add(res);
    req.on('close', () => {
      const set = streams.get(me.id);
      if (set) { set.delete(res); if (!set.size) streams.delete(me.id); }
    });
    return;
  }

  return send(res, 404, { error: 'Non trovato.' });
}

// ---------------------------------------------------------------------------
// File statici

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, path.normalize(rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 404, { error: 'Non trovato.' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Non trovato.' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else if (req.method === 'GET') serveStatic(req, res, url);
    else send(res, 405, { error: 'Metodo non permesso.' });
  } catch (err) {
    if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Errore interno.' });
    if (!err.status) console.error(err);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Chat di famiglia in ascolto su http://${HOST}:${PORT}`);
  console.log(`Dati salvati in ${DATA_DIR}`);
  if (activeUsers().length === 0) {
    // Primo avvio: link per creare l'account dell'amministratore.
    for (const [k, inv] of Object.entries(db.invites)) if (inv.createdBy === 'bootstrap') delete db.invites[k];
    const code = createInvite('bootstrap');
    console.log('\n=== PRIMO AVVIO ===');
    console.log('Apri questo link per creare il tuo account di amministratore:');
    console.log(`${PUBLIC_URL}/#invito=${code}\n`);
  }
});
