// How forgiving a level is, from its whole state space: how many positions can be reached, how
// many of them can no longer be won (gravity cannot be undone, only Undo or Restart help), how
// many first moves are optimal or already lose, how many optimal solutions there are, and the
// chance that a player picking moves at random plays one. Used to choose replacement boards
// (REPLACE in tools/generate-levels.js) next to the play data in /admin.
// Run: node tools/level-metrics.js 5 6 7        (1-based level numbers)
const C = require('../web/core.js');

function metrics(level, cap = 300000) {
  const s0 = C.settle(C.fromLevel(level.blocks));
  const ids = new Map(), states = [], adj = [];
  const add = s => { const k = C.key(s); if (!ids.has(k)) { ids.set(k, states.length); states.push(s); } return ids.get(k); };
  add(s0);
  for (let i = 0; i < states.length; i++) {
    if (states.length > cap) return null; // too big to measure
    const s = states[i];
    adj[i] = C.won(s, level.exit) ? [] : C.moves(s).map(m => add(C.apply(s, m)));
  }
  // Moves to the exit from every position, by searching backwards from the won ones.
  const n = states.length, dist = new Array(n).fill(Infinity), rev = Array.from({ length: n }, () => []);
  adj.forEach((a, i) => a.forEach(j => rev[j].push(i)));
  let q = [];
  for (let i = 0; i < n; i++) if (C.won(states[i], level.exit)) { dist[i] = 0; q.push(i); }
  while (q.length) {
    const next = [];
    for (const j of q) for (const i of rev[j]) if (dist[i] === Infinity) { dist[i] = dist[j] + 1; next.push(i); }
    q = next;
  }
  const onPath = i => adj[i].filter(j => dist[j] === dist[i] - 1);
  const pMemo = new Map(), nMemo = new Map();
  const chance = i => { if (dist[i] === 0) return 1; if (!pMemo.has(i)) pMemo.set(i, onPath(i).reduce((t, j) => t + chance(j), 0) / adj[i].length); return pMemo.get(i); };
  const ways = i => { if (dist[i] === 0) return 1; if (!nMemo.has(i)) nMemo.set(i, onPath(i).reduce((t, j) => t + ways(j), 0)); return nMemo.get(i); };
  const dead = dist.filter(d => d === Infinity).length;
  // Chance that a player who tries moves at random is on a board that cannot be won any more
  // within 3 moves: closer to how a level feels than the share of all positions.
  const lost = (i, d) => dist[i] === 0 ? 0 : dist[i] === Infinity ? 1 : !d ? 0 : adj[i].reduce((t, j) => t + lost(j, d - 1), 0) / adj[i].length;
  return {
    stuck: lost(0, 3),
    opt: dist[0], states: n, dead, deadShare: dead / n,
    firstMoves: adj[0].length, optimalFirst: onPath(0).length, losingFirst: adj[0].filter(j => dist[j] === Infinity).length,
    solutions: dist[0] === Infinity ? 0 : ways(0), randomChance: dist[0] === Infinity ? 0 : chance(0),
    blocks: level.blocks.length, types: [...new Set(level.blocks.map(b => b[3]))].sort().join(''),
  };
}
module.exports = metrics;

if (require.main === module) {
  const LEVELS = require('../web/levels.js');
  const nums = process.argv.slice(2).map(Number).filter(x => x >= 1 && x <= LEVELS.length);
  if (!nums.length) { console.error('Upotreba: node tools/level-metrics.js 5 6 7'); process.exit(1); }
  const pct = x => (100 * x).toLocaleString('hr-HR', { maximumFractionDigits: 2 }) + ' %';
  for (const k of nums) {
    const m = metrics(LEVELS[k - 1]);
    if (!m) { console.log(`Razina ${k}: previše stanja za mjerenje`); continue; }
    console.log(`Razina ${k}: cilj ${m.opt}, ${m.blocks} blokova (${m.types}), ${m.states} stanja, ${pct(m.deadShare)} bez izlaza, `
      + `prvi potezi ${m.optimalFirst} dobra / ${m.losingFirst} gubi / ${m.firstMoves} ukupno, ${m.solutions} najkraćih rješenja, `
      + `nasumičnom igraču ${pct(m.randomChance)}, zaglavi u 3 nasumična poteza ${pct(m.stuck)}`);
  }
}
