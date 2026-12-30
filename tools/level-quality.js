// Rules a new level or a replacement board has to pass, so the mistakes found in chapter 1 are not
// made again: ice that never changed the solution (gen.search only checks that an ice block can
// move) and boards whose first moves already lose (the old levels 6 and 9). Used by
// tools/generate-levels.js for new specs and by tools/find-board.js for replacement boards.
const C = require('../web/core.js');
const metrics = require('./level-metrics.js');

// Mechanics that must change the solution when they are on the board (stone is often just a floor).
const NEEDED = ['i', 'h', 'b', 'a', 's'];
const DEFAULTS = {
  needs: null,          // block types that must change the solution; null = every type of NEEDED on the board
  maxLosingFirst: 1,    // first moves after which the level cannot be won any more
  maxStuck: 0.4,        // chance to be stuck within 3 random moves (see level-metrics.js)
  stuckStates: 150000,  // the stuck measure walks every position; above this many it is skipped
  maxStates: 200000,    // solver budget per check
};

// True if the level gets a different target when blocks of type t act as `as` blocks. Unlike
// gen.needs, a solver that runs out of states is not taken as "needed": that is how the springs of
// levels 116-120 got through. Unknown counts as failing.
function needs(start, exit, opt, t, maxStates) {
  const plain = C.settle(start.map(b => (b.t === t ? { x: b.x, y: b.y, w: b.w, t: t === 's' ? 'f' : 'n' } : { ...b })));
  if (plain.some(b => b.g)) return true;
  const o = C.solve(plain, exit, maxStates);
  return o !== -2 && o !== opt;
}

// Returns the rules the level breaks, as short Croatian sentences; an empty list means it passes.
// The slow stuck measure runs only when everything else passed.
function check(level, rules = {}) {
  const r = { ...DEFAULTS, ...rules }, bad = [];
  const blocks = C.fromLevel(level.blocks), start = C.settle(blocks.map(b => ({ ...b })));
  if (C.key(start) !== C.key(blocks)) bad.push('nešto pada prije prvog poteza');
  const opt = C.solve(start.map(b => ({ ...b })), level.exit, r.maxStates);
  if (opt !== level.opt) { bad.push(`cilj ${level.opt}, a solver kaže ${opt}`); return bad; }
  const types = new Set(level.blocks.map(b => b[3]));
  for (const t of r.needs || NEEDED.filter(t => types.has(t))) {
    if (!types.has(t)) bad.push(`nema bloka ${t}`);
    else if (!needs(start, level.exit, opt, t, r.maxStates)) bad.push(`blok ${t} ne mijenja rješenje`);
  }
  const losing = C.moves(start).filter(m => C.solve(C.apply(start, m), level.exit, r.maxStates) === -1).length;
  if (losing > r.maxLosingFirst) bad.push(`${losing} prvih poteza gubi (najviše ${r.maxLosingFirst})`);
  if (r.maxStuck < 1 && !bad.length) {
    const m = metrics(level, r.stuckStates), s = m ? m.stuck : 0;
    if (s > r.maxStuck) bad.push(`zaglavi u 3 nasumična poteza ${Math.round(100 * s)} % (najviše ${Math.round(100 * r.maxStuck)} %)`);
  }
  return bad;
}

module.exports = { check, needs, DEFAULTS, NEEDED };
