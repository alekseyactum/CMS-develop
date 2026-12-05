import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createVisualNavigator } from '../lib/navigation.mjs';
import { ready } from '../lib/capture.mjs';

test('visual navigator requires explicit dependencies and a boolean fresh control', () => {
  assert.throws(() => createVisualNavigator(), TypeError);
  assert.throws(() => createVisualNavigator({ load() {}, ready() {}, freshPages: 'false' }), TypeError);
});

test('fresh control and non-visual purposes never inspect or reuse page content', async () => {
  let loads = 0;
  const page = { viewportSize: () => ({ width: 800, height: 600 }), url: () => 'data:test' };
  for (const options of [{ freshPages: true, purpose: 'visual' }, { freshPages: false, purpose: 'performance' }]) {
    const navigator = createVisualNavigator({ load: async () => { loads++; }, ready: () => { throw new Error('Unexpected extra readiness'); }, freshPages: options.freshPages });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await navigator.prepare(page, 'data:test', '#root', { surface: 'header', purpose: options.purpose });
      assert.equal(result.kind, 'fresh');
      assert.equal(result.reusable, false);
      assert.equal(navigator.markState(page, 'default'), false);
    }
    assert.equal(navigator.stats.reused, 0);
    assert.doesNotThrow(() => JSON.stringify(navigator.stats));
  }
  assert.equal(loads, 4);
});

test('a fresh upcoming irreversible state does not build an unusable neutral baseline', async () => {
  let loads = 0;
  const page = { viewportSize: () => ({ width: 800, height: 600 }), url: () => 'data:test' };
  const navigator = createVisualNavigator({ load: async () => { loads++; }, ready: () => { throw new Error('Unneeded neutral proof'); } });
  const result = await navigator.prepare(page, 'data:test', '#root', { surface: 'header', state: 'services-open' });
  assert.equal(result.kind, 'fresh');
  assert.equal(result.reusable, false);
  assert.equal(navigator.markState(page, 'services-open'), false);
  assert.equal(loads, 1);
  assert.equal(navigator.stats.baselinesEstablished, 0);
});

const modulesDir = process.env.LAYOUT_AUDIT_MODULES_DIR;
const browserName = process.env.LAYOUT_AUDIT_BROWSER ?? 'chromium';
const fixture = (title = 'Fixture') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
*{box-sizing:border-box}body{margin:0;background:white;color:black;font:16px Arial}header,footer{padding:16px;background:#eee;width:100%}header{height:120px}footer{height:180px;margin-top:800px}
a,button{display:inline-block;margin-right:12px;padding:6px;border:1px solid black;color:black;background:white;font:16px Arial}
a:hover,button:hover{background:#8f8}a:focus,button:focus{outline:3px solid red}a:focus-visible,button:focus-visible{background:#ff0}canvas{display:block}
</style></head><body><header id="header"><span>${title}</span><a id="home" href="#unused">Home</a><button type="button" id="action">Action</button><canvas id="pixels" width="20" height="20"></canvas><div id="hidden" hidden data-depth="0">Hidden menu</div></header>
<footer id="footer"><button type="button" id="phone">Show number</button><a id="social" href="#unused">Social</a></footer>
<script>{document.getElementById('phone').onclick = event => {event.target.textContent='Synthetic revealed number';};const ctx=document.getElementById('pixels').getContext('2d');ctx.fillStyle='blue';ctx.fillRect(0,0,20,20);}</script></body></html>`;
const url = `data:text/html,${encodeURIComponent(fixture())}`;
const png = page => page.locator('#header').screenshot({ animations: 'disabled', caret: 'hide' });
const pngHash = buffer => createHash('sha256').update(buffer).digest('hex');

test(`offline ${browserName} navigation reuse matches fresh evidence and fails closed`, { skip: !modulesDir, timeout: 120000 }, async t => {
  const require = createRequire(path.join(path.resolve(modulesDir), '__audit_test.cjs'));
  const playwright = require('playwright');
  assert.ok(['chromium', 'firefox', 'webkit'].includes(browserName), 'Supported explicit test browser required.');
  const browser = await playwright[browserName].launch({ ...(browserName === 'chromium' ? { channel: 'chrome' } : {}), headless: true });
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, offline: true, serviceWorkers: 'block' });
  let externalRequests = 0;
  await context.route('**/*', route => { externalRequests++; return route.abort('blockedbyclient'); });
  const fixtureLoad = async (page, target, selector) => {
    // Match run.mjs's genuine fresh path, including its pre-navigation pointer.
    await page.mouse.move(0, page.viewportSize().height - 1);
    await page.goto(target, { waitUntil: 'load' });
    await ready(page, selector);
  };
  const harness = (overrides = {}) => {
    const calls = { loads: 0 };
    const navigator = createVisualNavigator({ load: async (...args) => { calls.loads++; await fixtureLoad(...args); }, ready, ...overrides });
    return { navigator, calls };
  };
  const prepare = (navigator, page, extra = {}) => navigator.prepare(page, url, '#header', { surface: 'header', ...extra });
  try {
    await t.test('header hover/focus reuse produces the same pixels as a fresh control', async () => {
      const page = await context.newPage(), control = await context.newPage();
      const { navigator, calls } = harness();
      try {
        assert.equal((await prepare(navigator, page)).kind, 'fresh');
        await fixtureLoad(control, url, '#header');
        const expected = await png(control);
        assert.equal(pngHash(await png(page)), pngHash(expected));
        await page.locator('#home').hover();
        assert.notEqual(pngHash(await png(page)), pngHash(expected));
        navigator.markState(page, 'navigation-hover');
        assert.equal((await prepare(navigator, page)).kind, 'reused');
        assert.equal(pngHash(await png(page)), pngHash(expected));
        await page.locator('#home').focus();
        await page.keyboard.press('Shift');
        assert.equal(await page.locator('#home').evaluate(element => element.matches(':focus-visible')), true);
        assert.notEqual(pngHash(await png(page)), pngHash(expected));
        navigator.markState(page, 'navigation-focus');
        assert.equal((await prepare(navigator, page)).kind, 'reused');
        assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
        assert.equal(pngHash(await png(page)), pngHash(expected));
        assert.equal(calls.loads, 1);
        assert.equal(navigator.stats.reused, 2);
      } finally { await page.close(); await control.close(); }
    });

    await t.test('footer reset uses its normal root capture position and matches a fresh footer', async () => {
      const page = await context.newPage(), control = await context.newPage();
      const { navigator, calls } = harness();
      try {
        await navigator.prepare(page, url, '#footer', { surface: 'footer' });
        await page.locator('#phone').focus();
        navigator.markState(page, 'phone-focus');
        assert.equal((await navigator.prepare(page, url, '#footer', { surface: 'footer' })).kind, 'reused');
        await fixtureLoad(control, url, '#footer');
        await control.locator('#footer').scrollIntoViewIfNeeded();
        await ready(control, '#footer');
        assert.equal(pngHash(await page.locator('#footer').screenshot()), pngHash(await control.locator('#footer').screenshot()));
        assert.equal(await page.evaluate(() => scrollY), await control.evaluate(() => scrollY));
        assert.equal(calls.loads, 1);
      } finally { await page.close(); await control.close(); }
    });

    await t.test('the next hover/focus state matches a fresh state, including focus-visible modality', async () => {
      const page = await context.newPage(), control = await context.newPage();
      const { navigator } = harness();
      const focusStyle = page => page.locator('#home').evaluate(element => ({
        focused: element.matches(':focus'), visible: element.matches(':focus-visible'),
        background: getComputedStyle(element).backgroundColor, outline: getComputedStyle(element).outline,
      }));
      try {
        await prepare(navigator, page, { state: 'default' });
        navigator.markState(page, 'default');
        for (const state of ['navigation-hover', 'navigation-focus']) {
          await prepare(navigator, page, { state });
          await fixtureLoad(control, url, '#header');
          const observed = [];
          for (const current of [page, control]) {
            if (state === 'navigation-hover') await current.locator('#home').hover();
            else await current.locator('#home').focus();
            await ready(current, '#header');
            // Capture immediately, like run.mjs. Moving the pointer to another
            // page can remove Firefox's hover from the first page afterwards.
            observed.push({ style: await focusStyle(current), png: pngHash(await png(current)) });
          }
          assert.deepEqual(observed[0], observed[1], state);
          navigator.markState(page, state);
        }
      } finally { await page.close(); await control.close(); }
    });

    await t.test('hidden state contamination forces fresh navigation even when pixels match', async () => {
      const page = await context.newPage(), { navigator, calls } = harness();
      try {
        await prepare(navigator, page);
        const before = await png(page);
        // Intentionally corrupt only this offline fixture, never a live page.
        await page.locator('#hidden').evaluate(element => { element.dataset.depth = '2'; });
        assert.equal(pngHash(await png(page)), pngHash(before));
        navigator.markState(page, 'default');
        const result = await prepare(navigator, page);
        assert.equal(result.kind, 'fresh');
        assert.equal(result.reason, 'neutral-signature-mismatch');
        assert.equal(await page.locator('#hidden').getAttribute('data-depth'), '0');
        assert.equal(calls.loads, 2);
        assert.equal(navigator.stats.fallbackReasons['neutral-signature-mismatch'], 1);
      } finally { await page.close(); }
    });

    await t.test('paint-only canvas contamination forces exact-screenshot fallback', async () => {
      const page = await context.newPage(), { navigator, calls } = harness();
      try {
        await prepare(navigator, page);
        await page.locator('#pixels').evaluate(element => { const ctx = element.getContext('2d'); ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 20, 20); });
        navigator.markState(page, 'default');
        const result = await prepare(navigator, page);
        assert.equal(result.kind, 'fresh');
        assert.equal(result.reason, 'neutral-screenshot-mismatch');
        assert.equal(calls.loads, 2);
      } finally { await page.close(); }
    });

    await t.test('revealed phone, every menu/depth/sticky and unknown states always reload', async () => {
      const page = await context.newPage(), { navigator, calls } = harness();
      try {
        await prepare(navigator, page);
        const states = ['phone-revealed', 'phone-revealed-hover', 'services-open', 'about-open', 'locale-open',
          'mobile-root', 'mobile-practice', 'mobile-service', 'mobile-back', 'sticky', 'sticky-services', 'unknown'];
        for (const state of states) {
          if (state === 'phone-revealed') await page.locator('#phone').click();
          assert.equal(navigator.markState(page, state), false);
          const result = await prepare(navigator, page);
          assert.equal(result.kind, 'fresh');
          assert.equal(result.reason, 'previous-state-not-reversible');
          assert.equal(await page.locator('#phone').innerText(), 'Show number');
        }
        assert.equal(calls.loads, states.length + 1);
        assert.equal(navigator.stats.reused, 0);
      } finally { await page.close(); }
    });

    await t.test('URL, viewport, surface, selector and external document changes cannot reuse', async () => {
      const page = await context.newPage(), { navigator, calls } = harness();
      try {
        await prepare(navigator, page); navigator.markState(page, 'default');
        await page.setViewportSize({ width: 500, height: 600 });
        assert.equal((await prepare(navigator, page)).reason, 'identity-changed'); navigator.markState(page, 'default');
        const otherUrl = `data:text/html,${encodeURIComponent(fixture('Other'))}`;
        assert.equal((await navigator.prepare(page, otherUrl, '#header', { surface: 'header' })).reason, 'identity-changed'); navigator.markState(page, 'default');
        assert.equal((await navigator.prepare(page, otherUrl, '#header', { surface: 'other-surface' })).reason, 'identity-changed'); navigator.markState(page, 'default');
        assert.equal((await navigator.prepare(page, otherUrl, 'header', { surface: 'other-surface' })).reason, 'identity-changed'); navigator.markState(page, 'default');
        await page.goto(otherUrl); // Same URL but a different untracked document.
        assert.equal((await navigator.prepare(page, otherUrl, 'header', { surface: 'other-surface' })).reason, 'neutral-signature-mismatch');
        assert.equal(calls.loads, 6);
        assert.equal(navigator.stats.reused, 0);
      } finally { await page.close(); }
    });

    await t.test('unmarked states, explicit invalidation and reset errors cannot retain permission', async () => {
      const page = await context.newPage();
      let rejectReady = false;
      const { navigator, calls } = harness({ ready: async (...args) => {
        if (rejectReady) { rejectReady = false; throw new Error('Synthetic readiness error'); }
        await ready(...args);
      } });
      try {
        await prepare(navigator, page);
        assert.equal((await prepare(navigator, page)).reason, 'previous-state-not-reversible');
        navigator.markState(page, 'default'); navigator.invalidate(page);
        assert.equal((await prepare(navigator, page)).reason, 'no-neutral-baseline');
        navigator.markState(page, 'default'); rejectReady = true;
        assert.equal((await prepare(navigator, page)).reason, 'neutral-proof-error');
        assert.equal(calls.loads, 4);
        assert.equal(navigator.stats.errors, 1);
        assert.equal(navigator.stats.invalidations, 1);
      } finally { await page.close(); }
    });

    await t.test('failed fresh baseline proof reloads cleanly once and leaves reuse disabled', async () => {
      const page = await context.newPage();
      const { navigator, calls } = harness({ ready: async () => { throw new Error('Synthetic unstable neutral baseline'); } });
      try {
        const result = await prepare(navigator, page);
        assert.deepEqual(result, { kind: 'fresh', reason: 'fresh-neutral-proof-error', reusable: false });
        assert.equal(calls.loads, 2);
        assert.equal(navigator.markState(page, 'default'), false);
        assert.equal(navigator.stats.baselinesEstablished, 0);
        assert.equal(navigator.stats.fallbackReasons['fresh-neutral-proof-error'], 1);
      } finally { await page.close(); }
    });

    await t.test('failed fresh load propagates without allowing the old baseline to be reused', async () => {
      const page = await context.newPage();
      let rejectLoad = false, loads = 0;
      const navigator = createVisualNavigator({ ready, load: async (...args) => {
        loads++;
        if (rejectLoad) { rejectLoad = false; throw new Error('Synthetic navigation failure'); }
        await fixtureLoad(...args);
      } });
      try {
        await prepare(navigator, page); navigator.markState(page, 'phone-revealed');
        rejectLoad = true;
        await assert.rejects(prepare(navigator, page), /Synthetic navigation failure/);
        assert.equal(navigator.markState(page, 'default'), false);
        assert.equal((await prepare(navigator, page)).reason, 'no-neutral-baseline');
        assert.equal(loads, 3);
        assert.equal(navigator.stats.reused, 0);
      } finally { await page.close(); }
    });
    assert.equal(externalRequests, 0);
  } finally { await context.close(); await browser.close(); }
});
