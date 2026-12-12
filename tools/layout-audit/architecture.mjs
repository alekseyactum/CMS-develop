import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSectionReuse } from './lib/section-reuse.mjs';
import { requiredSectionFindings, sectionReuseRules } from './lib/section-reuse-rules.mjs';
import { checkRegistrations } from './lib/section-registrations.mjs';

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SCOPE = /^(?:components\/(?:header|footer|layout)\/|shared\/routes\/(?:publicPageRoute\.js|signedPreviewRoute\.jsx)$|app\/\((?:uk|ru|en)\)\/(?:en\/|ru\/)?page\.js$)/;
const REQUIRED = [
  'AGENTS.md', 'components/AGENTS.md', 'components/layout/AppShell.jsx',
  'components/header/Header.jsx', 'components/footer/Footer.tsx',
  'shared/routes/publicPageRoute.js', 'shared/routes/signedPreviewRoute.jsx',
  'app/(uk)/page.js', 'app/(ru)/ru/page.js', 'app/(en)/en/page.js',
];
const RULE = 'Import another component folder only through its `index.js`, never a deep path.';

export function loadTypeScript(modulesDir) {
  const require = createRequire(modulesDir
    ? path.resolve(modulesDir, '__audit_dependency_anchor__.cjs')
    : import.meta.url);
  return require(modulesDir ? path.resolve(modulesDir, 'typescript') : 'typescript');
}

export function parseModule(ts, file, text) {
  const kind = /\.jsx?$/.test(file) ? ts.ScriptKind.JSX : /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const imports = [];
  const uses = [];
  const unresolved = [];
  let hasJsx = false;
  const location = (node) => ({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
  const readString = (node) => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = readString(node.moduleSpecifier);
      if (specifier) imports.push({ ...location(node), specifier, kind: ts.isExportDeclaration(node) ? 'reexport' : 'import' });
    }
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) uses.push({ ...location(node), name: node.expression.text, kind: 'call' });
      const isLoad = node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require');
      if (isLoad) {
        const specifier = readString(node.arguments[0]);
        if (specifier) imports.push({ ...location(node), specifier, kind: 'dynamic' });
        else unresolved.push({ ...location(node), reason: 'Non-literal module load cannot be resolved statically.' });
      }
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      hasJsx = true;
      uses.push({ ...location(node), name: node.tagName.getText(source), kind: 'jsx' });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, text);
  const tokens = [];
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) tokens.push(scanner.getTokenText());
  return {
    file, imports, uses, unresolved, hasJsx, tokens,
    errors: source.parseDiagnostics.map((item) => ({
      file, line: source.getLineAndCharacterOfPosition(item.start ?? 0).line + 1,
      message: ts.flattenDiagnosticMessageText(item.messageText, ' '),
    })),
  };
}

export function resolveImport(file, specifier, files) {
  let base;
  if (specifier.startsWith('@/')) base = specifier.slice(2);
  else if (specifier.startsWith('.')) base = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  else return { external: true, target: null };
  const candidates = [base, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].map((ext) => `${base}${ext}`),
    ...['ts', 'tsx', 'js', 'jsx'].map((ext) => `${base}/index.${ext}`)];
  return { external: false, target: candidates.find((candidate) => files.has(candidate)) ?? null, base };
}

function findPath(graph, from, to) {
  const queue = [[from]];
  const seen = new Set();
  while (queue.length) {
    const chain = queue.shift();
    const current = chain.at(-1);
    if (current === to) return chain;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of graph.get(current) ?? []) queue.push([...chain, next]);
  }
  return null;
}

export function analyzeSources(ts, sources, { revision = 'fixture' } = {}) {
  const findings = [];
  const files = new Set(Object.keys(sources));
  const modules = new Map();
  const graph = new Map();
  for (const [file, text] of Object.entries(sources)) {
    if (SOURCE.test(file)) modules.set(file, parseModule(ts, file, text));
  }
  const missing = REQUIRED.filter((file) => !files.has(file));
  for (const file of missing) findings.push({ rule: 'required_source', status: 'not_checked', file, line: null, message: 'Required source is absent at the pinned revision.' });
  const rulesPresent = sources['AGENTS.md']?.includes(RULE) && /only through (?:its )?`index\.js`/.test(sources['components/AGENTS.md'] ?? '');
  if (!rulesPresent) findings.push({ rule: 'import_rule_authority', status: 'not_checked', file: 'AGENTS.md', line: null, message: 'Pinned source does not confirm the expected import-boundary rule; no boundary violation is asserted.' });

  for (const module of modules.values()) {
    graph.set(module.file, []);
    const scoped = SCOPE.test(module.file);
    if (scoped) {
      for (const error of module.errors) findings.push({ rule: 'source_parse', status: 'not_checked', ...error });
      for (const unresolved of module.unresolved) findings.push({ rule: 'dynamic_import_resolution', status: 'not_checked', ...unresolved });
    }
    for (const item of module.imports) {
      const resolved = resolveImport(module.file, item.specifier, files);
      if (resolved.target) graph.get(module.file).push(resolved.target);
      if (scoped && !resolved.external && !resolved.target && !/\.(?:css|svg|png|jpe?g|webp|woff2?)$/.test(item.specifier)) {
        findings.push({ rule: 'import_resolution', status: 'not_checked', ...item, message: 'Internal import could not be resolved; it is not treated as unused.' });
      }
      const from = module.file.match(/^components\/([^/]+)\//)?.[1];
      const target = resolved.base?.match(/^components\/([^/]+)\/(.+)$/);
      if (scoped && rulesPresent && from && target && from !== target[1] && !/^index(?:\.[cm]?[jt]sx?)?$/.test(target[2])) {
        findings.push({ rule: 'component_public_api', status: 'violation', ...item,
          expected: 'Cross-component import via public index', actual: item.specifier,
          consequence: 'Caller is coupled to an internal module rather than the component public API.',
          authority: { file: 'AGENTS.md', rule: RULE },
        });
      }
      if (scoped && rulesPresent && from && resolved.base?.startsWith('shared/routes/')) findings.push({
        rule: 'layer_direction', status: 'violation', ...item,
        expected: 'components must not import shared/routes', actual: item.specifier,
        consequence: 'Section depends upward on route composition.', authority: { file: 'components/AGENTS.md' },
      });
    }
  }

  const shell = 'components/layout/AppShell.jsx';
  const publicRoute = 'shared/routes/publicPageRoute.js';
  const previewRoute = 'shared/routes/signedPreviewRoute.jsx';
  const targets = ['components/header/Header.jsx', 'components/header/StickyHeader.jsx', 'components/footer/Footer.tsx'];
  const paths = [];
  for (const entry of ['app/(uk)/page.js', 'app/(ru)/ru/page.js', 'app/(en)/en/page.js', previewRoute]) {
    for (const target of targets) {
      const toShell = findPath(graph, entry, shell);
      const fromShell = findPath(graph, shell, target);
      paths.push({ entry, target, chain: toShell && fromShell ? [...toShell, ...fromShell.slice(1)] : null });
    }
  }
  const evidence = [
    ...(modules.get(shell)?.uses.filter((use) => ['Header', 'StickyHeader', 'Footer'].includes(use.name) && use.kind === 'jsx') ?? []),
    ...(modules.get(publicRoute)?.uses.filter((use) => use.name === 'AppShell' && use.kind === 'jsx') ?? []),
    ...(modules.get(previewRoute)?.uses.filter((use) => use.name === 'renderPublicPagePreview' && use.kind === 'call') ?? []),
  ];
  const confirmsRendering = ['Header', 'StickyHeader', 'Footer', 'AppShell', 'renderPublicPagePreview'].every((name) => evidence.some((item) => item.name === name));
  const reuseStatus = paths.every((item) => item.chain?.includes(shell)) && confirmsRendering ? 'passed' : 'not_checked';
  findings.push({ rule: 'shared_shell_reuse', status: reuseStatus,
    message: reuseStatus === 'passed' ? 'Public locale entries and signed preview have import paths and JSX/call evidence for the shared AppShell and its header/footer.' : 'Shared-shell rendering could not be fully established; unresolved path is not proof of duplication.',
    paths, evidence,
    limitation: 'Static import and JSX/call evidence, not a proof that every runtime conditional is reached.',
  });

  const cloneGroups = new Map();
  for (const module of modules.values()) {
    if (!/^components\//.test(module.file) || !module.hasJsx || module.tokens.length < 80) continue;
    const hash = createHash('sha256').update(module.tokens.join('\0')).digest('hex');
    if (!cloneGroups.has(hash)) cloneGroups.set(hash, []);
    cloneGroups.get(hash).push(module.file);
  }
  for (const group of cloneGroups.values()) {
    if (group.length < 2 || !group.some((file) => SCOPE.test(file))) continue;
    findings.push({ rule: 'exact_syntax_similarity', status: 'recommendation', files: group,
      message: 'These JSX-bearing files have identical non-trivia token sequences. Review whether they are intentional; similarity alone does not prove an architectural violation.' });
  }
  const status = findings.some((item) => item.status === 'violation') ? 'violation'
    : findings.some((item) => item.status === 'not_checked') ? 'not_checked' : 'passed';
  return {
    schemaVersion: 'layout-audit.architecture.v1', revision, status,
    parser: { name: 'typescript', version: ts.version },
    scope: 'Header/menu/footer and shared shell import boundaries; homepage/preview reuse; exact syntax clone candidates.',
    filesAnalyzed: modules.size, findings,
    notCovered: ['Full call-graph execution', 'Bundled dependency attribution', 'Design-token conformity', 'Approximate semantic clone detection', 'All possible runtime page variants'],
  };
}

export function auditRepository({ repo, revision, modulesDir, sectionReuse }) {
  if (!/^[a-f0-9]{40}$/i.test(revision ?? '')) throw new Error('--revision must be an immutable 40-character commit SHA.');
  const focused = sectionReuse !== undefined;
  const rules = focused ? sectionReuseRules.filter(rule => rule.id === sectionReuse) : sectionReuseRules;
  if (!rules.length) throw new Error(`Unknown section reuse rule: ${sectionReuse}`);
  const git = (...args) => execFileSync('git', ['-C', path.resolve(repo), ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const resolved = git('rev-parse', '--verify', `${revision}^{commit}`).trim();
  if (resolved.toLowerCase() !== revision.toLowerCase()) throw new Error('Resolved revision differs from the requested commit.');
  const ts = loadTypeScript(modulesDir);
  const tree = git('ls-tree', '-r', '--name-only', revision).split(/\r?\n/).filter(Boolean);
  const sources = {};
  const selected = tree.filter((file) => (SOURCE.test(file) && /^(?:components|shared|app)\//.test(file)) || ['AGENTS.md', 'components/AGENTS.md'].includes(file));
  // Batch immutable blobs without checking out or changing the working directory.
  const blobs = execFileSync('git', ['-C', path.resolve(repo), 'cat-file', '--batch'], {
    input: selected.map((file) => `${revision}:${file}\n`).join(''), maxBuffer: 64 * 1024 * 1024,
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let offset = 0;
  for (const file of selected) {
    const newline = blobs.indexOf(10, offset);
    const header = blobs.subarray(offset, newline).toString('utf8').match(/^[a-f0-9]+ blob (\d+)$/);
    if (newline < 0 || !header) throw new Error(`Cannot read pinned source blob: ${file}`);
    const size = Number(header[1]);
    offset = newline + 1;
    sources[file] = blobs.subarray(offset, offset + size).toString('utf8');
    offset += size + 1;
  }
  const report = focused ? { schemaVersion: 'layout-audit.architecture.v1', revision: resolved,
    parser: { name: 'typescript', version: ts.version }, findings: [], scope: '',
    notCovered: ['Visual and behavioral equivalence', 'Other architecture rules'] }
    : analyzeSources(ts, sources, { revision: resolved });
  report.scopeMode = focused ? 'section-reuse-only' : 'full';
  report.scope += `${focused ? '' : ' '}Whole-section renderer reuse: ${rules.map(rule => rule.id).join(', ')}.`;
  const files = new Map(Object.entries(sources));
  report.findings.push(...requiredSectionFindings(rules, checkRegistrations({ ts, files, rules, resolveImport,
    findings: checkSectionReuse({ ts, files, rules }) })));
  report.status = report.findings.some(item => item.status === 'violation') ? 'violation'
    : report.findings.some(item => item.status === 'not_checked') ? 'not_checked' : 'passed';
  return report;
}

function parseArgs(args) {
  const result = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    if (!['--repo', '--revision', '--modules-dir', '--output', '--section-reuse'].includes(key) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node architecture.mjs --repo PATH --revision SHA --output PATH [--modules-dir NODE_MODULES] [--section-reuse lawyers]');
    result[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = args[index + 1];
  }
  if (!result.repo || !result.revision || !result.output) throw new Error('--repo, --revision and --output are required.');
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    let report;
    try { report = auditRepository(options); }
    catch (error) {
      const message = String(error.message).split('\n')[0];
      const rules = options.sectionReuse ? sectionReuseRules.filter(rule => rule.id === options.sectionReuse) : sectionReuseRules;
      report = { schemaVersion: 'layout-audit.architecture.v1', revision: options.revision, scopeMode: options.sectionReuse ? 'section-reuse-only' : 'full',
        status: 'not_checked', findings: [{ rule: 'audit_input', status: 'not_checked', message }, ...requiredSectionFindings(rules, [], message)] };
    }
    await mkdir(path.dirname(path.resolve(options.output)), { recursive: true });
    await writeFile(options.output, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    process.stdout.write(`${JSON.stringify({ status: report.status, revision: report.revision, findings: report.findings.length,
      sectionReuse: report.findings.filter(item => item.rule === 'whole_section_reuse').map(({ id, status, message }) => ({ id, status, message })) })}\n`);
    process.exitCode = report.status === 'passed' ? 0 : report.status === 'violation' ? 1 : 2;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
