import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript, resolveImport } from '../architecture.mjs';
import { checkRegistrations } from '../lib/section-registrations.mjs';

const ts = loadTypeScript(process.env.LAYOUT_AUDIT_MODULES_DIR);
const consumer = { id: 'home', file: 'builders/home.tsx', exportName: 'buildLawyers',
  registration: { file: 'routes/home.js', exportName: 'homePageSet', pageType: 'home_page' } };
const run = (registry, status = 'passed') => checkRegistrations({
  ts, resolveImport, rules: [{ id: 'lawyers', consumers: [consumer] }],
  findings: [{ id: 'lawyers', status }], files: {
    [consumer.file]: 'export const buildLawyers = () => null;',
    [consumer.registration.file]: registry,
  },
})[0];
const source = `import { buildLawyers as lawyers } from '../builders/home';
export const homePageSet = { pageTypes: ['home_page'], builders: [lawyers] };`;

test('registered aliased adapter retains the renderer verdict and source line', () => {
  for (const status of ['passed', 'violation']) {
    const result = run(source, status);
    assert.equal(result.status, status);
    assert.equal(result.registrations[0].line, 2);
  }
});

test('dead import, different page, same local name from a different module or dynamic override cannot pass', () => {
  for (const snippet of [
    source.replace('[lawyers]', '[]'),
    source.replace('home_page', 'other_page'),
    source.replace('../builders/home', '../other'),
    source.replace('[lawyers] }', '[lawyers], ...overrides }'),
  ]) {
    assert.equal(run(snippet).status, 'not_checked');
  }
});
