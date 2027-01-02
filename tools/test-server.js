// End-to-end test of server/server.js on a temporary database. Run: npm run test:server
const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'topple-')), 'test.db');
process.env.DB_PATH = dbFile;
const { server, setGoogleForTests, setAppleForTests, RETIRED } = require('../server/server.js');
const crypto = require('crypto');
const C = require('../web/core.js');
const G = require('../web/gen.js');
const LEVELS = require('../web/levels.js');
const PUZZLES = require('../web/puzzles.js');

// BFS that returns the optimal move list.
function solution(level) {
  const start = C.fromLevel(level.blocks);
  const seen = new Set([C.key(start)]);
  let frontier = [[start, []]];
  while (frontier.length) {
    const next = [];
    for (const [s, path] of frontier) for (const m of C.moves(s)) {
      const n = C.apply(s, m), k = C.key(n);
      if (seen.has(k)) continue;
      if (C.won(n, level.exit)) return [...path, m];
      seen.add(k); next.push([n, [...path, m]]);
    }
    frontier = next;
  }
}

// Solutions of the replaced boards, found before the server listens: a long search in between two
// requests outlasts the server's keep-alive and the next request meets a closed connection.
const RETIRED_KEYS = [5, 7, 8, 9, 21, 23, 24, 25, 26, 106, 116, 117, 118, 119, 120];
const retiredSolutions = RETIRED_KEYS.flatMap(k => RETIRED[k].map(old => [k, C.solvePath(C.fromLevel(old.blocks), old.exit, 3000000)]));

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, body, token) => {
    const res = await fetch(base + p, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const ok = (name) => console.log('ok   ' + name);

  let r = await call('/api/register', { name: 'Ana', password: 'tajna123', email: 'Ana@Example.com' });
  assert.strictEqual(r.status, 201); let ana = r.body.token; ok('register with password and e-mail');
  r = await call('/api/register', { name: 'ana', password: 'tajna123' }); assert.strictEqual(r.status, 409); ok('username unique, case-insensitive');
  r = await call('/api/register', { name: 'Ana2', password: 'tajna123', email: 'ana@example.com' }); assert.strictEqual(r.status, 409); ok('e-mail unique');
  r = await call('/api/register', { name: 'x', password: 'tajna123' }); assert.strictEqual(r.status, 400); ok('username validated');
  r = await call('/api/register', { name: 'Bez Lozinke' }); assert.strictEqual(r.status, 400); ok('password required');
  r = await call('/api/register', { name: 'Đuro Č', password: 'lozinka1' }); assert.strictEqual(r.status, 201); const duro = r.body.token; ok('Croatian letters allowed');
  r = await call('/api/me'); assert.strictEqual(r.status, 401); ok('auth required');

  r = await call('/api/login', { login: 'ana', password: 'tajna123' }); assert.strictEqual(r.status, 200); const ana2 = r.body.token;
  r = await call('/api/login', { login: 'ANA@example.com', password: 'tajna123' }); assert.strictEqual(r.status, 200);
  r = await call('/api/login', { login: 'Ana', password: 'kriva' }); assert.strictEqual(r.status, 401);
  ok('login by username or e-mail, wrong password rejected');
  r = await call('/api/me', null, ana2); assert.strictEqual(r.body.name, 'Ana'); assert.strictEqual(r.body.email, 'ana@example.com'); assert.strictEqual(r.body.hasPassword, true);
  r = await call('/api/logout', {}, ana2); r = await call('/api/me', null, ana2); assert.strictEqual(r.status, 401);
  r = await call('/api/me', null, ana); assert.strictEqual(r.status, 200); ok('sessions per device, logout ends only that one');

  r = await call('/api/account', { password: 'nova1234', currentPassword: 'kriva' }, ana); assert.strictEqual(r.status, 401);
  r = await call('/api/account', { password: 'nova1234', currentPassword: 'tajna123' }, ana); assert.strictEqual(r.status, 200);
  r = await call('/api/login', { login: 'Ana', password: 'nova1234' }); assert.strictEqual(r.status, 200);
  r = await call('/api/account', { email: 'duro@example.com' }, duro); assert.strictEqual(r.body.email, 'duro@example.com');
  r = await call('/api/account', { email: 'ana@example.com' }, duro); assert.strictEqual(r.status, 409);
  ok('account: change password (needs current one), set e-mail');

  // Google sign-in with a locally generated key standing in for Google's.
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  setGoogleForTests({ k1: publicKey }, 'test-client');
  const jwt = (claims, aud = 'test-client') => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud, exp: Date.now() / 1000 + 600, ...claims })).toString('base64url');
    return h + '.' + p + '.' + crypto.sign('RSA-SHA256', Buffer.from(h + '.' + p), privateKey).toString('base64url');
  };
  r = await call('/api/config'); assert.strictEqual(r.body.googleClientId, 'test-client');
  r = await call('/api/google', { credential: jwt({ sub: 'g1', email: 'mia@gmail.com', email_verified: true, given_name: 'Mia' }) });
  assert.strictEqual(r.status, 201); assert.strictEqual(r.body.name, 'Mia'); const mia = r.body.token;
  r = await call('/api/google', { credential: jwt({ sub: 'g1', email: 'mia@gmail.com', email_verified: true }) });
  assert.strictEqual(r.body.name, 'Mia'); assert.ok(r.body.token && !r.body.created);
  r = await call('/api/google', { credential: jwt({ sub: 'g2', email: 'x@gmail.com', email_verified: true, given_name: 'Mia' }) });
  assert.strictEqual(r.body.name, 'Mia2'); ok('Google: creates account, signs in again, unique name');
  r = await call('/api/google', { credential: jwt({ sub: 'g3', email: 'duro@example.com', email_verified: true }) });
  assert.strictEqual(r.body.name, 'Đuro Č'); ok('Google: verified e-mail joins the existing account');
  r = await call('/api/google', { credential: jwt({ sub: 'g4' }, 'other-client') }); assert.strictEqual(r.status, 401);
  r = await call('/api/google', { credential: jwt({ sub: 'g4' }).slice(0, -4) + 'AAAA' }); assert.strictEqual(r.status, 401);
  ok('Google: wrong audience or bad signature rejected');
  r = await call('/api/google', { credential: jwt({ sub: 'g5' }) }, ana); assert.strictEqual(r.body.linked, true);
  r = await call('/api/me', null, ana); assert.strictEqual(r.body.google, true);
  r = await call('/api/google', { credential: jwt({ sub: 'g1' }) }, ana); assert.strictEqual(r.status, 409);
  ok('Google: link to the signed-in account, not one owned by someone else');
  void mia;

  const sol1 = solution(LEVELS[0]);
  r = await call('/api/score', { mode: 'campaign', level: 1, moves: sol1 }, ana);
  assert.strictEqual(r.status, 200); assert.strictEqual(r.body.stars, 3); ok('campaign score accepted');
  r = await call('/api/score', { mode: 'campaign', level: 1, moves: sol1.slice(0, -1) }, ana);
  assert.strictEqual(r.status, 422); ok('unfinished solution rejected');
  r = await call('/api/score', { mode: 'campaign', level: 1, moves: [[0, 99]] }, ana);
  assert.strictEqual(r.status, 422); ok('illegal move rejected');
  r = await call('/api/score', { mode: 'campaign', level: 2, moves: [...solution(LEVELS[1]), [0, 1]] }, ana);
  assert.strictEqual(r.status, 422); ok('moves after the win rejected');

  r = await call('/api/score', { mode: 'endless', n: 2, moves: solution(PUZZLES.endless[1]) }, ana);
  assert.strictEqual(r.status, 400); ok('endless must be solved in order');
  for (const n of [1, 2, 3]) {
    r = await call('/api/score', { mode: 'endless', n, moves: solution(PUZZLES.endless[n - 1]) }, ana);
    assert.strictEqual(r.status, 200);
  }
  r = await call('/api/me', null, ana);
  assert.deepStrictEqual(r.body.endless, { next: 4, stars: 9 }); ok('endless progress and stars');

  const today = G.today();
  const lv = PUZZLES.daily[today] || G.dailyPuzzle(today).level;
  const ds = solution(lv);
  r = await call('/api/score', { mode: 'daily', date: today, moves: ds, timeMs: 50000 }, ana); assert.strictEqual(r.status, 200);
  r = await call('/api/score', { mode: 'daily', date: today, moves: ds, timeMs: 20000 }, duro); assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.mine.rank, 1);
  r = await call('/api/score', { mode: 'daily', date: '2020-01-01', moves: ds }, ana); assert.strictEqual(r.status, 400);
  r = await call('/api/leaderboard?mode=daily&date=' + today, null, ana);
  assert.deepStrictEqual(r.body.rows.map(x => [x.name, x.rank, x.me]), [['Đuro Č', 1, false], ['Ana', 2, true]]);
  ok('daily leaderboard: fewest moves, then fastest');
  r = await call('/api/leaderboard?mode=endless');
  assert.strictEqual(r.body.rows[0].name, 'Ana'); assert.strictEqual(r.body.rows[0].solved, 3); ok('endless leaderboard');
  r = await call('/api/leaderboard?mode=campaign', null, duro);
  assert.strictEqual(r.body.rows[0].stars, 3); assert.strictEqual(r.body.mine, null); ok('campaign leaderboard');

  r = await call('/api/me', null, ana);
  assert.strictEqual(r.body.stats.levels, 1); assert.strictEqual(r.body.stats.stars, 3); assert.strictEqual(r.body.stats.endlessSolved, 3);
  assert.strictEqual(r.body.stats.dailySolved, 1); assert.deepStrictEqual(r.body.ranks, { daily: 2, endless: 1, campaign: 1 }); assert.ok(r.body.createdAt > 0);
  ok('profile: stats and ranks');
  r = await call('/api/account', { name: 'Đuro Č' }, ana); assert.strictEqual(r.status, 409);
  r = await call('/api/account', { name: 'x' }, ana); assert.strictEqual(r.status, 400);
  r = await call('/api/account', { name: '  Ana  Nova ' }, ana); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.name, 'Ana Nova');
  r = await call('/api/account', { name: 'ana nova' }, ana); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.name, 'ana nova');
  r = await call('/api/leaderboard?mode=daily&date=' + today, null, ana); assert.ok(r.body.rows.some(x => x.name === 'ana nova' && x.me));
  r = await call('/api/login', { login: 'ana nova', password: 'nova1234' }); assert.strictEqual(r.status, 200);
  ok('account: change username (unique, validated; own name in other case allowed), shown on leaderboards');

  r = await call('/api/me', null, ana); assert.strictEqual(r.body.skin, 'classic');
  r = await call('/api/account', { skin: 'cat' }, ana); assert.strictEqual(r.status, 403); assert.strictEqual(r.body.code, 'skin_locked');
  r = await call('/api/account', { skin: 'unicorn' }, ana); assert.strictEqual(r.status, 400);
  r = await call('/api/score', { mode: 'campaign', level: 10, moves: solution(LEVELS[9]) }, ana); assert.strictEqual(r.status, 200);
  { // level 6 was replaced in place: the old board's solution still counts (app builds), garbage does not
    const oldSol = solution(RETIRED[6][0]);
    r = await call('/api/score', { mode: 'campaign', level: 6, moves: oldSol }, ana); assert.strictEqual(r.status, 200);
    r = await call('/api/score', { mode: 'campaign', level: 6, moves: solution(LEVELS[5]) }, ana); assert.strictEqual(r.status, 200);
    r = await call('/api/score', { mode: 'campaign', level: 6, moves: [[0, 1]] }, ana); assert.strictEqual(r.status, 422);
    r = await call('/api/score', { mode: 'campaign', level: 7, moves: oldSol }, ana); assert.strictEqual(r.status, 422); // only for level 6
    for (const [k, moves] of retiredSolutions) { r = await call('/api/score', { mode: 'campaign', level: k, moves }, ana); assert.strictEqual(r.status, 200, 'old board of level ' + k); }
    require("../server/server.js").db.prepare("DELETE FROM campaign WHERE level IN (6, " + RETIRED_KEYS.join(', ') + ")").run(); // keep the counts below as they were
    ok('replaced level 6: old board still accepted for app builds');
  }
  r = await call('/api/account', { skin: 'cat' }, ana); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.skin, 'cat');
  ok('skins: locked until level 10 is solved, then saved on the account');

  const gid = 'guest_' + 'x'.repeat(20);
  r = await call('/api/guest', { id: gid, name: 'Pospani Pingvin 17', lang: 'hr', levels: 4, stars: 10, endless: 1, daily: 0 }); assert.strictEqual(r.status, 200);
  r = await call('/api/guest', { id: gid, name: 'Pospani Pingvin 17', lang: 'hr', levels: 2, stars: 12 }); assert.strictEqual(r.status, 200);
  r = await call('/api/guest', { id: 'short' }); assert.strictEqual(r.status, 400);
  // The platform comes from the request's origin: the iOS app's page is topple://app.
  { const res = await fetch(base + '/api/guest', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'topple://app' }, body: JSON.stringify({ id: 'iosguest-0123456789abcdef', name: 'Gost', lang: 'en' }) });
    assert.strictEqual(res.status, 200);
    const gdb = require('../server/server.js').db;
    assert.strictEqual(gdb.prepare("SELECT platform FROM guests WHERE id = 'iosguest-0123456789abcdef'").get()?.platform, 'ios');
    gdb.prepare("DELETE FROM guests WHERE id = 'iosguest-0123456789abcdef'").run(); }
  const { db: sdb } = require('../server/server.js');
  let gr = sdb.prepare('SELECT * FROM guests WHERE id = ?').get(gid);
  assert.strictEqual(gr.levels, 4); assert.strictEqual(gr.stars, 12); assert.strictEqual(gr.visits, 1);
  r = await call('/api/stats'); assert.strictEqual(r.body.guests, 1); assert.strictEqual(r.body.activeWeek, 1);
  // Played: accounts plus guests who solved something; a guest who only opened the game does not count.
  assert.strictEqual(r.body.played, r.body.players + 1);
  r = await call('/api/guest', { id: 'idleguest-0123456789abcdef', name: 'Gost', lang: 'hr' }); assert.strictEqual(r.status, 200);
  { const p0 = r = await call('/api/stats'); assert.strictEqual(p0.body.played, p0.body.players + 1); assert.strictEqual(p0.body.guests, 2); }
  sdb.prepare("DELETE FROM guests WHERE id = 'idleguest-0123456789abcdef'").run();
  r = await call('/api/register', { name: 'Bivsi Gost', password: 'lozinka1', guest: gid }); assert.strictEqual(r.status, 201);
  gr = sdb.prepare('SELECT user_id FROM guests WHERE id = ?').get(gid); assert.ok(gr.user_id);
  ok('guests: progress stored (never lowered), linked to the account on sign-up');

  r = await call('/api/stats');
  assert.strictEqual(r.body.players, 5); assert.strictEqual(r.body.played, 5); assert.strictEqual(r.body.dailyToday, 2); assert.strictEqual(r.body.solved, 7); assert.ok(r.body.online >= 1); ok('stats');

  // Forgotten password, with a fake SMTP server that keeps the messages.
  r = await call('/api/forgot', { login: 'x' }); assert.strictEqual(r.status, 503);
  const mails = [];
  const smtp = require('net').createServer(sock => {
    let data = false, msg = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', d => {
      for (const line of d.toString().split('\r\n').filter((l, i, a) => i < a.length - 1 || l)) {
        if (data) { if (line === '.') { data = false; mails.push(msg); sock.write('250 ok\r\n'); } else msg += line + '\n'; continue; }
        if (/^EHLO/.test(line)) sock.write('250-fake\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/.test(line)) sock.write('235 ok\r\n');
        else if (/^DATA/.test(line)) { data = true; msg = ''; sock.write('354 go\r\n'); }
        else if (/^QUIT/.test(line)) { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise(ok => smtp.listen(0, '127.0.0.1', ok));
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtp.address().port), SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'Topple <info@example.com>', SMTP_TLS: 'off' });
  r = await call('/api/config'); assert.strictEqual(r.body.passwordReset, true);
  r = await call('/api/register', { name: 'Zaboravko', password: 'stara123', email: 'zab@example.com' }); assert.strictEqual(r.status, 201);
  const oldToken = r.body.token;
  r = await call('/api/forgot', { login: 'nitko@example.com' }); assert.strictEqual(r.status, 200);
  r = await call('/api/forgot', { login: 'zab@example.com', lang: 'en' }); assert.strictEqual(r.status, 200);
  for (let k = 0; k < 50 && mails.length < 1; k++) await new Promise(ok => setTimeout(ok, 20));
  assert.strictEqual(mails.length, 1, 'only the existing account gets an e-mail');
  const body = Buffer.from(mails[0].split('\n\n').slice(1).join('').replace(/\s+/g, ''), 'base64').toString('utf8');
  assert.ok(mails[0].includes('To: zab@example.com') && body.includes('Hi Zaboravko'));
  const resetToken = /#reset=([A-Za-z0-9_-]+)/.exec(body)[1];
  r = await call('/api/reset', { token: resetToken, password: 'x' }); assert.strictEqual(r.status, 400); assert.strictEqual(r.body.code, 'password_short');
  r = await call('/api/reset', { token: resetToken, password: 'nova12345' }); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.name, 'Zaboravko');
  r = await call('/api/me', null, oldToken); assert.strictEqual(r.status, 401, 'other devices are signed out');
  r = await call('/api/reset', { token: resetToken, password: 'nova12345' }); assert.strictEqual(r.body.code, 'reset_expired');
  r = await call('/api/login', { login: 'Zaboravko', password: 'nova12345' }); assert.strictEqual(r.status, 200);
  smtp.close();
  ok('forgotten password: e-mail with a one-time link, new password, other sessions end');

  // Friends: add by username, leaderboard with just them.
  r = await call('/api/friends'); assert.strictEqual(r.status, 401);
  r = await call('/api/friends', null, ana); assert.deepStrictEqual(r.body.friends, []);
  r = await call('/api/friends', { add: 'nitko-takav' }, ana); assert.strictEqual(r.body.code, 'friend_unknown');
  const me = (await call('/api/me', null, ana)).body.name;
  r = await call('/api/friends', { add: me }, ana); assert.strictEqual(r.body.code, 'friend_self');
  r = await call('/api/friends', { add: 'Đuro Č' }, ana); assert.deepStrictEqual(r.body.friends, ['Đuro Č']);
  for (const m of ['daily', 'endless', 'campaign']) {
    const all = (await call('/api/leaderboard?mode=' + m, null, ana)).body, fr = (await call('/api/leaderboard?mode=' + m + '&friends=1', null, ana)).body;
    assert.ok(fr.friends && fr.rows.every(x => x.me || x.name === 'Đuro Č'), m + ': only friends');
    assert.ok(fr.rows.length <= 2 && (!fr.rows.length || fr.rows[0].rank === 1), m + ': ranked among friends');
    if (all.mine) assert.ok(fr.mine && fr.mine.rank <= all.mine.rank);
  }
  r = await call('/api/leaderboard?mode=daily&friends=1'); assert.strictEqual(r.status, 401);
  r = await call('/api/friends', { remove: 'Đuro Č' }, ana); assert.deepStrictEqual(r.body.friends, []);
  ok('friends: add, friends leaderboard, remove');

  // Daily reminder: subscribe, the server sends an encrypted push with a VAPID signature.
  const pushes = [];
  const pushSrv = require('http').createServer((q, res) => { const parts = []; q.on('data', d => parts.push(d)); q.on('end', () => { pushes.push({ url: q.url, headers: q.headers, body: Buffer.concat(parts) }); res.writeHead(q.url.includes('gone') ? 410 : 201); res.end(); }); });
  await new Promise(okk => pushSrv.listen(0, '127.0.0.1', okk));
  process.env.PUSH_TEST_PREFIX = `http://127.0.0.1:${pushSrv.address().port}/`;
  const browser = crypto.createECDH('prime256v1'); browser.generateKeys();
  const authSecret = crypto.randomBytes(16);
  const sub = { endpoint: process.env.PUSH_TEST_PREFIX + 'sub1', keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url') } };
  r = await call('/api/config'); const pushKey = r.body.pushKey; assert.ok(/^[A-Za-z0-9_-]{87}$/.test(pushKey));
  r = await call('/api/push/subscribe', { sub: { ...sub, endpoint: 'https://evil.example.com/x' } }); assert.strictEqual(r.status, 400, 'only push services');
  r = await call('/api/push/subscribe', { sub, lang: 'en', guest: gid }); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  r = await call('/api/push/subscribe', { sub: { ...sub, endpoint: process.env.PUSH_TEST_PREFIX + 'gone' }, lang: 'hr' }); assert.strictEqual(r.status, 200);
  const { sendReminders, db: pdb } = require('../server/server.js');
  const yest = require('../web/gen.js').today('Europe/Zagreb', new Date(Date.now() - 864e5));
  r = await call('/api/push/solved', { endpoint: sub.endpoint, date: yest, streak: 4 }); assert.strictEqual(r.status, 200);
  const evening = new Date(); evening.setUTCHours(20, 0, 0, 0);
  assert.strictEqual(await sendReminders(new Date(evening.getTime() - 15 * 3600e3)), 0, 'not before the reminder hour');
  assert.strictEqual(await sendReminders(evening), 1);
  assert.strictEqual(pushes.length, 2);
  assert.ok(!pdb.prepare('SELECT 1 FROM push_subs WHERE endpoint LIKE ?').get('%gone'), 'expired subscription removed');
  const pm = pushes.find(x => x.url === '/sub1');
  // VAPID: ES256 JWT for the push service origin, signed with the server's key.
  const [, vjwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(pm.headers.authorization);
  assert.strictEqual(k, pushKey);
  const [h64, c64, s64] = vjwt.split('.'), pub = Buffer.from(k, 'base64url');
  const verifyKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(h64 + '.' + c64), { key: verifyKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s64, 'base64url')));
  assert.strictEqual(JSON.parse(Buffer.from(c64, 'base64url')).aud, process.env.PUSH_TEST_PREFIX.slice(0, -1));
  // Decrypt like a browser would (RFC 8291).
  const bd = pm.body, salt = bd.subarray(0, 16), asPub = bd.subarray(21, 86), hm = (a, b) => crypto.createHmac('sha256', a).update(b).digest();
  const ikm = hm(hm(authSecret, browser.computeSecret(asPub)), Buffer.concat([Buffer.from('WebPush: info\0'), browser.getPublicKey(), asPub, Buffer.from([1])]));
  const prk = hm(salt, ikm);
  const dc = crypto.createDecipheriv('aes-128-gcm', hm(prk, Buffer.from('Content-Encoding: aes128gcm\0\x01', 'binary')).subarray(0, 16), hm(prk, Buffer.from('Content-Encoding: nonce\0\x01', 'binary')).subarray(0, 12));
  dc.setAuthTag(bd.subarray(bd.length - 16));
  const plain = Buffer.concat([dc.update(bd.subarray(86, bd.length - 16)), dc.final()]);
  const msg = JSON.parse(plain.subarray(0, plain.length - 1).toString());
  assert.ok(msg.title.includes('daily') && msg.body.includes('4'), 'English reminder with the streak');
  assert.strictEqual(await sendReminders(evening), 0, 'once a day');
  r = await call('/api/push/unsubscribe', { endpoint: sub.endpoint }); assert.strictEqual(r.status, 200);
  pushSrv.close();
  ok('reminders: subscribe, encrypted VAPID push once a day, expired ones removed');

  // Level plays for difficulty tuning: attempts until the first solve, then the first solve's details.
  const pg = 'guest_' + 'p'.repeat(20);
  for (const kind of ['start', 'start', 'solve', 'start', 'solve']) {
    r = await call('/api/play', { kind, level: 3, guest: pg, moves: kind === 'solve' ? LEVELS[2].opt + 2 : 0, timeMs: 61000, hints: 1 }); assert.strictEqual(r.status, 200);
  }
  r = await call('/api/play', { kind: 'start', level: 3 }); assert.strictEqual(r.status, 400, 'needs an account or a guest id');
  r = await call('/api/play', { kind: 'start', level: 9999, guest: pg }); assert.strictEqual(r.status, 400);
  r = await call('/api/play', { kind: 'start', level: 3 }, ana); assert.strictEqual(r.status, 200);
  ok('plays: attempts and first solve per player and level');

  // Account deletion from the game (App Store rule): password needed, then everything is gone.
  r = await call('/api/register', { name: 'Brisko', password: 'brisi123' }); const bt = r.body.token;
  await call('/api/score', { mode: 'campaign', level: 1, moves: solution(LEVELS[0]) }, bt);
  r = await call('/api/account/delete', { password: 'kriva' }, bt); assert.strictEqual(r.status, 401);
  r = await call('/api/account/delete', { password: 'brisi123' }, bt); assert.strictEqual(r.status, 200);
  r = await call('/api/me', null, bt); assert.strictEqual(r.status, 401);
  r = await call('/api/login', { login: 'Brisko', password: 'brisi123' }); assert.strictEqual(r.status, 401);
  ok('account deletion: needs the password, removes the player');

  // Sign in with Apple (iOS app): token for the app's bundle ID; the name comes from the app.
  const ak = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  setAppleForTests({ a1: ak.publicKey }, 'software.rdd.topple');
  const ajwt = (claims, aud = 'software.rdd.topple') => {
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'a1' })).toString('base64url');
    const pl = Buffer.from(JSON.stringify({ iss: 'https://appleid.apple.com', aud, exp: Date.now() / 1000 + 600, ...claims })).toString('base64url');
    return h + '.' + pl + '.' + crypto.sign('RSA-SHA256', Buffer.from(h + '.' + pl), ak.privateKey).toString('base64url');
  };
  r = await call('/api/apple', { identityToken: ajwt({ sub: 'ap1', email: 'x@privaterelay.appleid.com', email_verified: 'true' }, 'other.app') }); assert.strictEqual(r.status, 401);
  r = await call('/api/apple', { identityToken: ajwt({ sub: 'ap1', email: 'x@privaterelay.appleid.com', email_verified: 'true' }), name: 'Luka' });
  assert.strictEqual(r.status, 201); assert.strictEqual(r.body.name, 'Luka');
  r = await call('/api/apple', { identityToken: ajwt({ sub: 'ap1' }) }); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.name, 'Luka');
  ok('Sign in with Apple: creates the account once, then signs in');

  // Apple token revocation: the sign-in code becomes a refresh token, revoked on account deletion.
  const appleCalls = [];
  const appleSrv = require('http').createServer((q, res) => { let b = ''; q.on('data', d => { b += d; }); q.on('end', () => {
    appleCalls.push({ url: q.url, form: Object.fromEntries(new URLSearchParams(b)) });
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(q.url === '/auth/token' ? JSON.stringify({ refresh_token: 'rt-123', id_token: 'x' }) : '');
  }); });
  await new Promise(okk => appleSrv.listen(0, '127.0.0.1', okk));
  process.env.APPLE_AUTH_URL = `http://127.0.0.1:${appleSrv.address().port}`;
  const appleMod = require('../server/apple.js');
  const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  require('fs').writeFileSync(appleMod.configFile(), JSON.stringify({ teamId: 'TEAM123456', keyId: 'KEY1234567', key: ec.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
  const secret = appleMod.clientSecret(appleMod.config(), 'software.rdd.topple');
  const [sh, sp, ss] = secret.split('.');
  assert.ok(crypto.verify('sha256', Buffer.from(sh + '.' + sp), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(ss, 'base64url')), 'client secret signed with the .p8 key');
  assert.deepStrictEqual([JSON.parse(Buffer.from(sh, 'base64url')).kid, JSON.parse(Buffer.from(sp, 'base64url')).iss], ['KEY1234567', 'TEAM123456']);
  const { db: adb } = require('../server/server.js');
  adb.prepare("UPDATE users SET apple_refresh = 'rt-123' WHERE apple_sub = 'ap1'").run();
  const apr = await call('/api/apple', { identityToken: ajwt({ sub: 'ap1' }) });
  r = await call('/api/account/delete', { confirm: 'Luka' }, apr.body.token); assert.strictEqual(r.status, 200);
  for (let k = 0; k < 50 && !appleCalls.some(c => c.url === '/auth/revoke'); k++) await new Promise(okk => setTimeout(okk, 20));
  const rv = appleCalls.find(c => c.url === '/auth/revoke');
  assert.ok(rv && rv.form.token === 'rt-123' && rv.form.client_id === 'software.rdd.topple' && rv.form.token_type_hint === 'refresh_token', 'revoked at Apple');
  r = await call('/api/apple', { identityToken: ajwt({ sub: 'ap2', email: 'n@example.com', email_verified: true }), code: 'c-1', name: 'Nora' }); assert.strictEqual(r.status, 201);
  for (let k = 0; k < 50 && !adb.prepare("SELECT apple_refresh FROM users WHERE apple_sub = 'ap2'").get().apple_refresh; k++) await new Promise(okk => setTimeout(okk, 20));
  assert.strictEqual(adb.prepare("SELECT apple_refresh FROM users WHERE apple_sub = 'ap2'").get().apple_refresh, 'software.rdd.topple rt-123', 'code exchanged for a refresh token');
  assert.strictEqual(appleCalls.find(c => c.url === '/auth/token').form.code, 'c-1');
  // Android: Apple's web sign-in for the Services ID, finished through /api/apple/callback.
  setAppleForTests({ a1: ak.publicKey }, 'software.rdd.topple', 'software.rdd.topple.web');
  r = await call('/api/config'); assert.strictEqual(r.body.appleWeb, 'software.rdd.topple.web');
  const verifier = crypto.randomBytes(32).toString('base64url'), state = crypto.createHash('sha256').update(verifier).digest('base64url');
  const form = f => fetch(base + '/api/apple/callback', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(f) });
  let cb = await form({ state, id_token: ajwt({ sub: 'ap3' }), code: 'c-2' });
  assert.strictEqual(cb.status, 303); assert.ok(cb.headers.get('location').endsWith('error=failed'), 'token for another client rejected');
  cb = await form({ state, error: 'user_cancelled_authorize' }); assert.strictEqual(cb.headers.get('location'), `software.rdd.topple://apple?state=${state}&error=cancel`);
  cb = await form({ state: 'bad', id_token: 'x' }); assert.strictEqual(cb.status, 400);
  cb = await form({ state, id_token: ajwt({ sub: 'ap3', email: 'w@example.com', email_verified: 'true' }, 'software.rdd.topple.web'), code: 'c-2', user: JSON.stringify({ name: { firstName: 'Vid', lastName: 'K' } }) });
  assert.strictEqual(cb.headers.get('location'), `software.rdd.topple://apple?state=${state}`);
  r = await call('/api/apple', { verifier: 'wrong' }); assert.strictEqual(r.status, 401);
  r = await call('/api/apple', { verifier, guest: undefined }); assert.strictEqual(r.status, 201); assert.strictEqual(r.body.name, 'Vid K');
  r = await call('/api/apple', { verifier }); assert.strictEqual(r.status, 401, 'a web sign-in is used once');
  for (let k = 0; k < 50 && !adb.prepare("SELECT apple_refresh FROM users WHERE apple_sub = 'ap3'").get().apple_refresh; k++) await new Promise(okk => setTimeout(okk, 20));
  assert.strictEqual(adb.prepare("SELECT apple_refresh FROM users WHERE apple_sub = 'ap3'").get().apple_refresh, 'software.rdd.topple.web rt-123', 'refresh token kept with its client ID');
  ok('Apple on Android: web sign-in through the callback, then the app\'s secret signs in once');
  appleSrv.close();
  ok('Apple: code exchanged at sign-in, sign-in revoked when the account is deleted');

  for (const kind of ['shop', 'viewed', 'shop', 'sim']) { r = await call('/api/ad', { kind, guest: pg }); assert.strictEqual(r.status, 200); }
  r = await call('/api/ad', { kind: 'bogus' }); assert.strictEqual(r.status, 400);
  ok('ad events recorded');

  // Topple Plus: a signed App Store transaction (test chain standing in for Apple's) gives the badge.
  {
    const { execSync } = require('child_process'), os = require('os'), fsx = require('fs');
    const d = fsx.mkdtempSync(path.join(os.tmpdir(), 'plus-')), sh = c => execSync(c, { cwd: d, stdio: 'pipe' });
    sh('openssl ecparam -name prime256v1 -genkey -noout -out root.key && openssl req -x509 -new -key root.key -subj "/CN=Test Root" -days 30 -out root.pem');
    fsx.writeFileSync(path.join(d, 'mid.ext'), 'basicConstraints=critical,CA:TRUE\n1.2.840.113635.100.6.2.1=ASN1:NULL\n');
    fsx.writeFileSync(path.join(d, 'leaf.ext'), '1.2.840.113635.100.6.11.1=ASN1:NULL\n');
    sh('openssl ecparam -name prime256v1 -genkey -noout -out mid.key && openssl req -new -key mid.key -subj "/CN=Test WWDR" -out mid.csr && openssl x509 -req -in mid.csr -CA root.pem -CAkey root.key -CAcreateserial -days 30 -extfile mid.ext -out mid.pem');
    sh('openssl ecparam -name prime256v1 -genkey -noout -out leaf.key && openssl req -new -key leaf.key -subj "/CN=Test StoreKit" -out leaf.csr && openssl x509 -req -in leaf.csr -CA mid.pem -CAkey mid.key -CAcreateserial -days 30 -extfile leaf.ext -out leaf.pem');
    const der = f => new crypto.X509Certificate(fsx.readFileSync(path.join(d, f))).raw.toString('base64');
    process.env.PLUS_ROOT_SHA256 = new crypto.X509Certificate(fsx.readFileSync(path.join(d, 'root.pem'))).fingerprint256;
    const leafKey = crypto.createPrivateKey(fsx.readFileSync(path.join(d, 'leaf.key')));
    const jws = claims => {
      const h = Buffer.from(JSON.stringify({ alg: 'ES256', x5c: [der('leaf.pem'), der('mid.pem'), der('root.pem')] })).toString('base64url');
      const p = Buffer.from(JSON.stringify({ bundleId: 'software.rdd.topple', productId: 'software.rdd.topple.plus', transactionId: '1001', originalTransactionId: '1001', signedDate: Date.now(), environment: 'Sandbox', ...claims })).toString('base64url');
      return h + '.' + p + '.' + crypto.sign('sha256', Buffer.from(h + '.' + p), { key: leafKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    };
    r = await call('/api/plus', { jws: jws({}) }); assert.strictEqual(r.status, 401);
    r = await call('/api/plus', { jws: jws({ productId: 'other' }) }, ana); assert.strictEqual(r.body.code, 'plus_invalid');
    const forged = jws({}).split('.'); forged[1] = Buffer.from(JSON.stringify({ bundleId: 'software.rdd.topple', productId: 'software.rdd.topple.plus', originalTransactionId: '9' })).toString('base64url');
    r = await call('/api/plus', { jws: forged.join('.') }, ana); assert.strictEqual(r.body.code, 'plus_invalid', 'changed payload rejected');
    r = await call('/api/plus', { jws: jws({}) }, ana); assert.deepStrictEqual(r.body, { plus: true });
    r = await call('/api/me', null, ana); assert.strictEqual(r.body.plus, true);
    r = await call('/api/leaderboard?mode=campaign', null, ana); assert.ok(r.body.mine.plus && r.body.rows.some(x => x.plus));
    r = await call('/api/plus', { jws: jws({ revocationDate: Date.now() }) }, ana); assert.deepStrictEqual(r.body, { plus: false });
    r = await call('/api/me', null, ana); assert.strictEqual(r.body.plus, false);
    delete process.env.PLUS_ROOT_SHA256;
    r = await call('/api/plus', { jws: jws({}) }, ana); assert.strictEqual(r.body.code, 'plus_invalid', 'only Apple\'s root is trusted');
    fsx.rmSync(d, { recursive: true, force: true });
    ok('Topple Plus: verified App Store transaction gives the badge, refund removes it, forgeries rejected');
  }

  // Topple Plus on Android: the purchase token is checked with the Google Play Developer API
  // (service account JWT -> access token -> purchases.products.get), mocked here.
  {
    const playCalls = [], states = { good: 0, pend: 2, refunded: 1 };
    const playSrv = require('http').createServer((q, res) => { let b = ''; q.on('data', d => { b += d; }); q.on('end', () => {
      playCalls.push({ url: q.url, auth: q.headers.authorization, form: Object.fromEntries(new URLSearchParams(b)) });
      res.setHeader('Content-Type', 'application/json');
      if (q.url === '/token') return res.end(JSON.stringify({ access_token: 'at-1', expires_in: 3600 }));
      const tok = decodeURIComponent(q.url.split('/tokens/')[1] || '');
      if (!(tok in states)) { res.writeHead(404); return res.end('{}'); }
      res.end(JSON.stringify({ purchaseState: states[tok], orderId: 'GPA.1234-' + (tok === 'refunded' ? 'r' : 'g') }));
    }); });
    await new Promise(okk => playSrv.listen(0, '127.0.0.1', okk));
    const base = `http://127.0.0.1:${playSrv.address().port}`;
    Object.assign(process.env, { PLAY_OAUTH_URL: base + '/token', PLAY_API_URL: base });
    const playMod = require('../server/play.js');
    r = await call('/api/plus', { play: { token: 'good' } }, ana); assert.strictEqual(r.body.code, 'plus_invalid', 'not set up: no badge');
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    fs.writeFileSync(playMod.configFile(), JSON.stringify({ client_email: 'topple@proj.iam.gserviceaccount.com', private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    r = await call('/api/plus', { play: { token: 'good' } }, ana); assert.deepStrictEqual(r.body, { plus: true });
    const tokenCall = playCalls.find(c => c.url === '/token');
    const [h, pl, sg] = tokenCall.form.assertion.split('.');
    assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + pl), rsa.publicKey, Buffer.from(sg, 'base64url')), 'assertion signed with the service account key');
    const claims = JSON.parse(Buffer.from(pl, 'base64url'));
    assert.strictEqual(claims.iss, 'topple@proj.iam.gserviceaccount.com'); assert.strictEqual(claims.scope, 'https://www.googleapis.com/auth/androidpublisher');
    const apiCall = playCalls.find(c => c.url.includes('/tokens/'));
    assert.strictEqual(apiCall.url, '/androidpublisher/v3/applications/software.rdd.topple/purchases/products/software.rdd.topple.plus/tokens/good');
    assert.strictEqual(apiCall.auth, 'Bearer at-1');
    r = await call('/api/me', null, ana); assert.strictEqual(r.body.plus, true);
    r = await call('/api/plus', { play: { token: 'nope' } }, ana); assert.strictEqual(r.body.code, 'plus_invalid', 'unknown token');
    r = await call('/api/plus', { play: { token: 'pend' } }, ana); assert.strictEqual(r.body.code, 'plus_invalid', 'pending purchase');
    states.good = 1; // refunded
    r = await call('/api/plus', { play: { token: 'good' } }, ana); assert.deepStrictEqual(r.body, { plus: false });
    r = await call('/api/me', null, ana); assert.strictEqual(r.body.plus, false);
    assert.strictEqual(playCalls.filter(c => c.url === '/token').length, 1, 'access token reused');
    fs.rmSync(playMod.configFile(), { force: true });
    playSrv.close();
    ok('Topple Plus on Android: Google Play purchase checked with the Developer API, refund removes the badge');
  }

  // New player's path: each step once per guest, source only as short labels, bots apart, no IP or agent.
  const dayStr = off => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
  const gA = 'funnelGuestAAAAAAAAAA', gB = 'funnelGuestBBBBBBBBBB', gC = 'funnelGuestCCCCCCCCCC';
  r = await call('/api/funnel', { gid: 'x', step: 'open', day: dayStr(0) }); assert.strictEqual(r.status, 400);
  r = await call('/api/funnel', { gid: gA, step: 'fly', day: dayStr(0) }); assert.strictEqual(r.status, 400);
  r = await call('/api/funnel', { gid: gA, step: 'open', day: '2026-02-30' }); assert.strictEqual(r.status, 400);
  r = await call('/api/funnel', { gid: gA, step: 'open', day: dayStr(-60) }); assert.strictEqual(r.status, 400);
  r = await call('/api/funnel', { gid: gA, step: 'move', day: dayStr(0) }); assert.strictEqual(r.status, 409); // no path without 'open'
  r = await call('/api/funnel', { gid: gA, step: 'open', day: dayStr(-1), src: 'TikTok', campaign: 'level-11', ref: 'https://www.l.facebook.com/some/path?x=1', bot: false });
  assert.strictEqual(r.status, 200);
  r = await call('/api/funnel', { gid: gA, step: 'open', day: dayStr(0), src: 'other' }); assert.strictEqual(r.status, 200); // the first visit stays
  for (const st of ['move', 'move', 'solve1', 'daily']) assert.strictEqual((await call('/api/funnel', { gid: gA, step: st, day: dayStr(-1) })).status, 200);
  r = await call('/api/funnel', { gid: gA, step: 'return', day: dayStr(-1) }); assert.strictEqual(r.status, 400); // the same day is no return
  r = await call('/api/funnel', { gid: gA, step: 'return', day: dayStr(0) }); assert.strictEqual(r.status, 200);
  r = await call('/api/funnel', { gid: gB, step: 'open', day: dayStr(0), src: '<script>', ref: 'not a domain' }); assert.strictEqual(r.status, 200);
  r = await call('/api/funnel', { gid: gC, step: 'open', day: dayStr(0), bot: true }); assert.strictEqual(r.status, 200);
  r = await fetch(base + '/api/funnel', { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' },
    body: JSON.stringify({ gid: 'funnelGuestDDDDDDDDDD', step: 'open', day: dayStr(0) }) });
  assert.strictEqual(r.status, 200);
  const putnikPw = require('node:crypto').randomBytes(9).toString('base64url'); // random, so no password is written in the code
  r = await call('/api/register', { name: 'Putnik', password: putnikPw, guest: gA }); assert.strictEqual(r.status, 201);
  r = await call('/api/login', { login: 'Putnik', password: putnikPw, guest: gB }); assert.strictEqual(r.status, 200); // signing in is no sign-up
  assert.strictEqual(sdb.prepare("SELECT COUNT(*) AS n FROM journey_steps WHERE step = 'signup'").get().n, 1);
  assert.ok(sdb.prepare("SELECT 1 FROM journey_steps WHERE gid = ? AND step = 'signup'").get(gA));
  r = await call('/api/funnel', { gid: gA, step: 'signup', day: dayStr(0) }); assert.strictEqual(r.status, 400); // only the server records it
  require('../server/server.js').deleteUser(sdb.prepare("SELECT id FROM users WHERE name = 'Putnik'").get().id); // the path stays: it has no account in it
  assert.ok(sdb.prepare("SELECT 1 FROM journey_steps WHERE gid = ? AND step = 'signup'").get(gA));
  const jA = sdb.prepare('SELECT * FROM journeys WHERE gid = ?').get(gA);
  assert.deepStrictEqual([jA.src, jA.campaign, jA.ref, jA.bot, jA.first_day], ['tiktok', 'level-11', 'l.facebook.com', 0, dayStr(-1)]);
  const jB = sdb.prepare('SELECT * FROM journeys WHERE gid = ?').get(gB);
  assert.deepStrictEqual([jB.src, jB.ref, jB.bot], [null, null, 0]);
  assert.strictEqual(sdb.prepare('SELECT bot FROM journeys WHERE gid = ?').get(gC).bot, 1);
  assert.strictEqual(sdb.prepare("SELECT bot FROM journeys WHERE gid = 'funnelGuestDDDDDDDDDD'").get().bot, 1);
  assert.strictEqual(sdb.prepare("SELECT COUNT(*) AS n FROM journey_steps WHERE gid = ? AND step = 'move'").get(gA).n, 1);
  const cols = sdb.prepare('PRAGMA table_info(journeys)').all().map(c => c.name).concat(sdb.prepare('PRAGMA table_info(journey_steps)').all().map(c => c.name));
  assert.ok(!cols.some(c => /ip|agent|ua|user/.test(c)), 'no IP, user agent or account in the path tables');
  ok('new player path: steps once, first source kept, clean labels, bots apart');

  r = await call('/api/admin/stats'); assert.strictEqual(r.status, 401);
  r = await call('/api/admin/login', { user: 'Boss', password: 'dugaLozinka!1' }); assert.strictEqual(r.status, 401);
  r = await call('/api/admin/stats', null, ana); assert.strictEqual(r.status, 401);
  sdb.prepare('INSERT INTO admins (name, password_hash) VALUES (?, ?)').run('Boss', require('../server/server.js').hashPassword('dugaLozinka!1'));
  r = await call('/api/admin/login', { user: 'boss', password: 'kriva' }); assert.strictEqual(r.status, 401);
  r = await call('/api/admin/login', { user: 'boss', password: 'dugaLozinka!1' }); assert.strictEqual(r.status, 200);
  const adm = r.body.token;
  r = await call('/api/admin/stats', null, adm); assert.strictEqual(r.status, 200);
  const st = r.body;
  assert.strictEqual(st.totals.users, 8); assert.strictEqual(st.totals.converted, 1); assert.strictEqual(st.totals.guests, 0);
  { // signing in on two more devices links their guest IDs, but it is still one person who signed up
    assert.strictEqual(st.totals.linked, 1);
    const uid = sdb.prepare('SELECT user_id FROM guests WHERE user_id IS NOT NULL').get().user_id;
    const later = sdb.prepare('SELECT created_at FROM users WHERE id = ?').get(uid).created_at + 1000;
    const other = sdb.prepare('SELECT id FROM users WHERE id != ? LIMIT 1').get(uid).id;
    for (const [id, u] of [['deviceTwoAAAAAAAAAAAA', uid], ['deviceThreeAAAAAAAAAA', uid], ['otherSignInAAAAAAAAAA', other]])
      sdb.prepare('INSERT INTO guests (id, first_seen, last_seen, user_id) VALUES (?, ?, ?, ?)').run(id, later, later, u);
    const t = (await call('/api/admin/stats', null, adm)).body.totals;
    assert.strictEqual(t.converted, 1, 'people, not devices'); assert.strictEqual(t.linked, 4);
    sdb.prepare("DELETE FROM guests WHERE id IN ('deviceTwoAAAAAAAAAAAA', 'deviceThreeAAAAAAAAAA', 'otherSignInAAAAAAAAAA')").run();
    ok('guests who made an account: counted once per person, sign-ins on other devices do not count');
  }
  assert.ok(st.online.users >= 1); assert.strictEqual(st.days.length, 14); assert.strictEqual(st.days[13].date, st.today);
  assert.ok(st.days[13].players >= 2); assert.strictEqual(st.days[13].daily, 2); assert.strictEqual(st.days[13].newUsers, 8);
  assert.strictEqual(st.levels.length, LEVELS.length); assert.strictEqual(st.levels[9].players, 1);
  const d3 = st.difficulty[2];
  assert.deepStrictEqual([d3.started, d3.solved, d3.attempts, d3.hints, d3.extraMoves, d3.medianTimeS, d3.perfect], [2, 1, 2, 1, 2, 61, 0]);
  assert.strictEqual(st.difficulty.length, LEVELS.length);
  assert.deepStrictEqual([st.ads.shop[3], st.ads.viewed[0], st.ads.sim[1], st.ads.players[2]], [2, 1, 1, 1]);
  assert.strictEqual(st.days[13].ads, 1); assert.strictEqual(st.days[13].adsSim, 1);
  assert.strictEqual(st.top[0].top, 10); assert.ok(st.recentUsers.length === 8);
  assert.ok(!JSON.stringify(st).includes('password_hash') && !JSON.stringify(st).includes('@'), 'no secrets or e-mails in admin stats');
  const F = st.funnel, fsum = (k, bot) => F.filter(x => !!x.bot === bot).reduce((t, x) => t + x[k], 0);
  assert.deepStrictEqual(['open', 'move', 'solve1', 'solve3', 'daily', 'signup', 'returnNext', 'returnLater'].map(k => fsum(k, false)), [2, 1, 1, 0, 1, 1, 1, 1]);
  assert.strictEqual(fsum('open', true), 2);
  assert.strictEqual(F.find(x => x.src === 'tiktok').campaign, 'level-11');
  assert.strictEqual(st.allUsers.length, 8); assert.ok(st.everyone >= 8); assert.ok(Array.isArray(st.platforms) && Array.isArray(st.adsByPlatform));
  r = await call('/api/admin/stats?since=' + (Date.now() + 864e5), null, adm); // only plays started from tomorrow: none
  assert.strictEqual(r.status, 200); assert.ok(r.body.difficulty.every(d => d.started === 0)); assert.strictEqual(r.body.totals.users, 8);
  r = await call('/api/admin/logout', {}, adm); r = await call('/api/admin/stats', null, adm); assert.strictEqual(r.status, 401);
  ok('admin: sign-in from the admins table, stats, logout');

  server.close();
  console.log('Svi testovi servera prolaze.');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
