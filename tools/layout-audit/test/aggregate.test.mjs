import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mergeRunReports, selectedHarnessHashes, groupResults, loadRunReport, writeAggregate } from '../aggregate.mjs';
import { resolveSelection } from '../lib/selection.mjs';

const required = ['run.mjs', 'manifest.json', 'provenance.json', 'lib/capture.mjs', 'lib/metrics.mjs', 'lib/states.mjs', 'lib/performance.mjs', 'lib/safety.mjs', 'lib/report.mjs', 'lib/provenance.mjs', 'lib/dependencies.mjs'];
function input(engine) {
  const provenance = { reference: { commit: 'a'.repeat(40), cloudRevision: 'story-00122-abc', imageDigest: 'sha256:reference' }, target: { commit: 'b'.repeat(40), cloudRevision: 'site-00063-def', imageDigest: 'sha256:target', environment: 'release' } };
  const pins = ['reference', 'target'].flatMap(side => ['before', 'after'].map(moment => ({ id: `${side}-provenance-${moment}`, status: 'passed', expected: provenance[side].cloudRevision, traffic: [{ revisionName: provenance[side].cloudRevision, percent: 100 }] })));
  const capture = { id: `${engine}-uk-header-375-default`, reference: 'expected.png', actual: 'actual.png', evidence: 'evidence.json' };
  return { directory: `/runs/${engine}`, verifiedCaptureIds: [capture.id], performanceEvidenceVerified: engine === 'chromium', artifactProblems: [], report: {
    startedAt: '2026-12-05T12:00:00Z', finishedAt: '2026-12-05T12:10:00Z', provenance,
    manifest: { browsers: ['chromium', 'firefox', 'webkit'], viewports: [375], states: ['default'] },
    harnessHashes: Object.fromEntries(required.map(key => [key, 'c'.repeat(64)])), calibrationProfile: 'five fixed captures', environment: { browser: '158' },
    results: [...pins, { id: `${engine}-uk-header-375-default/styles`, status: 'passed' },
      ...['chromium', 'firefox', 'webkit'].filter(other => other !== engine).map(other => ({ id: `browser/${other}`, status: 'not_checked' })),
      ...(engine === 'chromium' ? [{ id: 'menu-click-native-cold', status: 'passed' }, { id: 'memory', status: 'not_checked' }] : [{ id: 'performance', status: 'not_checked' }]),
      { id: 'preview', status: 'not_checked' }], captures: [capture], limitations: ['Preview not tested.'] } };
}

function performanceInput() {
  const run = input('chromium');
  run.directory = '/runs/performance';
  run.verifiedCaptureIds = [];
  run.verifiedArtifactPaths = ['report.json', 'report.md', 'performance.json'];
  run.report.mode = 'performance';
  run.report.environment.engine = 'chromium';
  run.report.captures = [];
  run.report.results = [
    ...run.report.results.filter(item => item.id.includes('-provenance-')),
    { id: 'menu-keyboard-native-cold', status: 'passed', stats: { median: 110 } },
    { id: 'page-long-tasks', status: 'warning', reason: 'Whole-page tasks, attribution unknown.' },
    { id: 'menu-keyboard-native-warm', status: 'not_checked', reason: 'HTTP cache disabled.' },
    { id: 'memory', status: 'not_checked', reason: 'No accepted heap budget.' },
    { id: 'component-weight', status: 'not_checked', reason: 'No component attribution.' },
    { id: 'performance-measurements', status: 'not_checked', reason: 'Timeout in later measurement.' },
    { id: 'visual-scenarios', status: 'not_checked', reason: 'Performance-only run.' },
  ];
  run.performanceEvidence = { profile: { production: true },
    loads: [{ profile: 'native', mode: 'cold', batch: 0, run: 0, lcpMs: 2400, cls: 0, errors: ['Observer diagnostic preserved.'] }],
    interactions: [{ profile: 'native', mode: 'cold', batches: [[100, 110, 120, 110, 100]] }],
    resources: [], memory: [] };
  return run;
}

function visualInput(engine) {
  const run = input(engine);
  run.report.mode = 'visual';
  run.performanceEvidenceVerified = false;
  run.report.results = run.report.results.filter(item => !item.id.startsWith('menu-click-'));
  if (!run.report.results.some(item => item.id === 'performance')) run.report.results.push({ id: 'performance', status: 'not_checked', reason: 'Explicitly deferred.' });
  return run;
}

function selectionInput(engine, filters = {}) {
  const run = visualInput(engine);
  run.report.manifest = { browsers: ['chromium', 'firefox', 'webkit'], viewports: [375, 744], breakpointWidths: [743, 745], locales: ['uk', 'ru', 'en'],
    surfaces: [{ id: 'header', states: ['default', 'services-open'] }, { id: 'footer', states: ['default', 'phone-revealed'] }] };
  run.report.selection = resolveSelection(run.report.manifest, filters);
  return run;
}

test('matching focused engine scopes never become complete acceptance when all selected checks pass', () => {
  const runs = ['chromium', 'firefox', 'webkit'].map(engine => selectionInput(engine, { components: 'header', states: 'default', widths: '375' }));
  for (const run of runs) run.report.results = run.report.results.filter(item => item.status === 'passed' || item.id.startsWith('browser/'));
  const source = structuredClone(runs);
  const report = mergeRunReports(runs);
  assert.equal(report.selection.kind, 'focused');
  assert.deepEqual(report.selection, runs[0].report.selection);
  assert.deepEqual(report.selection.excluded.components, ['footer']);
  assert.equal(report.summary.status, 'not_checked');
  assert.equal(report.summary.incomplete, true);
  for (const id of ['suite/coverage-outside-selection', 'suite/performance']) {
    const gap = report.results.find(item => item.id === id);
    assert.equal(gap.status, 'not_checked'); assert.equal(gap.mandatory, true); assert.equal(gap.resolvedBy, undefined);
  }
  assert.ok(report.results.filter(item => item.id.startsWith('suite/browser-evidence/')).every(item => item.status === 'passed' && item.reason.includes('focused selection only')));
  assert.match(report.performanceScope, /Not checked: focused/);
  assert.ok(report.runs.every(run => run.selection.kind === 'focused'));
  assert.deepEqual(runs, source);
});

test('visual merge refuses different focused selections and explicit full versus legacy declarations', () => {
  const baseline = selectionInput('chromium', { components: 'header', states: 'default', widths: '375' });
  for (const filters of [{ components: 'footer', states: 'default', widths: '375' }, { components: 'header', widths: '375' }, { components: 'header', states: 'default', widths: '744' }, {}]) {
    assert.throws(() => mergeRunReports([baseline, selectionInput('firefox', filters)]), /Selection scope mismatch/);
  }
  const full = selectionInput('chromium'), legacy = selectionInput('firefox'); delete legacy.report.selection;
  assert.throws(() => mergeRunReports([full, legacy]), /Selection scope mismatch/);
  assert.throws(() => mergeRunReports([legacy, full]), /Selection scope mismatch/);
  delete full.report.selection;
  const report = mergeRunReports([full, legacy]);
  assert.equal(report.selection, undefined);
  assert.match(report.selectionPolicy, /Legacy/);
});

test('forged full scope, malformed exclusions and changed locales cannot launder a tiny selection', () => {
  for (const mutate of [
    run => { run.report.selection.kind = 'full'; },
    run => { run.report.selection.excluded.components = []; },
    run => { run.report.selection.locales = ['uk']; },
    run => { run.report.selection = null; },
  ]) {
    const run = selectionInput('chromium', { components: 'header', states: 'default', widths: '375' }); mutate(run);
    assert.throws(() => mergeRunReports([run]));
  }
});

test('focused scopes cannot infer performance from visual evidence and retain engine qualification safeguards', () => {
  const run = selectionInput('chromium', { components: 'header', widths: '375' });
  run.performanceEvidenceVerified = true;
  run.report.results.push({ id: 'menu-keyboard-native-cold', status: 'passed' });
  const report = mergeRunReports([run]);
  assert.notEqual(report.results.find(item => item.id === 'chromium/performance').mandatory, false);
  assert.equal(report.results.find(item => item.id === 'chromium/performance').resolvedBy, undefined);
  const edgeOnly = selectionInput('chromium', { widths: '743' });
  edgeOnly.report.captures = []; edgeOnly.verifiedCaptureIds = [];
  edgeOnly.report.environment.engine = 'chromium';
  const edgeReport = mergeRunReports([edgeOnly]);
  assert.deepEqual(edgeReport.selection.widths, []);
  assert.equal(edgeReport.results.find(item => item.id === 'suite/browser-evidence/chromium').status, 'not_checked');
  assert.equal(edgeReport.results.find(item => item.id === 'suite/coverage-outside-selection').status, 'not_checked');
});

function fullPerformanceFor(run, { legacy = false } = {}) {
  const performanceReport = performanceInput();
  performanceReport.report.manifest = structuredClone(run.report.manifest);
  if (!legacy) performanceReport.report.selection = resolveSelection(performanceReport.report.manifest, {});
  return performanceReport;
}

test('focused visual scope accepts independent full-scope performance without closing excluded visual or metric gaps', () => {
  const runs = ['chromium', 'firefox', 'webkit'].map(engine => selectionInput(engine, { components: 'header', states: 'default', widths: '375' }));
  const performanceReport = fullPerformanceFor(runs[0]), source = structuredClone({ runs, performanceReport });
  const report = mergeRunReports(runs, { performanceReport });
  assert.equal(report.selection.kind, 'focused');
  assert.equal(report.supplementalPerformance.selection.kind, 'full');
  assert.equal(report.results.find(item => item.id === 'suite/coverage-outside-selection').mandatory, true);
  assert.equal(report.results.some(item => item.id === 'suite/performance'), false);
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    const deferred = report.results.find(item => item.id === `${engine}/performance`);
    assert.equal(deferred.status, 'not_checked'); assert.equal(deferred.mandatory, false);
    assert.equal(deferred.resolvedBy.engine, 'chromium');
  }
  for (const id of ['memory', 'component-weight', 'menu-keyboard-native-warm', 'performance-measurements']) {
    const gap = report.results.find(item => item.id === `chromium-performance/${id}`);
    assert.equal(gap.status, 'not_checked'); assert.notEqual(gap.mandatory, false);
  }
  assert.match(report.performanceScope, /Independent full-scope performance evidence/);
  assert.match(report.results.find(item => item.id === 'chromium-performance/visual-scenarios').resolvedBy.scope, /Unselected visual coverage remains mandatory/);
  assert.equal(report.summary.incomplete, true);
  assert.deepEqual({ runs, performanceReport }, source);
  assert.doesNotThrow(() => mergeRunReports(runs, { performanceReport: fullPerformanceFor(runs[0], { legacy: true }) }));
});

test('focused visual appendix still rejects focused performance, incompatible hashes and incomplete pins', () => {
  const run = selectionInput('chromium', { components: 'header', widths: '375' });
  for (const mutate of [
    performance => { performance.report.selection = structuredClone(run.report.selection); },
    performance => { performance.report.harnessHashes['lib/performance.mjs'] = 'd'.repeat(64); },
    performance => { performance.report.results.find(item => item.id === 'target-provenance-after').status = 'not_checked'; },
    performance => { delete performance.report.finishedAt; },
  ]) {
    const performanceReport = fullPerformanceFor(run); mutate(performanceReport);
    assert.throws(() => mergeRunReports([run], { performanceReport }), /full scope|mismatch|unfinished/);
  }
});

test('all-failed independent performance does not remove focused performance coverage gaps', () => {
  const run = selectionInput('chromium', { components: 'header' }), performanceReport = fullPerformanceFor(run), failed = failedTiming();
  Object.assign(performanceReport.performanceEvidence, { loads: [], interactions: [failed], errors: [failed.error], resources: [], memory: [] });
  for (const result of performanceReport.report.results.filter(item => !item.id.includes('-provenance-'))) result.status = 'not_checked';
  const report = mergeRunReports([run], { performanceReport });
  assert.equal(report.supplementalPerformance.collection.status, 'failed');
  assert.equal(report.results.find(item => item.id === 'suite/performance').mandatory, true);
  assert.notEqual(report.results.find(item => item.id === 'chromium/performance').mandatory, false);
  assert.equal(report.results.find(item => item.id === 'suite/coverage-outside-selection').mandatory, true);
});

test('explicit full selections preserve existing full-suite performance and do not invent selection gaps', () => {
  const runs = ['chromium', 'firefox', 'webkit'].map(engine => selectionInput(engine));
  const performanceReport = performanceInput();
  performanceReport.report.manifest = structuredClone(runs[0].report.manifest);
  performanceReport.report.selection = resolveSelection(performanceReport.report.manifest, {});
  const report = mergeRunReports(runs, { performanceReport });
  assert.equal(report.selection.kind, 'full');
  assert.equal(report.results.some(item => item.id === 'suite/coverage-outside-selection'), false);
  assert.equal(report.results.find(item => item.id === 'chromium/performance').mandatory, false);
});

test('focused aggregate JSON and Markdown clearly retain the selected and excluded coverage', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'actum-focused-aggregate-test-'));
  try {
    const run = selectionInput('chromium', { components: 'header', states: 'default', widths: '375' });
    run.directory = path.join(temporary, 'source');
    const output = path.join(temporary, 'aggregate');
    await writeAggregate(output, mergeRunReports([run], { outputDirectory: output }));
    const report = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
    assert.deepEqual(report.selection, run.report.selection);
    assert.deepEqual(report.runs[0].selection, run.report.selection);
    assert.deepEqual(report.runs[0].originalResults, run.report.results);
    assert.equal(report.summary.incomplete, true);
    const markdown = await readFile(path.join(output, 'report.md'), 'utf8');
    assert.match(markdown, /focused — ограниченный выбор/);
    assert.match(markdown, /не полная приёмка/);
    assert.match(markdown, /Исключения: компоненты — footer/);
    assert.match(markdown, /suite\/coverage-outside-selection/);
    assert.match(markdown, /Not checked: focused visual audit/);
    const withPerformanceOutput = path.join(temporary, 'aggregate-with-performance');
    const performanceReport = fullPerformanceFor(run); performanceReport.directory = path.join(temporary, 'performance');
    await writeAggregate(withPerformanceOutput, mergeRunReports([run], { performanceReport, outputDirectory: withPerformanceOutput }));
    const withPerformanceMarkdown = await readFile(path.join(withPerformanceOutput, 'report.md'), 'utf8');
    assert.match(withPerformanceMarkdown, /focused — ограниченный выбор/);
    assert.match(withPerformanceMarkdown, /исключённые визуальные сценарии остаются обязательными not_checked/);
    assert.match(withPerformanceMarkdown, /Производительность представлена независимым полным Chromium-прогоном/);
    assert.equal(withPerformanceMarkdown.includes('Производительность без независимых измерений также остаётся not_checked'), false);
  } finally {
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    await rm(temporary, { recursive: true });
  }
});

test('supplemental performance resolves only deferred scope and preserves partial errors, raw statuses and evidence', () => {
  const runs = ['chromium', 'firefox', 'webkit'].map(visualInput);
  const performanceReport = performanceInput();
  const before = structuredClone({ runs, performanceReport });
  const report = mergeRunReports(runs, { performanceReport, outputDirectory: '/runs/suite' });
  assert.equal(report.runs.length, 3);
  assert.equal(report.captures.length, 3);
  assert.equal(report.supplementalPerformance.qualifiedEngineEvidence, false);
  assert.equal(report.supplementalPerformance.verifiedCaptures, 0);
  assert.equal(report.supplementalPerformance.sourceEvidence, '../performance/performance.json');
  assert.equal(report.supplementalPerformance.sourceEvidenceAvailable, true);
  assert.deepEqual(report.supplementalPerformance.originalResults, performanceReport.report.results);
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    const deferred = report.results.find(item => item.id === `${engine}/performance`);
    assert.equal(deferred.status, 'not_checked');
    assert.equal(deferred.mandatory, false);
    assert.equal(deferred.resolvedBy.run, '../performance/performance.json');
    assert.match(deferred.resolvedBy.scope, /NOT Firefox\/WebKit performance/);
  }
  for (const id of ['memory', 'menu-keyboard-native-warm', 'component-weight', 'performance-measurements']) {
    const actual = report.results.find(item => item.id === `chromium-performance/${id}`);
    assert.equal(actual.status, 'not_checked');
    assert.notEqual(actual.mandatory, false);
    assert.equal(actual.resolvedBy, undefined);
    assert.equal(actual.reason, performanceReport.report.results.find(item => item.id === id).reason);
    assert.equal(actual.artifact, '../performance/performance.json');
    assert.equal(actual.artifactAvailable, true);
  }
  assert.equal(report.results.find(item => item.id === 'chromium-performance/page-long-tasks').status, 'warning');
  assert.equal(report.results.find(item => item.id === 'chromium-performance/menu-keyboard-native-cold').stats.median, 110);
  const visualPlaceholder = report.results.find(item => item.id === 'chromium-performance/visual-scenarios');
  assert.equal(visualPlaceholder.status, 'not_checked');
  assert.equal(visualPlaceholder.mandatory, false);
  assert.equal(visualPlaceholder.resolvedBy.run, '../chromium/report.json');
  assert.match(visualPlaceholder.resolvedBy.scope, /individual visual scenario gaps and failures remain mandatory/);
  assert.ok(report.results.filter(item => item.originalId === 'preview').every(item => item.mandatory !== false));
  assert.equal(report.summary.incomplete, true);
  assert.match(report.performanceScope, /Chromium only/);
  assert.deepEqual({ runs, performanceReport }, before);
});

test('supplemental hashes, manifest, provenance and calibration must exactly match the visual runs', () => {
  for (const mutate of [
    run => { run.report.harnessHashes['lib/performance.mjs'] = 'd'.repeat(64); },
    run => { run.report.harnessHashes['lib/added.mjs'] = 'd'.repeat(64); },
    run => { run.report.manifest.viewports.push(1440); },
    run => { run.report.provenance.target.cloudRevision = 'another-revision'; },
    run => { run.report.provenance.reference.commit = 'd'.repeat(40); },
    run => { run.report.calibrationProfile = 'different'; },
  ]) {
    const performanceReport = performanceInput(); mutate(performanceReport);
    assert.throws(() => mergeRunReports([visualInput('chromium')], { performanceReport }), /mismatch/);
  }
});

test('supplemental performance requires explicit Chromium mode, completion and every unambiguous pin', () => {
  const invalid = [
    run => { delete run.report.mode; },
    run => { run.report.mode = 'full'; },
    run => { run.report.environment.engine = 'firefox'; },
    run => { delete run.report.finishedAt; },
    run => { run.report.finishedAt = '2026-12-05T11:59:59Z'; },
    run => { run.report.startedAt = 'not a timestamp'; },
    run => { run.report.results.push({ id: 'run-prerequisites', status: 'not_checked' }); },
    run => { run.report.results.push({ ...run.report.results[0], status: 'not_checked' }); },
    ...['reference', 'target'].flatMap(side => ['before', 'after'].map(moment => run => {
      run.report.results.find(item => item.id === `${side}-provenance-${moment}`).status = 'not_checked';
    })),
    run => { run.report.results[0].traffic[0].percent = 90; },
    run => { run.report.results[0].expected = 'unexpected-revision'; },
  ];
  for (const mutate of invalid) {
    const performanceReport = performanceInput(); mutate(performanceReport);
    assert.throws(() => mergeRunReports([visualInput('chromium')], { performanceReport }), /Supplemental/);
  }
  const noCalibration = [visualInput('chromium'), performanceInput()];
  for (const run of noCalibration) delete run.report.calibrationProfile;
  assert.throws(() => mergeRunReports([noCalibration[0]], { performanceReport: noCalibration[1] }), /explicit calibration/);
  const noRevision = [visualInput('chromium'), performanceInput()];
  for (const run of noRevision) {
    delete run.report.provenance.target.cloudRevision;
    for (const pin of run.report.results.filter(item => item.id.startsWith('target-provenance-'))) {
      delete pin.expected;
      delete pin.traffic[0].revisionName;
    }
  }
  assert.throws(() => mergeRunReports([noRevision[0]], { performanceReport: noRevision[1] }), /matching passed before\/after pins/);
});

test('supplemental empty, malformed, unavailable or unverified measurement evidence is rejected', () => {
  for (const mutate of [
    run => { run.performanceEvidenceVerified = false; },
    run => { delete run.performanceEvidence; },
    run => { run.performanceEvidence.profile.production = false; },
    run => { run.performanceEvidence.loads = []; run.performanceEvidence.interactions = []; },
    run => { run.performanceEvidence.loads = [{}]; },
    run => { run.performanceEvidence.interactions = [{}]; },
    run => { run.performanceEvidence.interactions[0].batches = [[]]; },
    run => { run.performanceEvidence.interactions[0].batches = [[NaN]]; },
    run => { run.verifiedArtifactPaths = ['report.json']; },
    run => { run.verifiedArtifactPaths = ['performance.json']; },
    run => { run.report.results = run.report.results.filter(item => item.id.includes('-provenance-')); },
  ]) {
    const performanceReport = performanceInput(); mutate(performanceReport);
    assert.throws(() => mergeRunReports([visualInput('chromium')], { performanceReport }), /lacks verified/);
  }
});

function failedTiming(profile = 'native') {
  const error = { phase: 'timing', profile, mode: 'cold', batch: 0, run: 0, stage: 'interaction', code: 'input-clock-incomparable', reason: 'Raw input clock is not comparable.', diagnostics: { eventTimeStampMs: 1, armedAtMs: 2 } };
  return { profile, mode: 'cold', batches: [[]], observations: [], status: 'not_checked', error };
}

test('partial performance accepts an empty failed batch alongside another measured profile and preserves diagnostics', () => {
  const performanceReport = performanceInput(), failed = failedTiming('cpu4x-network1.6Mbps-rtt150ms');
  performanceReport.performanceEvidence.interactions.push(failed);
  performanceReport.performanceEvidence.errors = [failed.error];
  performanceReport.report.results.push({ id: `menu-keyboard-${failed.profile}-cold`, status: 'not_checked', ...failed.error });
  const source = structuredClone(performanceReport);
  const report = mergeRunReports([visualInput('chromium')], { performanceReport });
  assert.equal(report.supplementalPerformance.collection.status, 'partial');
  assert.equal(report.supplementalPerformance.collection.counts.timingSamples, 5);
  assert.equal(report.supplementalPerformance.collection.counts.errors, 1);
  assert.deepEqual(report.supplementalPerformance.collection.diagnostics[0].diagnostics, failed.error.diagnostics);
  assert.equal(report.results.find(item => item.id === 'chromium/performance').mandatory, false);
  const rawFailure = report.results.find(item => item.originalId === `menu-keyboard-${failed.profile}-cold`);
  assert.equal(rawFailure.status, 'not_checked'); assert.notEqual(rawFailure.mandatory, false);
  assert.deepEqual(performanceReport, source);
});

test('failed timing profiles do not discard independent memory measurements or imply memory acceptance', () => {
  const performanceReport = performanceInput(), failed = failedTiming();
  Object.assign(performanceReport.performanceEvidence, { loads: [], interactions: [failed], errors: [failed.error],
    memory: [{ cycle: 0, forcedGc: true, jsHeapUsedBytes: 1000, nodes: 100 }, { cycle: 30, forcedGc: true, jsHeapUsedBytes: 1050, nodes: 100 }],
    memoryPhase: { status: 'collected', completedCycles: 30, timingIndependent: true } });
  performanceReport.report.results.find(item => item.id === 'menu-keyboard-native-cold').status = 'not_checked';
  const report = mergeRunReports([visualInput('chromium')], { performanceReport });
  assert.equal(report.supplementalPerformance.collection.usable, true);
  assert.equal(report.supplementalPerformance.collection.counts.timingSamples, 0);
  assert.equal(report.supplementalPerformance.collection.counts.memoryCheckpoints, 2);
  assert.equal(report.results.find(item => item.id === 'chromium/performance').mandatory, false);
  assert.equal(report.results.find(item => item.id === 'chromium-performance/memory').status, 'not_checked');
  assert.notEqual(report.results.find(item => item.id === 'chromium-performance/memory').mandatory, false);
  assert.notEqual(report.results.find(item => item.id === 'chromium-performance/menu-keyboard-native-cold').mandatory, false);
});

test('all failed valid attempts remain reportable but cannot resolve performance measurement coverage', () => {
  const performanceReport = performanceInput(), failed = failedTiming();
  Object.assign(performanceReport.performanceEvidence, { loads: [], interactions: [failed], errors: [failed.error], resources: [], memory: [] });
  for (const result of performanceReport.report.results.filter(item => !item.id.includes('-provenance-'))) result.status = 'not_checked';
  const report = mergeRunReports([visualInput('chromium')], { performanceReport });
  assert.equal(report.supplementalPerformance.collection.valid, true);
  assert.equal(report.supplementalPerformance.collection.usable, false);
  assert.equal(report.supplementalPerformance.collection.status, 'failed');
  assert.notEqual(report.results.find(item => item.id === 'chromium/performance').mandatory, false);
  assert.equal(report.results.find(item => item.id === 'chromium/performance').resolvedBy, undefined);
  assert.equal(report.summary.incomplete, true);
  performanceReport.performanceEvidence = {};
  assert.throws(() => mergeRunReports([visualInput('chromium')], { performanceReport }), /lacks verified/);
});

test('performance attempts reject unknown profile/mode and unsubstantiated empty batches', () => {
  for (const mutate of [
    run => { run.performanceEvidence.loads[0].profile = 'different-profile'; },
    run => { run.performanceEvidence.interactions[0].mode = 'different-mode'; },
    run => { run.performanceEvidence.errors = [{ ...failedTiming().error, profile: 'different-profile' }]; },
    run => { run.performanceEvidence.interactions = [{ ...failedTiming(), error: {} }]; },
    run => { run.performanceEvidence.interactions = [{ ...failedTiming(), error: { ...failedTiming().error, profile: 'other-profile' } }]; },
    run => { run.performanceEvidence.memory = [{}]; },
    run => { run.performanceEvidence.resources = [{}]; },
  ]) {
    const visual = visualInput('chromium'), performanceReport = performanceInput();
    for (const run of [visual, performanceReport]) run.report.manifest.performance = { profiles: ['native'], modes: ['cold', 'warm'] };
    mutate(performanceReport);
    assert.throws(() => mergeRunReports([visual], { performanceReport }), /lacks verified/);
  }
});

function equivalentInput(engine = 'chromium') {
  const run = visualInput(engine), capture = run.report.captures[0], mapping = 'customMappedLabel';
  const element = transform => ({ id: mapping, text: 'ПРАКТИКИ', styles: { textTransform: transform }, rect: { x: 20, y: 10, width: 120, height: 20 } });
  run.verifiedArtifactPaths = ['report.json', capture.evidence, capture.actual, capture.reference];
  run.verifiedCaptureEvidence = { [capture.id]: { identity: { browser: engine, baselineSha: run.report.provenance.reference.commit },
    reference: { root: {}, elements: { [mapping]: element('none') } }, actual: { root: {}, elements: { [mapping]: element('uppercase') } } } };
  run.report.results.push({ id: `${capture.id}/${mapping}/styles`, status: 'violation', reason: 'Mapped source styles differ.',
    artifact: capture.evidence, differences: [{ property: 'textTransform', expected: 'none', actual: 'uppercase' }] });
  return run;
}

test('identical visible mapped text derives a narrow rendering pass and preserves the original CSS violation', () => {
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    const run = equivalentInput(engine), source = structuredClone(run);
    const report = mergeRunReports([run], { outputDirectory: '/runs/summary' });
    const item = report.results.find(item => item.originalId?.endsWith('/customMappedLabel/styles'));
    assert.equal(item.status, 'passed'); assert.equal(item.sourceStatus, 'violation');
    assert.equal(item.renderingVerdict, 'equivalent-mapped-property-only');
    assert.deepEqual(item.differences, []);
    assert.deepEqual(item.sourceDifferences, run.report.results.at(-1).differences);
    assert.match(item.reason, /Not a whole-surface/);
    assert.equal(item.equivalentImplementationDetails[0].renderedText, 'ПРАКТИКИ');
    assert.equal(item.equivalentImplementationDetails[0].evidence, `../${engine}/evidence.json`);
    assert.equal(report.runs[0].originalResults.at(-1).status, 'violation');
    assert.equal(groupResults(report).equivalents.length, 1);
    assert.equal(groupResults(report).findings.length, 0);
    assert.deepEqual(run, source);
  }
});

test('equivalent textTransform never removes independent inset, pixel or other style differences', () => {
  const run = equivalentInput(), capture = run.report.captures[0];
  run.report.results.at(-1).differences.push({ property: 'horizontalInset', expected: 20, actual: 36 }, { property: 'fontSize', expected: '20px', actual: '24px' });
  run.report.results.push({ id: `${capture.id}/pixels`, status: 'violation', artifact: capture.evidence, reason: 'Independent pixel difference.' });
  const report = mergeRunReports([run]);
  const item = report.results.find(item => item.originalId?.endsWith('/customMappedLabel/styles'));
  assert.equal(item.status, 'violation');
  assert.deepEqual(item.differences.map(detail => detail.property), ['horizontalInset', 'fontSize']);
  assert.equal(item.sourceDifferences.length, 3);
  assert.equal(report.results.find(item => item.originalId?.endsWith('/pixels')).status, 'violation');
  assert.deepEqual(groupResults(report).findings.map(group => group.property), ['horizontalInset', 'fontSize', `${capture.id}/pixels`]);
});

test('missing, mismatched or nonvisible mapping/text/styles never trigger an equivalence pass', () => {
  const mutations = [
    run => { delete run.verifiedCaptureEvidence; },
    run => { run.verifiedCaptureIds = []; },
    run => { run.verifiedArtifactPaths = ['report.json']; },
    run => { run.report.results.at(-1).artifact = 'unrelated.json'; },
    run => { run.report.results.at(-1).id = `${run.report.captures[0].id}/differentMapping/styles`; },
    run => { run.report.results.at(-1).differences[0].expected = 'lowercase'; },
    run => { run.report.results.at(-1).differences[0].kind = 'layout'; },
    run => { run.report.results.push(structuredClone(run.report.results.at(-1))); },
    ...['missing', 'text', 'blank', 'styles', 'id', 'hidden', 'mixedCase'].map(change => run => {
      const evidence = run.verifiedCaptureEvidence[run.report.captures[0].id], expected = evidence.reference.elements.customMappedLabel, actual = evidence.actual.elements.customMappedLabel;
      if (change === 'missing') delete evidence.actual.elements.customMappedLabel;
      if (change === 'text') actual.text = 'ІНШИЙ ТЕКСТ';
      if (change === 'blank') expected.text = actual.text = '   ';
      if (change === 'styles') actual.styles.textTransform = 'none';
      if (change === 'id') actual.id = 'anotherMapping';
      if (change === 'hidden') actual.rect.width = 0;
      if (change === 'mixedCase') expected.text = actual.text = 'Практики';
    }),
  ];
  for (const mutate of mutations) {
    const run = equivalentInput(); mutate(run);
    const report = mergeRunReports([run]);
    const violations = report.results.filter(item => item.originalId?.endsWith('/styles') && item.status === 'violation');
    assert.ok(violations.length > 0);
    assert.ok(violations.every(item => item.equivalentImplementationDetails === undefined));
  }
});

test('performance-only reports never qualify missing visual engine evidence', () => {
  const performanceReport = performanceInput();
  const report = mergeRunReports([visualInput('firefox')], { performanceReport });
  assert.equal(report.results.find(item => item.id === 'suite/browser-evidence/chromium').status, 'not_checked');
  assert.equal(report.results.find(item => item.id === 'firefox/browser/chromium').resolvedBy, undefined);
  assert.equal(report.results.find(item => item.id === 'chromium-performance/visual-scenarios').resolvedBy, undefined);
  assert.notEqual(report.results.find(item => item.id === 'chromium-performance/visual-scenarios').mandatory, false);
  const disguised = input('chromium'); disguised.report.mode = 'performance';
  assert.equal(mergeRunReports([disguised]).results.find(item => item.id === 'suite/browser-evidence/chromium').status, 'not_checked');
  const duplicate = visualInput('chromium'); duplicate.directory = performanceReport.directory;
  assert.throws(() => mergeRunReports([duplicate], { performanceReport }), /duplicates/);
});

test('three qualifying runs resolve browser-presence gaps, never actual scenario gaps', () => {
  const report = mergeRunReports(['chromium', 'firefox', 'webkit'].map(input), { outputDirectory: '/runs/suite' });
  assert.equal(report.runs.length, 3);
  assert.ok(report.results.filter(item => item.originalId?.startsWith('browser/')).every(item => item.status === 'not_checked' && item.mandatory === false && item.resolvedBy));
  assert.ok(report.results.filter(item => item.originalId === 'preview').every(item => item.mandatory !== false));
  assert.equal(report.summary.status, 'not_checked');
  assert.equal(report.summary.incomplete, true);
  assert.equal(report.captures[0].actual, '../chromium/actual.png');
});

test('missing engine does not resolve its gaps', () => {
  const report = mergeRunReports([input('chromium'), input('firefox')]);
  assert.equal(report.results.find(item => item.id === 'suite/browser-evidence/webkit').status, 'not_checked');
  assert.equal(report.results.find(item => item.id === 'chromium/browser/webkit').resolvedBy, undefined);
});

test('missing artifact or failed after-pin prevents engine qualification', () => {
  for (const damage of [run => { run.verifiedCaptureIds = []; }, run => { run.report.results.find(item => item.id === 'target-provenance-after').status = 'not_checked'; }, run => { delete run.report.finishedAt; }]) {
    const webkit = input('webkit'); damage(webkit);
    const report = mergeRunReports([input('chromium'), input('firefox'), webkit]);
    assert.equal(report.results.find(item => item.id === 'suite/browser-evidence/webkit').status, 'not_checked');
    assert.equal(report.results.find(item => item.id === 'chromium/browser/webkit').mandatory, undefined);
  }
});

test('performance resolution explicitly belongs only to Chromium and preserves status', () => {
  const report = mergeRunReports(['chromium', 'firefox', 'webkit'].map(input));
  const deferred = report.results.find(item => item.id === 'firefox/performance');
  assert.equal(deferred.status, 'not_checked'); assert.equal(deferred.mandatory, false);
  assert.equal(deferred.resolvedBy.engine, 'chromium'); assert.match(deferred.resolvedBy.scope, /NOT Firefox\/WebKit performance/);
  const chrome = input('chromium'); chrome.performanceEvidenceVerified = false;
  assert.equal(mergeRunReports([chrome, input('firefox')]).results.find(item => item.id === 'firefox/performance').mandatory, undefined);
});

test('manifest, provenance and any selected hash mismatch reject merge', () => {
  for (const mutate of [run => run.report.manifest.viewports.push(1440), run => { run.report.provenance.target.commit = 'd'.repeat(40); }, run => { run.report.harnessHashes['lib/capture.mjs'] = 'd'.repeat(64); }, run => { run.report.harnessHashes['lib/new-adapter.mjs'] = 'd'.repeat(64); }]) {
    const firefox = input('firefox'); mutate(firefox);
    assert.throws(() => mergeRunReports([input('chromium'), firefox]), /mismatch/);
  }
});

test('aggregator added after run is harmless but full selected key sets still match', () => {
  const firefox = input('firefox'); firefox.report.harnessHashes['aggregate.mjs'] = 'e'.repeat(64);
  assert.doesNotThrow(() => mergeRunReports([input('chromium'), firefox]));
  const hashes = Object.fromEntries(required.map(key => [key.replaceAll('/', '\\'), 'c'.repeat(64)]));
  assert.deepEqual(selectedHarnessHashes(hashes), selectedHarnessHashes(input('chromium').report.harnessHashes));
  delete hashes['lib\\capture.mjs'];
  assert.throws(() => selectedHarnessHashes(hashes), /Missing required/);
});

test('duplicate engines and conflicting engine IDs cannot cherry-pick results', () => {
  assert.throws(() => mergeRunReports([input('chromium'), input('chromium')]), /Duplicate/);
  const firefox = input('firefox'); firefox.report.environment.engine = 'webkit';
  assert.throws(() => mergeRunReports([firefox]), /exactly one/);
});

test('architecture deduplicates identical source evidence while preserving raw engine results', () => {
  const entries = ['chromium', 'firefox'].map(input);
  for (const entry of entries) {
    entry.report.architecture = { revision: entry.report.provenance.target.commit, status: 'violation', findings: [{ rule: 'boundary', file: 'Header.jsx' }] };
    entry.report.results.push({ id: 'architecture/boundary/0', status: 'violation', reason: 'Header.jsx:1 deep import' });
  }
  const report = mergeRunReports(entries);
  const architecture = report.results.filter(item => item.id === 'shared/architecture/boundary/0');
  assert.equal(architecture.length, 1); assert.deepEqual(architecture[0].reportedBy, ['chromium', 'firefox']);
  assert.ok(report.runs.every(run => run.originalResults.some(item => item.id === 'architecture/boundary/0')));
  assert.equal(report.summary.status, 'violation'); assert.equal(report.summary.incomplete, true);
  entries[1].report.architecture.findings[0].file = 'Other.jsx';
  assert.throws(() => mergeRunReports(entries), /Conflicting architecture/);
});

test('legacy green browser rows cannot stand in for whole-section evidence', () => {
  const run = input('chromium');
  const gap = mergeRunReports([run]).results.filter(item => item.rule === 'whole_section_reuse');
  assert.equal(gap.length, 1);
  assert.equal(gap[0].id, 'shared/architecture/whole_section_reuse/lawyers');
  assert.equal(gap[0].status, 'not_checked'); assert.equal(gap[0].mandatory, true);
  run.report.results.push({ id: 'architecture/whole_section_reuse/lawyers', status: 'passed' });
  assert.throws(() => mergeRunReports([run]), /does not match pinned architecture/);
});

test('aggregate uses one pinned whole-section finding regardless of which engines projected it', () => {
  const entries = ['chromium', 'firefox'].map(input);
  const finding = { id: 'lawyers', rule: 'whole_section_reuse', status: 'violation', message: 'Split section owners.' };
  for (const entry of entries) entry.report.architecture = { revision: entry.report.provenance.target.commit, findings: [finding] };
  entries[1].report.results.push({ id: 'architecture/whole_section_reuse/lawyers', rule: 'whole_section_reuse', status: 'violation' });
  const merged = mergeRunReports(entries);
  const [item, ...rest] = merged.results.filter(row => row.rule === finding.rule);
  assert.equal(rest.length, 0); assert.equal(item.status, 'violation'); assert.deepEqual(item.reportedBy, ['chromium', 'firefox']);
  assert.equal(merged.summary.status, 'violation');
});

test('artifact links cannot escape their run or accept absolute paths', () => {
  const run = input('chromium'); run.report.captures[0].actual = '../secret.json';
  assert.throws(() => mergeRunReports([run]), /escapes/);
});

test('readable groups consolidate repeated property defects without dropping browser instances', () => {
  const runs = ['chromium', 'firefox'].map(input);
  for (const run of runs) run.report.results.push({ id: `${run.report.captures[0].id}/heading/styles`, status: 'violation', differences: [{ property: 'fontSize', expected: '20px', actual: '24px' }], artifact: 'evidence.json' });
  const merged = mergeRunReports(runs);
  const groups = groupResults(merged);
  assert.equal(groups.findings.length, 1); assert.equal(groups.findings[0].instances.length, 2);
  assert.deepEqual(groups.findings[0].instances.map(item => item.engine), ['chromium', 'firefox']);
  assert.equal(merged.results.filter(item => item.status === 'violation').length, 2);
  assert.ok(groups.gaps.length > 0);
});

test('viewport invariants retain source results but claim only root width/internal extent with a mandatory bounds gap', () => {
  const runs = ['chromium', 'firefox'].map(visualInput);
  for (const run of runs) {
    run.verifiedArtifactPaths = ['report.json', 'invariants-uk-375.json'];
    run.report.results.push(
      { id: 'invariants-uk-375', status: 'passed', reason: 'Header/footer bounds fit viewport; not full visual conformity.', artifact: 'invariants-uk-375.json', overflow: [] },
      { id: 'invariants-uk-744', status: 'warning', reason: 'Overflow candidate; intended scrollers need specific rule.', artifact: 'missing-invariant.json', overflow: ['footer'] },
      { id: 'invariants-ru-375', status: 'not_checked', reason: 'Locale route unavailable.' },
      { id: 'invariants-uk-375/styles', status: 'passed', reason: 'An unrelated narrower result.' });
  }
  const sources = structuredClone(runs);
  const report = mergeRunReports(runs, { outputDirectory: '/runs/summary' });
  for (const engine of ['chromium', 'firefox']) {
    const passed = report.results.find(item => item.id === `${engine}/invariants-uk-375`);
    assert.equal(passed.status, 'passed');
    assert.match(passed.reason, /root-width\/internal horizontal scroll-extent invariant passed/);
    assert.match(passed.reason, /not independently reverified/);
    assert.equal(passed.sourceReason, 'Header/footer bounds fit viewport; not full visual conformity.');
    assert.deepEqual(passed.geometryScope.checked, ['root-width', 'root-internal-horizontal-scroll-extent']);
    assert.deepEqual(passed.geometryScope.notChecked, ['absolute-viewport-position-and-bounds', 'absence-of-content-clipping']);
    const warning = report.results.find(item => item.id === `${engine}/invariants-uk-744`);
    assert.equal(warning.status, 'warning');
    assert.match(warning.reason, /overflow candidate/);
    assert.deepEqual(warning.overflow, ['footer']);
    for (const width of [375, 744]) {
      const gap = report.results.find(item => item.id === `${engine}/invariants-uk-${width}/absolute-bounds-and-clipping`);
      assert.equal(gap.status, 'not_checked'); assert.equal(gap.mandatory, true);
      assert.equal(gap.derivedFrom, `${engine}/invariants-uk-${width}`);
      assert.match(gap.reason, /component-relative/);
      assert.equal(gap.artifact, width === 375 ? `../${engine}/invariants-uk-375.json` : `../${engine}/report.json`);
    }
    assert.equal(report.results.find(item => item.id === `${engine}/invariants-ru-375`).geometryScope, undefined);
    assert.equal(report.results.find(item => item.id === `${engine}/invariants-uk-375/styles`).geometryScope, undefined);
    assert.equal(report.runs.find(run => run.engine === engine).originalResults.find(item => item.id === 'invariants-uk-375').reason, passed.sourceReason);
  }
  assert.equal(report.results.filter(item => item.coverageArea === 'absolute-viewport-bounds-and-clipping').length, 4);
  assert.equal(report.summary.incomplete, true);
  assert.deepEqual(runs, sources);
});

test('file loader verifies actual capture evidence and compact writer preserves source links', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'actum-audit-aggregate-test-'));
  try {
    const runDirectory = path.join(temporary, 'chromium'); await mkdir(runDirectory);
    const run = input('chromium'); run.directory = runDirectory;
    await writeFile(path.join(runDirectory, 'report.json'), JSON.stringify(run.report));
    await writeFile(path.join(runDirectory, 'report.md'), 'source report');
    await writeFile(path.join(runDirectory, 'expected.png'), 'test bytes');
    await writeFile(path.join(runDirectory, 'actual.png'), 'test bytes');
    await writeFile(path.join(runDirectory, 'evidence.json'), JSON.stringify({ identity: { browser: 'chromium', baselineSha: run.report.provenance.reference.commit }, reference: { root: {} }, actual: { root: {} } }));
    const absentDiff = `${run.report.captures[0].id}-diff.png`;
    run.report.results.push({ id: `${run.report.captures[0].id}/pixels`, status: 'violation', reason: 'Element crop dimensions differ.', artifact: absentDiff });
    await writeFile(path.join(runDirectory, 'report.json'), JSON.stringify(run.report));
    const loaded = await loadRunReport(runDirectory);
    assert.equal(loaded.verifiedCaptureIds.length, 1); assert.equal(loaded.artifactProblems.length, 0);
    assert.equal(loaded.performanceEvidenceVerified, false);
    const output = path.join(temporary, 'summary');
    const merged = mergeRunReports([loaded], { outputDirectory: output });
    const pixelResult = merged.results.find(item => item.originalId?.endsWith('/pixels'));
    assert.equal(pixelResult.status, 'violation');
    assert.equal(pixelResult.artifact, '../chromium/evidence.json');
    assert.ok(pixelResult.declaredArtifact.endsWith(absentDiff));
    assert.equal(merged.runs[0].originalResults.at(-1).artifact, absentDiff);
    await writeAggregate(output, merged);
    const markdown = await readFile(path.join(output, 'report.md'), 'utf8');
    assert.match(markdown, /\.\.\/chromium\/report.json/);
    assert.match(markdown, /captures.md/);
    assert.match(await readFile(path.join(output, 'captures.md'), 'utf8'), /\.\.\/chromium\/actual.png/);
    assert.equal(markdown.includes(absentDiff), false);
    assert.equal((await readFile(path.join(output, 'captures.md'), 'utf8')).includes(absentDiff), false);
    await assert.rejects(() => writeAggregate(output, mergeRunReports([loaded])), /empty/);
    await writeFile(path.join(runDirectory, 'actual.png'), '');
    const broken = await loadRunReport(runDirectory);
    assert.equal(broken.verifiedCaptureIds.length, 0); assert.equal(broken.artifactProblems.length, 1);
  } finally {
    // Exact directory returned by mkdtemp above; never a user report directory.
    assert.ok(path.dirname(temporary) === path.resolve(os.tmpdir()));
    await rm(temporary, { recursive: true });
  }
});

test('file loader and CLI verify supplemental records and link existing evidence without rewriting errors', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'actum-audit-performance-test-'));
  try {
    const visualDirectory = path.join(temporary, 'visual'); await mkdir(visualDirectory);
    const performanceDirectory = path.join(temporary, 'performance'); await mkdir(performanceDirectory);
    const visual = visualInput('chromium');
    await writeFile(path.join(visualDirectory, 'report.json'), JSON.stringify(visual.report));
    await writeFile(path.join(visualDirectory, 'expected.png'), 'test bytes');
    await writeFile(path.join(visualDirectory, 'actual.png'), 'test bytes');
    await writeFile(path.join(visualDirectory, 'evidence.json'), JSON.stringify({ identity: { browser: 'chromium', baselineSha: visual.report.provenance.reference.commit }, reference: { root: {} }, actual: { root: {} } }));
    const performance = performanceInput();
    await writeFile(path.join(performanceDirectory, 'report.json'), JSON.stringify(performance.report));
    await writeFile(path.join(performanceDirectory, 'report.md'), 'Performance source report.');
    const loadedVisual = await loadRunReport(visualDirectory);
    const missing = await loadRunReport(performanceDirectory);
    assert.equal(missing.performanceEvidenceVerified, false);
    assert.throws(() => mergeRunReports([loadedVisual], { performanceReport: missing }), /lacks verified/);
    for (const evidence of ['', '{', JSON.stringify({ profile: { production: true }, loads: [{}], interactions: [{}] })]) {
      await writeFile(path.join(performanceDirectory, 'performance.json'), evidence);
      const invalid = await loadRunReport(performanceDirectory);
      assert.equal(invalid.performanceEvidenceVerified, false);
      assert.throws(() => mergeRunReports([loadedVisual], { performanceReport: invalid }), /lacks verified/);
    }
    await writeFile(path.join(performanceDirectory, 'performance.json'), JSON.stringify(performance.performanceEvidence));
    const loaded = await loadRunReport(performanceDirectory);
    assert.equal(loaded.performanceEvidenceVerified, true);
    assert.ok(loaded.verifiedArtifactPaths.includes('performance.json'));
    assert.deepEqual(loaded.performanceEvidence.loads[0].errors, ['Observer diagnostic preserved.']);
    assert.equal(loaded.verifiedCaptureIds.length, 0);
    const output = path.join(temporary, 'summary');
    try {
      await promisify(execFile)(process.execPath, [fileURLToPath(new URL('../aggregate.mjs', import.meta.url)), '--reports', visualDirectory, '--performance-report', performanceDirectory, '--output', output]);
      assert.fail('Partial coverage must retain nonzero exit status.');
    } catch (error) { assert.equal(error.code, 2); }
    const merged = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
    assert.equal(merged.results.find(item => item.id === 'chromium/performance').mandatory, false);
    assert.equal(merged.results.find(item => item.id === 'chromium-performance/performance-measurements').reason, 'Timeout in later measurement.');
    assert.equal(merged.results.find(item => item.id === 'suite/browser-evidence/firefox').status, 'not_checked');
    assert.equal(merged.supplementalPerformance.sourceEvidence, '../performance/performance.json');
    const markdown = await readFile(path.join(output, 'report.md'), 'utf8');
    assert.match(markdown, /Отдельный performance-прогон Chromium/);
    assert.match(markdown, /не performance-приёмка Firefox\/WebKit/);
    assert.match(markdown, /\.\.\/performance\/performance.json/);
    assert.match(markdown, /Timeout in later measurement/);
    assert.equal(markdown.includes('../visual/report.md'), false);
    assert.deepEqual(JSON.parse(await readFile(path.resolve(output, merged.supplementalPerformance.sourceEvidence), 'utf8')), performance.performanceEvidence);
    const failed = failedTiming('cpu4x-network1.6Mbps-rtt150ms');
    const partialEvidence = { ...performance.performanceEvidence, interactions: [...performance.performanceEvidence.interactions, failed], errors: [failed.error] };
    await writeFile(path.join(performanceDirectory, 'performance.json'), JSON.stringify(partialEvidence));
    const partial = await loadRunReport(performanceDirectory);
    assert.equal(partial.performanceEvidenceVerified, true);
    assert.equal(partial.performanceAssessment.status, 'partial');
    assert.deepEqual(partial.performanceAssessment.diagnostics[0].diagnostics, failed.error.diagnostics);
    const partialOutput = path.join(temporary, 'partial-summary');
    await writeAggregate(partialOutput, mergeRunReports([loadedVisual], { performanceReport: partial, outputDirectory: partialOutput }));
    const partialMarkdown = await readFile(path.join(partialOutput, 'report.md'), 'utf8');
    assert.match(partialMarkdown, /Состояние сбора: \*\*partial\*\*/);
    assert.match(partialMarkdown, /input-clock-incomparable/);
    await writeFile(path.join(performanceDirectory, 'performance.json'), JSON.stringify({ ...partialEvidence, loads: [], interactions: [failed], resources: [], memory: [] }));
    const failedAttempt = await loadRunReport(performanceDirectory);
    assert.equal(failedAttempt.performanceEvidenceVerified, true);
    assert.equal(failedAttempt.performanceAssessment.usable, false);
    assert.equal(failedAttempt.performanceAssessment.status, 'failed');
    const failedOutput = path.join(temporary, 'failed-summary');
    await writeAggregate(failedOutput, mergeRunReports([loadedVisual], { performanceReport: failedAttempt, outputDirectory: failedOutput }));
    assert.match(await readFile(path.join(failedOutput, 'report.md'), 'utf8'), /Пригодные измерения: \*\*нет\*\*/);
    loaded.report.results.push({ id: 'extra-artifact', status: 'not_checked', artifact: '../outside.json' });
    assert.throws(() => mergeRunReports([loadedVisual], { performanceReport: loaded }), /escapes/);
  } finally {
    // Only remove the exact test-owned mkdtemp directory, never an audit run.
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    await rm(temporary, { recursive: true });
  }
});

test('disk evidence drives rendering derivation and readable report distinguishes source observation from verdict', async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'actum-audit-equivalence-test-'));
  try {
    const directory = path.join(temporary, 'source'); await mkdir(directory);
    const run = equivalentInput(), capture = run.report.captures[0], evidence = run.verifiedCaptureEvidence[capture.id];
    run.report.results.splice(-1, 0, { id: 'invariants-uk-375', status: 'passed', reason: 'Header/footer bounds fit viewport; not full visual conformity.', artifact: 'invariants-uk-375.json', overflow: [] });
    await writeFile(path.join(directory, 'report.json'), JSON.stringify(run.report));
    await writeFile(path.join(directory, capture.reference), 'reference bytes');
    await writeFile(path.join(directory, capture.actual), 'actual bytes');
    await writeFile(path.join(directory, capture.evidence), JSON.stringify(evidence));
    const loaded = await loadRunReport(directory);
    assert.deepEqual(loaded.verifiedCaptureEvidence[capture.id], evidence);
    const output = path.join(temporary, 'summary');
    const report = mergeRunReports([loaded], { outputDirectory: output });
    assert.equal(report.results.find(item => item.originalId?.endsWith('/customMappedLabel/styles')).status, 'passed');
    await writeAggregate(output, report);
    const markdown = await readFile(path.join(output, 'report.md'), 'utf8');
    assert.match(markdown, /исходное наблюдение и производная оценка/);
    assert.match(markdown, /none → uppercase; violation/);
    assert.match(markdown, /Эквивалентен только эффект регистра/);
    assert.match(markdown, /не полная визуальная приёмка/);
    assert.match(markdown, /\.\.\/source\/evidence.json/);
    assert.match(markdown, /Охват геометрических инвариантов/);
    assert.match(markdown, /только ширина корня/);
    assert.match(markdown, /отсутствие обрезания содержимого не проверены/);
    assert.match(markdown, /Численные измерения здесь не перепроверяются/);
    assert.match(markdown, /absolute-bounds-and-clipping/);
    const retained = JSON.parse(await readFile(path.join(output, 'report.json'), 'utf8'));
    assert.equal(retained.runs[0].originalResults.at(-1).status, 'violation');
    evidence.actual.elements.customMappedLabel.text = 'ДРУГОЙ ТЕКСТ';
    await writeFile(path.join(directory, capture.evidence), JSON.stringify(evidence));
    const changed = mergeRunReports([await loadRunReport(directory)]);
    assert.equal(changed.results.find(item => item.originalId?.endsWith('/customMappedLabel/styles')).status, 'violation');
  } finally {
    assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
    await rm(temporary, { recursive: true });
  }
});
