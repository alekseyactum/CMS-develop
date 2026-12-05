import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveSelection, validateSelection } from '../lib/selection.mjs';

const config = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url)));
const clone = value => structuredClone(value);
const unionWidths = [...new Set([...config.viewports, ...config.breakpointWidths])];

test('unfiltered selection retains every manifest dimension without mutating it', () => {
  const before = clone(config);
  const selected = resolveSelection(config);
  assert.equal(selected.kind, 'full');
  assert.equal(selected.schemaVersion, 1);
  assert.deepEqual(selected.components, ['header', 'footer']);
  assert.deepEqual(selected.widths, config.viewports);
  assert.deepEqual(selected.invariantWidths, unionWidths);
  assert.deepEqual(selected.locales, config.locales);
  assert.deepEqual(selected.states, Object.fromEntries(config.surfaces.map(surface => [surface.id, surface.states])));
  assert.deepEqual(selected.excluded, { components: [], states: { header: [], footer: [] }, widths: [], invariantWidths: [] });
  assert.deepEqual(validateSelection(config, selected), selected);
  selected.states.header.pop();
  selected.locales.pop();
  assert.deepEqual(config, before);
});

test('component-only selection keeps all states, widths and locales for that component', () => {
  const selected = resolveSelection(config, { components: 'footer' });
  assert.equal(selected.kind, 'focused');
  assert.deepEqual(selected.components, ['footer']);
  assert.deepEqual(selected.states, { footer: config.surfaces[1].states });
  assert.deepEqual(selected.excluded.components, ['header']);
  assert.deepEqual(selected.excluded.states.header, config.surfaces[0].states);
  assert.deepEqual(selected.widths, config.viewports);
  assert.deepEqual(validateSelection(config, selected), selected);
});

test('CSV filters canonicalize order, whitespace and duplicate tokens', () => {
  const a = resolveSelection(config, { components: ' footer, header,footer ', states: 'link-focus,default,default', widths: '1440,375,375' });
  const b = resolveSelection(config, { components: 'header,footer', states: 'default,link-focus', widths: '375,1440' });
  assert.deepEqual(a, b);
  assert.deepEqual(a.states, { header: ['default'], footer: ['default', 'link-focus'] });
  assert.deepEqual(a.widths, [375, 1440]);
  assert.deepEqual(a.invariantWidths, [375, 1440]);
  assert.deepEqual(validateSelection(config, a), a);
});

test('explicit complete dimensions are full rather than a falsely narrowed scope', () => {
  const selected = resolveSelection(config, {
    components: 'footer,header', states: [...new Set(config.surfaces.flatMap(surface => surface.states))].reverse().join(','), widths: [...unionWidths].reverse().join(','),
  });
  assert.deepEqual(selected, resolveSelection(config));
});

test('visual widths and invariant widths have distinct manifest domains', () => {
  const selected = resolveSelection(config, { components: 'footer', widths: '743,744,745' });
  assert.deepEqual(selected.widths, [744]);
  assert.deepEqual(selected.invariantWidths, [744, 743, 745]);
  assert.deepEqual(selected.excluded.widths, [320, 375, 1024, 1440, 1920]);
  assert.deepEqual(validateSelection(config, selected), selected);
  const viewportsOnly = resolveSelection(config, { widths: config.viewports.join(',') });
  assert.equal(viewportsOnly.kind, 'focused');
  assert.deepEqual(viewportsOnly.excluded.invariantWidths, config.breakpointWidths);
});

test('edge-only selection keeps invariant work and never invents visual stories', () => {
  const selected = resolveSelection(config, { components: 'footer', widths: '743,745' });
  assert.deepEqual(selected.widths, []);
  assert.deepEqual(selected.invariantWidths, [743, 745]);
  assert.equal(selected.kind, 'focused');
  assert.deepEqual(validateSelection(config, selected), selected);
  assert.throws(() => resolveSelection(config, { components: 'footer', states: 'default', widths: '743,745' }), /no visual widths/);
});

test('empty, malformed and unknown filters fail closed', () => {
  for (const field of ['components', 'states', 'widths']) {
    for (const value of ['', ' ', ',', 'default,', ',default', null, [], 375, true]) {
      assert.throws(() => resolveSelection(config, { [field]: value }));
    }
  }
  assert.throws(() => resolveSelection(config, { components: 'hero' }), /Unknown components/);
  assert.throws(() => resolveSelection(config, { states: 'made-up' }), /Unknown states/);
  for (const value of ['376', '375.5', '-375', '0', '1e3', 'NaN', '9007199254740993']) assert.throws(() => resolveSelection(config, { widths: value }));
});

test('states must apply to selected components and leave each selected component nonempty', () => {
  assert.throws(() => resolveSelection(config, { components: 'footer', states: 'sticky' }), /Unknown states for selected components/);
  assert.throws(() => resolveSelection(config, { states: 'phone-focus' }), /header has no selected states/);
  assert.throws(() => resolveSelection(config, { components: 'header', states: 'mobile-root', widths: '1440' }), /no applicable visual scenarios/);
  assert.throws(() => resolveSelection(config, { components: 'header', states: 'sticky', widths: '375' }), /no applicable visual scenarios/);
  assert.deepEqual(resolveSelection(config, { components: 'header', states: 'mobile-root', widths: '375' }).states, { header: ['mobile-root'] });
});

test('persisted scope cannot forge full coverage or omit excluded dimensions', () => {
  const selected = resolveSelection(config, { components: 'footer', states: 'default', widths: '375' });
  const mutations = [
    value => { value.kind = 'full'; },
    value => { value.excluded.components = []; },
    value => { value.excluded.states.header = []; },
    value => { value.excluded.widths = []; },
    value => { value.excluded.invariantWidths = []; },
    value => { value.locales = ['uk']; },
    value => { value.widths = [375, 744]; },
    value => { value.schemaVersion = 2; },
    value => { value.hidden = true; },
  ];
  for (const mutate of mutations) { const altered = clone(selected); mutate(altered); assert.throws(() => validateSelection(config, altered)); }
  for (const value of [null, {}, [], undefined, { kind: 'full' }]) assert.throws(() => validateSelection(config, value));
});

test('persisted scope rejects duplicate/order changes and impossible independent state maps', () => {
  const selected = resolveSelection(config);
  for (const key of ['components', 'widths', 'invariantWidths']) {
    const altered = clone(selected); altered[key].reverse(); assert.throws(() => validateSelection(config, altered), /canonical/);
    const duplicate = clone(selected); duplicate[key].push(duplicate[key][0]); assert.throws(() => validateSelection(config, duplicate), /canonical/);
  }
  const altered = clone(selected); altered.states.header.pop(); assert.throws(() => validateSelection(config, altered));
  const inconsistent = resolveSelection(config, { states: 'default,phone-focus' });
  inconsistent.states.footer = ['phone-focus'];
  assert.throws(() => validateSelection(config, inconsistent), /shared state filter/);
});

test('persisted edge-only scope cannot claim a selected visual state', () => {
  const selected = resolveSelection(config, { components: 'footer', widths: '743' });
  selected.states.footer = ['default'];
  selected.excluded.states.footer = config.surfaces[1].states.filter(state => state !== 'default');
  assert.throws(() => validateSelection(config, selected), /no visual widths/);
});

test('invalid manifest domains are not silently treated as an empty run', () => {
  for (const invalid of [{}, { ...config, surfaces: [] }, { ...config, viewports: [] }, { ...config, locales: [] }, { ...config, breakpointWidths: [0] }]) {
    assert.throws(() => resolveSelection(invalid));
  }
});
