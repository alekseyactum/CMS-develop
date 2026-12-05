import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeSources, loadTypeScript, parseModule, resolveImport } from './architecture.mjs';

const ts = loadTypeScript(process.env.LAYOUT_AUDIT_MODULES_DIR);
function fixture() {
  return {
    'AGENTS.md': 'Import another component folder only through its `index.js`, never a deep path.',
    'components/AGENTS.md': 'Other folders import this one only through `index.js`.',
    'components/layout/index.js': 'export { AppShell } from "./AppShell";',
    'components/layout/AppShell.jsx': 'import { Header, StickyHeader } from "@/components/header"; import { Footer } from "@/components/footer"; export const AppShell = ({children}) => <><Header/><StickyHeader/>{children}<Footer/></>;',
    'components/header/index.js': 'export { Header } from "./Header"; export { StickyHeader } from "./StickyHeader";',
    'components/header/Header.jsx': 'export const Header = () => <header>Header</header>;',
    'components/header/StickyHeader.jsx': 'export const StickyHeader = () => <header>Sticky</header>;',
    'components/footer/index.js': 'export { Footer } from "./Footer";',
    'components/footer/Footer.tsx': 'export const Footer = () => <footer>Footer</footer>;',
    'shared/routes/publicPageRoute.js': 'import { AppShell } from "@/components/layout"; export const renderPublicPageRoute = () => <AppShell/>; export const renderPublicPagePreview = () => <AppShell/>;',
    'shared/routes/signedPreviewRoute.jsx': 'import { renderPublicPagePreview } from "./publicPageRoute"; export const Preview = () => renderPublicPagePreview();',
    ...Object.fromEntries(['app/(uk)/page.js', 'app/(ru)/ru/page.js', 'app/(en)/en/page.js'].map((file) => [file, 'import { renderPublicPageRoute } from "@/shared/routes/publicPageRoute"; export default function Page(){ return renderPublicPageRoute(); }'])),
  };
}

test('valid shared shell and public barrel adapters pass', () => {
  const report = analyzeSources(ts, fixture(), { revision: 'approved-fixture' });
  assert.equal(report.status, 'passed');
  assert.equal(report.revision, 'approved-fixture');
  const reuse = report.findings.find((item) => item.rule === 'shared_shell_reuse');
  assert.equal(reuse.status, 'passed');
  assert.equal(reuse.paths.length, 12);
  assert.ok(reuse.paths.every((item) => item.chain.includes('components/layout/AppShell.jsx')));
});

test('deep cross-component import is a violation with exact source line', () => {
  const sources = fixture();
  sources['components/layout/AppShell.jsx'] = '\nimport { Header } from "@/components/header/Header";\n' + sources['components/layout/AppShell.jsx'].replace('import { Header, StickyHeader }', 'import { StickyHeader }');
  const finding = analyzeSources(ts, sources).findings.find((item) => item.rule === 'component_public_api');
  assert.equal(finding.status, 'violation');
  assert.equal(finding.line, 2);
  assert.equal(finding.file, 'components/layout/AppShell.jsx');
});

test('comments and ordinary string contents are not imports', () => {
  const module = parseModule(ts, 'components/header/Header.tsx', '// import "@/components/footer/Footer";\nconst label = \'import "@/components/footer/Footer"\'; export const Header = () => <header>{label}</header>;');
  assert.equal(module.imports.length, 0);
});

test('same-folder internal and cross-folder explicit index imports are allowed', () => {
  const sources = fixture();
  sources['components/header/Header.jsx'] = 'import { StickyHeader } from "./StickyHeader"; import { Footer } from "../footer/index.js"; export const Header = () => <header><StickyHeader/><Footer/></header>;';
  const report = analyzeSources(ts, sources);
  assert.equal(report.findings.some((item) => item.rule === 'component_public_api'), false);
});

test('literal lazy imports are inspected and non-literal loads remain unresolved', () => {
  const sources = fixture();
  sources['components/header/lazy.ts'] = 'const lazy = () => import("@/components/footer/Footer"); const unknown = (name) => import(name);';
  const findings = analyzeSources(ts, sources).findings;
  assert.equal(findings.some((item) => item.rule === 'component_public_api' && item.kind === 'dynamic'), true);
  assert.equal(findings.some((item) => item.rule === 'dynamic_import_resolution' && item.status === 'not_checked'), true);
});

test('missing required source cannot yield a pass', () => {
  const sources = fixture();
  delete sources['components/footer/Footer.tsx'];
  const report = analyzeSources(ts, sources);
  assert.equal(report.status, 'not_checked');
  assert.ok(report.findings.some((item) => item.rule === 'required_source' && item.file === 'components/footer/Footer.tsx'));
});

test('missing authority does not invent an import rule', () => {
  const sources = fixture();
  sources['AGENTS.md'] = 'Unrelated rules';
  sources['components/header/lazy.ts'] = 'const lazy = () => import("@/components/footer/Footer");';
  const report = analyzeSources(ts, sources);
  assert.equal(report.status, 'not_checked');
  assert.equal(report.findings.some((item) => item.rule === 'component_public_api'), false);
});

test('unresolved alias is reported rather than inferred unused', () => {
  const sources = fixture();
  sources['components/header/lazy.ts'] = 'import { Missing } from "@/components/missing";';
  const report = analyzeSources(ts, sources);
  assert.equal(report.status, 'not_checked');
  assert.equal(report.findings.some((item) => item.rule === 'import_resolution'), true);
});

test('identical long JSX implementation is advisory, never a violation by similarity', () => {
  const sources = fixture();
  const clone = 'export const Header = () => <header>' + Array.from({ length: 30 }, (_, i) => `<a href="/path-${i}">Item ${i}</a>`).join('') + '</header>;';
  sources['components/header/Header.jsx'] = clone;
  sources['components/other/Copy.jsx'] = `/* other wrapper context */\n${clone}`;
  const report = analyzeSources(ts, sources);
  const finding = report.findings.find((item) => item.rule === 'exact_syntax_similarity');
  assert.equal(finding.status, 'recommendation');
  assert.equal(report.findings.some((item) => item.status === 'violation'), false);
});

test('missing JSX/call rendering evidence is not accepted just because imports exist', () => {
  const sources = fixture();
  sources['shared/routes/signedPreviewRoute.jsx'] = 'import { renderPublicPagePreview } from "./publicPageRoute"; export const Preview = () => null;';
  assert.equal(analyzeSources(ts, sources).findings.find((item) => item.rule === 'shared_shell_reuse').status, 'not_checked');
});

test('helper import shortcut does not hide the real shared-shell rendering path', () => {
  const sources = fixture();
  sources['shared/routes/publicPageRoute.js'] = 'import { getPrivacy } from "@/components/footer";\n' + sources['shared/routes/publicPageRoute.js'];
  const reuse = analyzeSources(ts, sources).findings.find((item) => item.rule === 'shared_shell_reuse');
  assert.equal(reuse.status, 'passed');
  assert.ok(reuse.paths.every((item) => item.chain.includes('components/layout/AppShell.jsx')));
});

test('component-to-route upward dependency is a violation', () => {
  const sources = fixture();
  sources['components/header/lazy.ts'] = 'export { renderPublicPagePreview } from "@/shared/routes/publicPageRoute";';
  assert.equal(analyzeSources(ts, sources).findings.some((item) => item.rule === 'layer_direction' && item.status === 'violation'), true);
});

test('resolver accepts supported relative/alias barrels and leaves packages external', () => {
  const files = new Set(['components/header/index.ts', 'components/header/Header.tsx']);
  assert.equal(resolveImport('components/layout/AppShell.jsx', '@/components/header', files).target, 'components/header/index.ts');
  assert.equal(resolveImport('components/header/index.ts', './Header', files).target, 'components/header/Header.tsx');
  assert.equal(resolveImport('components/header/Header.tsx', 'react', files).external, true);
});
