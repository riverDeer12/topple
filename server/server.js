// Topple API: device accounts, verified scores and leaderboards.
// Plain Node.js (>= 22.5), no npm packages: node:http + node:sqlite.
// Every submitted solution is replayed with web/core.js before it is stored,
// so a score can only be recorded by actually solving the puzzle.
//
// Env: PORT (8787), HOST (127.0.0.1), DB_PATH (server/topple.db), TZ_GAME (Europe/Zagreb), GOOGLE_CLIENT_ID, APPLE_SERVICE_ID,
//      SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM (password reset e-mails, see mail.js), PUBLIC_URL,
//      ALLOWED_ORIGIN (* or a comma-separated list, e.g. https://topple.rdd.software,http://localhost:8080)
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const C = require('../web/core.js');
const G = require('../web/gen.js');
const LEVELS = require('../web/levels.js');
const PUZZLES = require('../web/puzzles.js');

const PORT = Number(process.env.PORT || 8787);
const ORIGINS = (process.env.ALLOWED_ORIGIN || '*').split(',').map(s => s.trim().replace(/\/+$/, '')).filter(Boolean);
// Echo the caller's origin when it is on the list (CORS allows only one value per response).
// The apps' web views are always allowed: iOS topple://app, Android https://appassets.androidplatform.net.
// Game portals that host the packaged web game (tools/package-portal.js): CrazyGames and itch.io.
const APP_ORIGINS = ['topple://app', 'https://appassets.androidplatform.net'];
const PORTAL_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*(crazygames\.com|crazygames\.io|itch\.zone|itch\.io|hwcdn\.net)$/;
const allowedOrigin = o => !!o && (ORIGINS.includes(o) || APP_ORIGINS.includes(o) || PORTAL_ORIGIN.test(o));
const corsOrigin = req => ORIGINS.includes('*') ? '*' : (allowedOrigin(req.headers.origin) ? req.headers.origin : ORIGINS[0]);
const TZ = process.env.TZ_GAME || 'Europe/Zagreb';
const db = new DatabaseSync(process.env.DB_PATH || path.join(__dirname, 'topple.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    token_hash TEXT NOT NULL UNIQUE,
    endless_next INTEGER NOT NULL DEFAULT 1,
    endless_stars INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS campaign (
    user_id INTEGER NOT NULL REFERENCES users(id), level INTEGER NOT NULL,
    stars INTEGER NOT NULL, moves INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, level)
  );
  CREATE TABLE IF NOT EXISTS daily (
    user_id INTEGER NOT NULL REFERENCES users(id), date TEXT NOT NULL,
    moves INTEGER NOT NULL, time_ms INTEGER NOT NULL, stars INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, date)
  );
  CREATE TABLE IF NOT EXISTS endless (
    user_id INTEGER NOT NULL REFERENCES users(id), n INTEGER NOT NULL,
    stars INTEGER NOT NULL, moves INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, n)
  );
  CREATE INDEX IF NOT EXISTS daily_rank ON daily (date, moves, time_ms);
`);

const sha = s => crypto.createHash('sha256').update(s).digest('hex');

// --- accounts: sessions (one per signed-in device), passwords, Google -------------
// Schema v1 adds login methods and a sessions table. Older databases had one
// token per user in users.token_hash; those become the user's first session.
if (db.prepare('PRAGMA user_version').get().user_version < 1) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  for (const c of ['email', 'password_hash', 'google_sub']) if (!cols.includes(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} TEXT`);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users (email COLLATE NOCASE) WHERE email IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_google ON users (google_sub) WHERE google_sub IS NOT NULL;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO sessions (token_hash, user_id, created_at) SELECT token_hash, id, created_at FROM users;
    PRAGMA user_version = 1;
  `);
}
// Schema v2: chosen look of the red block.
if (db.prepare('PRAGMA user_version').get().user_version < 2) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'skin')) db.exec('ALTER TABLE users ADD COLUMN skin TEXT');
  db.exec('PRAGMA user_version = 2');
}
// Schema v3: anonymous guests (players without an account), to see how many people play.
// A guest is a random id made by the browser; no personal data. Linked to the account if
// the guest later signs up or signs in.
if (db.prepare('PRAGMA user_version').get().user_version < 3) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS guests (
      id TEXT PRIMARY KEY, name TEXT, lang TEXT,
      first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, visits INTEGER NOT NULL DEFAULT 1,
      levels INTEGER NOT NULL DEFAULT 0, stars INTEGER NOT NULL DEFAULT 0,
      endless INTEGER NOT NULL DEFAULT 0, daily INTEGER NOT NULL DEFAULT 0,
      user_id INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS guests_seen ON guests (last_seen);
    PRAGMA user_version = 3;
  `);
}
// Schema v4: when a player was last seen (for the admin page), and admin accounts.
// Admins are not players: their password hash is set on the server with
// `node server/admin.js set-admin <name> <password>`, never stored in the code.
if (db.prepare('PRAGMA user_version').get().user_version < 4) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'last_seen')) db.exec('ALTER TABLE users ADD COLUMN last_seen INTEGER');
  db.exec(`
    UPDATE users SET last_seen = MAX(created_at,
      COALESCE((SELECT MAX(updated_at) FROM campaign WHERE user_id = users.id), 0),
      COALESCE((SELECT MAX(updated_at) FROM daily WHERE user_id = users.id), 0),
      COALESCE((SELECT MAX(updated_at) FROM endless WHERE user_id = users.id), 0));
    CREATE TABLE IF NOT EXISTS admins (name TEXT PRIMARY KEY COLLATE NOCASE, password_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, admin TEXT NOT NULL, created_at INTEGER NOT NULL);
    PRAGMA user_version = 4;
  `);
}
// Schema v5: one-time links for resetting a forgotten password (sent by e-mail, valid 1 hour).
if (db.prepare('PRAGMA user_version').get().user_version < 5) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), created_at INTEGER NOT NULL
    );
    PRAGMA user_version = 5;
  `);
}
// Schema v6: how each player (account or guest) plays each level, to tune the difficulty:
// attempts (starts and restarts), and for the first solve: time, moves and hints used.
if (db.prepare('PRAGMA user_version').get().user_version < 6) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS plays (
      pid TEXT NOT NULL, level INTEGER NOT NULL, first_seen INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      solved_at INTEGER, time_ms INTEGER, moves INTEGER, hints INTEGER,
      PRIMARY KEY (pid, level)
    );
    PRAGMA user_version = 6;
  `);
}
// Schema v7: friends (one way, like following): a player adds others by username and can
// see a leaderboard with just them.
if (db.prepare('PRAGMA user_version').get().user_version < 7) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS friends (
      user_id INTEGER NOT NULL REFERENCES users(id), friend_id INTEGER NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL, PRIMARY KEY (user_id, friend_id)
    );
    CREATE INDEX IF NOT EXISTS friends_of ON friends (friend_id);
    PRAGMA user_version = 7;
  `);
}
const MAX_FRIENDS = 100;
// Schema v8: push subscriptions for the daily puzzle reminder (account or guest).
if (db.prepare('PRAGMA user_version').get().user_version < 8) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_id INTEGER, guest TEXT, lang TEXT,
      last_solved TEXT, streak INTEGER NOT NULL DEFAULT 0, last_sent TEXT, created_at INTEGER NOT NULL
    );
    PRAGMA user_version = 8;
  `);
}
// Schema v9: Sign in with Apple (the iOS app).
if (db.prepare('PRAGMA user_version').get().user_version < 9) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'apple_sub')) db.exec('ALTER TABLE users ADD COLUMN apple_sub TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_apple ON users (apple_sub) WHERE apple_sub IS NOT NULL; PRAGMA user_version = 9;');
}
// Schema v10: Apple refresh token, needed to revoke Sign in with Apple when the account is deleted.
if (db.prepare('PRAGMA user_version').get().user_version < 10) {
  if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'apple_refresh')) db.exec('ALTER TABLE users ADD COLUMN apple_refresh TEXT');
  db.exec('PRAGMA user_version = 10');
}
// Schema v11: ad events for hints (counted in /admin).
if (db.prepare('PRAGMA user_version').get().user_version < 11) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ad_events (t INTEGER NOT NULL, kind TEXT NOT NULL, pid TEXT);
    CREATE INDEX IF NOT EXISTS ad_events_t ON ad_events (t);
    PRAGMA user_version = 11;
  `);
}
const AD_KINDS = ['shop', 'viewed', 'dismissed', 'none', 'sim'];
// Schema v12: Topple Plus (iOS purchase) on the account, shown as a badge to everyone.
if (db.prepare('PRAGMA user_version').get().user_version < 12) {
  const cols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!cols.includes('plus')) db.exec('ALTER TABLE users ADD COLUMN plus INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('plus_tx')) db.exec('ALTER TABLE users ADD COLUMN plus_tx TEXT');
  db.exec('PRAGMA user_version = 12');
}
// Schema v13: where players and guests play (iOS app, Android app, web, itch.io, CrazyGames) and
// where ads for hints were watched, from the request's origin (platformOf); for /admin.
if (db.prepare('PRAGMA user_version').get().user_version < 13) {
  for (const t of ['users', 'guests', 'ad_events']) {
    if (!db.prepare(`PRAGMA table_info(${t})`).all().some(c => c.name === 'platform')) db.exec(`ALTER TABLE ${t} ADD COLUMN platform TEXT`);
  }
  db.exec('PRAGMA user_version = 13');
}
// Schema v14: the path of a new player (/admin funnel). One row per new guest ID with where the
// first visit came from (utm_source, utm_campaign, the referring domain only), the platform, the
// player's local date of the first visit and whether it looked like a bot; each step at most once.
// No IP address, no user agent, no account: the same anonymous ID as the guests table.
if (db.prepare('PRAGMA user_version').get().user_version < 14) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS journeys (
      gid TEXT PRIMARY KEY, first_seen INTEGER NOT NULL, first_day TEXT NOT NULL,
      platform TEXT, src TEXT, campaign TEXT, ref TEXT, bot INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS journeys_seen ON journeys (first_seen);
    CREATE TABLE IF NOT EXISTS journey_steps (
      gid TEXT NOT NULL REFERENCES journeys(gid), step TEXT NOT NULL, t INTEGER NOT NULL, day TEXT NOT NULL,
      PRIMARY KEY (gid, step)
    );
    PRAGMA user_version = 14;
  `);
}
// Steps of the new player's path, in order; 'open' starts it, 'return' = came back on a later day.
// 'signup' (made an account) is recorded by the server itself, never sent by the game.
const STEPS = ['open', 'move', 'solve1', 'solve3', 'daily', 'return'];
// A guest on a new player's path made an account (not: signed in to one made before).
function journeySignup(guestId) {
  if (typeof guestId !== 'string' || !GUEST_ID.test(guestId)) return;
  if (db.prepare('SELECT 1 FROM journeys WHERE gid = ?').get(guestId))
    db.prepare("INSERT OR IGNORE INTO journey_steps (gid, step, t, day) VALUES (?, 'signup', ?, ?)").run(guestId, Date.now(), G.today(TZ));
}
// Obvious bots and headless browsers by user agent (the agent itself is not stored).
const BOT_UA = /bot\b|bot\/|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|quora link|whatsapp|telegram|discord|skype|bingpreview|phantomjs|puppeteer|playwright|selenium|python-|curl\/|wget\/|go-http|java\/|okhttp|node-fetch|axios\//i;
const isBotUA = ua => !ua || BOT_UA.test(String(ua));
// Source fields: short plain labels only (utm values are set by us in links, so anything else is dropped).
const cleanTag = v => { const s = String(v || '').trim().toLowerCase().slice(0, 40); return /^[a-z0-9][a-z0-9._ -]*$/.test(s) ? s : null; };
// The referring site as a bare domain ("www." dropped), never the full address.
const cleanDomain = v => {
  let s = String(v || '').trim().toLowerCase();
  try { if (s.includes('/')) s = new URL(s).hostname; } catch (e) { return null; }
  s = s.replace(/^www\./, '').slice(0, 80);
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : null;
};
const PLATFORMS = ['ios', 'android', 'web', 'itch', 'crazygames'];
function platformOf(req) {
  const o = String(req.headers.origin || req.headers.referer || '');
  if (o.startsWith('topple://')) return 'ios';
  if (o.includes('appassets.androidplatform.net')) return 'android';
  if (/itch\.(zone|io)|hwcdn\.net/.test(o)) return 'itch';
  if (/crazygames\./.test(o)) return 'crazygames';
  if (/^https?:\/\/[^/]*(topple\.rdd\.software|github\.io|localhost|127\.0\.0\.1)/.test(o)) return 'web';
  return null;
}
const plusCheck = require('./plus.js');
const PLUS_PRODUCT = 'software.rdd.topple.plus', PLUS_SHARE = 6; // one purchase: family sharing, a few accounts
const appleAuth = require('./apple.js');
const playCheck = require('./play.js');
const ANDROID_PACKAGE = process.env.ANDROID_PACKAGE || 'software.rdd.topple';
const push = require('./push.js');
const REMIND_HOUR = Number(process.env.REMIND_HOUR || 17); // local time (TZ_GAME) of the daily reminder
const REMIND = {
  hr: ['Topple: dnevna zagonetka', 'Današnja zagonetka te čeka. Treba ti samo par minuta.', 'Riješi današnju zagonetku i nastavi niz 🔥 {n}.'],
  en: ['Topple: daily puzzle', 'Today’s puzzle is waiting for you. It only takes a few minutes.', 'Solve today’s puzzle and keep your 🔥 {n} streak going.'],
  it: ['Topple: rompicapo del giorno', 'Il rompicapo di oggi ti aspetta. Bastano pochi minuti.', 'Risolvi il rompicapo di oggi e continua la serie 🔥 {n}.'],
  de: ['Topple: Tagesrätsel', 'Das heutige Rätsel wartet auf dich. Es dauert nur ein paar Minuten.', 'Löse das heutige Rätsel und halte deine 🔥 {n}-Serie.'],
};
// Sends the reminder once a day to everyone who has not solved today's puzzle yet.
async function sendReminders(now = new Date()) {
  const today = G.today(TZ, now), yesterday = G.today(TZ, new Date(now.getTime() - 864e5));
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(now));
  if (hour < REMIND_HOUR) return 0;
  const subs = db.prepare(`SELECT * FROM push_subs WHERE (last_sent IS NULL OR last_sent <> ?) AND (last_solved IS NULL OR last_solved <> ?)
    AND (user_id IS NULL OR NOT EXISTS (SELECT 1 FROM daily WHERE user_id = push_subs.user_id AND date = ?))`).all(today, today, today);
  let sent = 0;
  for (const sub of subs) {
    db.prepare('UPDATE push_subs SET last_sent = ? WHERE endpoint = ?').run(today, sub.endpoint);
    const [title, plain, withStreak] = REMIND[sub.lang] || REMIND.hr;
    const alive = sub.last_solved === yesterday && sub.streak > 0;
    try {
      const st = await push.sendPush(sub, { title, body: alive ? withStreak.replace('{n}', sub.streak) : plain, url: 'igra.html' });
      if (st === 404 || st === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(sub.endpoint);
      else if (st < 300) sent++;
    } catch (e) { console.error('Push failed:', e.message); }
  }
  return sent;
}
const mail = require('./mail.js');
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://topple.rdd.software').replace(/\/+$/, '');
const RESET_MS = 3600e3;
const RESET_MAIL = {
  hr: ['Topple: nova lozinka', 'Pozdrav {name},\n\nnetko je zatražio novu lozinku za tvoj Topple račun. Novu lozinku postavi na ovoj poveznici (vrijedi 1 sat):\n\n{link}\n\nAko to nisi ti, zanemari ovu poruku. Lozinka ostaje ista.\n\nTopple · topple.rdd.software'],
  en: ['Topple: reset your password', 'Hi {name},\n\nsomeone asked for a new password for your Topple account. Set a new password here (the link works for 1 hour):\n\n{link}\n\nIf this was not you, ignore this e-mail. Your password stays the same.\n\nTopple · topple.rdd.software'],
  it: ['Topple: nuova password', 'Ciao {name},\n\nqualcuno ha chiesto una nuova password per il tuo account Topple. Imposta la nuova password qui (il link vale 1 ora):\n\n{link}\n\nSe non hai fatto tu questa richiesta, ignora questa e-mail. La password resta la stessa.\n\nTopple · topple.rdd.software'],
  de: ['Topple: neues Passwort', 'Hallo {name},\n\njemand hat ein neues Passwort für dein Topple-Konto angefordert. Hier setzt du ein neues Passwort (der Link gilt 1 Stunde):\n\n{link}\n\nWarst du das nicht, ignoriere diese E-Mail. Dein Passwort bleibt gleich.\n\nTopple · topple.rdd.software'],
};
const GUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;
function linkGuest(guestId, userId) {
  if (typeof guestId !== 'string' || !GUEST_ID.test(guestId)) return;
  db.prepare('UPDATE guests SET user_id = ? WHERE id = ? AND user_id IS NULL').run(userId, guestId);
  db.prepare('UPDATE OR IGNORE plays SET pid = ? WHERE pid = ?').run('u' + userId, 'g' + guestId); // keep the levels played as a guest
}
const SKINS = require('../web/content.js').SKINS;
function newSession(userId) {
  const token = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha(token), userId, Date.now());
  return token;
}
function createUser(name, fields = {}) {
  // users.token_hash is a legacy NOT NULL column; new accounts sign in through sessions.
  const r = db.prepare('INSERT INTO users (name, token_hash, created_at, email, password_hash, google_sub, apple_sub) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(name, sha(crypto.randomBytes(24).toString('base64url')), Date.now(), fields.email || null, fields.password_hash || null, fields.google_sub || null, fields.apple_sub || null);
  return Number(r.lastInsertRowid);
}
const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return 'scrypt$' + salt.toString('base64') + '$' + scrypt(pw, salt).toString('base64');
}
function checkPassword(pw, stored) {
  if (!stored || typeof pw !== 'string') return false;
  const [, salt, hash] = stored.split('$');
  const a = scrypt(pw, Buffer.from(salt, 'base64')), b = Buffer.from(hash, 'base64');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const cleanEmail = e => String(e || '').trim().toLowerCase();
const PW_ERR = 'Lozinka mora imati najmanje 6 znakova.';
const validPassword = pw => typeof pw === 'string' && pw.length >= 6 && pw.length <= 200;

// Google Sign-In: the browser gets an ID token (JWT) from Google; we check its
// signature with Google's public keys and that it was issued for our client ID.
let GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
// The iOS app signs in with its own Google client (GOOGLE_IOS_CLIENT_ID) and with Apple
// (identity tokens for the app's bundle ID, APPLE_BUNDLE_ID).
const GOOGLE_IOS_CLIENT_IDS = (process.env.GOOGLE_IOS_CLIENT_ID || '').split(',').map(x => x.trim()).filter(Boolean);
let APPLE_AUDS = (process.env.APPLE_BUNDLE_ID || 'software.rdd.topple').split(',').map(x => x.trim()).filter(Boolean);
// Android (and any non-Apple device) signs in with Apple on Apple's web page, for a Services ID
// (APPLE_SERVICE_ID) whose return URL is <server>/api/apple/callback; empty = not offered.
let APPLE_SERVICE_ID = process.env.APPLE_SERVICE_ID || '';
const APP_SCHEME = 'software.rdd.topple'; // the Android app's link: software.rdd.topple://apple
// Web sign-ins waiting for the app: SHA-256 of the app's secret (sent as `state`) -> verified token.
const applePending = new Map();
const googleAuds = () => [GOOGLE_CLIENT_ID, ...GOOGLE_IOS_CLIENT_IDS].filter(Boolean);
// Public keys of a sign-in provider (JWKS), cached as long as the provider allows.
function jwks(url) {
  const c = { keys: null, until: 0 };
  return async kid => {
    if (!c.keys || Date.now() > c.until || !c.keys[kid]) {
      const res = await fetch(url);
      const { keys } = await res.json();
      const age = /max-age=(\d+)/.exec(res.headers.get('cache-control') || '');
      c.keys = Object.fromEntries(keys.map(k => [k.kid, crypto.createPublicKey({ key: k, format: 'jwk' })]));
      c.until = Date.now() + (age ? Number(age[1]) * 1000 : 3600e3);
    }
    return c.keys[kid];
  };
}
let googleKey = jwks('https://www.googleapis.com/oauth2/v3/certs');
let appleKey = jwks('https://appleid.apple.com/auth/keys');
// Checks an RS256 ID token: signature, issuer, audience and expiry. Returns its claims or null.
async function verifyIdToken(token, keyOf, issuers, auds) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const [h, p, sig] = parts;
  let header, payload;
  try { header = JSON.parse(Buffer.from(h, 'base64url')); payload = JSON.parse(Buffer.from(p, 'base64url')); } catch (e) { return null; }
  if (header.alg !== 'RS256') return null;
  const key = await keyOf(header.kid);
  if (!key || !crypto.verify('RSA-SHA256', Buffer.from(h + '.' + p), key, Buffer.from(sig, 'base64url'))) return null;
  if (!issuers.includes(payload.iss) || !auds.includes(payload.aud) || !payload.sub || payload.exp * 1000 < Date.now()) return null;
  return payload;
}
const verifyGoogle = t => verifyIdToken(t, googleKey, ['accounts.google.com', 'https://accounts.google.com'], googleAuds());
const verifyApple = (t, auds = APPLE_AUDS) => verifyIdToken(t, appleKey, ['https://appleid.apple.com'], auds);

// Signs in with a provider account (column google_sub or apple_sub): links it when already
// signed in, finds the owner, or the account with the same verified e-mail, or makes a new one.
function socialSignIn(req, res, col, sub, email, displayName, guest, codes) {
  const me = userFrom(req), owner = db.prepare(`SELECT * FROM users WHERE ${col} = ?`).get(sub);
  if (me) {
    if (owner && owner.id !== me.id) return send(res, 409, { error: 'Taj račun je već povezan s drugim igračem.', code: codes.taken });
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(sub, me.id);
    if (email && !me.email && !db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, me.id);
    return send(res, 200, { name: me.name, linked: true });
  }
  if (owner) { linkGuest(guest, owner.id); return send(res, 200, { name: owner.name, token: newSession(owner.id) }); }
  const byEmail = email && db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (byEmail) { // same verified e-mail: this is the same person
    db.prepare(`UPDATE users SET ${col} = ? WHERE id = ?`).run(sub, byEmail.id);
    linkGuest(guest, byEmail.id);
    return send(res, 200, { name: byEmail.name, token: newSession(byEmail.id) });
  }
  const name = freeName(displayName || email.split('@')[0]);
  const id = createUser(name, { email: email || null, [col]: sub });
  linkGuest(guest, id); journeySignup(guest);
  return send(res, 201, { name, token: newSession(id), created: true });
}
// A free nickname based on the Google name: invalid characters dropped, number appended if taken.
function freeName(base) {
  let n = String(base || '').normalize('NFC').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().replace(/\s+/g, ' ').slice(0, 14);
  if (!NAME_RE.test(n)) n = 'Igrač';
  for (let i = 1; ; i++) {
    const c = i === 1 ? n : (n.slice(0, 16 - String(i).length) + i);
    if (NAME_RE.test(c) && !db.prepare('SELECT 1 FROM users WHERE name = ?').get(c)) return c;
  }
}
const starsFor = (m, opt) => (m <= opt ? 3 : m <= opt + 2 ? 2 : 1);
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,15}$/u;

// --- puzzles ---------------------------------------------------------------
const genCache = new Map();
// Campaign boards replaced in place (REPLACE in tools/generate-levels.js): a solution of the old
// board still counts for a while, because the iOS and Android apps carry levels.js in their build
// and their players keep the old board until they update. Remove an entry about two months after
// app builds with the new board are out.
const RETIRED = {
  21: [{"exit":6,"opt":7,"blocks":[[1,4,1,"f"],[1,6,2,"f"],[0,1,2,"r"],[2,5,1,"i"],[2,3,1,"i"],[3,3,3,"n"],[4,6,2,"n"],[2,4,3,"n"],[3,7,1,"n"],[4,7,1,"n"],[1,2,3,"n"]]}], // replaced 2026-12-31
  24: [{"exit":7,"opt":9,"blocks":[[3,5,1,"f"],[3,3,2,"f"],[0,3,2,"r"],[2,4,1,"i"],[3,7,2,"n"],[1,6,2,"n"],[5,7,1,"n"],[0,4,1,"n"],[0,5,3,"n"],[3,2,1,"n"],[2,7,1,"n"]]}], // replaced 2026-12-31
  25: [{"exit":6,"opt":6,"blocks":[[3,3,1,"f"],[1,5,2,"r"],[3,2,2,"h"],[0,7,1,"k"],[3,7,3,"k"],[5,6,1,"n"],[1,6,2,"n"],[3,6,1,"n"],[1,7,2,"n"],[5,5,1,"n"]]}], // replaced 2026-12-31
  26: [{"exit":5,"opt":7,"blocks":[[1,5,1,"f"],[0,4,2,"r"],[0,7,1,"b"],[3,3,3,"i"],[0,6,3,"n"],[3,5,3,"n"],[4,6,2,"n"],[5,7,1,"n"],[2,4,3,"n"]]}], // replaced 2026-12-31
  116: [{"exit":7,"opt":10,"blocks":[[4,3,2,"f"],[3,1,2,"r"],[2,2,1,"s"],[1,4,1,"s"],[3,7,2,"i"],[4,2,1,"n"],[5,7,1,"n"],[1,3,2,"n"],[3,6,2,"n"],[1,1,2,"n"]]}], // replaced 2026-12-30
  106: [{"exit":7,"opt":9,"blocks":[[0,4,1,"f"],[3,6,1,"f"],[0,2,2,"r"],[2,5,3,"a",-1],[4,1,2,"a",-1],[4,7,1,"i"],[3,4,2,"n"],[1,3,3,"n"],[5,7,1,"n"],[2,2,3,"n"],[0,7,2,"n"]]}], // replaced 2026-12-30
  117: [{"exit":7,"opt":10,"blocks":[[0,6,1,"f"],[1,4,2,"r"],[1,5,1,"s"],[4,6,1,"a",-1],[4,3,2,"a",1],[3,4,2,"n"],[4,5,1,"n"],[3,3,1,"n"],[3,7,3,"n"],[3,6,1,"n"]]}], // replaced 2026-12-30
  118: [{"exit":6,"opt":9,"blocks":[[0,4,1,"f"],[3,1,2,"r"],[0,2,1,"s"],[4,4,1,"s"],[3,6,3,"a",1],[2,2,3,"i"],[4,7,1,"n"],[4,3,2,"n"],[5,2,1,"n"],[2,4,2,"n"],[1,5,3,"n"]]}], // replaced 2026-12-30
  119: [{"exit":6,"opt":10,"blocks":[[5,3,1,"f"],[2,1,2,"r"],[1,3,2,"b"],[0,5,1,"s"],[2,4,1,"s"],[2,2,3,"a",1],[3,4,2,"a",1],[2,7,3,"n"],[2,5,2,"n"],[0,4,2,"n"],[4,6,2,"n"],[2,6,1,"n"]]}], // replaced 2026-12-30
  120: [{"exit":5,"opt":11,"blocks":[[4,3,2,"f"],[4,1,2,"r"],[2,7,1,"s"],[1,5,1,"s"],[5,5,1,"a",-1],[1,3,2,"a",-1],[1,1,2,"i"],[1,2,3,"n"],[3,6,3,"n"],[4,7,2,"n"],[4,2,1,"n"],[1,4,3,"n"]]}], // replaced 2026-12-30
  6: [{"exit":7,"opt":5,"blocks":[[0,3,2,"f"],[2,3,2,"r"],[0,4,3,"n"],[2,7,1,"n"],[4,6,2,"n"],[1,7,1,"n"],[5,7,1,"n"],[2,5,2,"n"],[2,6,2,"n"]]}], // replaced 2026-12-25
  9: [{"exit":7,"opt":5,"blocks":[[2,5,2,"f"],[2,3,2,"r"],[3,7,1,"i"],[5,7,1,"n"],[4,6,2,"n"],[3,4,2,"n"]]}, {"exit":7,"opt":5,"blocks":[[2,5,2,"f"],[3,3,2,"r"],[1,7,3,"i"],[5,7,1,"n"],[4,6,2,"n"],[2,6,2,"n"],[3,4,1,"n"],[0,4,3,"n"]]}], // replaced 2026-12-29
  23: [{"exit":7,"opt":5,"blocks":[[2,5,1,"f"],[3,6,2,"r"],[0,6,3,"b"],[0,3,3,"i"],[1,4,2,"n"],[5,7,1,"n"],[5,6,1,"n"],[3,7,1,"n"]]}], // replaced 2026-12-30
  5: [{"exit":6,"opt":4,"blocks":[[1,4,2,"f"],[0,3,2,"r"],[4,6,1,"i"],[4,5,1,"n"],[1,7,1,"n"],[0,7,1,"n"],[5,6,1,"n"],[3,7,3,"n"]]}], // replaced 2026-12-29 (ice that matters)
  7: [{"exit":6,"opt":5,"blocks":[[0,6,2,"f"],[0,5,2,"f"],[1,2,2,"r"],[3,3,2,"i"],[3,5,2,"n"],[4,7,2,"n"],[2,4,3,"n"],[2,6,3,"n"],[0,3,3,"n"],[5,6,1,"n"]]}], // replaced 2026-12-29
  8: [{"exit":6,"opt":6,"blocks":[[1,6,2,"f"],[1,2,2,"r"],[4,5,2,"i"],[1,3,3,"i"],[4,7,2,"n"],[1,4,1,"n"],[1,5,2,"n"],[3,4,3,"n"],[0,7,1,"n"],[4,6,2,"n"]]}], // replaced 2026-12-29
};
function puzzle(mode, key) {
  if (mode === 'campaign') return LEVELS[key - 1] || null;
  if (mode === 'daily') {
    if (PUZZLES.daily[key]) return PUZZLES.daily[key];
    if (!genCache.has('d' + key)) genCache.set('d' + key, G.dailyPuzzle(key).level);
    return genCache.get('d' + key);
  }
  if (mode === 'endless') {
    if (PUZZLES.endless[key - 1]) return PUZZLES.endless[key - 1];
    if (!genCache.has('e' + key)) genCache.set('e' + key, G.endlessPuzzle(key).level);
    return genCache.get('e' + key);
  }
  return null;
}
// Replays moves [[blockIndex, dx], ...]. Returns true only if every move is
// legal and the red block reaches the exit exactly on the last move.
function replay(level, moves) {
  if (!Array.isArray(moves) || moves.length < 1 || moves.length > 500) return false;
  let bs = C.fromLevel(level.blocks);
  for (let k = 0; k < moves.length; k++) {
    const m = moves[k];
    if (!Array.isArray(m) || m.length !== 2 || !Number.isInteger(m[0]) || !Number.isInteger(m[1])) return false;
    if (!C.moves(bs).some(([i, d]) => i === m[0] && d === m[1])) return false;
    bs = C.apply(bs, m);
    if (C.won(bs, level.exit) !== (k === moves.length - 1)) return false;
  }
  return true;
}

// --- http helpers ----------------------------------------------------------
function send(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': corsOrigin(res.req),
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 32768) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function readForm(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 32768) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(data))));
    req.on('error', reject);
  });
}
function userFrom(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
  const u = m ? db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?').get(sha(m[1])) : null;
  // Remember when the player was last here (at most one write per 5 minutes).
  if (u && !(u.last_seen > Date.now() - 5 * 60e3)) db.prepare('UPDATE users SET last_seen = ?, platform = COALESCE(?, platform) WHERE id = ?').run(Date.now(), platformOf(req), u.id);
  return u;
}
const ADMIN_DAYS = 7;
function adminFrom(req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const s = db.prepare('SELECT a.name, s.created_at FROM admin_sessions s JOIN admins a ON a.name = s.admin WHERE s.token_hash = ?').get(sha(m[1]));
  return s && s.created_at > Date.now() - ADMIN_DAYS * 864e5 ? s.name : null;
}
// Simple in-memory rate limit per IP and bucket.
const hits = new Map();
function limited(req, bucket, max, windowMs) {
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const k = bucket + ':' + ip, now = Date.now();
  const h = (hits.get(k) || []).filter(t => now - t < windowMs);
  h.push(now); hits.set(k, h);
  return h.length > max;
}
setInterval(() => hits.clear(), 3600e3).unref();
function validDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  // Accept today and yesterday (Europe/Zagreb) so a puzzle started before midnight still counts.
  const now = new Date();
  return d === G.today(TZ, now) || d === G.today(TZ, new Date(now.getTime() - 864e5));
}
// A player's local calendar day (any time zone): a real date, not in the future and at most 30 days
// old (steps made offline are sent later with the day they happened).
function validDay(d) {
  if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(d + 'T00:00:00Z');
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d && t <= Date.now() + 864e5 && t >= Date.now() - 31 * 864e5;
}

// --- leaderboards ----------------------------------------------------------
// Leaderboard. With `only` (user ids: the player and their friends) it lists just those
// players, ranked among themselves.
function board(mode, date, me, only) {
  let q, params = [], order;
  if (mode === 'daily') {
    q = `SELECT u.name, d.moves, d.time_ms AS timeMs, d.stars, u.id, u.plus, d.updated_at AS t,
         RANK() OVER (ORDER BY d.moves, d.time_ms) AS rank
         FROM daily d JOIN users u ON u.id = d.user_id WHERE d.date = ?`;
    params = [date]; order = 'rank, t';
  } else if (mode === 'endless') {
    q = `SELECT name, endless_next - 1 AS solved, endless_stars AS stars, id, plus, created_at AS t,
         RANK() OVER (ORDER BY endless_next DESC, endless_stars DESC) AS rank
         FROM users WHERE endless_next > 1`;
    order = 'rank, t';
  } else {
    q = `SELECT u.name, SUM(c.stars) AS stars, COUNT(*) AS levels, SUM(c.moves) AS moves, u.id, u.plus,
         RANK() OVER (ORDER BY SUM(c.stars) DESC, COUNT(*) DESC, SUM(c.moves)) AS rank
         FROM campaign c JOIN users u ON u.id = c.user_id GROUP BY u.id`;
    order = 'rank';
  }
  let rows, mine = null;
  if (only) {
    rows = db.prepare(`SELECT * FROM (${q}) WHERE id IN (${only.map(() => '?').join(',')}) ORDER BY ${order}`).all(...params, ...only);
    let prev = null, r = 0;
    rows.forEach((x, k) => { if (x.rank !== prev) r = k + 1; prev = x.rank; x.rank = r; }); // ties keep the same place
    mine = rows.find(x => x.id === me.id) || null;
  } else {
    rows = db.prepare(`SELECT * FROM (${q}) ORDER BY ${order} LIMIT 50`).all(...params);
    if (me) mine = db.prepare(`SELECT * FROM (${q}) WHERE id = ?`).get(...params, me.id) || null;
  }
  const strip = r => { if (!r) return r; const { id, t, plus, ...rest } = r; return { ...rest, plus: !!plus, me: !!me && id === me.id }; };
  return { mode, date: date || null, friends: !!only, rows: rows.map(strip), mine: strip(mine) };
}
// Removes a player and everything stored about them (used by the game and by admin.js).
function deleteUser(id) {
  // Sign in with Apple: tell Apple the app no longer uses this Apple ID (Apple requires it).
  const ar = db.prepare('SELECT apple_refresh FROM users WHERE id = ?').get(id);
  // Stored as "<client ID> <token>" (or just the token for the iOS app's bundle ID, from before).
  if (ar && ar.apple_refresh) {
    const [cid, rt] = ar.apple_refresh.includes(' ') ? ar.apple_refresh.split(' ') : [APPLE_AUDS[0], ar.apple_refresh];
    appleAuth.revoke(rt, cid).catch(e => console.error('Apple revoke failed:', e.message));
  }
  db.exec('BEGIN');
  try {
    for (const t of ['campaign', 'daily', 'endless', 'sessions', 'password_resets', 'push_subs']) db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(id);
    db.prepare('DELETE FROM friends WHERE user_id = ? OR friend_id = ?').run(id, id);
    db.prepare('DELETE FROM plays WHERE pid = ?').run('u' + id);
    db.prepare('UPDATE ad_events SET pid = NULL WHERE pid = ?').run('u' + id);
    db.prepare('UPDATE guests SET user_id = NULL WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const friendIds = u => [u.id, ...db.prepare('SELECT friend_id AS id FROM friends WHERE user_id = ?').all(u.id).map(r => r.id)];
function profile(u) {
  return {
    name: u.name,
    plus: !!u.plus,
    email: u.email || null,
    hasPassword: !!u.password_hash,
    google: !!u.google_sub,
    apple: !!u.apple_sub,
    endless: { next: u.endless_next, stars: u.endless_stars },
    campaign: Object.fromEntries(db.prepare('SELECT level, stars FROM campaign WHERE user_id = ?').all(u.id).map(r => [r.level, r.stars])),
    daily: Object.fromEntries(db.prepare('SELECT date, moves FROM daily WHERE user_id = ? ORDER BY date DESC LIMIT 30').all(u.id).map(r => [r.date, r.moves])),
    createdAt: u.created_at,
    skin: u.skin || 'classic',
    stats: {
      levels: db.prepare('SELECT COUNT(*) AS n FROM campaign WHERE user_id = ?').get(u.id).n,
      stars: db.prepare('SELECT COALESCE(SUM(stars), 0) AS n FROM campaign WHERE user_id = ?').get(u.id).n,
      endlessSolved: u.endless_next - 1,
      endlessStars: u.endless_stars,
      dailySolved: db.prepare('SELECT COUNT(*) AS n FROM daily WHERE user_id = ?').get(u.id).n,
    },
    // Current place on each leaderboard (null when not on it).
    ranks: Object.fromEntries(['daily', 'endless', 'campaign'].map(m => {
      const mine = board(m, m === 'daily' ? G.today(TZ) : null, u).mine;
      return [m, mine ? mine.rank : null];
    })),
  };
}

// --- admin statistics ---------------------------------------------------------
// playsFrom: only level plays started at or after this time (ms), for the difficulty table in /admin.
function adminStats(playsFrom = 0) {
  const now = Date.now(), since = d => now - d * 864e5, ONLINE = 15 * 60e3;
  const n = (q, ...a) => db.prepare(q).get(...a).n;
  const method = u => u.apple_sub ? 'apple' : u.google_sub && u.password_hash ? 'both' : u.google_sub ? 'google' : u.password_hash ? 'password' : 'device';
  const users = db.prepare(`SELECT u.id, u.name, u.email, u.password_hash, u.google_sub, u.apple_sub, u.created_at, u.last_seen, u.skin, u.plus, u.platform,
      u.endless_next - 1 AS endless, u.endless_stars,
      COALESCE(c.levels, 0) AS levels, COALESCE(c.stars, 0) AS stars, COALESCE(c.top, 0) AS top,
      (SELECT COUNT(*) FROM daily WHERE user_id = u.id) AS daily
    FROM users u LEFT JOIN (SELECT user_id, COUNT(*) AS levels, SUM(stars) AS stars, MAX(level) AS top FROM campaign GROUP BY user_id) c ON c.user_id = u.id`).all();
  const player = u => ({ name: u.name, plus: !!u.plus, method: method(u), createdAt: u.created_at, lastSeen: u.last_seen, top: u.top, levels: u.levels, stars: u.stars, endless: u.endless, daily: u.daily, platform: u.platform || null });

  // Activity per day (game time zone), last 14 days.
  const days = [];
  for (let i = 13; i >= 0; i--) days.push({ date: G.today(TZ, new Date(now - i * 864e5)), newUsers: 0, newGuests: 0, players: 0, daily: 0 });
  const byDate = Object.fromEntries(days.map(d => [d.date, d]));
  const dayOf = t => byDate[G.today(TZ, new Date(t))];
  const from = since(15);
  for (const r of db.prepare('SELECT created_at AS t FROM users WHERE created_at > ?').all(from)) { const d = dayOf(r.t); if (d) d.newUsers++; }
  for (const r of db.prepare('SELECT first_seen AS t FROM guests WHERE first_seen > ? AND user_id IS NULL').all(from)) { const d = dayOf(r.t); if (d) d.newGuests++; }
  const active = {};
  for (const r of db.prepare(`SELECT user_id AS u, updated_at AS t FROM campaign WHERE updated_at > ?1
      UNION ALL SELECT user_id, updated_at FROM daily WHERE updated_at > ?1 UNION ALL SELECT user_id, updated_at FROM endless WHERE updated_at > ?1`).all(from)) {
    const d = dayOf(r.t); if (d) (active[d.date] = active[d.date] || new Set()).add(r.u);
  }
  for (const d of days) { d.players = active[d.date] ? active[d.date].size : 0; d.daily = n('SELECT COUNT(*) AS n FROM daily WHERE date = ?', d.date); d.ads = 0; d.adsSim = 0; }
  for (const r of db.prepare("SELECT t, kind FROM ad_events WHERE t > ? AND kind IN ('viewed', 'sim')").all(from)) { const d = dayOf(r.t); if (d) d[r.kind === 'viewed' ? 'ads' : 'adsSim']++; }
  // Ads for hints: per kind for 24 h / 7 / 30 days / all time.
  const ads = Object.fromEntries(AD_KINDS.map(k => [k, [1, 7, 30, 36500].map(dd => n('SELECT COUNT(*) AS n FROM ad_events WHERE kind = ? AND t > ?', k, since(dd)))]));
  ads.players = [1, 7, 30, 36500].map(dd => n("SELECT COUNT(DISTINCT pid) AS n FROM ad_events WHERE kind IN ('viewed', 'sim') AND t > ?", since(dd)));

  // How many signed-in players solved each level, and how far guests got.
  const solvedBy = Object.fromEntries(db.prepare('SELECT level, COUNT(*) AS c FROM campaign GROUP BY level').all().map(r => [r.level, r.c]));
  const levels = LEVELS.map((lv, i) => ({ level: i + 1, players: solvedBy[i + 1] || 0 }));
  // Difficulty per level from plays: how many started and solved it, and how hard the first solve was.
  const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const byLevel = {};
  for (const r of db.prepare('SELECT * FROM plays WHERE first_seen >= ?').all(playsFrom)) (byLevel[r.level] = byLevel[r.level] || []).push(r);
  const difficulty = LEVELS.map((lv, i) => {
    const rows = byLevel[i + 1] || [], solved = rows.filter(r => r.solved_at);
    const avg = f => (solved.length ? solved.reduce((a, r) => a + f(r), 0) / solved.length : null);
    return {
      level: i + 1, opt: lv.opt, started: rows.length, solved: solved.length,
      solveRate: rows.length ? solved.length / rows.length : null,
      medianTimeS: solved.length ? Math.round(median(solved.map(r => r.time_ms)) / 1000) : null,
      attempts: avg(r => r.attempts), hints: avg(r => r.hints), extraMoves: avg(r => Math.max(0, r.moves - lv.opt)),
      perfect: solved.length ? solved.filter(r => r.moves <= lv.opt).length / solved.length : null,
    };
  });
  const guestLevels = db.prepare('SELECT levels, COUNT(*) AS c FROM guests WHERE user_id IS NULL GROUP BY levels ORDER BY levels').all().map(r => ({ levels: r.levels, guests: r.c }));
  const count = (rows, key) => Object.entries(rows.reduce((m, r) => { const k = key(r) || '?'; m[k] = (m[k] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const guestRows = db.prepare('SELECT lang FROM guests WHERE user_id IS NULL').all();

  return {
    now, today: G.today(TZ), levelCount: LEVELS.length,
    online: { users: users.filter(u => u.last_seen > now - ONLINE).length, guests: n('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL AND last_seen > ?', now - ONLINE) },
    totals: {
      users: users.length,
      guests: n('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL'),
      // People who played as a guest first and then made an account. A guest ID is linked on every
      // sign-in (each browser, phone and app install has its own), so counting linked IDs counted
      // devices of signed-in players, not sign-ups (72 against 8 accounts).
      converted: n('SELECT COUNT(DISTINCT g.user_id) AS n FROM guests g JOIN users u ON u.id = g.user_id WHERE g.first_seen <= u.created_at'),
      linked: n('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NOT NULL'),
      campaign: n('SELECT COUNT(*) AS n FROM campaign'), daily: n('SELECT COUNT(*) AS n FROM daily'), endless: n('SELECT COUNT(*) AS n FROM endless'),
      guestVisits: n('SELECT COALESCE(SUM(visits), 0) AS n FROM guests'),
      plus: users.filter(u => u.plus).length,
    },
    windows: [1, 7, 30].map(d => ({
      days: d,
      activeUsers: users.filter(u => u.last_seen > since(d)).length,
      newUsers: users.filter(u => u.created_at > since(d)).length,
      activeGuests: n('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL AND last_seen > ?', since(d)),
      newGuests: n('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL AND first_seen > ?', since(d)),
    })),
    days, levels, guestLevels, difficulty, ads,
    top: users.filter(u => u.levels || u.endless || u.daily)
      .sort((a, b) => b.top - a.top || b.stars - a.stars || b.endless - a.endless || b.daily - a.daily).slice(0, 20).map(player),
    methods: count(users, method), skins: count(users, u => u.skin || 'classic'), langs: count(guestRows, r => r.lang),
    recentUsers: [...users].sort((a, b) => b.created_at - a.created_at).slice(0, 15).map(player),
    allUsers: [...users].sort((a, b) => (b.last_seen || 0) - (a.last_seen || 0)).map(player),
    // Everyone who ever played: every guest ID (with or without an account later) plus accounts
    // made without ever playing as a guest on that device.
    everyone: n('SELECT COUNT(*) AS n FROM guests') + n('SELECT COUNT(*) AS n FROM users WHERE id NOT IN (SELECT user_id FROM guests WHERE user_id IS NOT NULL)'),
    // Players and guests per platform (last known), active in 24 h / 7 / 30 days and all time.
    platforms: [...PLATFORMS, null].map(pf => {
      const is = pf ? 'platform = ?' : 'platform IS NULL', a = pf ? [pf] : [];
      return {
        platform: pf,
        users: [1, 7, 30, 36500].map(d => n(`SELECT COUNT(*) AS n FROM users WHERE ${is} AND last_seen > ?`, ...a, since(d))),
        guests: [1, 7, 30, 36500].map(d => n(`SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL AND ${is} AND last_seen > ?`, ...a, since(d))),
      };
    }),
    // Ads for hints per platform: each kind in the last 30 days and all time.
    adsByPlatform: [...PLATFORMS, null].map(pf => {
      const is = pf ? 'platform = ?' : 'platform IS NULL', a = pf ? [pf] : [];
      return { platform: pf, ...Object.fromEntries(AD_KINDS.map(k => [k, [30, 36500].map(d => n(`SELECT COUNT(*) AS n FROM ad_events WHERE kind = ? AND ${is} AND t > ?`, k, ...a, since(d)))])) };
    }),
    recentGuests: db.prepare(`SELECT name, lang, first_seen AS firstSeen, last_seen AS lastSeen, visits, levels, stars, endless, daily
      FROM guests WHERE user_id IS NULL ORDER BY last_seen DESC LIMIT 15`).all(),
    funnel: funnelStats(),
  };
}
// New players' path for /admin: new guests grouped by the local day of the first visit, platform,
// source and bot flag, with how many reached each step. /admin filters and adds these up.
function funnelStats() {
  const has = (step, extra = '') => `SUM(EXISTS (SELECT 1 FROM journey_steps s WHERE s.gid = j.gid AND s.step = '${step}'${extra}))`;
  return db.prepare(`SELECT j.first_day AS day, j.platform, j.src, j.campaign, j.ref, j.bot, COUNT(*) AS open,
      ${has('move')} AS move, ${has('solve1')} AS solve1, ${has('solve3')} AS solve3, ${has('daily')} AS daily, ${has('signup')} AS signup,
      ${has('return', " AND s.day = date(j.first_day, '+1 day')")} AS returnNext, ${has('return')} AS returnLater
    FROM journeys j GROUP BY j.first_day, j.platform, j.src, j.campaign, j.ref, j.bot ORDER BY j.first_day`).all();
}

// --- routes ----------------------------------------------------------------
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '');
  if (req.method === 'OPTIONS') return send(res, 204);
  if (req.method === 'GET' && p === '/api/health') return send(res, 200, { ok: true, today: G.today(TZ) });
  // A guest reports its progress (fire-and-forget from the game).
  if (req.method === 'POST' && p === '/api/guest') {
    if (limited(req, 'guest', 60, 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const b = await readJson(req);
    if (typeof b.id !== 'string' || !GUEST_ID.test(b.id)) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    const num = v => Math.max(0, Math.min(100000, Math.floor(Number(v) || 0)));
    const name = String(b.name || '').slice(0, 40), lang = ['hr', 'en', 'it', 'de'].includes(b.lang) ? b.lang : null, now = Date.now();
    const old = db.prepare('SELECT last_seen FROM guests WHERE id = ?').get(b.id);
    if (!old) {
      db.prepare('INSERT INTO guests (id, name, lang, first_seen, last_seen, levels, stars, endless, daily, platform) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(b.id, name, lang, now, now, num(b.levels), num(b.stars), num(b.endless), num(b.daily), platformOf(req));
    } else {
      // A new visit = back after at least 30 minutes away.
      db.prepare(`UPDATE guests SET name = ?, lang = ?, last_seen = ?, visits = visits + ?,
        levels = MAX(levels, ?), stars = MAX(stars, ?), endless = MAX(endless, ?), daily = MAX(daily, ?), platform = COALESCE(?, platform) WHERE id = ?`)
        .run(name, lang, now, now - old.last_seen > 30 * 60e3 ? 1 : 0, num(b.levels), num(b.stars), num(b.endless), num(b.daily), platformOf(req), b.id);
    }
    return send(res, 200, { ok: true });
  }

  // A step on a new player's path (fire-and-forget from the game, at most once per guest and step).
  // 'open' starts the path and keeps the source of the first visit; later steps need it.
  if (req.method === 'POST' && p === '/api/funnel') {
    if (limited(req, 'funnel', 60, 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const b = await readJson(req);
    if (typeof b.gid !== 'string' || !GUEST_ID.test(b.gid) || !STEPS.includes(b.step) || !validDay(b.day)) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    const now = Date.now();
    if (b.step === 'open') {
      const bot = b.bot === true || isBotUA(req.headers['user-agent']) ? 1 : 0;
      db.prepare(`INSERT OR IGNORE INTO journeys (gid, first_seen, first_day, platform, src, campaign, ref, bot) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(b.gid, now, b.day, platformOf(req), cleanTag(b.src), cleanTag(b.campaign), cleanDomain(b.ref), bot);
    } else {
      const j = db.prepare('SELECT first_day FROM journeys WHERE gid = ?').get(b.gid);
      if (!j) return send(res, 409, { error: 'Neispravan zahtjev.', code: 'bad_request' });
      if (b.step === 'return' && !(b.day > j.first_day)) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    }
    db.prepare('INSERT OR IGNORE INTO journey_steps (gid, step, t, day) VALUES (?, ?, ?, ?)').run(b.gid, b.step, now, b.day);
    return send(res, 200, { ok: true });
  }

  // How a level is played (fire-and-forget from the game): kind 'start' on every start or restart,
  // 'solve' on a win. Only the first solve is kept.
  if (req.method === 'POST' && p === '/api/play') {
    if (limited(req, 'play', 120, 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const b = await readJson(req), u = userFrom(req);
    const pid = u ? 'u' + u.id : typeof b.guest === 'string' && GUEST_ID.test(b.guest) ? 'g' + b.guest : null;
    const level = Number(b.level);
    if (!pid || !Number.isInteger(level) || level < 1 || level > LEVELS.length || !['start', 'solve'].includes(b.kind)) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    const num = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v) || 0)));
    db.prepare('INSERT OR IGNORE INTO plays (pid, level, first_seen) VALUES (?, ?, ?)').run(pid, level, Date.now());
    if (b.kind === 'start') db.prepare('UPDATE plays SET attempts = attempts + 1 WHERE pid = ? AND level = ? AND solved_at IS NULL').run(pid, level); // attempts until the first solve
    else db.prepare('UPDATE plays SET solved_at = ?, time_ms = ?, moves = ?, hints = ? WHERE pid = ? AND level = ? AND solved_at IS NULL')
      .run(Date.now(), num(b.timeMs, 6 * 3600e3), num(b.moves, 1000), num(b.hints, 100), pid, level);
    return send(res, 200, { ok: true });
  }

  // An ad event from the hint shop (fire-and-forget).
  if (req.method === 'POST' && p === '/api/ad') {
    if (limited(req, 'ad', 60, 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const b = await readJson(req), u = userFrom(req);
    if (!AD_KINDS.includes(b.kind)) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    const pid = u ? 'u' + u.id : typeof b.guest === 'string' && GUEST_ID.test(b.guest) ? 'g' + b.guest : null;
    db.prepare('INSERT INTO ad_events (t, kind, pid, platform) VALUES (?, ?, ?, ?)').run(Date.now(), b.kind, pid, platformOf(req));
    return send(res, 200, { ok: true });
  }

  if (req.method === 'GET' && p === '/api/stats') {
    const today = G.today(TZ);
    return send(res, 200, {
      players: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      // Everyone who has played: accounts plus guests without one who solved at least one puzzle (a
      // guest is stored as soon as the game opens, so opening it alone does not count).
      played: db.prepare(`SELECT (SELECT COUNT(*) FROM users)
        + (SELECT COUNT(*) FROM guests WHERE user_id IS NULL AND (levels > 0 OR endless > 0 OR daily > 0)) AS n`).get().n,
      guests: db.prepare('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL').get().n,
      activeWeek: db.prepare('SELECT COUNT(*) AS n FROM guests WHERE user_id IS NULL AND last_seen > ?').get(Date.now() - 7 * 864e5).n,
      dailyToday: db.prepare('SELECT COUNT(*) AS n FROM daily WHERE date = ?').get(today).n,
      // Playing right now: signed-in players and guests seen in the last 15 minutes.
      online: db.prepare('SELECT (SELECT COUNT(*) FROM users WHERE last_seen > ?1) + (SELECT COUNT(*) FROM guests WHERE user_id IS NULL AND last_seen > ?1) AS n').get(Date.now() - 15 * 60e3).n,
      solved: db.prepare('SELECT (SELECT COUNT(*) FROM campaign) + (SELECT COUNT(*) FROM daily) + (SELECT COUNT(*) FROM endless) AS n').get().n,
      today,
    });
  }

  // Admin page (web/admin/): sign in, sign out, statistics.
  if (req.method === 'POST' && p === '/api/admin/login') {
    if (limited(req, 'admin', 10, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    const { user, password } = await readJson(req);
    const a = db.prepare('SELECT * FROM admins WHERE name = ?').get(String(user || '').trim());
    if (!a || !checkPassword(password, a.password_hash)) return send(res, 401, { error: 'Pogrešno ime ili lozinka.', code: 'bad_login' });
    db.prepare('DELETE FROM admin_sessions WHERE created_at < ?').run(Date.now() - ADMIN_DAYS * 864e5);
    const token = crypto.randomBytes(24).toString('base64url');
    db.prepare('INSERT INTO admin_sessions (token_hash, admin, created_at) VALUES (?, ?, ?)').run(sha(token), a.name, Date.now());
    return send(res, 200, { name: a.name, token });
  }
  if (req.method === 'POST' && p === '/api/admin/logout') {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
    if (m) db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(sha(m[1]));
    return send(res, 200, { ok: true });
  }
  if (req.method === 'GET' && p === '/api/admin/stats') {
    const admin = adminFrom(req);
    if (!admin) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
    return send(res, 200, { admin, since, ...adminStats(since) });
  }

  if (req.method === 'GET' && p === '/api/config') return send(res, 200, { googleClientId: GOOGLE_CLIENT_ID || null, googleIos: GOOGLE_IOS_CLIENT_IDS.length > 0, passwordReset: !!mail.config(), pushKey: push.vapidKeys().publicKey, remindHour: REMIND_HOUR, appleWeb: APPLE_SERVICE_ID || null });

  // Daily reminder: subscribe, unsubscribe, and tell the server today's puzzle is solved.
  if (req.method === 'POST' && p.startsWith('/api/push/')) {
    if (limited(req, 'push', 30, 15 * 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const b = await readJson(req), u = userFrom(req);
    const endpoint = String((b.sub && b.sub.endpoint) || b.endpoint || '');
    if (!push.validEndpoint(endpoint)) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    if (p === '/api/push/subscribe') {
      const k = (b.sub && b.sub.keys) || {};
      if (!/^[A-Za-z0-9_-]{80,100}$/.test(k.p256dh || '') || !/^[A-Za-z0-9_-]{16,32}$/.test(k.auth || '')) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
      const guest = !u && typeof b.guest === 'string' && GUEST_ID.test(b.guest) ? b.guest : null;
      const lang = ['hr', 'en', 'it', 'de'].includes(b.lang) ? b.lang : 'hr';
      db.prepare(`INSERT INTO push_subs (endpoint, p256dh, auth, user_id, guest, lang, last_solved, streak, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_id = excluded.user_id, guest = excluded.guest, lang = excluded.lang`)
        .run(endpoint, k.p256dh, k.auth, u ? u.id : null, guest, lang, /^\d{4}-\d{2}-\d{2}$/.test(b.solved || '') ? b.solved : null, Math.max(0, Math.min(9999, Number(b.streak) || 0)), Date.now());
    } else if (p === '/api/push/unsubscribe') {
      db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint);
    } else if (p === '/api/push/solved') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.date || '')) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
      db.prepare('UPDATE push_subs SET last_solved = ?, streak = ? WHERE endpoint = ?').run(b.date, Math.max(0, Math.min(9999, Number(b.streak) || 0)), endpoint);
    } else return send(res, 404, { error: 'Nema te adrese.', code: 'not_found' });
    return send(res, 200, { ok: true });
  }

  // Forgotten password: e-mails a one-time link. The answer is the same whether or not the
  // account exists, so nobody can use it to find out who plays.
  if (req.method === 'POST' && p === '/api/forgot') {
    if (!mail.config()) return send(res, 503, { error: 'Slanje e-maila nije postavljeno.', code: 'reset_off' });
    if (limited(req, 'forgot', 5, 3600e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj kasnije.', code: 'too_many' });
    const { login, lang } = await readJson(req);
    const l = String(login || '').trim();
    const u = l.includes('@') ? db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail(l)) : db.prepare('SELECT * FROM users WHERE name = ?').get(l);
    if (u && u.email) {
      const recent = db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?').get(u.id, Date.now() - RESET_MS).n;
      if (recent < 3) {
        const token = crypto.randomBytes(24).toString('base64url');
        db.prepare('DELETE FROM password_resets WHERE created_at < ?').run(Date.now() - RESET_MS);
        db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at) VALUES (?, ?, ?)').run(sha(token), u.id, Date.now());
        const [subject, text] = RESET_MAIL[lang] || RESET_MAIL.hr;
        const link = `${PUBLIC_URL}/igra.html#reset=${token}`;
        mail.sendMail({ to: u.email, subject, text: text.replace('{name}', u.name).replace('{link}', link) })
          .catch(e => console.error('Reset e-mail failed:', e.message));
      }
    }
    return send(res, 200, { ok: true });
  }
  // Sets the new password from a reset link, signs out every device and signs in this one.
  if (req.method === 'POST' && p === '/api/reset') {
    if (limited(req, 'login', 20, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    const { token, password } = await readJson(req);
    const r = typeof token === 'string' && db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha(token));
    if (!r || r.created_at < Date.now() - RESET_MS) return send(res, 400, { error: 'Poveznica je istekla ili je već iskorištena. Zatraži novu.', code: 'reset_expired' });
    if (!validPassword(password)) return send(res, 400, { error: PW_ERR, code: 'password_short' });
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(r.user_id);
    if (!u) return send(res, 400, { error: 'Poveznica je istekla ili je već iskorištena. Zatraži novu.', code: 'reset_expired' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), u.id);
    db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    return send(res, 200, { name: u.name, token: newSession(u.id) });
  }

  // New account: nickname + password, e-mail optional (then it can be used to sign in too).
  if (req.method === 'POST' && p === '/api/register') {
    if (limited(req, 'reg', 10, 3600e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj kasnije.', code: 'too_many' });
    const { name, password, email, guest } = await readJson(req);
    const n = String(name || '').trim().replace(/\s+/g, ' ');
    if (!NAME_RE.test(n)) return send(res, 400, { error: 'Korisničko ime mora imati 2–16 znakova: slova, brojke, razmak, _ . -', code: 'name_invalid' });
    if (!validPassword(password)) return send(res, 400, { error: PW_ERR, code: 'password_short' });
    const e = cleanEmail(email);
    if (e && !EMAIL_RE.test(e)) return send(res, 400, { error: 'E-mail adresa nije ispravna.', code: 'email_invalid' });
    if (db.prepare('SELECT 1 FROM users WHERE name = ?').get(n)) return send(res, 409, { error: 'To korisničko ime je zauzeto.', code: 'name_taken' });
    if (e && db.prepare('SELECT 1 FROM users WHERE email = ?').get(e)) return send(res, 409, { error: 'Taj e-mail već ima račun. Prijavi se.', code: 'email_taken' });
    const id = createUser(n, { email: e || null, password_hash: hashPassword(password) });
    linkGuest(guest, id); journeySignup(guest);
    return send(res, 201, { name: n, token: newSession(id) });
  }

  // Sign in with username or e-mail and password.
  if (req.method === 'POST' && p === '/api/login') {
    if (limited(req, 'login', 20, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    const { login, password, guest } = await readJson(req);
    const l = String(login || '').trim();
    const u = l.includes('@') ? db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail(l)) : db.prepare('SELECT * FROM users WHERE name = ?').get(l);
    if (!u || !checkPassword(password, u.password_hash)) return send(res, 401, { error: 'Pogrešno korisničko ime, e-mail ili lozinka.', code: 'bad_login' });
    linkGuest(guest, u.id);
    return send(res, 200, { name: u.name, token: newSession(u.id) });
  }

  // Google: signs in, creates an account, or (when already signed in) links Google to this account.
  if (req.method === 'POST' && p === '/api/google') {
    if (!googleAuds().length) return send(res, 503, { error: 'Prijava s Googleom nije postavljena.', code: 'google_off' });
    if (limited(req, 'login', 20, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    const { credential, guest } = await readJson(req);
    const g = await verifyGoogle(credential);
    if (!g) return send(res, 401, { error: 'Google prijava nije uspjela.', code: 'google_failed' });
    return socialSignIn(req, res, 'google_sub', g.sub, g.email_verified ? cleanEmail(g.email) : '', g.given_name || g.name, guest, { taken: 'google_taken' });
  }
  // Sign in with Apple (iOS app). Apple gives the name only on the very first sign-in, so the app sends it along.
  // Apple's web sign-in (Android app) returns here (form_post): the token is checked and kept for
  // a few minutes under `state`, and the browser goes back to the app, which then sends its secret
  // to /api/apple ({verifier}). The token itself never passes through the app link.
  if (req.method === 'POST' && p === '/api/apple/callback') {
    if (limited(req, 'apple', 20, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    let form;
    try { form = await readForm(req); } catch (e) { return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' }); }
    const state = /^[A-Za-z0-9_-]{43}$/.test(form.state || '') ? form.state : '';
    const back = q => { res.writeHead(303, { Location: `${APP_SCHEME}://apple?${new URLSearchParams(q)}`, 'Cache-Control': 'no-store' }); res.end(); };
    if (!state) return send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' });
    if (form.error) return back({ state, error: form.error === 'user_cancelled_authorize' ? 'cancel' : 'failed' });
    const a = APPLE_SERVICE_ID ? await verifyApple(form.id_token, [APPLE_SERVICE_ID]) : null;
    if (!a) return back({ state, error: 'failed' });
    let name = '';
    try { const n = JSON.parse(form.user || '{}').name || {}; name = [n.firstName, n.lastName].filter(Boolean).join(' '); } catch (e) {}
    const now = Date.now();
    for (const [k, v] of applePending) if (now - v.at > 10 * 60e3) applePending.delete(k);
    if (applePending.size < 1000) applePending.set(state, { a, code: form.code || '', name, at: now });
    return back({ state });
  }

  if (req.method === 'POST' && p === '/api/apple') {
    if (limited(req, 'apple', 20, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    let { identityToken, code, name, guest, verifier } = await readJson(req);
    let a;
    if (verifier !== undefined) { // web sign-in finished in /api/apple/callback
      const key = crypto.createHash('sha256').update(String(verifier)).digest('base64url');
      const w = applePending.get(key);
      applePending.delete(key);
      a = w && Date.now() - w.at <= 10 * 60e3 ? w.a : null;
      if (a) { code = w.code; name = w.name; }
    } else a = await verifyApple(identityToken);
    if (!a) return send(res, 401, { error: 'Prijava s Appleom nije uspjela.', code: 'apple_failed' });
    const verified = a.email_verified === true || a.email_verified === 'true';
    socialSignIn(req, res, 'apple_sub', a.sub, verified ? cleanEmail(a.email) : '', String(name || '').slice(0, 40), guest, { taken: 'apple_taken' });
    // The one-time code becomes a refresh token, kept only to revoke the sign-in on account deletion.
    if (typeof code === 'string' && code.length < 1000) {
      appleAuth.exchange(code, a.aud).then(rt => { if (rt) db.prepare('UPDATE users SET apple_refresh = ? WHERE apple_sub = ?').run(a.aud + ' ' + rt, a.sub); })
        .catch(e => console.error('Apple code exchange failed:', e.message));
    }
    return;
  }

  if (req.method === 'POST' && p === '/api/logout') {
    const m = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.headers.authorization || '');
    if (m) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(m[1]));
    return send(res, 200, { ok: true });
  }

  // Account settings: add or change password and e-mail. Changing an existing password needs the current one.
  if (req.method === 'POST' && p === '/api/account') {
    const u = userFrom(req);
    if (!u) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    if (limited(req, 'account', 30, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    const { password, currentPassword, email, name, skin } = await readJson(req);
    if (skin !== undefined) {
      const sk = SKINS.find(x => x.id === skin);
      if (!sk) return send(res, 400, { error: 'Nepoznat izgled.', code: 'skin_unknown' });
      if (sk.level && !db.prepare('SELECT 1 FROM campaign WHERE user_id = ? AND level = ?').get(u.id, sk.level)) return send(res, 403, { error: 'Taj izgled još nije otključan.', code: 'skin_locked' });
      db.prepare('UPDATE users SET skin = ? WHERE id = ?').run(sk.id, u.id);
    }
    if (name !== undefined) {
      const n = String(name || '').trim().replace(/\s+/g, ' ');
      if (!NAME_RE.test(n)) return send(res, 400, { error: 'Korisničko ime mora imati 2–16 znakova: slova, brojke, razmak, _ . -', code: 'name_invalid' });
      if (db.prepare('SELECT 1 FROM users WHERE name = ? AND id <> ?').get(n, u.id)) return send(res, 409, { error: 'To korisničko ime je zauzeto.', code: 'name_taken' });
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run(n, u.id);
    }
    if (password !== undefined) {
      if (!validPassword(password)) return send(res, 400, { error: PW_ERR, code: 'password_short' });
      if (u.password_hash && !checkPassword(currentPassword, u.password_hash)) return send(res, 401, { error: 'Trenutna lozinka nije točna.', code: 'current_password' });
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), u.id);
    }
    if (email !== undefined) {
      const e = cleanEmail(email);
      if (e && !EMAIL_RE.test(e)) return send(res, 400, { error: 'E-mail adresa nije ispravna.', code: 'email_invalid' });
      if (e && db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(e, u.id)) return send(res, 409, { error: 'Taj e-mail već koristi drugi račun.', code: 'email_in_use' });
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(e || null, u.id);
    }
    return send(res, 200, profile(db.prepare('SELECT * FROM users WHERE id = ?').get(u.id)));
  }

  // Delete the account (required for apps in the App Store): with the password, or by typing
  // the username for accounts without one (Google or device only).
  if (req.method === 'POST' && p === '/api/account/delete') {
    const u = userFrom(req);
    if (!u) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    if (limited(req, 'account', 30, 15 * 60e3)) return send(res, 429, { error: 'Previše pokušaja, pokušaj za 15 minuta.', code: 'too_many_15' });
    const { password, confirm } = await readJson(req);
    if (u.password_hash ? !checkPassword(password, u.password_hash) : String(confirm || '').trim() !== u.name)
      return send(res, 401, { error: u.password_hash ? 'Trenutna lozinka nije točna.' : 'Upiši svoje korisničko ime.', code: u.password_hash ? 'current_password' : 'confirm_name' });
    deleteUser(u.id);
    return send(res, 200, { ok: true });
  }

  // Topple Plus: the iOS app sends the App Store's signed transaction (jws), the Android app its
  // Google Play purchase token (play.token, checked with Google); the account gets the badge.
  if (req.method === 'POST' && p === '/api/plus') {
    const u = userFrom(req);
    if (!u) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    if (limited(req, 'plus', 30, 15 * 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const { jws, play } = await readJson(req);
    let txId, revoked = false;
    if (play) {
      const token = String(play.token || '');
      let r = null;
      try { if (token && token.length < 4096) r = await playCheck.verifyPurchase(ANDROID_PACKAGE, PLUS_PRODUCT, token); } catch (e) {
        console.error('Google Play check failed:', e.message);
        return send(res, 502, { error: 'Kupnja nije potvrđena.', code: 'plus_invalid' });
      }
      if (!r || r.off || r.state === 'pending') return send(res, 400, { error: 'Kupnja nije potvrđena.', code: 'plus_invalid' });
      txId = 'gp:' + (r.orderId || crypto.createHash('sha256').update(token).digest('hex').slice(0, 32));
      revoked = r.state === 'canceled';
    } else {
      const tx = plusCheck.verifyTransaction(jws);
      if (!tx || tx.productId !== PLUS_PRODUCT || !APPLE_AUDS.includes(tx.bundleId)) return send(res, 400, { error: 'Kupnja nije potvrđena.', code: 'plus_invalid' });
      txId = String(tx.originalTransactionId || tx.transactionId);
      revoked = !!tx.revocationDate;
    }
    if (revoked) {
      db.prepare('UPDATE users SET plus = 0 WHERE plus_tx = ?').run(txId);
      return send(res, 200, { plus: false });
    }
    const others = db.prepare('SELECT COUNT(*) AS n FROM users WHERE plus_tx = ? AND id <> ?').get(txId, u.id).n;
    if (others >= PLUS_SHARE) return send(res, 409, { error: 'Ova kupnja je već na previše računa.', code: 'plus_shared' });
    db.prepare('UPDATE users SET plus = 1, plus_tx = ? WHERE id = ?').run(txId, u.id);
    return send(res, 200, { plus: true });
  }

  if (req.method === 'GET' && p === '/api/me') {
    const u = userFrom(req);
    return u ? send(res, 200, profile(u)) : send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
  }

  if (req.method === 'POST' && p === '/api/score') {
    const u = userFrom(req);
    if (!u) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    if (limited(req, 'score', 120, 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
    const { mode, level, date, n, moves, timeMs } = await readJson(req);
    const now = Date.now(), t = Math.max(0, Math.min(Number(timeMs) || 0, 864e5));
    let key;
    if (mode === 'campaign') key = Number(level);
    else if (mode === 'daily') { if (!validDate(date)) return send(res, 400, { error: 'Dnevna zagonetka je istekla.', code: 'daily_expired' }); key = date; }
    else if (mode === 'endless') {
      key = Number(n);
      if (!Number.isInteger(key) || key < 1 || key > u.endless_next) return send(res, 400, { error: 'Prvo riješi prethodne zagonetke.', code: 'endless_order' });
    } else return send(res, 400, { error: 'Nepoznat način igre.', code: 'bad_mode' });
    const lv = puzzle(mode, key);
    if (!lv) return send(res, 404, { error: 'Nema te zagonetke.', code: 'no_puzzle' });
    if (!replay(lv, moves) && !(mode === 'campaign' && (RETIRED[key] || []).some(old => replay(old, moves)))) return send(res, 422, { error: 'Rješenje nije ispravno.', code: 'bad_solution' });
    const m = moves.length, stars = starsFor(m, lv.opt);
    if (mode === 'campaign') {
      db.prepare(`INSERT INTO campaign (user_id, level, stars, moves, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_id, level) DO UPDATE SET stars = MAX(stars, excluded.stars), moves = MIN(moves, excluded.moves), updated_at = excluded.updated_at`)
        .run(u.id, key, stars, m, now);
    } else if (mode === 'daily') {
      db.prepare(`INSERT INTO daily (user_id, date, moves, time_ms, stars, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (user_id, date) DO UPDATE SET moves = excluded.moves, time_ms = excluded.time_ms, stars = excluded.stars, updated_at = excluded.updated_at
        WHERE excluded.moves < daily.moves OR (excluded.moves = daily.moves AND excluded.time_ms < daily.time_ms)`)
        .run(u.id, key, m, t, stars, now);
    } else {
      const prev = db.prepare('SELECT stars FROM endless WHERE user_id = ? AND n = ?').get(u.id, key);
      const gain = Math.max(0, stars - (prev ? prev.stars : 0));
      db.prepare(`INSERT INTO endless (user_id, n, stars, moves, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (user_id, n) DO UPDATE SET stars = MAX(stars, excluded.stars), moves = MIN(moves, excluded.moves), updated_at = excluded.updated_at`)
        .run(u.id, key, stars, m, now);
      db.prepare('UPDATE users SET endless_stars = endless_stars + ?, endless_next = MAX(endless_next, ?) WHERE id = ?').run(gain, key + 1, u.id);
    }
    const lb = board(mode, mode === 'daily' ? key : null, u);
    return send(res, 200, { ok: true, moves: m, stars, mine: lb.mine });
  }

  if (req.method === 'GET' && p === '/api/leaderboard') {
    const mode = url.searchParams.get('mode') || 'daily';
    if (!['daily', 'endless', 'campaign'].includes(mode)) return send(res, 400, { error: 'Nepoznat način igre.', code: 'bad_mode' });
    const date = mode === 'daily' ? (url.searchParams.get('date') || G.today(TZ)) : null;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, { error: 'Neispravan datum.', code: 'bad_date' });
    const me = userFrom(req);
    if (url.searchParams.get('friends') === '1' && !me) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    return send(res, 200, board(mode, date, me, url.searchParams.get('friends') === '1' ? friendIds(me) : null));
  }

  // Friends: list, add or remove by username.
  if (p === '/api/friends' && (req.method === 'GET' || req.method === 'POST')) {
    const u = userFrom(req);
    if (!u) return send(res, 401, { error: 'Nisi prijavljen.', code: 'not_signed_in' });
    if (req.method === 'POST') {
      if (limited(req, 'friends', 60, 15 * 60e3)) return send(res, 429, { error: 'Previše zahtjeva.', code: 'too_many' });
      const { add, remove } = await readJson(req);
      if (add !== undefined) {
        const f = db.prepare('SELECT id, name FROM users WHERE name = ?').get(String(add || '').trim().replace(/\s+/g, ' '));
        if (!f) return send(res, 404, { error: 'Nema igrača s tim korisničkim imenom.', code: 'friend_unknown' });
        if (f.id === u.id) return send(res, 400, { error: 'Sebe ne možeš dodati.', code: 'friend_self' });
        if (db.prepare('SELECT COUNT(*) AS n FROM friends WHERE user_id = ?').get(u.id).n >= MAX_FRIENDS) return send(res, 400, { error: 'Imaš najviše prijatelja.', code: 'friend_max' });
        db.prepare('INSERT OR IGNORE INTO friends (user_id, friend_id, created_at) VALUES (?, ?, ?)').run(u.id, f.id, Date.now());
      }
      if (remove !== undefined) {
        const f = db.prepare('SELECT id FROM users WHERE name = ?').get(String(remove || ''));
        if (f) db.prepare('DELETE FROM friends WHERE user_id = ? AND friend_id = ?').run(u.id, f.id);
      }
    }
    const rows = db.prepare('SELECT u.name, u.plus FROM friends f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.name COLLATE NOCASE').all(u.id);
    return send(res, 200, { friends: rows.map(r => r.name), plus: rows.filter(r => r.plus).map(r => r.name) });
  }

  send(res, 404, { error: 'Nema te adrese.', code: 'not_found' });
}

const server = http.createServer((req, res) => {
  route(req, res).catch(e => { console.error(e); if (!res.headersSent) send(res, 400, { error: 'Neispravan zahtjev.', code: 'bad_request' }); });
});
// Listens on localhost only by default: nginx in front of it handles the public HTTPS traffic.
const HOST = process.env.HOST || '127.0.0.1';
if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`Topple API na http://${HOST}:${PORT}`));
  const remind = () => sendReminders().then(n => { if (n) console.log(`Podsjetnik poslan: ${n}`); }, e => console.error('Reminders:', e.message));
  setInterval(remind, 10 * 60e3).unref(); setTimeout(remind, 60e3).unref();
}
// Test hook: use local keys and client ID instead of Google's.
function setGoogleForTests(keys, clientId) { googleKey = async kid => keys[kid]; GOOGLE_CLIENT_ID = clientId; }
function setAppleForTests(keys, bundleId, serviceId = '') { appleKey = async kid => keys[kid]; APPLE_AUDS = [bundleId]; APPLE_SERVICE_ID = serviceId; }
module.exports = { server, sendReminders, deleteUser, replay, puzzle, db, setGoogleForTests, setAppleForTests, hashPassword, checkPassword, EMAIL_RE, cleanEmail, validPassword, isBotUA, cleanTag, cleanDomain, validDay, RETIRED };
