// Unit tests for the pure parts of the game and the server that the other tests do not reach:
// edge cases of the rules in web/core.js, the puzzle generator web/gen.js, i18n.js / content.js
// consistency and small server helpers (no network, temporary data directory). Run: npm test
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

// Server modules keep their files next to DB_PATH: use a throwaway directory.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'topple-units-'));
process.env.DB_PATH = path.join(dataDir, 'test.db');
delete process.env.PUSH_TEST_PREFIX;

const C = require('../web/core.js');
const G = require('../web/gen.js');
const LEVELS = require('../web/levels.js');
const PUZZLES = require('../web/puzzles.js');
const I = require('../web/i18n.js');
global.LEVELS = LEVELS; global.PUZZLES = PUZZLES;
const K = require('../web/content.js');

const B = (x, y, w, t, d) => (d ? { x, y, w, t, d } : { x, y, w, t });
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const langs = Object.keys(I.LANGS);

// Plays a move list from a level and says whether it ends on a win, checking each move is legal.
function plays(level, path) {
  let bs = C.fromLevel(level.blocks);
  for (const m of path) {
    if (!C.moves(bs).some(([b, d]) => b === m[0] && d === m[1])) return false;
    bs = C.apply(bs, m);
  }
  return C.won(bs, level.exit);
}
// Depth-first search over every move sequence up to `depth` moves (independent of the BFS solver).
function winsWithin(bs, exit, depth) {
  if (C.won(bs, exit)) return true;
  if (!depth) return false;
  return C.moves(bs).some(m => winsWithin(C.apply(bs, m), exit, depth - 1));
}
// Loads i18n.js as the browser would, with a given saved language / browser languages.
function i18nFor({ saved = null, prefs = [], portal } = {}, random) {
  const ctx = {
    window: { TOPPLE_PORTAL: portal }, module: { exports: {} },
    localStorage: { getItem: () => saved }, navigator: { languages: prefs },
  };
  vm.createContext(ctx);
  if (random !== undefined) vm.runInContext(`Math.random = () => ${random};`, ctx);
  vm.runInContext(read('web/i18n.js'), ctx);
  return ctx.module.exports;
}
// Pulls one top-level function out of a page or module and evaluates it on its own.
function extract(src, name) {
  const m = new RegExp(`(?:function ${name}\\([^)]*\\) \\{[^\\n]*\\}|const ${name} = \\([^)]*\\) => [^\\n]*;)`).exec(src);
  assert.ok(m, `${name} not found`);
  return new Function(m[0].replace(/^const /, 'var ') + `\nreturn ${name};`)();
}

const tests = {
  // --- web/core.js -----------------------------------------------------------
  'ice boxed in on both sides has no moves'() {
    assert.deepStrictEqual(C.moves([B(0, 7, 1, 'f'), B(1, 7, 1, 'i'), B(2, 7, 1, 'f')]), []);
  },
  'arrow facing an obstacle cannot move even if the other side is free'() {
    const bs = [B(2, 7, 2, 'a', 1), B(4, 7, 1, 'f')];
    assert.deepStrictEqual(C.range(bs, 0), [0, 0]);
    assert.deepStrictEqual(C.moves(bs), []);
  },
  'stone and spring report no sliding range'() {
    assert.deepStrictEqual(C.range([B(2, 7, 2, 'f')], 0), [0, 0]);
    assert.deepStrictEqual(C.range([B(2, 7, 1, 's')], 0), [0, 0]);
  },
  'sliding to the wall is a normal move, not a bounce'() {
    assert.deepStrictEqual(C.slide([B(3, 7, 2, 'n')], 0, 1), { x: 4 });
    assert.deepStrictEqual(C.slide([B(1, 7, 2, 'n')], 0, -1), { x: 0 });
  },
  'block sliding left into a spring bounces back to the right wall'() {
    const bs = [B(0, 7, 1, 's'), B(3, 7, 2, 'n')];
    assert.deepStrictEqual(C.slide(bs, 1, -2), { x: 4, hit: 1 });
    assert.strictEqual(C.apply(bs, [1, -2])[1].x, 4);
  },
  'a wide block bounces off a spring by its whole width'() {
    assert.deepStrictEqual(C.slide([B(0, 7, 3, 'n'), B(5, 7, 1, 's')], 0, 2), { x: 0, hit: 2 });
  },
  'a balloon held down by a block on top of it stays put, and so does the block'() {
    const bs = C.settle([B(0, 7, 2, 'b'), B(0, 6, 2, 'n')]);
    assert.deepStrictEqual(bs.map(b => b.y), [7, 6]);
  },
  'a balloon slid out from under a stone rises to the ceiling'() {
    const bs = [B(0, 7, 1, 'f'), B(0, 6, 2, 'b'), B(0, 5, 1, 'f')];
    C.settle(bs);
    assert.strictEqual(bs[1].y, 6);
    const n = C.apply(bs, [1, 2]);
    assert.deepStrictEqual([n[1].x, n[1].y], [2, 0]);
  },
  'heavy block breaks a stack of fragile blocks one after another'() {
    const ev = [];
    const bs = C.settle([B(0, 6, 2, 'k'), B(0, 7, 2, 'k'), B(0, 1, 2, 'h')], ev);
    assert.ok(bs[0].g && bs[1].g);
    assert.strictEqual(bs[2].y, 7);
    assert.deepStrictEqual(ev, [{ broken: 0, by: 2, y: 5 }, { broken: 1, by: 2, y: 6 }]);
  },
  'heavy block breaks every fragile block under its width at once'() {
    const ev = [];
    const bs = C.settle([B(0, 7, 1, 'k'), B(1, 7, 1, 'k'), B(0, 2, 2, 'h')], ev);
    assert.ok(bs[0].g && bs[1].g);
    assert.deepStrictEqual(ev.map(e => e.y), [6, 6]);
  },
  'blocks that stood on a broken fragile block fall too'() {
    const bs = C.settle([B(0, 7, 3, 'k'), B(2, 6, 1, 'n'), B(0, 2, 2, 'h')]);
    assert.ok(bs[0].g);
    assert.strictEqual(bs[1].y, 7);
  },
  'heavy block landing on a normal block just stops there'() {
    const bs = C.settle([B(0, 7, 2, 'n'), B(0, 2, 2, 'h')]);
    assert.ok(!bs[0].g);
    assert.strictEqual(bs[1].y, 6);
  },
  'win needs the exit row and the right edge, both'() {
    assert.strictEqual(C.won([B(4, 6, 2, 'r')], 6), true);
    assert.strictEqual(C.won([B(3, 6, 2, 'r')], 6), false, 'not at the right edge');
    assert.strictEqual(C.won([B(4, 7, 2, 'r')], 6), false, 'wrong row');
  },
  'apply returns a new board and leaves the old one untouched'() {
    const bs = [B(0, 7, 2, 'r'), B(3, 5, 1, 'n')];
    const before = JSON.stringify(bs);
    const n = C.apply(bs, [0, 2]);
    assert.strictEqual(JSON.stringify(bs), before);
    assert.notStrictEqual(n, bs);
    assert.strictEqual(n[0].x, 2);
  },
  'state key tells a broken block apart from an intact one'() {
    const a = [B(0, 7, 2, 'k'), B(3, 7, 1, 'n')], b = a.map(x => ({ ...x }));
    b[0].g = true;
    assert.notStrictEqual(C.key(a), C.key(b));
    assert.strictEqual(C.key(a), C.key(a.map(x => ({ ...x }))));
  },
  'fromLevel without a direction adds no d field'() {
    assert.ok(!('d' in C.fromLevel([[0, 1, 2, 'n']])[0]));
  },
  'a board the red block can never leave is reported unsolvable'() {
    // the normal block always stays somewhere on the floor between the red block and the edge
    const bs = [B(0, 7, 2, 'r'), B(3, 7, 1, 'n')];
    assert.strictEqual(C.solve(bs, 7), -1);
    assert.strictEqual(C.solvePath(bs, 7), null);
  },
  'solve gives up with -2 and solvePath with null when over the state budget'() {
    const L = LEVELS[LEVELS.length - 1];
    assert.strictEqual(C.solve(C.fromLevel(L.blocks), L.exit, 5), -2);
    assert.strictEqual(C.solvePath(C.fromLevel(L.blocks), L.exit, 5), null);
  },
  'a free red block on the exit row wins in one move all the way right'() {
    assert.deepStrictEqual(C.solvePath([B(0, 7, 2, 'r')], 7), [[0, 4]]);
  },
  'solvePath is truly minimal: no shorter move sequence wins (exhaustive search)'() {
    for (const L of [LEVELS[0], LEVELS[1], LEVELS[2], PUZZLES.endless[1], PUZZLES.endless[3]]) {
      const path = C.solvePath(C.fromLevel(L.blocks), L.exit);
      assert.strictEqual(path.length, L.opt);
      assert.ok(plays(L, path));
      assert.strictEqual(winsWithin(C.fromLevel(L.blocks), L.exit, L.opt - 1), false, `level with opt ${L.opt} has a shorter win`);
      assert.strictEqual(winsWithin(C.fromLevel(L.blocks), L.exit, L.opt), true, 'the search does find the optimum');
    }
  },
  'solve and solvePath agree on the optimum of the first levels'() {
    for (const L of LEVELS.slice(0, 8)) {
      assert.strictEqual(C.solve(C.fromLevel(L.blocks), L.exit), C.solvePath(C.fromLevel(L.blocks), L.exit).length);
    }
  },
  'every level block lies inside the grid and no two blocks overlap'() {
    for (const [n, L] of LEVELS.entries()) {
      const cells = new Set();
      for (const [x, y, w] of L.blocks) {
        assert.ok(x >= 0 && x + w <= C.W && y >= 0 && y < C.H, `level ${n + 1}: block outside the grid`);
        for (let k = 0; k < w; k++) { assert.ok(!cells.has(`${x + k},${y}`), `level ${n + 1}: overlap`); cells.add(`${x + k},${y}`); }
      }
      assert.strictEqual(L.blocks.filter(b => b[3] === 'r').length, 1, `level ${n + 1}: one red block`);
    }
  },
  'stars: 3 for the optimum, 2 up to two extra moves, else 1, the same in the game and on the server'() {
    const game = extract(read('web/igra.html'), 'starsFor'), server = extract(read('server/server.js'), 'starsFor');
    for (const f of [game, server]) {
      assert.deepStrictEqual([4, 5, 6, 7, 8].map(m => f(m, 5)), [3, 3, 2, 2, 1]);
    }
    for (let opt = 1; opt < 12; opt++) for (let m = 1; m < 20; m++) assert.strictEqual(game(m, opt), server(m, opt));
  },

  // --- web/gen.js ------------------------------------------------------------
  'mulberry32 gives the same sequence for the same seed and stays in [0, 1)'() {
    const a = G.rng(42), b = G.rng(42), c = G.rng(43);
    const sa = Array.from({ length: 50 }, a.rnd), sb = Array.from({ length: 50 }, b.rnd), sc = Array.from({ length: 50 }, c.rnd);
    assert.deepStrictEqual(sa, sb);
    assert.notDeepStrictEqual(sa, sc);
    assert.ok(sa.every(v => v >= 0 && v < 1));
  },
  'ri returns integers within both inclusive bounds'() {
    const { ri } = G.rng(7), seen = new Set();
    for (let k = 0; k < 500; k++) { const v = ri(2, 5); assert.ok(Number.isInteger(v) && v >= 2 && v <= 5); seen.add(v); }
    assert.deepStrictEqual([...seen].sort(), [2, 3, 4, 5]);
  },
  'hashSeed is standard 32-bit FNV-1a'() {
    assert.strictEqual(G.hashSeed(''), 0x811c9dc5);
    assert.strictEqual(G.hashSeed('a'), 0xe40c292c);
    assert.strictEqual(G.hashSeed('foobar'), 0xbf9cf968);
  },
  'make builds the same board from the same seed'() {
    const spec = G.endlessSpec(40);
    for (let seed = 1; seed < 30; seed++) {
      assert.deepStrictEqual(G.make(spec, G.rng(seed).ri), G.make(spec, G.rng(seed).ri));
    }
  },
  'generated boards are valid: in the grid, no overlaps, settled, exit cell blocked, red above the floor'() {
    let boards = 0;
    for (const n of [1, 12, 31, 33, 34, 35]) {
      const spec = G.endlessSpec(n);
      for (let seed = 1; seed < 80; seed++) {
        const L = G.make(spec, G.rng(seed).ri);
        if (!L) continue;
        boards++;
        const cells = L.bs.reduce((a, b) => a + b.w, 0), g = C.grid(L.bs);
        assert.strictEqual(g.flat().filter(v => v !== -1).length, cells, 'blocks overlap');
        assert.ok(L.bs.every(b => b.x >= 0 && b.x + b.w <= C.W && b.y >= 0 && b.y < C.H));
        assert.strictEqual(C.key(C.settle(L.bs.map(b => ({ ...b })))), C.key(L.bs), 'board is already settled');
        assert.notStrictEqual(g[L.exitRow][C.W - 1], -1, 'exit cell is blocked at the start');
        assert.ok(L.bs.find(b => b.t === 'r').y < L.exitRow);
        assert.ok(!L.bs.some(b => b.g));
      }
    }
    assert.ok(boards > 20, `only ${boards} boards made`);
  },
  'search with onTry gives the same result as without (it consumes no random numbers)'() {
    const spec = { opt: 2, max: 3, n: 3, fixed: 0, ice: 0 };
    const calls = [];
    const a = G.search(spec, G.rng(5).ri, { maxTries: 500 });
    const b = G.search(spec, G.rng(5).ri, { maxTries: 500, onTry: t => calls.push(t) });
    assert.ok(a.level);
    assert.deepStrictEqual(a, b);
    assert.deepStrictEqual(calls, Array.from({ length: b.tries }, (_, k) => k));
  },
  'endless specs get harder in tiers and never ask for arrows or springs before puzzle 31'() {
    for (let n = 1; n < 31; n++) { const s = G.endlessSpec(n); assert.ok(!s.arrow && !s.spring, `endless #${n}`); }
    const later = Array.from({ length: 6 }, (_, k) => G.endlessSpec(31 + k));
    assert.ok(later.some(s => s.arrow) && later.some(s => s.spring) && later.some(s => s.arrow && s.spring));
    assert.ok(G.endlessSpec(1).opt <= G.endlessSpec(25).opt && G.endlessSpec(25).max <= G.endlessSpec(200).max);
  },
  'daily specs add arrows and springs only from 2026-11-04 (Mon arrows, Thu spring, Sat both)'() {
    for (const d of ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03']) {
      const s = G.dailySpec(d); assert.ok(!s.arrow && !s.spring, d);
    }
    assert.ok(G.dailySpec('2026-11-09').arrow && !G.dailySpec('2026-11-09').spring, 'Monday');
    assert.ok(G.dailySpec('2026-11-05').spring && !G.dailySpec('2026-11-05').arrow, 'Thursday');
    assert.ok(G.dailySpec('2026-11-07').spring && G.dailySpec('2026-11-07').arrow, 'Saturday');
    assert.ok(!G.dailySpec('2026-11-04').arrow && !G.dailySpec('2026-11-04').spring, 'Wednesday stays as before');
    assert.strictEqual(G.dailySpec('2026-11-08').opt, 6, 'Sunday is the hardest');
  },
  'stored puzzles before the cut-off contain no arrows or springs'() {
    const has = L => L.blocks.some(b => b[3] === 'a' || b[3] === 's');
    PUZZLES.endless.slice(0, 30).forEach((L, k) => assert.ok(!has(L), `endless #${k + 1}`));
    for (const [d, L] of Object.entries(PUZZLES.daily)) if (d < '2026-11-04') assert.ok(!has(L), d);
    assert.ok(PUZZLES.endless.slice(30).some(has), 'later endless puzzles do use them');
  },
  'daily puzzles cover consecutive days and there are 300 endless ones'() {
    const days = Object.keys(PUZZLES.daily);
    assert.strictEqual(PUZZLES.endless.length, 300);
    for (let k = 1; k < days.length; k++) {
      assert.strictEqual(Date.parse(days[k]) - Date.parse(days[k - 1]), 864e5, `gap after ${days[k - 1]}`);
    }
  },
  'gen.js regenerates the stored endless #2 and daily 2026-11-02 exactly'() {
    assert.deepStrictEqual(G.endlessPuzzle(2).level, PUZZLES.endless[1]);
    assert.deepStrictEqual(G.dailyPuzzle('2026-11-02').level, PUZZLES.daily['2026-11-02']);
  },
  'sampled stored puzzles are solvable in exactly their stored optimum'() {
    const all = [...PUZZLES.endless, ...Object.values(PUZZLES.daily)];
    for (let k = 0; k < all.length; k += 53) {
      const L = all[k], path = C.solvePath(C.fromLevel(L.blocks), L.exit);
      assert.ok(path, `puzzle ${k} unsolvable`);
      assert.strictEqual(path.length, L.opt, `puzzle ${k}`);
      assert.ok(plays(L, path));
    }
  },
  'today follows the game time zone across midnight'() {
    const late = new Date('2026-12-08T23:30:00Z');
    assert.strictEqual(G.today('Europe/Zagreb', late), '2026-12-09');
    assert.strictEqual(G.today('UTC', late), '2026-12-08');
    assert.strictEqual(G.today('Europe/Zagreb', new Date('2026-07-01T22:30:00Z')), '2026-07-02', 'summer time is UTC+2');
  },

  // --- web/i18n.js and web/content.js ---------------------------------------
  'every {placeholder} of a Croatian text is in the same text in every language'() {
    const ph = s => [...String(s).matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join();
    for (const k of Object.keys(I.S.hr)) for (const l of langs) assert.strictEqual(ph(I.S[l][k]), ph(I.S.hr[k]), `${l}: ${k}`);
  },
  'no language has keys that Croatian lacks, and no text is empty'() {
    for (const l of langs) for (const [k, v] of Object.entries(I.S[l])) {
      assert.ok(k in I.S.hr, `${l}: extra key ${k}`);
      assert.ok(typeof v === 'string' && v.trim(), `${l}: empty ${k}`);
    }
  },
  'every chapter has a name in every language, enough for all levels'() {
    for (const l of langs) {
      assert.strictEqual(I.CHAPTERS[l].length, I.CHAPTERS.hr.length, l);
      assert.ok(I.CHAPTERS[l].length >= Math.ceil(LEVELS.length / 10), l);
    }
  },
  'every achievement has a name and a description in every language'() {
    for (const a of K.ACHIEVEMENTS) for (const l of langs) {
      assert.ok(I.S[l]['ach.' + a.id] && I.S[l]['ach.' + a.id + '.d'], `${l}: ach.${a.id}`);
    }
  },
  'every level hint used by the game has a text in every language'() {
    const keys = /const HINT_KEYS = \[([^\]]*)\]/.exec(read('web/igra.html'))[1].split(',').map(Number);
    for (const n of keys) for (const l of langs) assert.ok(I.S[l]['hint.' + n], `${l}: hint.${n}`);
  },
  'server error codes shown to players have a translation (srv.<code>)'() {
    // Codes the game never shows: programmer errors and the silent Topple Plus sync.
    const silent = ['bad_request', 'not_found', 'bad_mode', 'no_puzzle', 'bad_date', 'plus_invalid', 'plus_shared'];
    const codes = new Set([...read('server/server.js').matchAll(/code: '([a-z_]+)'/g)].map(m => m[1]));
    assert.ok(codes.size > 10);
    for (const c of codes) if (!silent.includes(c)) assert.ok(I.S.hr['srv.' + c], `srv.${c}`);
  },
  'plural words follow each language: Croatian 1, 21 potez but 11, 2, 5 poteza'() {
    const p = l => i18nFor({ saved: l }).plural;
    const hr = p('hr'), en = p('en'), it = p('it'), de = p('de');
    assert.deepStrictEqual([1, 2, 5, 11, 21, 111, 101].map(hr.moves), ['potez', 'poteza', 'poteza', 'poteza', 'potez', 'poteza', 'potez']);
    assert.deepStrictEqual([1, 3, 21].map(hr.players), ['igrač', 'igrača', 'igrač']);
    assert.deepStrictEqual([0, 1, 2].map(en.moves), ['moves', 'move', 'moves']);
    assert.deepStrictEqual([1, 3].map(it.moves), ['mossa', 'mosse']);
    assert.deepStrictEqual([1, 2].map(de.moves), ['Zug', 'Züge']);
    assert.deepStrictEqual([1, 2].map(de.players), ['Spieler', 'Spieler']);
  },
  'language: saved choice first, then the browser, Bosnian/Serbian/Slovenian get Croatian, unknown gets English'() {
    assert.strictEqual(i18nFor({ saved: 'de', prefs: ['en-US'] }).lang, 'de');
    assert.strictEqual(i18nFor({ saved: 'xx', prefs: ['it-IT'] }).lang, 'it');
    assert.strictEqual(i18nFor({ prefs: ['fr-FR', 'de-AT'] }).lang, 'de');
    assert.strictEqual(i18nFor({ prefs: ['sr-RS'] }).lang, 'hr');
    assert.strictEqual(i18nFor({ prefs: ['sl'] }).lang, 'hr');
    assert.strictEqual(i18nFor({ prefs: ['fr-FR'] }).lang, 'en');
    assert.strictEqual(i18nFor({ prefs: [] }).lang, 'hr');
    assert.strictEqual(i18nFor({ prefs: ['hr'], portal: 'crazygames' }).lang, 'en', 'CrazyGames starts in English');
  },
  't fills known placeholders, leaves unknown ones and falls back to the key'() {
    const en = i18nFor({ saved: 'en' });
    assert.strictEqual(en.S.en['lvl.level'], 'Level {n} of {total}');
    assert.strictEqual(en.t('lvl.level', { n: 3, total: 120 }), 'Level 3 of 120');
    assert.ok(en.t('lvl.level', { n: 3 }).includes('{total}'));
    assert.strictEqual(en.t('lvl.level', { n: 0, total: 0 }), 'Level 0 of 0', 'zero is filled in, not treated as missing');
    assert.strictEqual(en.t('no.such.key'), 'no.such.key');
  },
  'guest names: adjective first, except Italian (noun first), then a two-digit number'() {
    assert.strictEqual(i18nFor({ saved: 'hr' }, 0).guestName(), 'Pospani Pingvin 10');
    assert.strictEqual(i18nFor({ saved: 'en' }, 0).guestName(), 'Sleepy Penguin 10');
    assert.strictEqual(i18nFor({ saved: 'it' }, 0).guestName(), 'Pinguino Assonnato 10');
    assert.ok(/^\S+ \S+ 99$/.test(i18nFor({ saved: 'de' }, 0.999).guestName()));
  },
  'content texts are filled in for every language (no template leftovers)'() {
    for (const l of langs) {
      const T = K.TEXT[l], all = JSON.stringify([T.RULES, T.MODES, T.FEATURES, T.TYPES, T.SKIN_TEXT]);
      assert.ok(!/\$\{|undefined|NaN|\{\w+\}/.test(all), l);
      assert.ok(all.includes(String(K.GUEST.levels)), `${l}: guest limit in the text`);
    }
  },
  'skins unlock in level order, one per chapter end'() {
    const lv = K.SKINS.map(s => s.level);
    assert.strictEqual(lv[0], 0);
    for (let k = 1; k < lv.length; k++) { assert.ok(lv[k] > lv[k - 1]); assert.strictEqual(lv[k] % 10, 0); }
    assert.strictEqual(new Set(K.SKINS.map(s => s.id)).size, K.SKINS.length);
  },

  // --- server helpers --------------------------------------------------------
  'push: only HTTPS addresses of known push services are accepted'() {
    const { validEndpoint } = require('../server/push.js');
    for (const e of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/x',
      'https://web.push.apple.com/QF', 'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.ok(validEndpoint(e), e);
    for (const e of ['http://fcm.googleapis.com/fcm/send/abc', 'https://evilgoogleapis.com/x', 'https://googleapis.com.example.com/x',
      'https://example.com/push', 'not a url', '', 'https://fcm.googleapis.com/' + 'a'.repeat(1000)]) assert.ok(!validEndpoint(e), e);
  },
  'Topple Plus: malformed or unsigned transactions are rejected'() {
    const { verifyTransaction } = require('../server/plus.js');
    const part = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    for (const jws of [undefined, '', 'a.b', 'a.b.c.d', 'not-json.x.y',
      part({ alg: 'none' }) + '.' + part({}) + '.',
      part({ alg: 'ES256' }) + '.' + part({}) + '.sig',
      part({ alg: 'ES256', x5c: ['AA', 'BB'] }) + '.' + part({}) + '.sig',
      part({ alg: 'ES256', x5c: ['AA', 'BB', 'CC'] }) + '.' + part({}) + '.sig']) {
      assert.strictEqual(verifyTransaction(jws), null, String(jws));
    }
  },
  async 'Apple sign-in: the client secret is an ES256 JWT for Apple, valid 5 minutes'() {
    const apple = require('../server/apple.js');
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const cfg = { teamId: 'TEAM123456', keyId: 'KEY1234567', key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
    const [h, p, s] = apple.clientSecret(cfg, 'com.example.app').split('.');
    const head = JSON.parse(Buffer.from(h, 'base64url')), claims = JSON.parse(Buffer.from(p, 'base64url'));
    assert.deepStrictEqual(head, { alg: 'ES256', kid: 'KEY1234567' });
    assert.strictEqual(claims.iss, 'TEAM123456'); assert.strictEqual(claims.sub, 'com.example.app');
    assert.strictEqual(claims.aud, 'https://appleid.apple.com'); assert.strictEqual(claims.exp - claims.iat, 300);
    assert.ok(crypto.verify('sha256', Buffer.from(h + '.' + p), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));
    // Without apple.json (or with an incomplete one) nothing is sent anywhere.
    assert.strictEqual(apple.config(), null);
    assert.strictEqual(await apple.exchange('code', 'com.example.app'), null);
    assert.strictEqual(await apple.revoke('token', 'com.example.app'), false);
    fs.writeFileSync(apple.configFile(), JSON.stringify({ teamId: 'TEAM123456' }));
    assert.strictEqual(apple.config(), null);
    fs.unlinkSync(apple.configFile());
  },
  'Google Play check is off until play.json has a service account'() {
    const play = require('../server/play.js');
    assert.strictEqual(play.config(), null);
    fs.writeFileSync(play.configFile(), '{ broken');
    assert.strictEqual(play.config(), null);
    fs.writeFileSync(play.configFile(), JSON.stringify({ client_email: 'svc@example.com' }));
    assert.strictEqual(play.config(), null);
    fs.unlinkSync(play.configFile());
  },
  'replay accepts an optimal solution and rejects everything that is not a clean win'() {
    const S = require('../server/server.js');
    const L = LEVELS[0], sol = C.solvePath(C.fromLevel(L.blocks), L.exit);
    assert.strictEqual(S.replay(L, sol), true);
    assert.strictEqual(S.replay(L, []), false, 'no moves');
    assert.strictEqual(S.replay(L, 'moves'), false, 'not a list');
    assert.strictEqual(S.replay(L, sol.slice(0, -1)), false, 'stops before the win');
    assert.strictEqual(S.replay(L, [[sol[0][0], sol[0][1] + 0.5]]), false, 'fractional move');
    assert.strictEqual(S.replay(L, [[99, 1]]), false, 'no such block');
    assert.strictEqual(S.replay(L, [[sol[0][0], 7]]), false, 'farther than the block can slide');
    assert.strictEqual(S.replay(L, Array(501).fill(sol[0])), false, 'too many moves');
  },
  'replay refuses moves that continue after the puzzle is already won'() {
    const S = require('../server/server.js');
    const level = { exit: 7, opt: 1, blocks: [[0, 7, 2, 'r'], [0, 0, 1, 'n']] };
    assert.strictEqual(S.replay(level, [[0, 4]]), true);
    assert.strictEqual(S.replay(level, [[0, 4], [1, 1]]), false);
  },
  'puzzle lookup: levels by number, stored puzzles by key, nothing for unknown modes'() {
    const S = require('../server/server.js');
    assert.strictEqual(S.puzzle('campaign', 1), LEVELS[0]);
    assert.strictEqual(S.puzzle('campaign', LEVELS.length + 1), null);
    assert.strictEqual(S.puzzle('campaign', 0), null);
    assert.strictEqual(S.puzzle('endless', 5), PUZZLES.endless[4]);
    assert.strictEqual(S.puzzle('daily', '2026-11-02'), PUZZLES.daily['2026-11-02']);
    assert.strictEqual(S.puzzle('weekly', 1), null);
  },
  'passwords are salted scrypt hashes that check only the right password'() {
    const S = require('../server/server.js');
    const a = S.hashPassword('tajna123'), b = S.hashPassword('tajna123');
    assert.ok(a.startsWith('scrypt$') && a !== b, 'a new salt every time');
    assert.ok(S.checkPassword('tajna123', a) && S.checkPassword('tajna123', b));
    assert.ok(!S.checkPassword('tajna124', a));
    assert.ok(!S.checkPassword(undefined, a) && !S.checkPassword('tajna123', null));
  },
  'password length and e-mail format rules'() {
    const S = require('../server/server.js');
    assert.deepStrictEqual(['12345', '123456', 'x'.repeat(200), 'x'.repeat(201), 123456, null].map(S.validPassword), [false, true, true, false, false, false]);
    assert.strictEqual(S.cleanEmail('  Ana@Example.COM '), 'ana@example.com');
    assert.strictEqual(S.cleanEmail(undefined), '');
    for (const e of ['ana@example.com', 'a.b+c@mail.example.co']) assert.ok(S.EMAIL_RE.test(e), e);
    for (const e of ['ana', 'ana@example', 'ana@@example.com', 'a na@example.com', '@example.com', 'ana@example.c']) assert.ok(!S.EMAIL_RE.test(e), e);
  },
  'levels 21, 24, 25, 26: pass the quality rules, at most 2 losing first moves (2026-12-31)'() {
    const Q = require('./level-quality.js'), L = require('../web/levels.js');
    for (const k of [21, 24, 25, 26]) assert.deepStrictEqual(Q.check(L[k - 1], { maxStates: 3000000, maxLosingFirst: 2, maxStuck: 1 }), [], 'level ' + k);
  },
  'levels 106, 116-120: the arrow or the springs change the solution (2026-12-30/31)'() {
    const Q = require('./level-quality.js'), C = require('../web/core.js'), L = require('../web/levels.js');
    for (const [k, t] of [[106, 'a'], [116, 's'], [117, 's'], [118, 's'], [119, 's'], [120, 's']]) {
      const l = L[k - 1];
      assert.ok(Q.needs(C.settle(C.fromLevel(l.blocks)), l.exit, l.opt, t, 3000000), 'level ' + k + ': block ' + t);
    }
  },
  'quality rules: a solver out of states does not count as a block that matters'() {
    // The old level 116: gen.needs took the cut-off solve as "the spring matters", it does not.
    const Q = require('./level-quality.js'), C = require('../web/core.js'), old = require('../server/server.js').RETIRED[116][0];
    const s = C.settle(C.fromLevel(old.blocks));
    assert.strictEqual(Q.needs(s, old.exit, old.opt, 's', 60000), false);
    assert.strictEqual(Q.needs(s, old.exit, old.opt, 's', 3000000), false);
  },
  'level 23: solvable, target is the true minimum, passes the quality rules with balloon and ice'() {
    const Q = require('./level-quality.js'), L = require('../web/levels.js')[22];
    assert.strictEqual(L.opt, 5);
    assert.deepStrictEqual(Q.check(L, { needs: ['b', 'i'] }), []);
  },
  'level quality rules: the replaced boards fail them, their replacements pass'() {
    const Q = require('./level-quality.js'), LEVELS = require('../web/levels.js'), { RETIRED } = require('../server/server.js');
    assert.deepStrictEqual(Q.check(RETIRED[5][0]), ['blok i ne mijenja rješenje'], 'old level 5: the ice did not matter');
    assert.ok(Q.check(RETIRED[6][0]).some(x => /prvih poteza gubi/.test(x)), 'old level 6: six first moves lose');
    assert.ok(Q.check(RETIRED[7][0]).length >= 2);
    for (const k of [5, 6, 7]) assert.deepStrictEqual(Q.check(LEVELS[k - 1]), [], 'new level ' + k);
    assert.deepStrictEqual(Q.check({ ...LEVELS[5], opt: 4 }), ['cilj 4, a solver kaže 5']);
    assert.deepStrictEqual(Q.check(LEVELS[4], { needs: ['h'] }), ['nema bloka h']);
  },
  'levels 5, 7, 8: solvable, target is the true minimum, the ice changes the solution'() {
    const C = require('../web/core.js'), G = require('../web/gen.js'), LEVELS = require('../web/levels.js'), metrics = require('./level-metrics.js');
    for (const [k, opt] of [[5, 4], [7, 5], [8, 6]]) {
      const L = LEVELS[k - 1], start = C.settle(C.fromLevel(L.blocks));
      assert.strictEqual(C.key(start), C.key(C.fromLevel(L.blocks)), `level ${k}: nothing falls before the first move`);
      assert.strictEqual(C.solve(start.map(b => ({ ...b })), L.exit, 2e6), opt, `level ${k}: same target as the old board`);
      assert.ok(G.needs(start, L.exit, opt, 'i', 2e6), `level ${k}: with plain blocks for ice the answer would differ`);
      const m = metrics(L);
      assert.strictEqual(m.types, 'finr'); assert.ok(m.losingFirst <= 1, `level ${k}: at most one first move that loses`);
    }
  },
  'level 9: solvable, target is the true minimum, forgiving, the ice changes the solution (2026-12-30)'() {
    const C = require('../web/core.js'), LEVELS = require('../web/levels.js'), metrics = require('./level-metrics.js');
    const L = LEVELS[8], start = C.settle(C.fromLevel(L.blocks));
    assert.strictEqual(C.key(start), C.key(C.fromLevel(L.blocks)), 'nothing falls before the first move');
    assert.strictEqual(C.solve(start.map(b => ({ ...b })), L.exit, 500000), L.opt);
    let s = start; for (const m of C.solvePath(start, L.exit)) s = C.apply(s, m);
    assert.ok(C.won(s, L.exit));
    const m = metrics(L);
    assert.strictEqual(m.opt, 5, 'same target as the old board, so stars mean the same');
    assert.ok(m.losingFirst <= 1 && m.stuck < 0.3, 'the board before 2026-12-29: stuck within 3 moves 47%');
    assert.deepStrictEqual(require('./level-quality.js').check(L, { needs: ['i'] }), []);
    assert.strictEqual(m.types, 'finr', 'same block types as before');
  },
  'level 6: solvable, target is the true minimum, no first move or position that cannot be won'() {
    const C = require('../web/core.js'), LEVELS = require('../web/levels.js'), metrics = require('./level-metrics.js');
    const L = LEVELS[5], start = C.settle(C.fromLevel(L.blocks));
    assert.strictEqual(C.key(start), C.key(C.fromLevel(L.blocks)), 'nothing falls before the first move');
    assert.strictEqual(C.solve(start.map(b => ({ ...b })), L.exit, 500000), L.opt);
    let s = start; for (const m of C.solvePath(start, L.exit)) s = C.apply(s, m);
    assert.ok(C.won(s, L.exit));
    const m = metrics(L);
    assert.strictEqual(m.opt, L.opt, 'full search agrees on the target');
    assert.strictEqual(m.losingFirst, 0); assert.strictEqual(m.dead, 0);
    assert.deepStrictEqual(m.types, 'fnr', 'stone and plain blocks only, as before');
    assert.strictEqual(L.opt, 5, 'same target as the old board, so stars mean the same');
  },
  'server: new player path keeps only clean source labels and spots bots'() {
    const S = require('../server/server.js');
    assert.strictEqual(S.cleanDomain('https://www.instagram.com/p/abc?igsh=1'), 'instagram.com');
    assert.strictEqual(S.cleanDomain('l.facebook.com'), 'l.facebook.com');
    for (const d of ['', 'localhost', 'not a domain', 'javascript:alert(1)', 'http://']) assert.strictEqual(S.cleanDomain(d), null, d);
    assert.strictEqual(S.cleanTag(' TikTok '), 'tiktok');
    assert.strictEqual(S.cleanTag('reels_2026-12'), 'reels_2026-12');
    for (const v of ['', '<b>', 'a@b.com', '-x']) assert.strictEqual(S.cleanTag(v), null, v);
    assert.strictEqual(S.cleanTag('x'.repeat(50)), 'x'.repeat(40)); // long labels are cut, not kept whole
    for (const ua of ['', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'facebookexternalhit/1.1',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0 Safari/537.36', 'curl/8.4.0', 'python-requests/2.31'])
      assert.ok(S.isBotUA(ua), ua);
    for (const ua of ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 Instagram 360.0',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'])
      assert.ok(!S.isBotUA(ua), ua);
    const day = off => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
    assert.ok(S.validDay(day(0)) && S.validDay(day(-30)) && S.validDay(day(1)));
    for (const d of [day(-40), day(3), '2026-13-01', '2026-02-30', '26-01-01', 5]) assert.ok(!S.validDay(d), String(d));
  },
};

(async () => {
  let fail = 0;
  for (const [name, fn] of Object.entries(tests)) {
    try { await fn(); console.log('ok   ' + name); }
    catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + e.message); }
  }
  try { require('../server/server.js').db.close(); } catch (e) {}
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (fail) { console.error(`${fail} test(ova) pada.`); process.exit(1); }
  console.log(`Svi jedinični testovi prolaze (${Object.keys(tests).length}).`);
})();
