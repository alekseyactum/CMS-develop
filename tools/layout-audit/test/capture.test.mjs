import test from 'node:test';
import assert from 'node:assert/strict';
import { ready, capture, installPerformanceObservers, readPerformance } from '../lib/capture.mjs';

async function globals(values, callback) {
  const original = Object.fromEntries(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  try { return await callback(); }
  finally { for (const [key, descriptor] of Object.entries(original)) if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
}
const evaluatePage = { evaluate: async (fn, args) => fn(args), addInitScript: async fn => fn() };
const style = { display: 'block', visibility: 'visible', opacity: '1', fontStyle: 'normal', fontWeight: '400', fontSize: '16px', fontFamily: 'Arial', overflowX: 'visible' };
function node(text, { x = 0, y = 0, width = 100, height = 20, tag = 'DIV' } = {}) {
  return { tagName: tag, innerText: text, textContent: text,
    childNodes: text ? [{ nodeType: 3, textContent: text }] : [], children: [],
    scrollWidth: width, clientWidth: width,
    getBoundingClientRect: () => ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }),
    querySelectorAll: () => [], getAttribute: () => null };
}
function domFixture() {
  const child = node('Menu', { x: 30, y: 40, tag: 'BUTTON' });
  const root = node('Menu', { x: 10, y: 20, width: 320, height: 100, tag: 'HEADER' });
  root.children = [child]; root.childNodes = [];
  root.querySelectorAll = selector => selector === '*' || selector === 'button' ? [child] : [];
  const document = { querySelector: selector => selector === 'header' ? root : null,
    documentElement: { scrollWidth: 320 }, fonts: { status: 'loaded', check: () => true },
    createRange: () => ({ selectNodeContents() {}, getClientRects: () => [{ width: 30, height: 20, top: 40, bottom: 60 }], detach() {} }) };
  return { root, child, document, getComputedStyle: () => style, innerWidth: 320, innerHeight: 900, location: { href: 'https://example.invalid/' } };
}

test('ready uses visible locator, animation-frame polling and stable resources, not a fixed sleep', async () => {
  const fixture = domFixture();
  const calls = [];
  const page = { ...evaluatePage, locator: selector => ({ first: () => ({ waitFor: async options => calls.push({ selector, options }) }) }),
    waitForFunction: async (fn, args, options) => {
      assert.equal(options.polling, 'raf');
      assert.equal(fn(args), false); assert.equal(fn(args), false); assert.equal(fn(args), false); assert.equal(fn(args), true);
    } };
  await globals({ ...fixture, __actumLayoutAuditReadiness: undefined }, async () => {
    const result = await ready(page, 'header');
    assert.equal(result.stableFrames, 4);
    assert.deepEqual(calls[0], { selector: 'header', options: { state: 'visible', timeout: 15000 } });
    assert.deepEqual(Object.keys(globalThis.__actumLayoutAuditReadiness), []);
  });
});

test('ready resets stability after geometry changes and waits for fonts', async () => {
  const fixture = domFixture();
  let width = 320;
  fixture.root.getBoundingClientRect = () => ({ x: 0, y: 0, width, height: 100, top: 0, bottom: 100, right: width, left: 0 });
  const page = { ...evaluatePage, locator: () => ({ first: () => ({ waitFor: async () => {} }) }), waitForFunction: async (fn, args) => {
    fixture.document.fonts.status = 'loading'; assert.equal(fn(args), false);
    fixture.document.fonts.status = 'loaded'; assert.equal(fn(args), false);
    width = 321; assert.equal(fn(args), false);
    assert.equal(fn(args), true);
  } };
  await globals({ ...fixture, __actumLayoutAuditReadiness: undefined }, () => ready(page, 'header', { stableFrames: 2 }));
  await assert.rejects(() => ready(page, 'header', { stableFrames: 1 }), TypeError);
});

test('capture returns relative geometry, exact content hash, styles and explicit missing mapping notes', async () => {
  const fixture = domFixture();
  await globals(fixture, async () => {
    const result = await capture(evaluatePage, 'header', { menu: { selector: 'button', text: 'Menu' }, missing: { selector: '.missing' } });
    assert.deepEqual(result.elements.menu.rect, { x: 20, y: 20, width: 100, height: 20 });
    assert.equal(result.elements.menu.styles.fontFamily, 'Arial');
    assert.equal(result.elements.menu.fontsLoaded, true);
    assert.equal(result.elements.menu.layout.lineCount, 1);
    assert.match(result.contentSignature, /^[a-f0-9]{64}$/);
    assert.equal(result.notes[0].status, 'not_checked');
    assert.equal(result.notes[0].element, 'missing');
    assert.equal(result.overflow.document.delta, 0);
    assert.deepEqual(result.brokenImages, []);
    assert.match(result.fontEvidence.limitation, /does not identify/);
    const again = await capture(evaluatePage, 'header');
    assert.equal(again.contentSignature, result.contentSignature);
  });
});

test('missing root and unavailable fonts never become a successful measurement', async () => {
  const fixture = domFixture(); fixture.document.fonts = undefined;
  await globals(fixture, async () => {
    const absent = await capture(evaluatePage, '.absent');
    assert.equal(absent.root, null); assert.equal(absent.contentSignature, null);
    assert.equal(absent.notes[0].status, 'not_checked');
    const result = await capture(evaluatePage, 'header', { menu: { selector: 'button' } });
    assert.equal(result.root.fontsLoaded, false); assert.equal(result.elements.menu.fontsLoaded, false);
    assert.equal(result.fontEvidence.supported, false);
    assert.equal(result.fontEvidence.checks[0].loaded, null);
  });
});

test('ambiguous selectors require explicit index and hidden targets are not called defects', async () => {
  const fixture = domFixture();
  const second = node('Other');
  fixture.root.querySelectorAll = selector => selector === '*' || selector === 'button' ? [fixture.child, second] : [];
  await globals(fixture, async () => {
    const ambiguous = await capture(evaluatePage, 'header', { menu: { selector: 'button' } });
    assert.equal(ambiguous.notes[0].count, 2);
    assert.deepEqual(ambiguous.elements, {});
    const indexed = await capture(evaluatePage, 'header', { menu: { selector: 'button', index: 1 } });
    assert.equal(indexed.elements.menu.id, 'menu');
  });
});

test('broken image evidence strips URL query/hash and keeps resource failure separate', async () => {
  const fixture = domFixture();
  const image = { ...node('', { tag: 'IMG' }), complete: true, naturalWidth: 0, currentSrc: 'https://images.invalid/logo.png?secret=do-not-log#hash', alt: 'Logo', getAttribute: name => name === 'src' ? '/logo.png' : null };
  fixture.root.querySelectorAll = selector => selector === '*' ? [fixture.child, image] : selector === 'img' ? [image] : [];
  await globals(fixture, async () => {
    const result = await capture(evaluatePage, 'header');
    assert.equal(result.brokenImages[0].source, 'https://images.invalid/logo.png');
    assert.equal(JSON.stringify(result).includes('do-not-log'), false);
  });
});

function performanceFixture(types) {
  const observers = new Map();
  class FakeObserver {
    static supportedEntryTypes = types;
    constructor(callback) { this.callback = callback; }
    observe({ type, buffered }) { assert.equal(buffered, true); observers.set(type, this.callback); }
  }
  return { observers, PerformanceObserver: FakeObserver, performance: { now: () => 1234 }, __actumLayoutAuditPerf: undefined };
}

test('unsupported performance metrics remain null, not zero', async () => {
  const fixture = performanceFixture([]);
  await globals(fixture, async () => {
    const before = await readPerformance(evaluatePage); assert.equal(before.lcpMs, null);
    await installPerformanceObservers(evaluatePage);
    const result = await readPerformance(evaluatePage);
    assert.deepEqual(result.supported, { lcp: false, cls: false, longtask: false });
    assert.equal(result.lcpMs, null); assert.equal(result.cls, null); assert.equal(result.longTasks, null);
  });
});

test('CLS uses maximum session window, excludes recent-input shifts and LCP remains a lab observation', async () => {
  const fixture = performanceFixture(['largest-contentful-paint', 'layout-shift', 'longtask']);
  await globals(fixture, async () => {
    await installPerformanceObservers(evaluatePage);
    const cls = fixture.observers.get('layout-shift');
    cls({ getEntries: () => [{ startTime: 100, value: 0.03 }, { startTime: 300, value: 0.04 }, { startTime: 350, value: 0.9, hadRecentInput: true }, { startTime: 1500, value: 0.02 }] });
    fixture.observers.get('largest-contentful-paint')({ getEntries: () => [{ startTime: 1200 }, { startTime: 1500 }] });
    fixture.observers.get('longtask')({ getEntries: () => [{ startTime: 400, duration: 60 }] });
    const result = await readPerformance(evaluatePage);
    assert.equal(result.cls, 0.07); assert.equal(result.lcpMs, 1500);
    assert.deepEqual(result.longTasks, [{ startTime: 400, duration: 60 }]);
    assert.match(result.scope, /no field Core Web Vitals/);
    const original = globalThis.__actumLayoutAuditPerf;
    await installPerformanceObservers(evaluatePage);
    assert.equal(globalThis.__actumLayoutAuditPerf, original);
  });
});

test('CLS sessions are limited to five seconds and long-task evidence does not grow unbounded', async () => {
  const fixture = performanceFixture(['layout-shift', 'longtask']);
  await globals(fixture, async () => {
    await installPerformanceObservers(evaluatePage);
    fixture.observers.get('layout-shift')({ getEntries: () => Array.from({ length: 8 }, (_, i) => ({ startTime: i * 900, value: 0.01 })) });
    fixture.observers.get('longtask')({ getEntries: () => Array.from({ length: 210 }, (_, i) => ({ startTime: i * 100, duration: 60 })) });
    const result = await readPerformance(evaluatePage);
    assert.ok(Math.abs(result.cls - 0.06) < 1e-10);
    assert.equal(result.longTasks.length, 200); assert.equal(result.longTaskCount, 210);
    assert.equal(result.longTasksTruncated, true);
  });
});

test('CLS exact one-second gap starts a new session', async () => {
  const fixture = performanceFixture(['layout-shift']);
  await globals(fixture, async () => {
    await installPerformanceObservers(evaluatePage);
    fixture.observers.get('layout-shift')({ getEntries: () => [{ startTime: 0, value: 0.1 }, { startTime: 1000, value: 0.2 }] });
    assert.equal((await readPerformance(evaluatePage)).cls, 0.2);
  });
});
