/** Offline browser acceptance tests for the audit instrument, NOT a site audit. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { args, dependencies } from './lib/dependencies.mjs';
import { ready, capture } from './lib/capture.mjs';
import { calibrateRgba, compareRgba, compareElement, evaluateRetainedResources, STATUS } from './lib/metrics.mjs';

const options = args();
const directory = path.dirname(fileURLToPath(import.meta.url));
const output = path.resolve(options.output ?? path.join(directory, 'artifacts', `selftest-${new Date().toISOString().replace(/[:.]/g, '-')}`));
await mkdir(output, { recursive: true });
if ((await readdir(output)).length) throw new Error('Selftest output directory must be empty; existing evidence is never overwritten.');
const { playwright, sharp } = dependencies(options['modules-dir']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const data = Object.freeze({ title: 'Audit instrument fixture', button: 'Menu', cards: ['First item', 'Second item'] });
const fixture = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff;font-family:Arial,sans-serif}
#subject{width:100%;min-height:560px;padding:24px;background:#f7f7fc;color:#251936}
.top{display:flex;align-items:center;gap:16px}h1{font-size:24px;line-height:28px;margin:0;font-weight:700}
#action{flex:none;width:64px;height:36px;padding:0;border:2px solid #6655aa;background:white;color:#251936;font:14px Arial,sans-serif;border-radius:4px}
.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:24px}
.card{background:#fff;padding:16px;border:1px solid #ddd;font-size:16px;line-height:24px}
@media(max-width:400px){.cards{grid-template-columns:1fr}}
</style></head><body><section id="subject"><div class="top"><h1 id="title">${data.title}</h1><button id="action" type="button">${data.button}</button></div><div class="cards">${data.cards.map(text => `<div class="card">${text}</div>`).join('')}</div></section></body></html>`;
const viewport = { width: 375, height: 700 };
const report = { scope: 'offline synthetic fixtures only; no production site, Storybook or CMS acceptance claimed',
  startedAt: new Date().toISOString(), fixtureSha256: sha256(fixture), dataSha256: sha256(JSON.stringify(data)),
  environment: { node: process.version, platform: `${os.platform()}-${os.release()}`, viewport, deviceScaleFactor: 1 },
  network: { offline: true, externalRequestsBlocked: 0 }, checks: [], artifacts: [], limitations: [
    'Retained-node fixtures prove selected deterministic resource detection, not universal heap-leak detection.',
    'Synthetic fixture styles intentionally differ in negative tests; production sources and pages are untouched.',
  ] };
const saveJson = (name, value) => writeFile(path.join(output, name), JSON.stringify(value, null, 2), { flag: 'wx' });
const maps = { title: { selector: '#title' }, button: { selector: '#action' }, cards: { selector: '.cards' } };
let browser;
try {
  browser = await playwright.chromium.launch({ channel: options.channel ?? 'chrome', headless: true });
  report.environment.browser = browser.version();
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC', serviceWorkers: 'block', offline: true });
  await context.route('**/*', async route => { report.network.externalRequestsBlocked++; await route.abort('blockedbyclient'); });
  const page = await context.newPage();
  const identity = { baselineSha: report.fixtureSha256, fixtureSha256: report.dataSha256, browser: 'chromium', browserVersion: browser.version(), platform: report.environment.platform, viewport, deviceScaleFactor: 1, locale: 'en', state: 'fixture-default' };
  const image = async png => {
    const { data: rgba, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { width: info.width, height: info.height, data: rgba, identity };
  };
  const render = async css => {
    await page.setContent(fixture, { waitUntil: 'load' });
    if (css) await page.addStyleTag({ content: css });
    await ready(page, '#subject');
    const measurements = await capture(page, '#subject', maps);
    const png = await page.locator('#subject').screenshot({ animations: 'disabled', caret: 'hide' });
    return { measurements, png, image: await image(png) };
  };
  const test = async (name, callback) => {
    try { const details = await callback(); report.checks.push({ name, passed: true, ...details }); console.log(`PASS ${name}`); }
    catch (error) { report.checks.push({ name, passed: false, error: String(error.message) }); console.log(`FAIL ${name}: ${String(error.message).split('\n')[0]}`); }
  };
  const samples = [];
  for (let index = 0; index < 5; index++) samples.push(await render());
  const reference = samples[0];
  const calibration = calibrateRgba(samples.map(sample => sample.image), { maxChannelNoise: 0, maxNoisyPixels: 0 });
  await writeFile(path.join(output, 'expected.png'), reference.png, { flag: 'wx' });
  await saveJson('calibration.json', calibration);
  await saveJson('expected-measurements.json', reference.measurements);
  report.artifacts.push('expected.png', 'calibration.json', 'expected-measurements.json');
  await test('Five independent unchanged renders calibrate with zero noise', async () => {
    assert.equal(calibration.status, STATUS.PASS); assert.equal(calibration.observedMaxChannelNoise, 0); assert.equal(calibration.noisyPixels, 0);
    return { observedMaxChannelNoise: calibration.observedMaxChannelNoise, noisyPixels: calibration.noisyPixels, samples: calibration.sampleCount };
  });
  await test('Unchanged rendered component passes pixel and geometry/style checks', async () => {
    const actual = await render();
    const pixels = compareRgba(calibration, reference.image, actual.image);
    const layout = compareElement(reference.measurements.root, actual.measurements.root, { identityExpected: identity, identityActual: identity });
    assert.equal(pixels.status, STATUS.PASS); assert.equal(layout.status, STATUS.PASS);
    return { pixels: pixels.status, layout: layout.status };
  });
  for (const scenario of [
    { id: 'padding', css: '#subject{padding:32px}', element: 'root', property: 'paddingLeft' },
    { id: 'font', css: '#title{font-family:Georgia,serif}', element: 'title', property: 'fontFamily' },
    { id: 'mobile-overflow', css: '.cards{width:540px;grid-template-columns:repeat(2,minmax(0,1fr))}', element: 'cards', property: 'width', overflow: true },
    { id: 'tiny-button', css: '#action{border-top-color:#cc0033}', element: 'button', property: 'borderTopColor', tiny: true },
  ]) await test(`Detect rendered ${scenario.id} regression`, async () => {
    const actual = await render(scenario.css);
    const pixels = compareRgba(calibration, reference.image, actual.image);
    const expectedElement = scenario.element === 'root' ? reference.measurements.root : reference.measurements.elements[scenario.element];
    const actualElement = scenario.element === 'root' ? actual.measurements.root : actual.measurements.elements[scenario.element];
    const layout = compareElement(expectedElement, actualElement, { identityExpected: identity, identityActual: identity });
    const actualFile = `${scenario.id}-actual.png`, diffFile = `${scenario.id}-diff.png`, measureFile = `${scenario.id}-evidence.json`;
    await writeFile(path.join(output, actualFile), actual.png, { flag: 'wx' });
    if (pixels.diff) await sharp(Buffer.from(pixels.diff), { raw: { width: pixels.width, height: pixels.height, channels: 4 } }).png().toFile(path.join(output, diffFile));
    const { diff, ...pixelSummary } = pixels;
    await saveJson(measureFile, { pixels: pixelSummary, layout, measurements: actual.measurements });
    report.artifacts.push(actualFile, ...(diff ? [diffFile] : []), measureFile);
    assert.equal(pixels.status, STATUS.FAIL); assert.equal(layout.status, STATUS.FAIL);
    assert.ok(layout.differences.some(change => change.property === scenario.property), `Expected measured ${scenario.property} difference`);
    if (scenario.overflow) assert.ok(actual.measurements.overflow.root.delta > 1, 'Fixture horizontal overflow must be measured');
    const fraction = pixels.changedPixels / (reference.image.width * reference.image.height);
    if (scenario.tiny) assert.ok(fraction > 0 && fraction < 0.01, 'Negative fixture must demonstrate a small control change below 1% of the large image');
    return { pixels: pixels.status, layout: layout.status, changedPixels: pixels.changedPixels, changedFractionDiagnosticOnly: fraction, artifact: measureFile };
  });
  await test('Different fixture identity is not called a layout failure or a pass', async () => {
    const differentData = { ...reference.image, identity: { ...identity, fixtureSha256: 'f'.repeat(64) } };
    assert.equal(compareRgba(calibration, reference.image, differentData).status, STATUS.UNCHECKED);
    return { status: STATUS.UNCHECKED };
  });

  // Deliberately retained detached DOM nodes are observable by the fixture's
  // explicit owner. This avoids pretending a single total-heap sample proves a leak.
  const retentionRun = async mode => {
    await page.setContent('<!doctype html><html><body><main id="lab"></main></body></html>');
    return page.evaluate(mode => {
      const host = document.querySelector('#lab');
      const owner = { retained: [] };
      const cycle = () => {
        const menu = document.createElement('nav'); menu.textContent = 'Synthetic menu'; host.append(menu); menu.remove();
        if (mode === 'leak') owner.retained.push(menu);
        if (mode === 'bounded-cache' && owner.retained.length === 0) owner.retained.push(menu);
      };
      const count = cycleNumber => ({ cycle: cycleNumber, retainedCount: owner.retained.filter(node => node instanceof Element && !node.isConnected).length, liveDocumentNodes: document.querySelectorAll('*').length });
      for (let warmup = 0; warmup < 5; warmup++) cycle();
      const checkpoints = [count(0)];
      for (let index = 1; index <= 30; index++) { cycle(); if ([10, 20, 30].includes(index)) checkpoints.push(count(index)); }
      return { checkpoints, retainerPath: 'synthetic owner.retained[] -> detached nav', warmupCycles: 5, measuredCycles: 30, mode };
    }, mode);
  };
  await test('Thirty-cycle repeated detached-node leak is detected from explicit retention evidence', async () => {
    const runs = [await retentionRun('leak'), await retentionRun('leak')];
    const result = evaluateRetainedResources({ warmed: true, expectedReleased: true, resource: 'synthetic detached nav', runs });
    await saveJson('retained-nodes-leak.json', result); report.artifacts.push('retained-nodes-leak.json');
    assert.equal(result.status, STATUS.FAIL); assert.equal(result.leakProven, true);
    for (const run of runs) assert.deepEqual(run.checkpoints.map(point => point.retainedCount), [5, 15, 25, 35]);
    return { detectorStatus: result.status, checkpoints: runs.map(run => run.checkpoints), scope: 'explicit synthetic retained owner only; not total process memory' };
  });
  await test('Released nodes and bounded warmed cache are not diagnosed as leaks', async () => {
    const cleanRuns = [await retentionRun('release'), await retentionRun('release')];
    const cacheRuns = [await retentionRun('bounded-cache'), await retentionRun('bounded-cache')];
    const clean = evaluateRetainedResources({ warmed: true, expectedReleased: true, resource: 'synthetic detached nav', runs: cleanRuns });
    const cache = evaluateRetainedResources({ warmed: true, expectedReleased: false, resource: 'intentional bounded cache', runs: cacheRuns });
    await saveJson('retained-nodes-clean-cache.json', { clean, cache, cacheRuns }); report.artifacts.push('retained-nodes-clean-cache.json');
    assert.equal(clean.status, STATUS.PASS); assert.notEqual(cache.status, STATUS.FAIL);
    for (const run of cacheRuns) assert.deepEqual(run.checkpoints.map(point => point.retainedCount), [1, 1, 1, 1]);
    return { cleanStatus: clean.status, boundedCacheStatus: cache.status, boundedCacheCounts: cacheRuns.map(run => run.checkpoints.map(point => point.retainedCount)) };
  });
} catch (error) {
  report.checks.push({ name: 'Browser selftest execution', passed: false, error: String(error.message).split('\n')[0] });
} finally {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  report.passed = report.checks.length > 0 && report.checks.every(check => check.passed);
  report.summary = { passed: report.checks.filter(check => check.passed).length, failed: report.checks.filter(check => !check.passed).length };
  await saveJson('report.json', report);
  console.log(JSON.stringify({ output, ...report.summary, scope: report.scope }));
  if (!report.passed) process.exitCode = 1;
}
