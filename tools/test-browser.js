// Browser tests of the game's first minutes (igra.html) with Playwright: a new player, a player
// with progress, a signed-in player, broken local storage, the daily offer after level 3 and the
// new player's path (/api/funnel, answered here by a fake server). Run: npm run test:browser
// Needs Playwright with Chromium (as tools/make-video.js); not part of npm test.
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('playwright');
const C = require('../web/core.js');
const LEVELS = require('../web/levels.js');

const WEB = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon' };
const PHONE = { width: 375, height: 667 }, DESKTOP = { width: 1280, height: 800 };
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

function serve() {
  const srv = http.createServer((req, res) => {
    const p = path.join(WEB, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!p.startsWith(WEB) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
    fs.createReadStream(p).pipe(res);
  });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv)));
}

(async () => {
  const srv = await serve();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const browser = await chromium.launch();
  let fail = 0;
  const funnel = [], plays = [];
  // A page with the given local storage; the game talks to a fake API that records /api/funnel.
  async function open({ viewport = PHONE, storage = {}, api = 'ok', before, query = '', locale } = {}) {
    const ctx = await browser.newContext({ viewport, userAgent: UA, ...(locale ? { locale } : {}) });
    await ctx.addInitScript(s => { if (!sessionStorage.getItem('seeded')) { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, storage);
    if (before) await ctx.addInitScript(before);
    await ctx.route('**/config.js', async r => { const res = await r.fetch(); r.fulfill({ response: res, body: (await res.text()) + "\nwindow.TOPPLE_API = 'http://api.test'; window.TOPPLE_ADS = { client: '', test: false, simulate: false };" }); });
    await ctx.route('http://api.test/**', r => {
      if (api === 'down') return r.abort();
      if (r.request().url().endsWith('/api/funnel')) funnel.push(JSON.parse(r.request().postData()));
      if (r.request().url().endsWith('/api/play')) plays.push(JSON.parse(r.request().postData()));
      r.fulfill({ status: api === 'error' ? 500 : 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: api === 'error' ? '{}' : '{"ok":true}' });
    });
    await ctx.route(/fonts\.googleapis|fonts\.gstatic|googlesyndication|applemarketingtools/, r => r.abort());
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', e => page.errors.push(e.message));
    await page.goto(base + '/igra.html' + query);
    await page.waitForFunction(() => document.getElementById('lvlLabel').textContent.length > 0);
    await page.waitForTimeout(400);
    return page;
  }
  const overlays = page => page.evaluate(() => ['menuBox', 'loginBox', 'introBox', 'winBox', 'hintBox'].filter(id => !document.getElementById(id).hidden));
  const level = page => page.evaluate(() => ctx.mode === 'campaign' ? ctx.key + 1 : ctx.mode);
  const hand = page => page.evaluate(() => !!document.querySelector('#board .hand'));
  const settle = page => page.waitForFunction(() => !busy);
  // Drags a block with the mouse from its middle to the middle of the outline (no click before).
  async function dragToGhost(page) {
    const from = await page.locator('.blk.hinted').boundingBox(), to = await page.locator('.ghost').boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    await settle(page);
  }
  async function solve(page) { // plays the shortest solution of the open level
    const moves = await page.evaluate(() => solvePath(blocks.map(b => ({ ...b })), ctx.level.exit));
    for (const [k, d] of moves) { await settle(page); await page.evaluate(([k, d]) => commit(k, d, 1), [k, d]); }
    await page.waitForFunction(() => !document.getElementById('winBox').hidden, null, { timeout: 8000 });
  }
  const test = async (name, fn) => {
    try { await fn(); console.log('ok   ' + name); }
    catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + e.message.split('\n')[0]); }
  };

  for (const [label, viewport] of [['phone 375 px', PHONE], ['desktop', DESKTOP]]) {
    await test(`new player (${label}): level 1 at once, first move by dragging without any click before`, async () => {
      const page = await open({ viewport });
      assert.deepStrictEqual(await overlays(page), []);
      assert.strictEqual(await level(page), 1);
      assert.ok(await hand(page), 'the finger shows the first move');
      const text = await page.textContent('#hint');
      assert.ok(text && !/[.!?]\s+\S/.test(text.trim()), 'one short sentence: ' + text);
      await dragToGhost(page);
      assert.strictEqual(await page.evaluate(() => hist.length), 1, 'the move was made');
      assert.ok(!(await hand(page)), 'help is gone after the move');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });
  }
  await test('new player: the finger comes back only after a stall, then level 1 is solved and Next is the main button', async () => {
    const page = await open();
    await dragToGhost(page);
    await page.waitForTimeout(2000);
    assert.ok(!(await hand(page)), 'not right after the move');
    await page.waitForSelector('#board .hand', { timeout: 9000 });
    await dragToGhost(page);
    await page.waitForFunction(() => !document.getElementById('winBox').hidden, null, { timeout: 8000 });
    await page.waitForTimeout(700);
    assert.ok(await page.isVisible('#next'), 'Next level is shown');
    assert.strictEqual(await page.evaluate(() => document.getElementById('next').className), 'go');
    assert.ok(await page.isHidden('#menuBox'));
    await page.click('#next');
    assert.strictEqual(await level(page), 2);
    assert.deepStrictEqual(await overlays(page), [], 'no menu after level 1');
    await page.context().close();
  });
  await test('new player who drags the red block left on level 1: told at once that it is stuck, Undo points the way back', async () => {
    const page = await open();
    await page.evaluate(() => commit(0, -1, 1)); // the red block falls next to a block it cannot pass
    await settle(page); await page.waitForTimeout(300);
    assert.strictEqual(await page.textContent('#hint'), await page.evaluate(() => t('coach.stuck')));
    assert.ok(await page.evaluate(() => document.getElementById('undo').classList.contains('pulse')));
    assert.ok(!(await hand(page)));
    await page.click('#undo'); await settle(page); await page.waitForTimeout(300);
    assert.ok(!(await page.evaluate(() => document.getElementById('undo').classList.contains('pulse'))));
    assert.ok(await hand(page), 'the finger shows the right first move again');
    await dragToGhost(page);
    await page.waitForSelector('#board .hand', { timeout: 9000 });
    await dragToGhost(page);
    await page.waitForFunction(() => !document.getElementById('winBox').hidden, null, { timeout: 8000 });
    await page.context().close();
  });
  await test('player with 1 level: no menu and no help, straight on with level 2', async () => {
    const page = await open({ storage: { 'topple-best': '{"0":3}' } });
    assert.deepStrictEqual(await overlays(page), []);
    assert.strictEqual(await level(page), 2);
    assert.ok(!(await hand(page)));
    await page.context().close();
  });
  await test('player with 3 levels: menu as before, no help', async () => {
    const page = await open({ storage: { 'topple-best': '{"0":3,"1":3,"2":2}' } });
    assert.deepStrictEqual(await overlays(page), ['menuBox']);
    assert.ok(!(await hand(page)));
    await page.click('#menuBox .go, #mPlay').catch(() => {});
    await page.context().close();
  });
  await test('signed-in player on a new device (no local progress): menu, no help for new players', async () => {
    const page = await open({ storage: { 'topple-user': JSON.stringify({ name: 'Ana', token: 'x'.repeat(32) }) } });
    assert.deepStrictEqual(await overlays(page), ['menuBox']);
    assert.ok(!(await hand(page)));
    await page.context().close();
  });
  await test('menu stays one tap away for a new player', async () => {
    const page = await open();
    await page.click('#menu');
    assert.deepStrictEqual(await overlays(page), ['menuBox']);
    await page.context().close();
  });
  await test('broken local storage: the game still starts and can be played', async () => {
    const page = await open({ before: () => {
      Storage.prototype.getItem = () => { throw new Error('SecurityError'); };
      Storage.prototype.setItem = () => { throw new Error('QuotaExceededError'); };
    } });
    assert.strictEqual(await level(page), 1);
    await solve(page);
    assert.deepStrictEqual(page.errors, []);
    await page.context().close();
  });
  await test('after level 3: the daily puzzle is offered once and can be skipped', async () => {
    const page = await open({ storage: { 'topple-best': '{"0":3,"1":3}' } });
    assert.strictEqual(await level(page), 3);
    await solve(page);
    await page.waitForTimeout(700);
    assert.ok(await page.isVisible('#winDaily'), 'offered');
    assert.ok(await page.isVisible('#next'), 'Next level stays');
    await page.click('#dailySkip');
    assert.ok(await page.isHidden('#winDaily'));
    await page.click('#retry').catch(() => page.evaluate(() => show(ctx)));
    await solve(page);
    await page.waitForTimeout(700);
    assert.ok(await page.isHidden('#winDaily'), 'only once');
    await page.context().close();
    const p2 = await open({ storage: { 'topple-best': '{"0":3,"1":3}' } });
    await solve(p2); await p2.waitForTimeout(700);
    await p2.click('#dailyGo');
    assert.strictEqual(await level(p2), 'daily');
    await p2.context().close();
  });
  await test('new player path: open, first move, level 1, each once, with the source of the first visit', async () => {
    funnel.length = 0;
    const page = await open({ storage: { 'topple-src': JSON.stringify({ src: 'tiktok', campaign: 'lvl11', ref: 'tiktok.com' }) } });
    await solve(page);
    await page.waitForTimeout(500);
    await page.reload(); await page.waitForTimeout(800);
    assert.deepStrictEqual(funnel.map(f => f.step), ['open', 'move', 'solve1']);
    assert.deepStrictEqual([funnel[0].src, funnel[0].campaign, funnel[0].ref, funnel[0].bot], ['tiktok', 'lvl11', 'tiktok.com', true]); // Playwright sets navigator.webdriver: flagged as a bot
    assert.ok(funnel.every(f => f.gid === funnel[0].gid && /^\d{4}-\d{2}-\d{2}$/.test(f.day)));
    await page.context().close();
  });
  await test('player with progress sends no path; a broken or missing API does not stop the game', async () => {
    funnel.length = 0;
    const p1 = await open({ storage: { 'topple-best': '{"0":3}' } });
    await p1.waitForTimeout(300);
    assert.strictEqual(funnel.length, 0);
    await p1.context().close();
    for (const api of ['error', 'down']) {
      const page = await open({ api });
      await solve(page);
      assert.deepStrictEqual(page.errors, [], api);
      await page.context().close();
    }
  });

  await test('?level=101 for a new player: that level at once, only its new blocks explained, nothing unlocked or saved', async () => {
    plays.length = 0;
    const page = await open({ query: '?level=101&utm_source=tiktok' });
    assert.strictEqual(await level(page), 101);
    assert.deepStrictEqual(await overlays(page), ['introBox'], 'the new block types, no menu');
    assert.ok(!(await page.isVisible('#introRules')), 'not the whole rules page');
    await page.click('#introOk');
    assert.deepStrictEqual(await overlays(page), []);
    await solve(page);
    await page.waitForTimeout(700);
    assert.ok((await page.textContent('#winText')).length > 0);
    assert.strictEqual(await page.evaluate(() => JSON.stringify(best)), '{}', 'no stars, nothing unlocked');
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('topple-last')), null);
    assert.strictEqual(plays.length, 0, 'not counted as level data');
    assert.strictEqual(await page.textContent('#next'), await page.evaluate(() => t('link.start')));
    await page.click('#next');
    assert.strictEqual(await level(page), 1, 'level 1 offered after the linked level');
    assert.ok(await hand(page), 'with the guided start of a new player');
    await page.context().close();
  });
  await test('?level=N already unlocked: played and saved as usual, no menu', async () => {
    const page = await open({ storage: { 'topple-best': '{"0":3,"1":3,"2":3,"3":3}' }, query: '?level=2' });
    assert.strictEqual(await level(page), 2);
    assert.deepStrictEqual(await overlays(page), []);
    await solve(page);
    assert.ok(await page.evaluate(() => !ctx.linked && best[1] === 3));
    await page.context().close();
  });
  await test('?level=N locked for a player with progress: after it, back to their own furthest level', async () => {
    const page = await open({ storage: { 'topple-best': '{"0":3,"1":2}' }, query: '?level=40' });
    assert.strictEqual(await level(page), 40);
    if (await page.isVisible('#introOk')) await page.click('#introOk');
    await solve(page);
    assert.strictEqual(await page.evaluate(() => JSON.stringify(best)), '{"0":3,"1":2}');
    assert.strictEqual(await page.textContent('#next'), await page.evaluate(() => t('link.continue')));
    await page.click('#next');
    assert.strictEqual(await level(page), 3);
    await page.context().close();
  });
  for (const bad of ['?level=0', '?level=abc', '?level=999', '?level=-3', '?level=1e2', '?level=101abc', '?level=', '?level=%00', '?level=05']) {
    await test(`invalid ${bad}: the usual start, no error`, async () => {
      const page = await open({ query: bad });
      assert.strictEqual(await level(page), 1);
      assert.ok(await hand(page), 'new player start');
      assert.deepStrictEqual(page.errors, []);
      await page.context().close();
    });
  }

  for (const [locale, saved, want] of [['de-DE', null, 'de'], ['it-IT', null, 'it'], ['fr-FR', null, 'en'], ['ja', null, 'en'], ['sr-RS', null, 'hr'], ['de-DE', 'it', 'it']]) {
    await test(`language: browser ${locale}${saved ? `, chosen ${saved}` : ''} -> ${want}`, async () => {
      const page = await open({ locale, storage: saved ? { 'topple-lang': saved } : {} });
      assert.strictEqual(await page.evaluate(() => document.documentElement.lang), want);
      await page.context().close();
    });
  }

  await browser.close();
  srv.close();
  if (fail) { console.error(`${fail} test(ova) u pregledniku pada.`); process.exit(1); }
  console.log('Svi testovi u pregledniku prolaze.');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
