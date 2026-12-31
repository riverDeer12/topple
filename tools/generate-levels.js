// Generates levels by random placement + BFS solver, picking boards whose
// optimal solution length matches each spec. Writes web/levels.js.
// Run: npm run generate                      (default seed)
//      node tools/generate-levels.js 777          (custom seed)
//      node tools/generate-levels.js --only 18,19 (search only these levels, 1-based;
//                                                   run several in parallel, then a plain run)
// Every found level is cached in tools/.cache/, keyed by spec and seed, so an
// interrupted run keeps its progress and a plain run reuses the cache.
// Levels 1-10 share one random stream (kept so they stay as they were); from
// level 11 on each level has its own seed and can be searched independently.
const fs = require('fs');
const path = require('path');
const C = require('../web/core.js');
const G = require('../web/gen.js');
const Q = require('./level-quality.js');

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? new Set(args.splice(onlyAt, 2)[1].split(',').map(n => Number(n) - 1)) : null;
// --upto N writes only levels 1-N to web/levels.js (to release finished chapters while later ones are still searched).
const uptoAt = args.indexOf('--upto');
const upto = uptoAt >= 0 ? Number(args.splice(uptoAt, 2)[1]) : Infinity;
const BASE = Number(args[0] || 12345);
const INDEPENDENT_FROM = 10;
let seed = BASE;
// Legacy LCG for levels 1-10. seed * 1103515245 exceeds 2^53, so it loses
// precision and falls into a cycle of ~10k numbers; kept only so those levels
// stay the same. Independent levels use mulberry32 instead.
const lcg = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const mulberry32 = () => {
  seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let rnd = lcg;
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));

// Difficulty curve. opt = required optimal moves (max = accept a range).
const SPECS = [
  { opt: 2, n: 3, fixed: 0, ice: 0 },
  { opt: 3, n: 4, fixed: 0, ice: 0 },
  { opt: 3, n: 5, fixed: 1, ice: 0 },
  { opt: 4, n: 6, fixed: 1, ice: 0 },
  { opt: 5, n: 7, fixed: 1, ice: 0 },
  { opt: 4, n: 6, fixed: 1, ice: 1 },
  { opt: 5, n: 7, fixed: 2, ice: 1 },
  { opt: 6, n: 8, fixed: 1, ice: 2 },
  { opt: 7, n: 8, fixed: 2, ice: 2 },
  { opt: 8, max: 10, n: 8, fixed: 2, ice: 1 },
  // Heavy + fragile. Specs with heavy/balloon must actually need the mechanic:
  // turning those blocks into normal ones has to change the optimal solution.
  { opt: 3, n: 3, fixed: 0, ice: 0, heavy: 1, fragile: 1 },
  { opt: 4, n: 4, fixed: 1, ice: 0, heavy: 1, fragile: 2 },
  { opt: 5, n: 5, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  // Balloons.
  { opt: 3, n: 4, fixed: 0, ice: 0, balloon: 1 },
  { opt: 4, n: 5, fixed: 1, ice: 0, balloon: 1 },
  { opt: 5, n: 6, fixed: 1, ice: 1, balloon: 2 },
  // Everything together.
  { opt: 6, n: 5, fixed: 1, ice: 0, heavy: 1, fragile: 1, balloon: 1 },
  { opt: 7, max: 8, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  { opt: 8, max: 9, n: 7, fixed: 2, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  { opt: 9, max: 12, n: 8, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 2 },
  // Chapter 3 (21-30): target 5-7. Each chapter rotates stone/ice, heavy, balloon and mixed boards.
  { opt: 5, max: 6, n: 6, fixed: 1, ice: 1 },
  { opt: 5, max: 6, n: 5, fixed: 1, ice: 0, heavy: 1, fragile: 2 },
  { opt: 5, max: 6, n: 5, fixed: 1, ice: 1, balloon: 1 },
  { opt: 6, max: 7, n: 7, fixed: 2, ice: 1 },
  { opt: 6, max: 7, n: 5, fixed: 1, ice: 0, heavy: 1, fragile: 2 },
  { opt: 6, max: 7, n: 6, fixed: 1, ice: 1, balloon: 1 },
  { opt: 6, max: 7, n: 5, fixed: 1, ice: 0, heavy: 1, fragile: 1, balloon: 1 },
  { opt: 7, max: 8, n: 7, fixed: 1, ice: 2 },
  { opt: 7, max: 8, n: 6, fixed: 1, ice: 1, balloon: 2 },
  { opt: 7, max: 8, n: 6, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  // Chapter 4 (31-40): target 7-9.
  { opt: 7, max: 8, n: 8, fixed: 2, ice: 1 },
  { opt: 7, max: 8, n: 6, fixed: 2, ice: 0, heavy: 1, fragile: 2 },
  { opt: 7, max: 8, n: 7, fixed: 1, ice: 1, balloon: 1 },
  { opt: 7, max: 9, n: 6, fixed: 1, ice: 0, heavy: 1, fragile: 2, balloon: 1 },
  { opt: 8, max: 9, n: 8, fixed: 1, ice: 2 },
  { opt: 8, max: 9, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  { opt: 8, max: 9, n: 7, fixed: 2, ice: 1, balloon: 2 },
  { opt: 8, max: 10, n: 6, fixed: 1, ice: 1, heavy: 1, fragile: 1, balloon: 1 },
  { opt: 8, max: 10, n: 8, fixed: 2, ice: 2 },
  { opt: 8, max: 10, n: 7, fixed: 1, ice: 1, heavy: 2, fragile: 2 },
  // Chapter 5 (41-50): target 8-10.
  { opt: 8, max: 10, n: 8, fixed: 1, ice: 1, balloon: 1 },
  { opt: 9, max: 10, n: 8, fixed: 2, ice: 1 },
  { opt: 8, max: 10, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  { opt: 9, max: 10, n: 7, fixed: 2, ice: 1, heavy: 1, fragile: 2 },
  { opt: 9, max: 10, n: 8, fixed: 1, ice: 1, balloon: 2 },
  { opt: 9, max: 11, n: 9, fixed: 2, ice: 2 },
  { opt: 9, max: 11, n: 7, fixed: 1, ice: 1, heavy: 2, fragile: 2 }, // balloon dropped: no match in 1.5 h
  { opt: 9, max: 11, n: 8, fixed: 1, ice: 2, heavy: 1, fragile: 2 },
  { opt: 9, max: 11, n: 8, fixed: 2, ice: 1, balloon: 1 },
  { opt: 10, max: 11, n: 8, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  // Chapter 6 (51-60): target 9-12.
  { opt: 10, max: 12, n: 9, fixed: 2, ice: 1 },
  { opt: 10, max: 12, n: 8, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  { opt: 10, max: 12, n: 8, fixed: 1, ice: 1, balloon: 2 },
  { opt: 10, max: 12, n: 7, fixed: 2, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  { opt: 10, max: 12, n: 9, fixed: 1, ice: 2 },
  { opt: 10, max: 12, n: 8, fixed: 2, ice: 1, heavy: 2, fragile: 3 },
  { opt: 11, max: 13, n: 8, fixed: 1, ice: 2, balloon: 2 },
  // 58-60 were widened (and 58-59 slimmed down) after hours without a match at the first targets.
  { opt: 10, max: 13, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  { opt: 10, max: 14, n: 8, fixed: 2, ice: 2 },
  { opt: 11, max: 16, n: 8, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  // Chapter 7 (61-70), ice road: lots of ice. Targets 9-13; ranges keep the searches short.
  { opt: 9, max: 11, n: 8, fixed: 1, ice: 3 },
  { opt: 9, max: 11, n: 7, fixed: 2, ice: 2, balloon: 1 },
  { opt: 9, max: 11, n: 8, fixed: 1, ice: 3 },
  { opt: 9, max: 12, n: 7, fixed: 1, ice: 2, heavy: 1, fragile: 2 },
  { opt: 10, max: 12, n: 8, fixed: 2, ice: 3 },
  { opt: 10, max: 12, n: 7, fixed: 1, ice: 2, balloon: 1 },
  { opt: 10, max: 12, n: 8, fixed: 1, ice: 4 },
  { opt: 10, max: 12, n: 7, fixed: 1, ice: 2, heavy: 1, fragile: 2 },
  { opt: 10, max: 13, n: 8, fixed: 2, ice: 3 },
  { opt: 11, max: 13, n: 8, fixed: 1, ice: 3 },
  // Chapter 8 (71-80), a sky full of balloons.
  { opt: 9, max: 11, n: 7, fixed: 1, ice: 1, balloon: 2 },
  { opt: 9, max: 12, n: 8, fixed: 1, ice: 0, balloon: 2 },
  { opt: 10, max: 12, n: 7, fixed: 2, ice: 1, balloon: 1 },
  { opt: 10, max: 12, n: 7, fixed: 1, ice: 1, balloon: 3 },
  { opt: 10, max: 12, n: 8, fixed: 1, ice: 2, balloon: 2 },
  { opt: 10, max: 13, n: 7, fixed: 2, ice: 0, balloon: 2 },
  { opt: 10, max: 13, n: 8, fixed: 1, ice: 1, balloon: 2 },
  { opt: 11, max: 13, n: 7, fixed: 1, ice: 1, balloon: 3 },
  { opt: 11, max: 13, n: 8, fixed: 2, ice: 1, balloon: 2 },
  { opt: 11, max: 14, n: 8, fixed: 1, ice: 2, balloon: 2 },
  // Chapter 9 (81-90), brittle ground: heavy and cracked blocks.
  { opt: 9, max: 12, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  { opt: 10, max: 12, n: 7, fixed: 1, ice: 0, heavy: 2, fragile: 3 },
  { opt: 10, max: 12, n: 7, fixed: 2, ice: 1, heavy: 1, fragile: 2 },
  { opt: 9, max: 12, n: 6, fixed: 1, ice: 1, heavy: 2, fragile: 2 },
  { opt: 10, max: 13, n: 7, fixed: 1, ice: 2, heavy: 1, fragile: 3 },
  { opt: 10, max: 13, n: 7, fixed: 2, ice: 0, heavy: 2, fragile: 2 },
  { opt: 11, max: 13, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  { opt: 11, max: 13, n: 6, fixed: 1, ice: 1, heavy: 2, fragile: 3 },
  { opt: 10, max: 14, n: 7, fixed: 2, ice: 1, heavy: 1, fragile: 2 },
  { opt: 11, max: 14, n: 7, fixed: 1, ice: 2, heavy: 2, fragile: 3 },
  // Chapter 10 (91-100), grand finale: everything, the hardest targets.
  { opt: 10, max: 12, n: 8, fixed: 2, ice: 2 },
  { opt: 10, max: 13, n: 7, fixed: 1, ice: 1, balloon: 2 },
  { opt: 10, max: 13, n: 7, fixed: 1, ice: 1, heavy: 1, fragile: 2 },
  { opt: 9, max: 13, n: 6, fixed: 1, ice: 1, heavy: 1, fragile: 1, balloon: 1 },
  { opt: 10, max: 13, n: 9, fixed: 2, ice: 2 },
  { opt: 11, max: 14, n: 8, fixed: 1, ice: 1, balloon: 2 },
  { opt: 10, max: 14, n: 7, fixed: 2, ice: 1, heavy: 2, fragile: 2 },
  { opt: 11, max: 14, n: 6, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  { opt: 11, max: 15, n: 9, fixed: 2, ice: 2 },
  { opt: 10, max: 15, n: 6, fixed: 1, ice: 1, heavy: 1, fragile: 2, balloon: 1 },
  // Chapter 11 (101-110), one-way street: arrow blocks slide only one way.
  { opt: 6, max: 7, n: 5, fixed: 1, ice: 0, arrow: 2 },
  { opt: 6, max: 8, n: 5, fixed: 1, ice: 0, arrow: 2 },
  { opt: 7, max: 8, n: 6, fixed: 1, ice: 0, arrow: 2 },
  { opt: 7, max: 9, n: 5, fixed: 1, ice: 1, arrow: 2 },
  { opt: 8, max: 9, n: 6, fixed: 1, ice: 0, arrow: 3 },
  { opt: 8, max: 10, n: 6, fixed: 2, ice: 1, arrow: 2 },
  { opt: 9, max: 10, n: 6, fixed: 1, ice: 0, arrow: 3 },
  { opt: 9, max: 11, n: 6, fixed: 1, ice: 1, arrow: 2, balloon: 1 },
  { opt: 10, max: 12, n: 6, fixed: 1, ice: 0, arrow: 3, heavy: 1, fragile: 1 },
  { opt: 10, max: 12, n: 7, fixed: 2, ice: 1, arrow: 3 },
  // Chapter 12 (111-120), bouncy springs: a block that slides into a spring bounces back.
  { opt: 6, max: 7, n: 5, fixed: 0, ice: 0, spring: 1 },
  { opt: 6, max: 8, n: 5, fixed: 1, ice: 0, spring: 1 },
  { opt: 7, max: 8, n: 5, fixed: 1, ice: 1, spring: 1 },
  { opt: 7, max: 9, n: 6, fixed: 1, ice: 0, spring: 2 },
  { opt: 8, max: 9, n: 5, fixed: 1, ice: 0, spring: 1, arrow: 2 },
  { opt: 8, max: 10, n: 6, fixed: 1, ice: 1, spring: 2 },
  { opt: 9, max: 10, n: 5, fixed: 1, ice: 0, spring: 1, arrow: 2 },
  { opt: 9, max: 11, n: 6, fixed: 1, ice: 1, spring: 2, arrow: 1 },
  { opt: 10, max: 12, n: 5, fixed: 1, ice: 0, spring: 2, arrow: 2, balloon: 1 },
  { opt: 9, max: 12, n: 6, fixed: 1, ice: 1, spring: 2, arrow: 2 },
];

// Quality rules (tools/level-quality.js): every mechanic on the board changes the solution, at most
// one first move loses, a random player is not stuck too often. They hold for every level from
// QUALITY_FROM on and for any spec with its own `quality` (rules to change, e.g. { maxStuck: 0.5 }).
// Levels 1-120 were found before the rules and keep their boards (a rule would change them).
const QUALITY_FROM = 120; // 0-based: level 121
const rulesFor = (s, i) => s.quality || (i >= QUALITY_FROM ? {} : null);

const make = spec => G.make(spec, ri);
const needs = G.needs;

const CACHE = path.join(__dirname, '.cache');
fs.mkdirSync(CACHE, { recursive: true });
const cacheFile = (i, s, seedIn) => path.join(CACHE, `level-${i + 1}-${i >= INDEPENDENT_FROM ? 'm' : ''}${seedIn}-${Buffer.from(JSON.stringify(s)).toString('base64url').slice(0, 40)}.json`);

// Long searches save their progress (generator state + tries) every 25 tries, so a search
// that is stopped (e.g. by a time limit) continues where it left off with the same result.
const search = (s, progressFile, rules) => {
  let startTries = 0;
  if (progressFile && fs.existsSync(progressFile)) {
    const p = JSON.parse(fs.readFileSync(progressFile, 'utf8'));
    seed = p.seed; startTries = p.tries;
    console.log(`Razina: nastavljam od ${startTries}. pokušaja`);
  }
  const onTry = progressFile ? t => { if (t % 25 === 0 && t > startTries) fs.writeFileSync(progressFile, JSON.stringify({ seed, tries: t })); } : undefined;
  let res = G.search(s, ri, { startTries, onTry });
  // A board that breaks a rule is skipped and the search goes on from the same random stream.
  while (rules && res.level && Q.check(res.level, rules).length) res = G.search(s, ri, { startTries: res.tries, onTry });
  return res;
};

const out = [];
for (let i = 0; i < Math.min(SPECS.length, upto); i++) {
  const s = SPECS[i];
  if (i >= INDEPENDENT_FROM) { seed = (BASE + i * 7919) % 2147483648; rnd = mulberry32; }
  const seedIn = seed, file = cacheFile(i, s, seedIn);
  if (fs.existsSync(file)) {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    seed = c.seedOut;
    out.push(c.level);
    console.log(`Razina ${i + 1}: cilj ${c.level.opt} (iz cachea)`);
    continue;
  }
  if (only && !only.has(i)) {
    // A missing shared-stream level only matters if a later shared-stream level is wanted.
    if ([...only].some(j => j > i && j < INDEPENDENT_FROM)) { console.error(`Razina ${i + 1} nije u cacheu, a o njoj ovise kasnije razine.`); process.exit(1); }
    out.push(null);
    continue;
  }
  const t0 = Date.now();
  // Only independent levels (own seed, mulberry32) can resume: their state is just `seed`.
  const progressFile = i >= INDEPENDENT_FROM ? file.replace(/\.json$/, '.progress') : null;
  const { level, tries } = search(s, progressFile, rulesFor(s, i));
  if (!level) { console.error(`Nema razine ${i + 1} za cilj ${s.opt} nakon ${tries} pokušaja.`); process.exit(1); }
  fs.writeFileSync(file, JSON.stringify({ seedOut: seed, level }));
  if (progressFile) fs.rmSync(progressFile, { force: true });
  console.log(`Razina ${i + 1}: cilj ${level.opt} (${tries} pokušaja, ${Math.round((Date.now() - t0) / 1000)} s)`);
  out.push(level);
}
if (out.includes(null)) { console.log('Tražene razine su spremljene u cache. Pokreni bez --only za zapis u web/levels.js.'); process.exit(0); }

// Order changes from play data (/admin): pairs of 1-based level numbers swapped after generating.
// 5 <-> 6 (2026-11-20): level 5 was solved by 64% with 3 attempts, level 6 by everyone.
// 9 <-> 21, 10 <-> 24 (2026-11-26): the end of chapter 1 (7 and 9 moves, 3 min, 11 attempts) was
// harder than chapter 2's start; the easier stone-and-ice levels 21 and 24 take their place.
const SWAPS = [[5, 6], [9, 21], [10, 24]];
for (const [a, b] of SWAPS) if (out[a - 1] && out[b - 1]) [out[a - 1], out[b - 1]] = [out[b - 1], out[a - 1]];
// Boards replaced in place (same level number, same order), chosen with tools/level-metrics.js.
// 6 (2026-12-25): the old board (once level 5) took 11.4 attempts: 89% of its positions could no
// longer be won and 6 of its 16 first moves already lost it. The new one has the same target (5),
// only stone and plain blocks, and no position that cannot be won. The server still accepts
// solutions of the old board for a while (RETIRED in server/server.js), for players of app builds.
// 9 (2026-12-29): the board moved here from level 21 on 2026-11-26 had 92% of its positions that
// cannot be won, and a player trying moves got stuck within 3 of them almost every other time (47%);
// its ice did not change the solution. The new one keeps the target (5) and block types; 26% and 17%.
// 9 again (2026-12-30): in that board the ice did not change the solution either. This one (found with
// tools/find-board.js) opens with the ice sliding to the wall; 38% dead positions, stuck 21%.
// 5, 7, 8 (2026-12-29): gen.search only checks that an ice block can move, so the ice changed the
// solution in none of the chapter 1 levels (and in 11 of all 89 with ice). Level 5 brings in the
// ice; it and levels 7 and 8 now need it, with the same targets and block types.
// 23 (2026-12-30): 3 of its first moves lost it and a player trying moves was stuck within 3 of them
// 67% of the time, the worst of chapter 3 for its target (5); its ice did not matter. The new one
// (tools/find-board.js) opens with the ice and lets the balloon fly; no losing first move, 5%.
// 106, 117-120 (2026-12-30): the arrow of 106 and the springs of 116-120 did not change the
// solution, in the chapters that teach them. These boards come from tools/find-board.js --near (small
// changes to the old board, same target) and are no harsher than the boards they replace.
// 116 (2026-12-31): its springs did not change the solution and 5 first moves lost it. This board
// comes from a walk that keeps the spring needed while steering the target to 10 (same block types).
// 21, 24, 25, 26 (2026-12-31): the harshest boards of chapter 3 (4-6 losing first moves, stuck within
// 3 random moves 51-78%; the ice of 21, 24 and 26 did not change the solution). New boards from
// tools/find-board.js --steer: same targets and block types, at most 2 losing first moves, stuck 22-36%.
const REPLACE = {
  21: {"exit":7,"opt":7,"blocks":[[5,5,1,"f"],[1,6,2,"f"],[1,4,2,"r"],[2,5,1,"i"],[4,6,1,"i"],[4,4,2,"n"],[0,5,2,"n"],[3,7,2,"n"],[3,3,2,"n"]]},
  24: {"exit":7,"opt":9,"blocks":[[3,5,1,"f"],[3,3,1,"f"],[0,3,2,"r"],[2,4,1,"i"],[4,7,2,"n"],[0,6,3,"n"],[0,4,1,"n"],[0,5,3,"n"],[0,7,2,"n"],[0,2,3,"n"]]},
  25: {"exit":6,"opt":6,"blocks":[[4,3,1,"f"],[1,6,2,"r"],[3,5,1,"h"],[4,2,1,"k"],[3,7,3,"k"],[4,6,1,"n"],[3,6,1,"n"],[5,6,1,"n"],[0,7,2,"n"],[2,5,1,"n"],[0,6,1,"n"],[4,1,1,"n"],[2,4,2,"n"]]},
  26: {"exit":7,"opt":7,"blocks":[[0,5,3,"f"],[3,6,2,"r"],[5,0,1,"b"],[2,6,1,"i"],[5,7,1,"n"],[4,7,1,"n"],[1,7,2,"n"],[0,4,2,"n"],[3,5,2,"n"]]},
  116: {"exit":7,"opt":10,"blocks":[[3,3,1,"f"],[4,2,2,"r"],[5,4,1,"s"],[5,3,1,"s"],[4,7,1,"i"],[2,6,3,"n"],[2,7,1,"n"],[3,2,1,"n"],[1,5,2,"n"],[2,4,1,"n"],[3,7,1,"n"]]},
  106: {"exit":7,"opt":9,"blocks":[[0,4,1,"f"],[3,6,1,"f"],[0,2,2,"r"],[2,5,3,"a",-1],[4,1,2,"a",1],[4,7,1,"i"],[3,4,2,"n"],[1,3,3,"n"],[5,7,1,"n"],[2,2,3,"n"]]},
  117: {"exit":7,"opt":10,"blocks":[[0,6,1,"f"],[1,4,2,"r"],[1,5,1,"s"],[4,6,2,"a",-1],[0,5,1,"a",-1],[3,4,2,"n"],[4,5,1,"n"],[2,3,1,"n"],[3,7,3,"n"],[3,6,1,"n"],[1,2,3,"n"]]},
  118: {"exit":6,"opt":9,"blocks":[[0,4,1,"f"],[3,1,2,"r"],[0,1,1,"s"],[4,4,1,"s"],[3,6,3,"a",1],[2,2,3,"i"],[4,7,1,"n"],[4,3,2,"n"],[5,2,1,"n"],[2,5,2,"n"],[1,7,2,"n"]]},
  119: {"exit":6,"opt":10,"blocks":[[5,3,1,"f"],[0,2,2,"r"],[1,3,2,"b"],[0,5,1,"s"],[5,4,1,"s"],[2,2,3,"a",1],[3,4,2,"a",1],[2,7,3,"n"],[2,5,2,"n"],[0,4,2,"n"],[4,6,2,"n"],[2,6,1,"n"]]},
  120: {"exit":5,"opt":11,"blocks":[[4,3,2,"f"],[3,1,2,"r"],[2,7,1,"s"],[1,5,1,"s"],[4,5,1,"a",-1],[1,3,2,"a",-1],[1,1,2,"i"],[1,2,3,"n"],[3,6,3,"n"],[3,7,2,"n"],[4,2,1,"n"],[1,4,3,"n"]]},
  23: {"exit":5,"opt":5,"blocks":[[5,4,1,"f"],[3,2,2,"r"],[3,5,3,"b"],[4,3,2,"i"],[0,7,3,"n"],[1,4,3,"n"],[4,7,2,"n"]]},
  5: {"exit":5,"opt":4,"blocks":[[1,3,2,"f"],[0,2,2,"r"],[2,2,2,"i"],[5,5,1,"i"],[4,7,2,"n"],[1,7,1,"n"],[5,6,1,"n"]]},
  7: {"exit":4,"opt":5,"blocks":[[3,6,2,"f"],[3,3,2,"f"],[3,2,2,"r"],[4,5,2,"i"],[1,7,3,"n"],[1,5,3,"n"],[1,4,1,"n"],[5,3,1,"n"],[0,7,1,"n"],[5,4,1,"n"]]},
  8: {"exit":6,"opt":6,"blocks":[[2,4,1,"f"],[0,2,2,"r"],[2,5,3,"i"],[2,2,1,"n"],[3,6,3,"n"],[3,7,2,"n"],[3,4,3,"n"],[1,3,2,"n"],[1,7,1,"n"]]},
  9: {"exit":7,"opt":5,"blocks":[[0,5,2,"f"],[4,4,2,"r"],[3,6,3,"i"],[4,7,2,"n"],[0,7,1,"n"],[4,5,1,"n"],[3,5,1,"n"]]},
  6: {"exit":5,"opt":5,"blocks":[[1,4,2,"f"],[3,5,1,"f"],[1,3,2,"r"],[2,7,3,"n"],[1,6,2,"n"],[4,3,1,"n"],[4,4,1,"n"],[4,6,1,"n"],[4,5,2,"n"],[0,7,2,"n"]]},
};
for (const [n, level] of Object.entries(REPLACE)) if (out[n - 1]) out[n - 1] = level;
const body = out.map(l => '  ' + JSON.stringify(l)).join(',\n');
fs.writeFileSync(path.join(__dirname, '../web/levels.js'),
  '// Generated by tools/generate-levels.js, verified by tools/verify-levels.js.\n' +
  '// Block format: [x, y, width, type]  type: r = red, n = normal, i = ice, f = fixed stone,\n' +
  '//   h = heavy, k = fragile, b = balloon, s = spring, a = arrow (5th value: 1 right, -1 left)\n' +
  'const LEVELS = [\n' + body + '\n];\nif (typeof module !== "undefined") module.exports = LEVELS;\n');
console.log('Zapisano u web/levels.js');
