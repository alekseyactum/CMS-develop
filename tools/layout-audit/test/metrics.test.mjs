import test from 'node:test';
import assert from 'node:assert/strict';
import { STATUS, BUDGETS, aggregateResults, compareIdentity, summarizeSamples, evaluateTiming,
  gzipBytes, evaluateByteBudget, evaluateLongTasks, evaluateMemoryRegression,
  evaluateRetainedResources, compareElement, calibrateRgba, compareRgba } from '../lib/metrics.mjs';

const identity = { baselineSha: 'a'.repeat(40), browser: 'chromium', browserVersion: '123.0', platform: 'test-linux', viewport: { width: 320, height: 900 }, deviceScaleFactor: 1, locale: 'uk', fixtureSha256: 'b'.repeat(64), state: 'mobile-menu-open' };
const element = () => ({ id: 'menu', rect: { x: 0, y: 0, width: 320, height: 200 }, styles: { fontFamily: 'Roboto', fontSize: '16px', paddingLeft: '20px' }, layout: { columns: 1, order: ['logo', 'nav'], lineCount: 2 }, fontsLoaded: true, violations: [] });
const compareOptions = { identityExpected: identity, identityActual: identity };
const image = (fill = 100) => ({ width: 2, height: 2, data: new Uint8Array(16).fill(fill), identity: structuredClone(identity) });
const timing = { profileMatched: true, paintObserved: true, stable: true, confirmationStable: true };
const bytes = { attributionComplete: true, production: true };

test('coverage cannot pass missing required checks, invalid statuses or mandatory gaps', () => {
  assert.equal(aggregateResults([]).status, STATUS.UNCHECKED);
  assert.equal(aggregateResults([{ id: 'a', status: STATUS.PASS }], { requiredIds: ['a', 'b'] }).status, STATUS.UNCHECKED);
  assert.equal(aggregateResults([{ status: 'oops' }]).status, STATUS.UNCHECKED);
  assert.equal(aggregateResults([{ status: STATUS.PASS }, { status: STATUS.UNCHECKED }]).status, STATUS.UNCHECKED);
  assert.equal(aggregateResults([{ status: STATUS.PASS }, { status: STATUS.UNCHECKED, mandatory: false }]).status, STATUS.PASS);
  const mixed = aggregateResults([{ status: STATUS.FAIL }, { status: STATUS.UNCHECKED }]);
  assert.equal(mixed.status, STATUS.FAIL); assert.equal(mixed.incomplete, true);
  assert.equal(aggregateResults([{ status: STATUS.WARNING }]).status, STATUS.WARNING);
  assert.equal(aggregateResults([{ status: STATUS.RECOMMENDATION }]).status, STATUS.RECOMMENDATION);
});

test('baseline identity fails closed on data, revision, renderer, locale and viewport mismatch', () => {
  assert.equal(compareIdentity(identity, structuredClone(identity)).status, STATUS.PASS);
  for (const key of ['baselineSha', 'browser', 'browserVersion', 'platform', 'deviceScaleFactor', 'locale', 'fixtureSha256', 'state']) {
    assert.equal(compareIdentity(identity, { ...identity, [key]: undefined }).status, STATUS.UNCHECKED, key);
    assert.equal(compareIdentity(identity, { ...identity, [key]: key === 'deviceScaleFactor' ? 2 : 'different' }).status, STATUS.UNCHECKED, key);
  }
  assert.equal(compareIdentity(identity, { ...identity, viewport: { width: 375, height: 900 } }).status, STATUS.UNCHECKED);
  assert.equal(compareIdentity({}, {}).status, STATUS.UNCHECKED);
});

test('sample summary preserves raw data, median and spread', () => {
  assert.deepEqual(summarizeSamples([5, 2, 3, 1, 4]), { samples: [5, 2, 3, 1, 4], count: 5, median: 3, min: 1, max: 5, spread: 4 });
  assert.equal(summarizeSamples([1, 2, 3, 4]).median, 2.5);
  assert.equal(summarizeSamples([NaN]), null);
});

test('100ms pass, 200ms warning, confirmed >200ms violation', () => {
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(100) }).status, STATUS.PASS);
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(100.1) }).status, STATUS.WARNING);
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(200) }).status, STATUS.WARNING);
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(201) }).status, STATUS.UNCHECKED);
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(201), confirmationSamples: Array(5).fill(202) }).status, STATUS.FAIL);
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(201), confirmationSamples: Array(5).fill(199) }).status, STATUS.UNCHECKED);
});

test('timing needs five observations, expected paint, matched profile and stable repeated batches', () => {
  assert.equal(evaluateTiming({ ...timing, samples: Array(4).fill(50) }).status, STATUS.UNCHECKED);
  for (const key of ['stable', 'paintObserved', 'profileMatched']) assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(50), [key]: false }).status, STATUS.UNCHECKED);
  assert.equal(evaluateTiming({ ...timing, samples: Array(5).fill(250), confirmationSamples: Array(5).fill(260), confirmationStable: false }).status, STATUS.UNCHECKED);
});

test('gzip budgets use bytes, exact limit passes and own dependency attribution is required', () => {
  for (const [kind, limit] of [['staticJs', 10240], ['interactiveJs', 30720], ['css', 10240]]) {
    assert.equal(evaluateByteBudget({ ...bytes, kind, bytes: limit }).status, STATUS.PASS);
    assert.equal(evaluateByteBudget({ ...bytes, kind, bytes: limit + 1 }).status, STATUS.FAIL);
  }
  assert.equal(evaluateByteBudget({ ...bytes, kind: 'image', bytes: 999999 }).status, STATUS.UNCHECKED);
  assert.equal(evaluateByteBudget({ ...bytes, kind: 'interactiveJs', bytes: 100, attributionComplete: false }).status, STATUS.UNCHECKED);
  assert.equal(evaluateByteBudget({ ...bytes, kind: 'css', bytes: 0, production: false }).status, STATUS.UNCHECKED);
  assert.equal(gzipBytes('a'.repeat(1000)), gzipBytes(Buffer.from('a'.repeat(1000))));
  assert.throws(() => gzipBytes(null), TypeError);
});

test('long task threshold is warning only; unsupported metric is not zero', () => {
  assert.equal(evaluateLongTasks([50]).status, STATUS.PASS);
  assert.equal(evaluateLongTasks([50.01]).status, STATUS.WARNING);
  assert.equal(evaluateLongTasks([]).status, STATUS.PASS);
  assert.equal(evaluateLongTasks(undefined).status, STATUS.UNCHECKED);
});

test('memory warning requires BOTH >20 percent AND >1 MiB, never calls growth a leak', () => {
  const baselineBytes = 5 * 1024 * 1024;
  const check = currentBytes => evaluateMemoryRegression({ baselineBytes, currentBytes, comparable: true });
  assert.equal(check(6 * 1024 * 1024).status, STATUS.PASS);
  assert.equal(check(6 * 1024 * 1024 + 1).status, STATUS.WARNING);
  assert.equal(check(6 * 1024 * 1024 + 1).leakProven, false);
  assert.equal(evaluateMemoryRegression({ baselineBytes: 100000, currentBytes: 200000, comparable: true }).status, STATUS.PASS);
  assert.equal(evaluateMemoryRegression({ baselineBytes: 20 * 1024 * 1024, currentBytes: 22 * 1024 * 1024, comparable: true }).status, STATUS.PASS);
  assert.equal(evaluateMemoryRegression({ currentBytes: 200000, comparable: true }).status, STATUS.UNCHECKED);
  assert.equal(check(baselineBytes).absoluteBudgetStatus, STATUS.UNCHECKED);
});

test('retention needs repeated owner evidence; bounded cache or heap growth is not called a leak', () => {
  const run = counts => ({ checkpoints: [0, 10, 20, 30].map((cycle, i) => ({ cycle, retainedCount: counts[i] })), retainerPath: 'detached menu -> listener -> test owner' });
  assert.equal(evaluateRetainedResources({ warmed: true, expectedReleased: true, resource: 'detached-menu', runs: [run([0, 10, 20, 30]), run([0, 10, 20, 30])] }).status, STATUS.FAIL);
  assert.equal(evaluateRetainedResources({ warmed: true, expectedReleased: true, resource: 'detached-menu', runs: [run([0, 0, 0, 0]), run([0, 0, 0, 0])] }).status, STATUS.PASS);
  assert.notEqual(evaluateRetainedResources({ warmed: true, resource: 'cache', runs: [run([0, 5, 10, 15]), run([0, 5, 10, 15])] }).status, STATUS.FAIL);
  assert.notEqual(evaluateRetainedResources({ warmed: true, expectedReleased: true, resource: 'cache', runs: [run([0, 5, 5, 5]), run([0, 5, 5, 5])] }).status, STATUS.FAIL);
  assert.equal(evaluateRetainedResources({ warmed: true, expectedReleased: true, resource: 'detached-menu', runs: [run([0, 10, 20, 30])] }).status, STATUS.UNCHECKED);
});

test('unchanged element passes and injected padding/font/mobility defects fail', () => {
  assert.equal(compareElement(element(), element(), compareOptions).status, STATUS.PASS);
  const padding = element(); padding.styles.paddingLeft = '21px';
  assert.equal(compareElement(element(), padding, { ...compareOptions, roundingConfirmed: true }).status, STATUS.FAIL);
  const font = element(); font.styles.fontFamily = 'Arial';
  assert.equal(compareElement(element(), font, compareOptions).status, STATUS.FAIL);
  const mobile = element(); mobile.layout.columns = 2; mobile.violations = ['horizontal-overflow'];
  assert.equal(compareElement(element(), mobile, compareOptions).status, STATUS.FAIL);
  const shifted = element(); shifted.rect.x = 2;
  assert.equal(compareElement(element(), shifted, compareOptions).status, STATUS.FAIL);
});

test('one CSS pixel tolerance applies only to confirmed rounding with matching styles', () => {
  const rounded = element(); rounded.rect.width = 319.5;
  assert.equal(compareElement(element(), rounded, compareOptions).status, STATUS.UNCHECKED);
  assert.equal(compareElement(element(), rounded, { ...compareOptions, roundingConfirmed: true }).status, STATUS.PASS);
  rounded.styles.paddingLeft = '20.5px';
  assert.equal(compareElement(element(), rounded, { ...compareOptions, roundingConfirmed: true }).status, STATUS.FAIL);
  const missing = element(); delete missing.styles.fontSize;
  assert.equal(compareElement(element(), missing, compareOptions).status, STATUS.UNCHECKED);
  assert.equal(compareElement(element(), { ...element(), fontsLoaded: false }, compareOptions).status, STATUS.UNCHECKED);
});

test('five stable per-element images calibrate exact comparison and a single-pixel defect is detected', () => {
  const samples = Array.from({ length: 5 }, () => image());
  const calibration = calibrateRgba(samples);
  assert.equal(calibration.status, STATUS.PASS);
  assert.equal(calibration.noisyPixels, 0);
  assert.equal(compareRgba(calibration, samples[0], image()).status, STATUS.PASS);
  const changed = image(); changed.data[4] = 101;
  const comparison = compareRgba(calibration, samples[0], changed);
  assert.equal(comparison.status, STATUS.FAIL);
  assert.equal(comparison.changedPixels, 1);
  assert.deepEqual(comparison.bounds, { left: 1, top: 0, right: 1, bottom: 0 });
  assert.equal(comparison.diff[4], 255);
});

test('noise calibration cannot silently enlarge tolerance or mask other pixels', () => {
  const samples = Array.from({ length: 5 }, () => image()); samples[1].data[0] = 101;
  assert.equal(calibrateRgba(samples).status, STATUS.UNCHECKED);
  const calibration = calibrateRgba(samples, { maxChannelNoise: 1, maxNoisyPixels: 1 });
  assert.equal(calibration.status, STATUS.PASS);
  assert.equal(compareRgba(calibration, samples[0], samples[1]).status, STATUS.PASS);
  const elsewhere = image(); elsewhere.data[4] = 101;
  assert.equal(compareRgba(calibration, samples[0], elsewhere).status, STATUS.FAIL);
  const larger = image(); larger.data[0] = 102;
  assert.equal(compareRgba(calibration, samples[0], larger).status, STATUS.FAIL);
  samples[2].data[4] = 101;
  assert.equal(calibrateRgba(samples, { maxChannelNoise: 1, maxNoisyPixels: 1 }).status, STATUS.UNCHECKED);
});

test('calibration fails closed on missing samples, changed reference and differing fixtures', () => {
  const samples = Array.from({ length: 5 }, () => image());
  assert.equal(calibrateRgba(samples.slice(0, 4)).status, STATUS.UNCHECKED);
  assert.equal(calibrateRgba([{}, {}, {}, {}, {}]).status, STATUS.UNCHECKED);
  const calibration = calibrateRgba(samples);
  const reference = image(200);
  assert.equal(compareRgba(calibration, reference, image()).status, STATUS.UNCHECKED);
  const changedFixture = image(); changedFixture.identity.fixtureSha256 = 'c'.repeat(64);
  assert.equal(compareRgba(calibration, samples[0], changedFixture).status, STATUS.UNCHECKED);
  const changedEnvironment = image(); changedEnvironment.identity.browserVersion = '124.0';
  assert.equal(calibrateRgba([...samples.slice(0, 4), changedEnvironment]).status, STATUS.UNCHECKED);
  assert.equal(compareRgba(null, samples[0], image()).status, STATUS.UNCHECKED);
  assert.equal(compareRgba({ ...calibration, channelRanges: null }, samples[0], image()).status, STATUS.UNCHECKED);
  assert.equal(compareRgba({ ...calibration, channelRanges: [[0, 0, 255]] }, samples[0], image()).status, STATUS.UNCHECKED);
});

test('image dimensions are compared without global percent and baseline dimension instability blocks calibration', () => {
  const samples = Array.from({ length: 5 }, () => image());
  const wide = { ...image(), width: 4, height: 1 };
  assert.equal(calibrateRgba([...samples.slice(0, 4), wide]).status, STATUS.UNCHECKED);
  assert.equal(compareRgba(calibrateRgba(samples), samples[0], wide).status, STATUS.FAIL);
  assert.equal(BUDGETS.cssBytes, 10240);
});
