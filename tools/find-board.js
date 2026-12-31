// Searches a replacement board for a level (REPLACE in tools/generate-levels.js): same target and
// block types, and it has to pass the rules in tools/level-quality.js. Prints every board it finds
// with its measures; pick one, compare it with node tools/level-metrics.js, then put it in REPLACE
// and the old board in RETIRED (server/server.js).
// Run: node tools/find-board.js 7 [--minutes 5] [--seed 1] [--max-losing 1] [--max-stuck 0.35] [--needs i,f] [--states 100000] [--near | --steer [--from board.json]]
// Several processes with different --seed values search in parallel.
// --near: instead of new random boards, walk from the current board by small changes (move, widen or
// narrow, add or remove a plain block) that keep the target. Random boards almost never hit a target
// of 9 or more; the walk does, and the board keeps its character.
// --steer: like --near, but the target may drift on the way: the walk keeps the special blocks
// needed and steers the target back. Finds boards when no board with the same target is close by.
const C = require('../web/core.js');
const G = require('../web/gen.js');
const Q = require('./level-quality.js');
const metrics = require('./level-metrics.js');
const LEVELS = require('../web/levels.js');

const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : d; };
const k = Number(args[0]);
if (!(k >= 1 && k <= LEVELS.length)) { console.error('Upotreba: node tools/find-board.js <razina> [--minutes 5] [--seed 1] [--max-losing 1] [--max-stuck 0.35] [--needs i,f]'); process.exit(1); }
const old = LEVELS[k - 1];
const count = t => old.blocks.filter(b => b[3] === t).length;
const rules = { maxLosingFirst: Number(opt('max-losing', 1)), maxStuck: Number(opt('max-stuck', 0.4)) };
if (opt('needs')) rules.needs = opt('needs').split(',');
const types = [...new Set(old.blocks.map(b => b[3]))].sort().join('');
const base = { opt: old.opt, fixed: count('f'), ice: count('i'), heavy: count('h'), fragile: count('k'), balloon: count('b'), spring: count('s'), arrow: count('a') };
const plain = count('i') + count('n');

let seed = Number(opt('seed', 1)) * 7919 + k;
const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));

// Solver budget for the quick first look: bigger targets need bigger boards searched.
const quick = Number(opt('states', old.opt <= 5 ? 30000 : old.opt <= 7 ? 100000 : 250000));
const pct = x => Math.round(100 * x) + ' %';
const m0 = metrics(old);
console.log(`Razina ${k} sada: cilj ${old.opt}, tipovi ${types}` + (m0 ? `, ${pct(m0.deadShare)} bez izlaza, ${m0.losingFirst} prvih poteza gubi, zaglavi u 3 poteza ${pct(m0.stuck)}` : ''));
console.log(`Sada krši: ${Q.check(old, rules).join('; ') || 'ništa'}`);
const end = Date.now() + Number(opt('minutes', 5)) * 60e3, seen = new Set();
let tries = 0, found = 0;
const report = level => {
  const m = metrics(level);
  found++;
  console.log(`\nNađeno: ${m ? `${pct(m.deadShare)} bez izlaza, ${m.losingFirst}/${m.firstMoves} prvih poteza gubi, zaglavi u 3 poteza ${pct(m.stuck)}, ${m.solutions} najkraćih rješenja, ${m.blocks} blokova` : 'preveliko za mjerenje'}`);
  console.log(`  ${k}: ${JSON.stringify(level)},`);
};

// One small change to a board; null when the result overlaps, leaves the grid or does not settle as is.
function mutate(blocks) {
  const bs = blocks.map(b => b.slice()), op = ri(0, 5);
  const others = bs.map((b, i) => i).filter(i => bs[i][3] !== 'r');
  // Half of the time change a block of the type that has to matter: that is where it usually fails.
  const wanted = others.filter(j => (rules.needs || []).includes(bs[j][3]));
  const pool = wanted.length && ri(0, 1) ? wanted : others;
  const i = pool[ri(0, pool.length - 1)], b = bs[i];
  if (b[3] === 'a' && ri(0, 2) === 0) b[4] = -b[4];                         // an arrow may also turn round
  if (op === 0) b[0] = ri(0, C.W - b[2]);                                   // slide along its row
  else if (op === 1) { b[1] = ri(1, C.H - 1); b[0] = ri(0, C.W - b[2]); }   // move anywhere
  else if (op === 2) { if (b[3] === 's') return null; b[2] += ri(0, 1) ? 1 : -1; if (b[2] < 1 || b[2] > 3) return null; b[0] = Math.min(b[0], C.W - b[2]); }
  else if (op === 3) { const n = others.filter(j => bs[j][3] === 'n'); if (n.length < 2) return null; bs.splice(n[ri(0, n.length - 1)], 1); }
  else if (op === 4) { const w = ri(1, 3); bs.push([ri(0, C.W - w), ri(1, C.H - 1), w, 'n']); }
  else { const r = bs.find(x => x[3] === 'r'); r[0] = ri(0, C.W - r[2]); }   // move the red block along its row
  const g = Array.from({ length: C.H }, () => Array(C.W).fill(false));
  for (const [x, y, w] of bs) for (let c = x; c < x + w; c++) { if (c < 0 || c >= C.W || y < 0 || y >= C.H || g[y][c]) return null; g[y][c] = true; }
  const s = C.settle(C.fromLevel(bs));
  if (s.some(x => x.g)) return null;
  return s.map(x => (x.d ? [x.x, x.y, x.w, x.t, x.d] : [x.x, x.y, x.w, x.t]));
}

if (args.includes('--steer')) {
  const budget = Number(opt('states', 600000)), rr = { ...rules, maxStates: 1500000 };
  const want = rules.needs || Q.NEEDED.filter(t => types.includes(t));
  // Lower is better: every special block that does not matter weighs more than any distance to the target.
  const score = level => {
    const s = C.settle(C.fromLevel(level.blocks)), o = C.solve(s.map(b => ({ ...b })), level.exit, budget);
    if (o < 1) return null;
    const have = new Set(level.blocks.map(b => b[3])), missing = [...types].filter(t => !have.has(t)).length;
    return { o, v: 1000 * missing + 100 * want.filter(t => have.has(t) && !Q.needs(s, level.exit, o, t, budget)).length + Math.abs(o - old.opt) };
  };
  // --from <file>: start from another board with the same block types (one whose special blocks
  // already matter), the target is steered to this level's.
  const from = opt('from') && JSON.parse(require('fs').readFileSync(opt('from'), 'utf8'));
  let cur = from ? { exit: from.exit, blocks: from.blocks } : { exit: old.exit, blocks: old.blocks }, cs = score(cur);
  const why = {};
  let best = cur, bs = cs;
  while (Date.now() < end) {
    tries++;
    if (tries % 150 === 0) { cur = best; cs = bs; }                            // back to the best board so far
    let blocks = mutate(cur.blocks), exit = cur.exit;
    // A --from board may lack some of this level's block types: sometimes turn a plain block into one.
    const lack = [...types].filter(t => !cur.blocks.some(b => b[3] === t));
    if (lack.length && ri(0, 2) === 0) {
      const plain = cur.blocks.map((b, i) => i).filter(i => cur.blocks[i][3] === 'n');
      if (plain.length) { const c = cur.blocks.map(b => b.slice()); c[plain[ri(0, plain.length - 1)]][3] = lack[ri(0, lack.length - 1)]; const s = C.settle(C.fromLevel(c)); blocks = s.some(x => x.g) ? null : s.map(x => (x.d ? [x.x, x.y, x.w, x.t, x.d] : [x.x, x.y, x.w, x.t])); }
    }
    if (ri(0, 9) === 0) exit = ri(3, C.H - 1);                               // sometimes a new exit row
    if (!blocks) continue;
    const level = { exit, opt: old.opt, blocks }, key = JSON.stringify(level);
    const set = [...new Set(blocks.map(b => b[3]))].sort().join('');
    if (seen.has(key) || [...set].some(t => !types.includes(t))) continue;
    seen.add(key);
    const sc = score(level);
    if (!sc || sc.o < 2) continue;
    if (sc.v <= cs.v || rnd() < 0.02) { cur = level; cs = sc; }
    if (sc.v <= bs.v) { best = level; bs = sc; }
    if (sc.v !== 0) continue;
    const bad = Q.check(level, { ...rr, needs: want });
    if (!bad.length) report(level);
    for (const b of bad) { const w = b.replace(/\d+/g, 'N'); why[w] = (why[w] || 0) + 1; }
  }
  console.log(`\n${tries} pokušaja, nađeno ${found}, najbliže: cilj ${bs.o}, ocjena ${bs.v}.`);
  for (const [w, n] of Object.entries(why)) console.log(`  ${n}× ${w}`);
  process.exit(0);
}

if (args.includes('--near')) {
  const budget = Number(opt('states', 400000)), rr = { ...rules, maxStates: budget };
  let cur = old.blocks, steps = 0, same = 0, needed = 0;
  const why = {};
  while (Date.now() < end) {
    tries++;
    if (++steps > 40) { cur = old.blocks; steps = 0; }                       // stay near the original
    const next = mutate(cur);
    if (!next) continue;
    const level = { exit: old.exit, opt: old.opt, blocks: next }, key = JSON.stringify(level);
    if (seen.has(key)) continue;
    seen.add(key);
    if (C.solve(C.fromLevel(next), old.exit, budget) !== old.opt) continue;
    cur = next; same++;                                                        // same target: keep walking from here
    if ([...new Set(next.map(b => b[3]))].sort().join('') !== types) continue;
    // The cheap rule first, with a big budget; the costly first-move rules in Q.check run only after it.
    const sure = (rr.needs || []).every(t => Q.needs(C.fromLevel(next), old.exit, old.opt, t, 3000000));
    if (!sure) continue;
    needed++;
    const bad = Q.check(level, rr);
    if (!bad.length) report(level);
    for (const b of bad) { const w = b.replace(/\d+/g, 'N'); why[w] = (why[w] || 0) + 1; }
  }
  console.log(`\n${tries} pokušaja, ${same} s istim ciljem, ${needed} s nužnim blokom, nađeno ${found}.`);
  for (const [w, n] of Object.entries(why)) console.log(`  ${n}× ${w}`);
  process.exit(0);
}

while (Date.now() < end) {
  tries++;
  const spec = { ...base, n: Math.max(1, plain + ri(-1, 1)) };
  const L0 = G.make(spec, ri);
  if (!L0) continue;
  const start = L0.bs.map(b => ({ ...b }));
  if (C.solve(start.map(b => ({ ...b })), L0.exitRow, quick) !== old.opt) continue; // quick reject
  const level = { exit: L0.exitRow, opt: old.opt, blocks: start.map(b => (b.d ? [b.x, b.y, b.w, b.t, b.d] : [b.x, b.y, b.w, b.t])) };
  const key = JSON.stringify(level);
  if (seen.has(key) || [...new Set(level.blocks.map(b => b[3]))].sort().join('') !== types) continue;
  seen.add(key);
  if (Q.check(level, rules).length) continue;
  const m = metrics(level);
  found++;
  console.log(`\nNađeno: ${m ? `${pct(m.deadShare)} bez izlaza, ${m.losingFirst}/${m.firstMoves} prvih poteza gubi, zaglavi u 3 poteza ${pct(m.stuck)}, ${m.solutions} najkraćih rješenja, ${m.blocks} blokova` : 'preveliko za mjerenje'}`);
  console.log(`  ${k}: ${key},`);
}
console.log(`\n${tries} pokušaja, nađeno ${found}.`);
