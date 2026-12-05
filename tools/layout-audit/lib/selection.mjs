import { applicable } from './states.mjs';

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const ownKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && same(Object.keys(value).sort(), [...keys].sort());
const unique = values => [...new Set(values)];
const supplied = value => value !== undefined;

function domains(config) {
  if (!config || !Array.isArray(config.surfaces) || !config.surfaces.length) throw new Error('Selection requires manifest surfaces');
  const surfaces = config.surfaces;
  for (const surface of surfaces) {
    if (typeof surface?.id !== 'string' || !surface.id.trim() || !Array.isArray(surface.states) || !surface.states.length
      || surface.states.some(state => typeof state !== 'string' || !state.trim()) || unique(surface.states).length !== surface.states.length) {
      throw new Error('Selection requires unique nonempty manifest components/states');
    }
  }
  const components = surfaces.map(surface => surface.id);
  if (unique(components).length !== components.length) throw new Error('Duplicate manifest components');
  const validWidths = value => Array.isArray(value) && value.every(width => Number.isSafeInteger(width) && width > 0)
    && unique(value).length === value.length;
  if (!validWidths(config.viewports) || !config.viewports.length || !validWidths(config.breakpointWidths ?? [])) {
    throw new Error('Selection requires positive integer manifest widths');
  }
  if (!Array.isArray(config.locales) || !config.locales.length || config.locales.some(locale => typeof locale !== 'string' || !locale.trim())
    || unique(config.locales).length !== config.locales.length) throw new Error('Selection requires unique nonempty manifest locales');
  return { surfaces, components, visualWidths: [...config.viewports], invariantWidths: unique([...config.viewports, ...(config.breakpointWidths ?? [])]), locales: [...config.locales] };
}

function csv(value, name) {
  if (typeof value !== 'string') throw new Error(`--${name} must be a nonempty comma-separated list`);
  const values = value.split(',').map(token => token.trim());
  if (!values.length || values.some(token => !token)) throw new Error(`--${name} contains an empty selection`);
  return unique(values);
}

function subset(domain, wanted, name) {
  const unknown = wanted.filter(value => !domain.includes(value));
  if (unknown.length) throw new Error(`Unknown ${name}: ${unknown.join(', ')}. Allowed: ${domain.join(', ')}`);
  return domain.filter(value => wanted.includes(value));
}

function checkScenarios(domain, components, states, widths, { explicitStates = false } = {}) {
  if (!widths.length) {
    // A breakpoint-only request still performs target invariants. It must not
    // silently pretend to execute an explicitly requested visual state.
    const statesNarrowed = components.some(id => !same(states[id], domain.surfaces.find(surface => surface.id === id).states));
    if (explicitStates || statesNarrowed) throw new Error('Selected states have no visual widths; breakpoint-only selection supports invariants without --states');
    return;
  }
  for (const id of components) {
    const surface = domain.surfaces.find(item => item.id === id);
    if (!states[id].some(state => widths.some(width => applicable(surface, state, width)))) {
      throw new Error(`Selected component ${id} has no applicable visual scenarios at the selected widths`);
    }
  }
}

function assemble(domain, components, states, invariantWidths) {
  const widths = domain.visualWidths.filter(width => invariantWidths.includes(width));
  const excluded = {
    components: domain.components.filter(id => !components.includes(id)),
    states: Object.fromEntries(domain.surfaces.map(surface => [surface.id, surface.states.filter(state => !states[surface.id]?.includes(state))])),
    widths: domain.visualWidths.filter(width => !widths.includes(width)),
    invariantWidths: domain.invariantWidths.filter(width => !invariantWidths.includes(width)),
  };
  const narrowed = excluded.components.length || Object.values(excluded.states).some(values => values.length)
    || excluded.widths.length || excluded.invariantWidths.length;
  return { schemaVersion: 1, kind: narrowed ? 'focused' : 'full', components, states, widths, invariantWidths, locales: [...domain.locales], excluded };
}

/** Pure CLI scope selection. No browser, filesystem, cloud or dependency work. */
export function resolveSelection(config, { components, states, widths } = {}) {
  const domain = domains(config);
  const selectedComponents = supplied(components) ? subset(domain.components, csv(components, 'components'), 'components') : [...domain.components];
  const selectedSurfaces = domain.surfaces.filter(surface => selectedComponents.includes(surface.id));
  const stateDomain = unique(selectedSurfaces.flatMap(surface => surface.states));
  const requestedStates = supplied(states) ? subset(stateDomain, csv(states, 'states'), 'states for selected components') : stateDomain;
  const selectedStates = Object.fromEntries(selectedSurfaces.map(surface => [surface.id, surface.states.filter(state => requestedStates.includes(state))]));
  for (const [id, values] of Object.entries(selectedStates)) if (!values.length) throw new Error(`Selected component ${id} has no selected states; narrow --components explicitly`);
  let selectedWidths = [...domain.invariantWidths];
  if (supplied(widths)) {
    const tokens = csv(widths, 'widths');
    if (tokens.some(token => !/^\d+$/.test(token) || !Number.isSafeInteger(Number(token)) || Number(token) <= 0)) throw new Error('--widths must contain positive integer widths from the manifest');
    selectedWidths = subset(domain.invariantWidths, unique(tokens.map(Number)), 'widths');
  }
  const selection = assemble(domain, selectedComponents, selectedStates, selectedWidths);
  checkScenarios(domain, selection.components, selection.states, selection.widths, { explicitStates: supplied(states) });
  return selection;
}

/** Fail closed on malformed/forged persisted report scope; returns fresh canonical data. */
export function validateSelection(config, selection) {
  const domain = domains(config);
  if (!ownKeys(selection, ['schemaVersion', 'kind', 'components', 'states', 'widths', 'invariantWidths', 'locales', 'excluded'])
    || selection.schemaVersion !== 1 || !['full', 'focused'].includes(selection.kind)) throw new Error('Invalid explicit selection schema');
  const canonicalSubset = (value, all, label, allowEmpty = false) => {
    if (!Array.isArray(value) || (!allowEmpty && !value.length)) throw new Error(`Invalid selection ${label}`);
    const result = subset(all, value, `selection ${label}`);
    if (!same(result, value)) throw new Error(`Selection ${label} must be canonical and duplicate-free`);
    return [...result];
  };
  const components = canonicalSubset(selection.components, domain.components, 'components');
  if (!ownKeys(selection.states, components)) throw new Error('Selection states must match selected components');
  const states = Object.fromEntries(components.map(id => [id, canonicalSubset(selection.states[id], domain.surfaces.find(surface => surface.id === id).states, `states.${id}`)]));
  // A shared --states selector applies to every selected component. Do not
  // accept a persisted map that silently drops a shared state on one surface.
  const stateUnion = unique(Object.values(states).flat());
  for (const id of components) {
    const expected = domain.surfaces.find(surface => surface.id === id).states.filter(state => stateUnion.includes(state));
    if (!same(states[id], expected)) throw new Error('Selection states are inconsistent with a shared state filter');
  }
  const invariantWidths = canonicalSubset(selection.invariantWidths, domain.invariantWidths, 'invariantWidths');
  canonicalSubset(selection.widths, domain.visualWidths, 'widths', true);
  const expected = assemble(domain, components, states, invariantWidths);
  checkScenarios(domain, components, states, expected.widths);
  if (!same(selection.widths, expected.widths) || !same(selection.locales, expected.locales) || selection.kind !== expected.kind
    || !ownKeys(selection.excluded, ['components', 'states', 'widths', 'invariantWidths'])
    || !ownKeys(selection.excluded.states, domain.components)
    || !same(selection.excluded.components, expected.excluded.components) || !same(selection.excluded.widths, expected.excluded.widths)
    || !same(selection.excluded.invariantWidths, expected.excluded.invariantWidths)
    || domain.components.some(id => !same(selection.excluded.states[id], expected.excluded.states[id]))) throw new Error('Selection kind, widths, locales or excluded coverage do not match its canonical scope');
  return expected;
}
