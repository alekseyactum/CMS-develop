import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { measureMenuInteraction, measurePerformance } from '../lib/performance.mjs';

const modulesDir = process.env.LAYOUT_AUDIT_MODULES_DIR;
const fixture = ({ invalidClock = false, earlierHandlerMs = 0, openDelayMs = 0, closeDelayMs = 0, neverOpen = false } = {}) => `<!doctype html><html><body>
<main id="site-content"><header><button id="trigger" aria-expanded="false" aria-controls="panel">Services</button>
<div id="panel" hidden style="width:100px;height:80px;background:blue">Expected menu</div></header></main>
<script>{
const trigger = document.getElementById('trigger'), panel = document.getElementById('panel');
window.addEventListener('keydown', event => {
  if(event.key !== 'Enter') return;
  if(${invalidClock}) Object.defineProperty(event, 'timeStamp', {value: performance.now() + 100000});
  const until = performance.now() + ${earlierHandlerMs}; while(performance.now() < until) {}
}, true);
trigger.addEventListener('click', () => {
  if(${neverOpen}) return;
  trigger.setAttribute('aria-expanded','true');
  if(${openDelayMs}) setTimeout(() => { panel.hidden = false; }, ${openDelayMs}); else panel.hidden = false;
});
window.addEventListener('keydown', event => {
  if(event.key === 'Escape') {
    trigger.setAttribute('aria-expanded','false');
    if(${closeDelayMs}) setTimeout(() => { panel.hidden = true; }, ${closeDelayMs}); else panel.hidden = true;
  }
});
}</script></body></html>`;
const config = { height: 700, performance: { profiles: ['native', 'cpu4x-network1.6Mbps-rtt150ms'], modes: ['cold', 'warm'],
  runs: 5, confirmationRuns: 5, warmupCycles: 5, cycles: 30, checkpoints: [0, 10, 20, 30], interactionTimeoutMs: 800 } };

// Explicit opt-in: no browser download, personal/persistent profile or external
// resource is used. Without the configured installed dependencies this is skipped.
test('offline Chromium performance instrument', { skip: !modulesDir, timeout: 120000 }, async t => {
  const require = createRequire(path.join(path.resolve(modulesDir), '__audit_test.cjs'));
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let externalRequests = 0;
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block' });
  await context.route('**/*', route => { externalRequests++; return route.abort('blockedbyclient'); });
  try {
    await t.test('native and CPU4x preserve event-origin clocks and earlier-handler delay', async () => {
      const page = await context.newPage(), session = await context.newCDPSession(page);
      try {
        for (const rate of [1, 4]) {
          await session.send('Emulation.setCPUThrottlingRate', { rate });
          await page.goto(`data:text/html,${encodeURIComponent(fixture({ earlierHandlerMs: 80, openDelayMs: 40, closeDelayMs: 30 }))}`);
          for (let run = 0; run < 5; run++) {
            const result = await measureMenuInteraction(page, 1440);
            assert.equal(result.status, 'observed');
            assert.equal(result.eventTrusted, true);
            assert.equal(result.closeObserved, true);
            assert.ok(result.inputDispatchDelayMs >= 80, JSON.stringify(result));
            assert.ok(result.elapsedMs >= result.inputDispatchDelayMs + 40);
            assert.equal(result.elapsedMs, result.renderingOpportunityEndMs - result.eventTimeStampMs);
            assert.ok(result.expectedStateObservedAtMs <= result.renderingOpportunityEndMs);
            assert.ok(result.animationFrames >= 2);
            assert.equal(await page.evaluate(() => document.getElementById('panel').hidden), true);
            assert.equal(await page.evaluate(() => '__actumLayoutAuditInteractions' in globalThis), false);
          }
        }
      } finally { await page.close(); }
    });

    await t.test('the endpoint is captured before delayed input transport returns', async () => {
      const page = await context.newPage();
      try {
        await page.setContent(fixture());
        let returnedAtMs;
        const delayedPage = new Proxy(page, { get(target, key) {
          if (key === 'keyboard') return { press: async key => {
            await target.keyboard.press(key);
            if (key === 'Enter') {
              await new Promise(resolve => setTimeout(resolve, 250));
              returnedAtMs = await target.evaluate(() => performance.now());
            }
          } };
          const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
        } });
        const result = await measureMenuInteraction(delayedPage, 1440);
        assert.ok(returnedAtMs - result.renderingOpportunityEndMs > 100, JSON.stringify(result));
      } finally { await page.close(); }
    });

    await t.test('invalid clock fails closed with raw diagnostics and releases bookkeeping', async () => {
      const page = await context.newPage();
      try {
        await page.setContent(fixture({ invalidClock: true }));
        await assert.rejects(measureMenuInteraction(page, 1440), error => {
          assert.equal(error.code, 'input-clock-incomparable');
          assert.ok(error.diagnostics.eventTimeStampMs > error.diagnostics.handlerStartMs);
          assert.equal(error.diagnostics.elapsedMs, undefined);
          assert.ok(Number.isFinite(error.diagnostics.timeOriginMs));
          return true;
        });
        assert.equal(await page.evaluate(() => '__actumLayoutAuditInteractions' in globalThis), false);
      } finally { await page.close(); }
    });

    await t.test('both failed timing profiles retain errors while independent memory completes 30 cycles', async () => {
      let evidence;
      const results = await measurePerformance(context, `data:text/html,${encodeURIComponent(fixture({ invalidClock: true }))}`, config, value => { evidence = value; });
      assert.equal(evidence.errors.filter(error => error.phase === 'timing').length, 2);
      assert.ok(evidence.errors.every(error => error.code === 'input-clock-incomparable'));
      assert.equal(evidence.interactions.length, 2);
      assert.ok(evidence.interactions.every(series => series.batches[0].length === 0 && series.error.diagnostics.eventTrusted));
      assert.equal(evidence.memoryPhase.status, 'collected');
      assert.equal(evidence.memoryPhase.completedWarmupCycles, 5);
      assert.equal(evidence.memoryPhase.completedCycles, 30);
      assert.deepEqual(evidence.memory.map(point => point.cycle), [0, 10, 20, 30]);
      assert.ok(evidence.memory.every(point => point.forcedGc && Number.isFinite(point.jsHeapUsedBytes)));
      assert.equal(results.find(result => result.id === 'memory').status, 'not_checked');
      assert.equal(results.find(result => result.id === 'component-weight').status, 'not_checked');
      assert.ok(results.filter(result => result.id.startsWith('menu-keyboard')).every(result => result.status === 'not_checked'));
      assert.ok(results.filter(result => result.id.startsWith('page-lcp')).every(result => result.status === 'not_checked'));
      assert.equal(context.pages().length, 0);
    });

    await t.test('unobserved opening reports failed phase and does not claim memory was collected', async () => {
      let evidence;
      const limited = { ...config, performance: { ...config.performance, profiles: ['native'], modes: ['cold'], interactionTimeoutMs: 150 } };
      const results = await measurePerformance(context, `data:text/html,${encodeURIComponent(fixture({ neverOpen: true }))}`, limited, value => { evidence = value; });
      assert.equal(evidence.interactions[0].error.code, 'expected-paint-not-observed');
      assert.equal(evidence.memoryPhase.error.stage, 'warmup');
      assert.equal(evidence.memoryPhase.completedCycles, 0);
      assert.deepEqual(evidence.memory, []);
      assert.match(results.find(result => result.id === 'memory').reason, /Memory collection incomplete \(0 cycles, 0 checkpoints\)/);
      assert.equal(context.pages().length, 0);
    });

    await t.test('repeated slow rendering-opportunity upper bounds alone do not prove a violation', async () => {
      let evidence;
      const limited = { ...config, performance: { ...config.performance, profiles: ['native'], warmupCycles: 0, cycles: 0, checkpoints: [0] } };
      const results = await measurePerformance(context, `data:text/html,${encodeURIComponent(fixture({ openDelayMs: 240 }))}`, limited, value => { evidence = value; });
      const timing = results.find(result => result.id === 'menu-keyboard-native-cold');
      assert.equal(timing.status, 'not_checked');
      assert.match(timing.reason, /upper bound/);
      assert.equal(timing.initial.count, 5);
      assert.equal(timing.confirmation.count, 5);
      assert.ok(timing.initial.samples.every(value => value > 200));
      assert.ok(timing.confirmation.samples.every(value => value > 200));
      assert.equal(evidence.interactions[0].observations.length, 10);
      assert.equal(results.find(result => result.id === 'menu-keyboard-native-warm').status, 'not_checked');
      assert.equal(results.find(result => result.id === 'memory').status, 'not_checked');
      assert.equal(context.pages().length, 0);
    });

    await t.test('unsupported CDP memory is explicitly unavailable, never zero or collected', async () => {
      let evidence;
      const withoutCdp = { newPage: () => context.newPage(), newCDPSession: async () => { throw new Error('Synthetic adapter without CDP'); } };
      const limited = { ...config, performance: { ...config.performance, profiles: [], modes: ['cold'] } };
      const results = await measurePerformance(withoutCdp, 'about:blank', limited, value => { evidence = value; });
      assert.equal(evidence.memoryPhase.error.code, 'memory-cdp-unavailable');
      assert.deepEqual(evidence.memory, []);
      assert.equal(results.find(result => result.id === 'memory').collectionStatus, 'not_checked');
      assert.equal(results.find(result => result.id === 'page-long-tasks').status, 'not_checked');
      assert.equal(context.pages().length, 0);
    });
    assert.equal(externalRequests, 0);
  } finally { await context.close(); await browser.close(); }
});
