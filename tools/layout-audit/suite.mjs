import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args } from './lib/dependencies.mjs';
import { resolveSelection } from './lib/selection.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));

// Sequential by design: all engines acquire authentication through the same
// dedicated Chrome profile, never by exporting cookies to a file.
export function buildSuitePlan({ output, modulesDir, sourceRepo, browsersDir, revision, config, components, states, widths, freshPages }) {
  for (const [key, value] of Object.entries({ output, modulesDir, sourceRepo, browsersDir, revision })) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${key}`);
  }
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('A full source revision is required');
  if (freshPages !== undefined && !['true', 'false'].includes(freshPages)) throw new Error('--fresh-pages must be true or false');
  const hasFilters = [components, states, widths].some(value => value !== undefined);
  if (hasFilters && !config) throw new Error('Manifest config is required for selection filters');
  const selection = config ? resolveSelection(config, { components, states, widths }) : undefined;
  const filters = [];
  if (components !== undefined) filters.push('--components', selection.components.join(','));
  if (states !== undefined) filters.push('--states', [...new Set(Object.values(selection.states).flat())].join(','));
  if (widths !== undefined) filters.push('--widths', selection.invariantWidths.join(','));
  const pageFlags = freshPages !== undefined ? ['--fresh-pages', freshPages] : [];
  filters.push(...pageFlags);
  const architecture = path.join(output, 'architecture.json');
  const common = ['--modules-dir', modulesDir];
  return [
    { id: 'selftest', script: 'selftest.mjs', args: [...common, '--output', path.join(output, 'selftest')], stopOnFailure: true },
    { id: 'architecture', script: 'architecture.mjs', args: [...common, '--repo', sourceRepo, '--revision', revision, '--output', architecture] },
    ...['chromium', 'firefox', 'webkit'].map(browser => ({
      id: browser, script: 'run.mjs', args: [...common, '--browsers-dir', browsersDir, '--browser', browser, '--mode', 'visual', ...filters, '--architecture', architecture, '--output', path.join(output, browser)],
    })),
    // Scope filters reduce only the visual matrix. Keep independent full-scope
    // performance evidence even for focused/edge-only visual runs.
    { id: 'performance-chromium', script: 'run.mjs', args: [...common, '--browsers-dir', browsersDir, '--browser', 'chromium', '--mode', 'performance', ...pageFlags, '--architecture', architecture, '--output', path.join(output, 'performance-chromium')] },
    { id: 'aggregate', script: 'aggregate.mjs', args: ['--reports', ['chromium', 'firefox', 'webkit'].map(browser => path.join(output, browser)).join(','), '--performance-report', path.join(output, 'performance-chromium'), '--output', path.join(output, 'summary')] },
    { id: 'gallery', script: 'gallery.mjs', args: ['--report', path.join(output, 'summary', 'report.json')] },
  ];
}

async function child(step) {
  return new Promise(resolve => {
    const startedAt = new Date().toISOString();
    const processHandle = spawn(process.execPath, [path.join(directory, step.script), ...step.args], { stdio: 'inherit', shell: false, windowsHide: true });
    processHandle.once('error', error => resolve({ id: step.id, startedAt, finishedAt: new Date().toISOString(), exitCode: null, error: error.code ?? 'SPAWN_ERROR' }));
    processHandle.once('close', (exitCode, signal) => resolve({ id: step.id, startedAt, finishedAt: new Date().toISOString(), exitCode, signal }));
  });
}

async function main() {
  const options = args();
  const allowed = new Set(['output', 'modules-dir', 'source-repo', 'browsers-dir', 'components', 'states', 'widths', 'fresh-pages']);
  for (const key of Object.keys(options)) if (!allowed.has(key)) throw new Error(`Unsupported suite option --${key}; the suite always keeps all three browser engines`);
  if (!options.output || !options['modules-dir'] || !options['source-repo']) throw new Error('Specify --output, --modules-dir and --source-repo. Read-only cloud preflight and dedicated login must already be completed.');
  const output = path.resolve(options.output);
  if (output.includes(',')) throw new Error('Output path must not contain a comma (aggregate CLI separator)');
  const config = JSON.parse(await readFile(path.join(directory, 'manifest.json')));
  const selection = resolveSelection(config, { components: options.components, states: options.states, widths: options.widths });
  const provenance = JSON.parse(await readFile(path.join(directory, 'provenance.json')));
  const modulesDir = path.resolve(options['modules-dir']);
  const plan = buildSuitePlan({ output, modulesDir, sourceRepo: path.resolve(options['source-repo']), browsersDir: path.resolve(options['browsers-dir'] ?? path.join(directory, 'artifacts', 'browsers')), revision: provenance.target.commit,
    config, components: options.components, states: options.states, widths: options.widths, freshPages: options['fresh-pages'] });
  // Invalid scope is rejected before output creation, dependency loading or any
  // child process (including cloud provenance checks in the browser runner).
  await mkdir(output, { recursive: true });
  if ((await readdir(output)).length) throw new Error('Output must be empty; previous evidence will not be overwritten');
  const require = createRequire(path.join(modulesDir, '__layout_audit_resolve__.cjs'));
  const dependencyVersions = Object.fromEntries(['playwright', 'sharp', 'typescript'].map(name => [name, require(path.join(modulesDir, name, 'package.json')).version]));
  const execution = { startedAt: new Date().toISOString(), node: process.version, dependencyVersions, provenance, selection, freshPages: options['fresh-pages'] === 'true', steps: [], note: 'Exit codes are not a visual acceptance verdict; focused coverage is not full acceptance. Inspect aggregate report and mandatory coverage gaps.' };
  for (const step of plan) {
    console.log(`Layout audit: ${step.id}`);
    const outcome = await child(step);
    execution.steps.push(outcome);
    await writeFile(path.join(output, 'execution.json'), JSON.stringify(execution, null, 2));
    if (step.stopOnFailure && outcome.exitCode !== 0) {
      execution.stoppedReason = 'Measurement selftest failed; live acceptance was not attempted';
      break;
    }
  }
  execution.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'execution.json'), JSON.stringify(execution, null, 2));
  const aggregate = execution.steps.find(step => step.id === 'aggregate');
  process.exitCode = aggregate?.exitCode ?? 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(String(error.message).split('\n')[0]); process.exitCode = 2; });
}
