// Searches a replacement board for a level (REPLACE in tools/generate-levels.js): same target and
// block types, and it has to pass the rules in tools/level-quality.js. Prints every board it finds
// with its measures; pick one, compare it with node tools/level-metrics.js, then put it in REPLACE
// and the old board in RETIRED (server/server.js).
// Run: node tools/find-board.js 7 [--minutes 5] [--seed 1] [--max-losing 1] [--max-stuck 0.35] [--needs i,f] [--states 100000]
// Several processes with different --seed values search in parallel.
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
