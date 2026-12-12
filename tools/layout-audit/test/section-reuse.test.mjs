import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTypeScript, resolveImport } from '../architecture.mjs';
import { checkSectionReuse } from '../lib/section-reuse.mjs';
import { checkRegistrations } from '../lib/section-registrations.mjs';
import { wholeSectionResults } from '../lib/section-reuse-rules.mjs';

const ts = loadTypeScript(process.env.LAYOUT_AUDIT_MODULES_DIR);
const home = { id: 'home', file: 'builders/home.tsx', exportName: 'buildHome' };
const practice = { id: 'practice', file: 'builders/practice.tsx', exportName: 'buildPractice' };
const section = { file: 'sections/lawyers/Lawyers.tsx', exportName: 'Lawyers' };
const homeSection = { file: 'sections/home/Lawyers.tsx', exportName: 'Lawyers' };
const card = 'shared/card.tsx';
const approved = { id: 'lawyers', consumers: [home, practice], owners: [section] };

const sharedParts = `import { LawyerCard } from "@/shared/card";
  import { useTrack } from "@/shared/track";`;
const owner = (wrapper) => `${sharedParts}
  export function Lawyers({ items, title }) {
    const track = useTrack();
    return <section><h2>{title}</h2><${wrapper} ref={track}>
      {items.map(person => <LawyerCard key={person.id} person={person}/>)}
    </${wrapper}></section>;
  }`;
const adapters = `import { Lawyers as Shared } from "@/sections/lawyers/Lawyers";
  import { Lawyers as Separate } from "@/sections/home/Lawyers";`;
function fixture() {
  return new Map(Object.entries({
    [card]: 'export const LawyerCard = ({person}) => <article>{person.name}</article>;',
    'shared/track.ts': 'export const useTrack = () => null;',
    [section.file]: owner('ol'),
    [homeSection.file]: owner('div'),
    'sections/lawyers/index.ts': 'export { Lawyers as CarouselSection } from "./Lawyers";',
    [home.file]: `import { CarouselSection as HomeLawyers } from "@/sections/lawyers";
      export const buildHome = data => {
        if (!data.enabled) return null;
        return { key: "home", section: data.people.length ? <HomeLawyers items={data.people} title={data.heading}/> : null };
      };`,
    [practice.file]: `import { Lawyers } from "../sections/lawyers/Lawyers";
      export const buildPractice = data => ({ key: "practice", section: <Lawyers items={data.topicLawyers} title={data.title}/> });`,
  }));
}
function check(files, rule = approved) {
  const result = checkSectionReuse({ ts, files, rules: [rule] });
  assert.equal(result.length, 1);
  assert.equal(result[0].rule, 'whole_section_reuse');
  return result[0];
}
function notPassed(finding) {
  assert.ok(['not_checked', 'violation'].includes(finding.status), JSON.stringify(finding));
}

test('two CMS builders can shape different data, suppress an empty list and alias the very same section', () => {
  const finding = check(fixture());
  assert.equal(finding.status, 'passed', JSON.stringify(finding));
  assert.equal(finding.consumers.length, 2);
  for (const consumer of finding.consumers) {
    assert.ok(consumer.paths.some(chain => chain.some(node =>
      node.file === section.file && node.exportName === section.exportName)), JSON.stringify(consumer));
  }
});

test('distinct section owners sharing one card and one track still violate whole-section reuse', () => {
  const files = fixture();
  files.set(home.file, `${adapters}
    export const buildHome = data => ({section: <Separate items={data.people}/>});`);
  // Both symbols are named Lawyers. Identity is declaration + file, not display name.
  const finding = check(files, { ...approved, owners: [section, homeSection] });
  assert.equal(finding.status, 'violation', JSON.stringify(finding));
});

test('two pages directly sharing a primitive instead of a section do not satisfy the policy', () => {
  const files = fixture();
  for (const route of [home, practice]) {
    files.set(route.file, `import { LawyerCard } from "@/shared/card";
      export const ${route.exportName} = data => ({section:<LawyerCard person={data.first}/>});`);
  }
  notPassed(check(files));
});

test('the audited export has to render the common section; a dead import and unrelated JSX are not proof', () => {
  const files = fixture();
  files.set(home.file, `${adapters}
    export const unused = () => <Shared/>;
    export const buildHome = () => ({section:<Separate/>});`);
  notPassed(check(files));
});

test('an additional render branch that bypasses the section cannot pass', () => {
  const files = fixture();
  files.set(home.file, `${adapters}
    export const buildHome = data => ({section:data.legacy ? <Separate/> : <Shared/>});`);
  notPassed(check(files));
});

test('a common dispatcher selecting two independent complete implementations is not a common layout', () => {
  const files = fixture();
  const router = { file: 'sections/Router.tsx', exportName: 'Router' };
  files.set(router.file, `${adapters}
    export const Router = ({home, data}) => home ? <Separate items={data}/> : <Shared items={data}/>;`);
  for (const route of [home, practice]) {
    files.set(route.file, `import { Router } from "@/sections/Router";
      export const ${route.exportName} = data => ({section:<Router home={${route === home}} data={data}/>});`);
  }
  notPassed(check(files, { ...approved, owners: [router] }));
});

test('a shared layout shell with route-owned JSX children does not count as whole-section reuse', () => {
  const files = fixture();
  files.set(section.file, 'export const Lawyers = ({children}) => <section>{children}</section>;');
  for (const route of [home, practice]) {
    files.set(route.file, `${adapters}
      export const ${route.exportName} = () => ({section:<Shared><Separate/></Shared>});`);
  }
  notPassed(check(files));
});

test('a missing barrel target is unknown coverage, never a pass', () => {
  const files = fixture();
  files.set('sections/lawyers/index.ts', 'export { Lawyers as CarouselSection } from "./not-in-snapshot";');
  assert.equal(check(files).status, 'not_checked');
});

const requiredParts = ['SectionIntro', ['Carousel', 'HomeCarousel'], 'LawyerCard'];
const imports = `${sharedParts}
  import { SectionIntro, HomeCarousel } from "@/shared/ui";`;
const content = '<section><SectionIntro/><HomeCarousel><LawyerCard/></HomeCarousel></section>';
function addUi(files) {
  files.set('shared/ui.tsx', `export const SectionIntro = () => <h2>Lawyers</h2>;
    export const HomeCarousel = ({children}) => <div>{children}</div>;`);
}
test('the reviewed full owner renders all required parts, including a permitted alternative track', () => {
  const files = fixture();
  addUi(files);
  files.set(section.file, `${imports}\nexport const Lawyers = () => ${content};`);
  const result = check(files, { ...approved, parts: requiredParts });
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

test('required parts mentioned only in dead JSX do not turn a partial owner into a full layout', () => {
  const files = fixture();
  addUi(files);
  files.set(section.file, `${imports}
    const obsoleteUi = () => ${content};
    export const Lawyers = () => <section><LawyerCard/></section>;`);
  notPassed(check(files, { ...approved, parts: requiredParts }));
});

test('a known builder counts as a consumer only when the matching page type actually registers it', () => {
  const files = fixture();
  const consumers = [home, practice].map(c => ({ ...c, registration: {
    file: `routes/${c.id}.ts`, exportName: 'pageSet', pageType: `${c.id}_page`,
  } }));
  const register = (c, pageType, builders) => {
    files.set(c.registration.file, `import { ${c.exportName} as Adapter } from "../${c.file}";
      export const pageSet = {pageTypes: ["${pageType}"], builders: [${builders}]};`);
  };
  const rule = { ...approved, consumers };
  const checkPages = () => checkRegistrations({
    ts, files, rules: [rule], findings: [check(files, rule)], resolveImport,
  })[0];
  for (const c of consumers) register(c, c.registration.pageType, 'Adapter');
  assert.equal(checkPages().status, 'passed');
  register(consumers[0], 'home_page', '');
  assert.equal(checkPages().status, 'not_checked');
  register(consumers[0], 'other_page', 'Adapter');
  assert.equal(checkPages().status, 'not_checked');
});

test('the audit reports whole-section reuse independently even with no usable evidence', () => {
  const violation = { id: 'lawyers', rule: 'whole_section_reuse', status: 'violation' };
  const find = findings => wholeSectionResults(findings).find(result =>
    result.id === 'architecture/whole_section_reuse/lawyers');
  assert.equal(find([]).mandatory, true);
  assert.equal(find([]).status, 'not_checked');
  assert.equal(find([{ id: 'lawyers', rule: 'shared_card', status: 'passed' }]).status, 'not_checked');
  assert.equal(find([violation, violation]).status, 'not_checked');
  assert.equal(find([violation]).status, 'violation');
});
