import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, access, realpath, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSuitePlan } from '../suite.mjs';

const input = { output: 'out', modulesDir: 'modules', sourceRepo: 'source', browsersDir: 'browsers', revision: 'a'.repeat(40) };
const config = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url)));
test('suite tests its measuring instrument before three sequential browser engines', () => {
  const plan = buildSuitePlan(input);
  assert.deepEqual(plan.map(step => step.id), ['selftest', 'architecture', 'chromium', 'firefox', 'webkit', 'performance-chromium', 'aggregate', 'gallery']);
  assert.equal(plan[0].stopOnFailure, true);
  assert.equal(plan.find(step => step.id === 'aggregate').args[0], '--reports');
  assert.ok(plan[1].args.includes(input.revision));
  assert.ok(plan.find(step => step.id === 'performance-chromium').args.includes('performance'));
  assert.ok(plan.find(step => step.id === 'aggregate').args.includes('--performance-report'));
});
test('suite uses explicit dependency/source/browser paths and never a build or publication command', () => {
  const plan = buildSuitePlan(input);
  for (const step of plan.slice(0, 5)) assert.ok(step.args.includes(input.modulesDir));
  for (const step of plan.slice(2, 5)) {
    assert.ok(step.args.includes(input.browsersDir));
    assert.ok(step.args.includes('--architecture'));
  }
  assert.doesNotMatch(JSON.stringify(plan), /npm|publish|deploy|storageState/);
});
test('suite refuses unpinned revision or missing arguments', () => {
  assert.throws(() => buildSuitePlan({ ...input, revision: 'latest' }), /full source revision/);
  assert.throws(() => buildSuitePlan({ ...input, modulesDir: '' }), /Missing modulesDir/);
});

test('focused suite retains selftest, architecture, all browsers and independent full-scope performance', () => {
  const plan = buildSuitePlan({ ...input, config, components: 'footer', states: 'phone-focus,default', widths: '744,375' });
  assert.deepEqual(plan.map(step => step.id), ['selftest', 'architecture', 'chromium', 'firefox', 'webkit', 'performance-chromium', 'aggregate', 'gallery']);
  for (const step of plan.slice(2, 5)) {
    assert.equal(step.args[step.args.indexOf('--components') + 1], 'footer');
    assert.equal(step.args[step.args.indexOf('--states') + 1], 'default,phone-focus');
    assert.equal(step.args[step.args.indexOf('--widths') + 1], '375,744');
    assert.equal(step.args[step.args.indexOf('--mode') + 1], 'visual');
  }
  const performance = plan.find(step => step.id === 'performance-chromium');
  assert.equal(performance.args[performance.args.indexOf('--mode') + 1], 'performance');
  for (const flag of ['--components', '--states', '--widths']) assert.ok(!performance.args.includes(flag));
  assert.ok(plan.find(step => step.id === 'aggregate').args.includes('--performance-report'));
  assert.equal(plan[0].stopOnFailure, true);
});

test('header-only and breakpoint-only visual selections cannot discard performance evidence', () => {
  for (const filters of [{ components: 'header', states: 'default', widths: '375' }, { components: 'footer', widths: '743,745' }]) {
    const plan = buildSuitePlan({ ...input, config, ...filters });
    assert.ok(plan.some(step => step.id === 'performance-chromium'));
    const performance = plan.find(step => step.id === 'performance-chromium');
    for (const flag of ['--components', '--states', '--widths']) assert.ok(!performance.args.includes(flag));
    assert.ok(plan.find(step => step.id === 'aggregate').args.includes('--performance-report'));
  }
});

test('explicit full scope preserves the full plan and fresh-pages does not narrow it', () => {
  const plan = buildSuitePlan({ ...input, config, components: 'footer,header', states: [...new Set(config.surfaces.flatMap(surface => surface.states))].join(','),
    widths: [...new Set([...config.viewports, ...config.breakpointWidths])].join(','), freshPages: 'true' });
  assert.ok(plan.some(step => step.id === 'performance-chromium'));
  for (const step of plan.filter(step => step.script === 'run.mjs')) {
    assert.equal(step.args[step.args.indexOf('--fresh-pages') + 1], 'true');
    if (step.id !== 'performance-chromium') assert.equal(step.args[step.args.indexOf('--components') + 1], 'header,footer');
  }
  // Performance has the natural full scope and rejects visual filter flags,
  // even when those flags happen to enumerate the complete visual domain.
  const performance = plan.find(step => step.id === 'performance-chromium');
  for (const flag of ['--components', '--states', '--widths']) assert.ok(!performance.args.includes(flag));
  const unfiltered = buildSuitePlan({ ...input, freshPages: 'false' });
  assert.ok(unfiltered.some(step => step.id === 'performance-chromium'));
  assert.equal(unfiltered[2].args[unfiltered[2].args.indexOf('--fresh-pages') + 1], 'false');
});

test('suite fails closed for invalid selection and fresh-pages values', () => {
  assert.throws(() => buildSuitePlan({ ...input, components: 'footer' }), /Manifest config/);
  assert.throws(() => buildSuitePlan({ ...input, config, components: 'unknown' }), /Unknown components/);
  assert.throws(() => buildSuitePlan({ ...input, config, widths: '' }), /empty selection/);
  for (const freshPages of ['', 'yes', 'TRUE', true, null]) assert.throws(() => buildSuitePlan({ ...input, freshPages }), /fresh-pages/);
});

test('invalid CLI scope is rejected before output/dependencies/child processes', async () => {
  const temporaryRoot = await realpath(os.tmpdir());
  const temporary = await mkdtemp(path.join(temporaryRoot, 'layout-audit-suite-test-'));
  try {
    for (const extra of [['--components', 'unknown'], ['--states', ''], ['--fresh-pages', 'yes'], ['--browsers', 'chromium']]) {
      const output = path.join(temporary, `must-not-exist-${extra[0].slice(2)}`);
      const processResult = spawnSync(process.execPath, [fileURLToPath(new URL('../suite.mjs', import.meta.url)), '--output', output, '--modules-dir', 'intentionally-missing-dependencies', '--source-repo', 'not-a-repo', ...extra], { encoding: 'utf8', timeout: 10000, windowsHide: true });
      assert.equal(processResult.status, 2, processResult.stderr);
      assert.doesNotMatch(processResult.stdout, /Layout audit:/);
      assert.doesNotMatch(processResult.stderr, /Cannot find module|ENOENT/);
      await assert.rejects(access(output));
    }
  } finally {
    const resolved = await realpath(temporary);
    const within = path.relative(temporaryRoot, resolved);
    if (path.isAbsolute(within) || within.startsWith('..') || path.dirname(within) !== '.' || !path.basename(within).startsWith('layout-audit-suite-test-')) {
      throw new Error('Refusing cleanup outside the exact generated suite-test directory');
    }
    await rm(resolved, { recursive: true, force: true });
  }
});
