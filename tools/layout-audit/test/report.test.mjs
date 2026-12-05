import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { writeReport, reportSelection, selectionCoverageGaps } from '../lib/report.mjs';
import { resolveSelection } from '../lib/selection.mjs';

function reportInput(filters = {}) {
  const manifest = { browsers: ['chromium', 'firefox', 'webkit'], viewports: [375, 744], breakpointWidths: [743, 745], locales: ['uk', 'ru', 'en'],
    surfaces: [{ id: 'header', states: ['default', 'services-open'] }, { id: 'footer', states: ['default', 'phone-revealed'] }] };
  return { manifest, selection: resolveSelection(manifest, filters), startedAt: '2026-12-05T12:00:00Z',
    provenance: { reference: { commit: 'a'.repeat(40), cloudRevision: 'story-001' }, target: { commit: 'b'.repeat(40), cloudRevision: 'site-001', environment: 'release' } },
    results: [{ id: 'selected-check', status: 'passed', reason: 'Selected measurement passed.', measured: { value: 1 } }], captures: [], limitations: [] };
}

async function withOutput(callback) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'actum-audit-scope-report-test-'));
  try { return await callback(directory); }
  finally {
    // Only the exact test-owned directory returned by mkdtemp is removed.
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    await rm(directory, { recursive: true });
  }
}

test('focused single-run JSON and Markdown retain selection and mandatory outside/performance gaps', async () => withOutput(async directory => {
  const report = reportInput({ components: 'header', states: 'default', widths: '375' });
  const raw = structuredClone(report.results), selection = structuredClone(report.selection);
  await writeReport(directory, report);
  const saved = JSON.parse(await readFile(path.join(directory, 'report.json'), 'utf8'));
  assert.deepEqual(saved.selection, selection);
  assert.deepEqual(saved.results[0], raw[0]);
  assert.equal(saved.summary.status, 'not_checked'); assert.equal(saved.summary.incomplete, true);
  for (const id of ['coverage-outside-selection', 'performance']) {
    assert.equal(saved.results.find(item => item.id === id).status, 'not_checked');
    assert.equal(saved.results.find(item => item.id === id).mandatory, true);
  }
  assert.deepEqual(saved.results.find(item => item.id === 'coverage-outside-selection').excluded, selection.excluded);
  const markdown = await readFile(path.join(directory, 'report.md'), 'utf8');
  assert.match(markdown, /focused — ограниченный выбор/);
  assert.match(markdown, /не полная приёмка/);
  assert.match(markdown, /Компоненты: header/);
  assert.match(markdown, /Исключения: компоненты — footer/);
  assert.match(markdown, /coverage-outside-selection/);
}));

test('full and legacy single-run reports retain their existing status without focused gaps', async () => {
  for (const legacy of [false, true]) await withOutput(async directory => {
    const report = reportInput(); if (legacy) delete report.selection;
    await writeReport(directory, report);
    const saved = JSON.parse(await readFile(path.join(directory, 'report.json'), 'utf8'));
    assert.equal(saved.summary.status, 'passed'); assert.equal(saved.summary.incomplete, false);
    assert.deepEqual(saved.results, report.results);
    assert.equal(saved.results.some(item => item.id === 'coverage-outside-selection'), false);
    const markdown = await readFile(path.join(directory, 'report.md'), 'utf8');
    if (!legacy) assert.match(markdown, /full — полный выбранный набор/);
    assert.equal(markdown.includes('focused'), false);
  });
});

test('focused report preserves valid existing gaps without duplicates and rejects false gap passes', async () => withOutput(async directory => {
  const report = reportInput({ components: 'header' });
  report.results.push(...selectionCoverageGaps(report.selection));
  const raw = structuredClone(report.results);
  await writeReport(directory, report);
  assert.deepEqual(report.results, raw);
  assert.equal(report.results.filter(item => item.id === 'performance').length, 1);
  for (const invalid of [{ status: 'passed' }, { status: 'not_checked', mandatory: false }]) {
    const broken = reportInput({ components: 'header' });
    broken.results.push({ id: 'coverage-outside-selection', ...invalid });
    await assert.rejects(() => writeReport(directory, broken), /requires mandatory not_checked/);
  }
}));

test('explicit malformed or falsely full selection is rejected rather than interpreted as legacy', () => {
  const report = reportInput({ components: 'header', widths: '375' });
  report.selection.kind = 'full';
  assert.throws(() => reportSelection(report));
  report.selection = null;
  assert.throws(() => reportSelection(report));
  delete report.selection;
  assert.equal(reportSelection(report), undefined);
});
