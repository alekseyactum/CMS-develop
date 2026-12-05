/**
 * Pure decision core for the layout audit. No browser, network or filesystem writes.
 * Every result is {status, rule, ...evidence}; status uses the exported STATUS values.
 * Missing evidence is never converted to zero or a successful result.
 *
 * RGBA image: {width, height, data: Uint8Array|Buffer|number[], identity}.
 * Identity describes the approved baseline and capture environment, not the target
 * site revision (which the report must store separately): baselineSha, browser,
 * browserVersion, platform, viewport:{width,height}, deviceScaleFactor, locale,
 * fixtureSha256, state. Both captures must use identical fixtures and environment.
 *
 * Element: {id, rect:{x,y,width,height}, styles:{property:value},
 *   layout:{...requested invariants}, fontsLoaded:boolean, violations:string[]}.
 * Coordinates are relative to the compared component, not the page scroll origin.
 */
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

export const STATUS = Object.freeze({
  PASS: 'passed', FAIL: 'violation', WARNING: 'warning',
  RECOMMENDATION: 'recommendation', UNCHECKED: 'not_checked',
});
export const BUDGETS = Object.freeze({
  interactionNormalMs: 100, interactionMaximumMs: 200, longTaskMs: 50,
  staticJsBytes: 10 * 1024, interactiveJsBytes: 30 * 1024, cssBytes: 10 * 1024,
  lcpMs: 2500, cls: 0.1, memoryRelative: 0.2, memoryAbsoluteBytes: 1024 * 1024,
});
const result = (status, rule, evidence = {}) => ({ status, rule, ...evidence });
const unchecked = (rule, reason, evidence = {}) => result(STATUS.UNCHECKED, rule, { reason, ...evidence });
const finiteNonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const integerPositive = value => Number.isInteger(value) && value > 0;
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
};
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const knownStatuses = new Set(Object.values(STATUS));

/** Required checks are identified by id. A missing id blocks success. */
export function aggregateResults(results, { requiredIds = [] } = {}) {
  if (!Array.isArray(results) || !results.length) return unchecked('coverage', 'No checks supplied.');
  const missing = requiredIds.filter(id => !results.some(item => item?.id === id));
  const invalid = results.filter(item => !knownStatuses.has(item?.status));
  const requiredUnchecked = results.filter(item => item?.mandatory !== false && item.status === STATUS.UNCHECKED);
  const counts = Object.fromEntries(Object.values(STATUS).map(status => [status, results.filter(item => item?.status === status).length]));
  // A proven violation remains a violation even when other coverage is incomplete.
  const status = counts[STATUS.FAIL] ? STATUS.FAIL
    : missing.length || invalid.length || requiredUnchecked.length ? STATUS.UNCHECKED
      : counts[STATUS.WARNING] ? STATUS.WARNING
        : counts[STATUS.RECOMMENDATION] ? STATUS.RECOMMENDATION : STATUS.PASS;
  return result(status, 'coverage', { counts, missing, incomplete: Boolean(missing.length || invalid.length || requiredUnchecked.length), invalidCount: invalid.length });
}

const identityFields = ['baselineSha', 'browser', 'browserVersion', 'platform', 'viewport', 'deviceScaleFactor', 'locale', 'fixtureSha256', 'state'];
export function compareIdentity(expected, actual) {
  const missing = identityFields.filter(key => expected?.[key] == null || actual?.[key] == null || expected[key] === '' || actual[key] === '');
  for (const identity of [expected, actual]) {
    if (!integerPositive(identity?.viewport?.width) || !integerPositive(identity?.viewport?.height)) missing.push('viewport.dimensions');
    if (!finiteNonnegative(identity?.deviceScaleFactor) || identity.deviceScaleFactor === 0) missing.push('deviceScaleFactor');
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(identity?.baselineSha ?? '')) missing.push('baselineSha');
    if (!/^[a-f0-9]{64}$/i.test(identity?.fixtureSha256 ?? '')) missing.push('fixtureSha256');
    for (const key of ['browser', 'browserVersion', 'platform', 'locale', 'state']) if (typeof identity?.[key] !== 'string' || !identity[key].trim()) missing.push(key);
  }
  if (missing.length) return unchecked('capture-identity', 'Required baseline or capture identity is missing.', { missing: [...new Set(missing)] });
  const mismatch = identityFields.filter(key => !equal(expected[key], actual[key]));
  return mismatch.length
    ? unchecked('capture-identity', 'Captures are not comparable; do not call this a site defect.', { mismatch })
    : result(STATUS.PASS, 'capture-identity');
}

export function summarizeSamples(samples) {
  if (!Array.isArray(samples) || !samples.length || samples.some(value => !finiteNonnegative(value))) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return { samples: [...samples], count: samples.length, median: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2, min: sorted[0], max: sorted.at(-1), spread: sorted.at(-1) - sorted[0] };
}

/** Caller must establish profile match, painted result and stability from evidence. */
export function evaluateTiming({ samples, confirmationSamples, profileMatched, paintObserved, stable, confirmationStable } = {}) {
  const initial = summarizeSamples(samples);
  const confirmation = summarizeSamples(confirmationSamples);
  if (!initial || initial.count < 5) return unchecked('interaction-latency', 'At least five valid measurements are required.', { initial });
  if (profileMatched !== true || paintObserved !== true || stable !== true) return unchecked('interaction-latency', 'Comparable profile, expected paint or stability is unproven.', { initial });
  if (initial.median <= BUDGETS.interactionNormalMs) return result(STATUS.PASS, 'interaction-latency', { unit: 'ms', initial });
  if (initial.median <= BUDGETS.interactionMaximumMs) return result(STATUS.WARNING, 'interaction-latency', { unit: 'ms', initial });
  if (!confirmation || confirmation.count < 5 || confirmationStable !== true) return unchecked('interaction-latency', 'Exceedance needs a second stable batch of at least five measurements.', { unit: 'ms', initial, confirmation });
  if (confirmation.median <= BUDGETS.interactionMaximumMs) return unchecked('interaction-latency', 'The second batch did not confirm the exceedance.', { unit: 'ms', initial, confirmation });
  return result(STATUS.FAIL, 'interaction-latency', { unit: 'ms', initial, confirmation, limit: BUDGETS.interactionMaximumMs });
}

/** Normalize production resource contents; this is NOT transferred wire size. */
export function gzipBytes(contents) {
  if (!(typeof contents === 'string' || contents instanceof Uint8Array)) throw new TypeError('Resource contents must be text or bytes.');
  return gzipSync(contents, { level: 9, mtime: 0 }).length;
}
export function evaluateByteBudget({ bytes, kind, attributionComplete, production } = {}) {
  const limits = { staticJs: BUDGETS.staticJsBytes, interactiveJs: BUDGETS.interactiveJsBytes, css: BUDGETS.cssBytes };
  const limit = limits[kind];
  if (limit === undefined || !Number.isInteger(bytes) || bytes < 0 || attributionComplete !== true || production !== true) return unchecked('resource-budget', 'A production resource, complete dependency attribution and known budget are required.', { kind, bytes: finiteNonnegative(bytes) ? bytes : null });
  return result(bytes > limit ? STATUS.FAIL : STATUS.PASS, 'resource-budget', { kind, bytes, limit, unit: 'bytes (gzip level 9)', includesAdditionalDependencies: true });
}
export function evaluateLongTasks(durations) {
  const summary = summarizeSamples(durations);
  if (!Array.isArray(durations) || durations.some(value => !finiteNonnegative(value))) return unchecked('long-tasks', 'Long-task instrumentation was unavailable.');
  const exceeding = durations.filter(value => value > BUDGETS.longTaskMs);
  return result(exceeding.length ? STATUS.WARNING : STATUS.PASS, 'long-tasks', { durations, exceeding, summary, unit: 'ms', scope: 'observed interval only; not a responsiveness verdict' });
}

export function evaluateMemoryRegression({ baselineBytes, currentBytes, comparable } = {}) {
  if (!finiteNonnegative(baselineBytes) || baselineBytes === 0 || !finiteNonnegative(currentBytes) || comparable !== true) return unchecked('retained-js-memory-regression', 'Accepted retained-JS-heap baseline and comparable measurement are required.');
  const deltaBytes = currentBytes - baselineBytes;
  const relativeGrowth = deltaBytes / baselineBytes;
  const exceeds = relativeGrowth > BUDGETS.memoryRelative && deltaBytes > BUDGETS.memoryAbsoluteBytes;
  return result(exceeds ? STATUS.WARNING : STATUS.PASS, 'retained-js-memory-regression', { baselineBytes, currentBytes, deltaBytes, relativeGrowth, leakProven: false, absoluteBudgetStatus: STATUS.UNCHECKED });
}

/**
 * Narrow leak decision for a selected resource, not a claim of universal absence.
 * Each run needs warmed 0/10/20/30 checkpoints and a concrete retained-owner path.
 * Generic heap growth alone must use evaluateMemoryRegression, never this function.
 */
export function evaluateRetainedResources({ runs, warmed, resource, expectedReleased } = {}) {
  if (warmed !== true || expectedReleased !== true || !resource || !Array.isArray(runs) || runs.length < 2) return unchecked('retained-resources', 'Two warmed runs of a resource known to require release, with retention evidence, are required.');
  const prepared = runs.map(run => {
    const checkpoints = [0, 10, 20, 30].map(cycle => run?.checkpoints?.find(point => point.cycle === cycle));
    return { checkpoints, retainerPath: run?.retainerPath };
  });
  if (prepared.some(run => !run.retainerPath || run.checkpoints.some(point => !Number.isInteger(point?.retainedCount) || point.retainedCount < 0))) return unchecked('retained-resources', 'Missing retained-resource counts, checkpoints or retaining-owner evidence.');
  const increasing = prepared.map(run => run.checkpoints.every((point, index, all) => index === 0 || point.retainedCount > all[index - 1].retainedCount));
  const flat = prepared.every(run => run.checkpoints.slice(1).every(point => point.retainedCount === run.checkpoints[0].retainedCount));
  if (increasing.every(Boolean)) return result(STATUS.FAIL, 'retained-resources', { resource, runs, leakProven: true });
  if (flat) return result(STATUS.PASS, 'retained-resources', { resource, runs, leakProven: false, scope: 'selected retained resource and scenario only' });
  return unchecked('retained-resources', 'Growth is not reproducibly unbounded; investigate cache, warmup or differing runs.', { resource, runs, leakProven: false });
}

export function compareElement(expected, actual, { identityExpected, identityActual, roundingConfirmed = false } = {}) {
  const identity = compareIdentity(identityExpected, identityActual);
  if (identity.status !== STATUS.PASS) return unchecked('element-layout', identity.reason, { identity });
  if (!expected || !actual || !expected.id || expected.id !== actual.id || !expected.styles || !Object.keys(expected.styles).length || !actual.styles || !expected.layout || !Object.keys(expected.layout).length || !actual.layout) return unchecked('element-layout', 'Missing or mismatched element and style/layout evidence.');
  if (expected.fontsLoaded !== true || actual.fontsLoaded !== true) return unchecked('element-layout', 'Actual font availability has not been established.');
  const differences = [];
  const absent = [];
  for (const [property, wanted] of Object.entries(expected.styles)) {
    if (!(property in actual.styles)) absent.push(`styles.${property}`);
    else if (wanted !== actual.styles[property]) differences.push({ kind: 'style', property, expected: wanted, actual: actual.styles[property] });
  }
  for (const [property, wanted] of Object.entries(expected.layout)) {
    if (!(property in actual.layout)) absent.push(`layout.${property}`);
    else if (!equal(wanted, actual.layout[property])) differences.push({ kind: 'layout', property, expected: wanted, actual: actual.layout[property] });
  }
  const rounding = [];
  for (const property of ['x', 'y', 'width', 'height']) {
    const wanted = expected.rect?.[property];
    const got = actual.rect?.[property];
    if (typeof wanted !== 'number' || !Number.isFinite(wanted) || typeof got !== 'number' || !Number.isFinite(got)) absent.push(`rect.${property}`);
    else if (wanted !== got) {
      const difference = { kind: 'geometry', property, expected: wanted, actual: got, delta: got - wanted, unit: 'CSS px' };
      if (Math.abs(got - wanted) > 1) differences.push(difference);
      else rounding.push(difference);
    }
  }
  for (const violation of actual.violations ?? []) differences.push({ kind: 'invariant', violation });
  const evidence = { element: expected.id, differences, rounding, absent };
  if (differences.length) return result(STATUS.FAIL, 'element-layout', evidence);
  if (absent.length) return unchecked('element-layout', 'Measurements are incomplete.', evidence);
  if (rounding.length && !roundingConfirmed) return unchecked('element-layout', 'Subpixel difference is within 1 CSS px but technical-rounding provenance is unproven.', evidence);
  return result(STATUS.PASS, 'element-layout', evidence);
}

function validImage(image) {
  return integerPositive(image?.width) && integerPositive(image?.height)
    && (image.data instanceof Uint8Array || Array.isArray(image.data))
    && image.data.length === image.width * image.height * 4
    && (image.data instanceof Uint8Array || image.data.every(value => Number.isInteger(value) && value >= 0 && value <= 255));
}
const pixelHash = image => createHash('sha256').update(Buffer.from(image.data)).digest('hex');

/**
 * Calibration accepts only noise actually observed at each channel of each pixel.
 * Defaults are exact: nonzero noise needs explicit caps, not a hidden library limit.
 * No percentage, spatial mask or morphology can hide a small broken control.
 * Returns serializable calibration: base pixels are stored by caller separately.
 */
export function calibrateRgba(samples, { maxChannelNoise = 0, maxNoisyPixels = 0 } = {}) {
  if (!Array.isArray(samples) || samples.length < 5 || samples.some(image => !validImage(image))) return unchecked('pixel-calibration', 'At least five valid RGBA baseline samples are required.');
  if (!Number.isInteger(maxChannelNoise) || maxChannelNoise < 0 || maxChannelNoise > 255 || !Number.isInteger(maxNoisyPixels) || maxNoisyPixels < 0) throw new TypeError('Noise caps must be explicit nonnegative integers.');
  const base = samples[0];
  const identity = compareIdentity(base.identity, base.identity);
  if (identity.status !== STATUS.PASS) return unchecked('pixel-calibration', identity.reason, { identity });
  if (samples.some(image => image.width !== base.width || image.height !== base.height)) return unchecked('pixel-calibration', 'Baseline dimensions are unstable.');
  for (const image of samples) {
    const match = compareIdentity(base.identity, image.identity);
    if (match.status !== STATUS.PASS) return unchecked('pixel-calibration', match.reason, { identity: match });
  }
  const ranges = [];
  const noisyPixels = new Set();
  const repeats = samples.slice(1);
  let observedMaxChannelNoise = 0;
  for (let index = 0; index < base.data.length; index++) {
    let min = base.data[index];
    let max = min;
    for (const image of repeats) { min = Math.min(min, image.data[index]); max = Math.max(max, image.data[index]); }
    if (max !== min) { ranges.push([index, min, max]); noisyPixels.add(Math.floor(index / 4)); observedMaxChannelNoise = Math.max(observedMaxChannelNoise, max - min); }
  }
  const evidence = { width: base.width, height: base.height, identity: base.identity, sampleCount: samples.length,
    referenceSha256: pixelHash(base), sampleSha256: samples.map(pixelHash),
    observedMaxChannelNoise, noisyPixels: noisyPixels.size, caps: { maxChannelNoise, maxNoisyPixels } };
  if (observedMaxChannelNoise > maxChannelNoise || noisyPixels.size > maxNoisyPixels) return unchecked('pixel-calibration', 'Baseline noise exceeds declared caps; do not raise caps after a failure.', evidence);
  return result(STATUS.PASS, 'pixel-calibration', { ...evidence, channelRanges: ranges, method: 'observed per-channel envelope, no global percentage' });
}

/** Compare one significant element crop. reference is sample zero used to calibrate. */
export function compareRgba(calibration, reference, actual) {
  if (calibration?.status !== STATUS.PASS || calibration.rule !== 'pixel-calibration') return unchecked('pixel-comparison', 'No successful fixed calibration.');
  if (!validImage(reference) || !validImage(actual)) return unchecked('pixel-comparison', 'RGBA evidence is missing or invalid.');
  if (!Array.isArray(calibration.channelRanges) || !Number.isInteger(calibration.sampleCount) || calibration.sampleCount < 5
    || !Number.isInteger(calibration.caps?.maxChannelNoise) || calibration.caps.maxChannelNoise < 0 || calibration.caps.maxChannelNoise > 255
    || !Number.isInteger(calibration.caps?.maxNoisyPixels) || calibration.caps.maxNoisyPixels < 0) return unchecked('pixel-comparison', 'Calibration metadata is incomplete.');
  for (const image of [reference, actual]) {
    const match = compareIdentity(calibration.identity, image.identity);
    if (match.status !== STATUS.PASS) return unchecked('pixel-comparison', match.reason, { identity: match });
  }
  if (pixelHash(reference) !== calibration.referenceSha256 || reference.width !== calibration.width || reference.height !== calibration.height) return unchecked('pixel-comparison', 'Reference artifact changed after calibration.');
  if (actual.width !== reference.width || actual.height !== reference.height) return result(STATUS.FAIL, 'pixel-comparison', { reason: 'Element crop dimensions differ.', expected: [reference.width, reference.height], actual: [actual.width, actual.height] });
  const envelope = new Map();
  const noisePixels = new Set();
  for (const range of calibration.channelRanges) {
    if (!Array.isArray(range) || range.length !== 3) return unchecked('pixel-comparison', 'Malformed calibration range.');
    const [index, min, max] = range;
    if (!Number.isInteger(index) || index < 0 || index >= reference.data.length || envelope.has(index)
      || !Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 255 || min >= max
      || max - min > calibration.caps.maxChannelNoise || reference.data[index] < min || reference.data[index] > max) return unchecked('pixel-comparison', 'Invalid or uncapped calibration range.');
    envelope.set(index, [min, max]); noisePixels.add(Math.floor(index / 4));
  }
  if (noisePixels.size > calibration.caps.maxNoisyPixels || noisePixels.size !== calibration.noisyPixels) return unchecked('pixel-comparison', 'Calibrated noise exceeds its fixed cap.');
  const changedPixels = new Set();
  const diff = new Uint8Array(actual.data.length);
  let changedChannels = 0;
  let maxDelta = 0;
  let left = actual.width, top = actual.height, right = -1, bottom = -1;
  for (let index = 0; index < actual.data.length; index++) {
    const range = envelope.get(index);
    const min = range ? range[0] : reference.data[index];
    const max = range ? range[1] : reference.data[index];
    if (actual.data[index] < min || actual.data[index] > max) {
      changedChannels++;
      maxDelta = Math.max(maxDelta, Math.abs(actual.data[index] - reference.data[index]));
      const pixel = Math.floor(index / 4);
      changedPixels.add(pixel);
      const x = pixel % actual.width, y = Math.floor(pixel / actual.width);
      left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
    }
  }
  for (let pixel = 0; pixel < actual.width * actual.height; pixel++) {
    const offset = pixel * 4;
    if (changedPixels.has(pixel)) { diff[offset] = 255; diff[offset + 2] = 255; diff[offset + 3] = 255; }
    else { diff[offset] = actual.data[offset]; diff[offset + 1] = actual.data[offset + 1]; diff[offset + 2] = actual.data[offset + 2]; diff[offset + 3] = 64; }
  }
  return result(changedPixels.size ? STATUS.FAIL : STATUS.PASS, 'pixel-comparison', { changedPixels: changedPixels.size, changedChannels, maxDelta,
    bounds: changedPixels.size ? { left, top, right, bottom } : null,
    actualSha256: pixelHash(actual), width: actual.width, height: actual.height, diff });
}
