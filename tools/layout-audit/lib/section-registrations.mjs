// Prove the configured adapter is actually listed in the exported route set,
// not merely present in an unused source file. Unknown registry shapes fail closed.
function registrationEvidence(ts, files, consumer, resolveImport) {
  const { registration: { file, exportName, pageType } } = consumer;
  const base = { consumer: consumer.id, file, exportName, pageType };
  const unknown = reason => ({ ...base, status: 'not_checked', reason });
  if (!files.has(file)) return unknown('Page set source not found.');
  const src = ts.createSourceFile(file, files.get(file), ts.ScriptTarget.Latest, true);
  if (src.parseDiagnostics.length) return unknown('Page set has syntax errors.');
  const binding = src.statements.filter(s => ts.isVariableStatement(s) &&
    s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword))
    .flatMap(s => [...s.declarationList.declarations])
    .find(d => ts.isIdentifier(d.name) && d.name.text === exportName);
  const obj = binding?.initializer;
  if (!obj || !ts.isObjectLiteralExpression(obj) ||
      obj.properties.some(p => ts.isSpreadAssignment(p) || p.name && ts.isComputedPropertyName(p.name))) {
    return unknown('Expected an exported literal page set.');
  }
  const array = key => {
    const props = obj.properties.filter(p => p.name?.text === key);
    const init = props.length === 1 && ts.isPropertyAssignment(props[0]) && props[0].initializer;
    return init && ts.isArrayLiteralExpression(init) ? [...init.elements] : [];
  };
  if (!array('pageTypes').some(e => ts.isStringLiteral(e) && e.text === pageType)) {
    return unknown('Page type not established in this set.');
  }
  const locals = new Set();
  for (const decl of src.statements) {
    if (!ts.isImportDeclaration(decl) || !ts.isStringLiteral(decl.moduleSpecifier) ||
        !decl.importClause || decl.importClause.isTypeOnly) continue;
    const names = decl.importClause.namedBindings;
    if (!names || !ts.isNamedImports(names) ||
        resolveImport(file, decl.moduleSpecifier.text, files).target !== consumer.file) continue;
    for (const name of names.elements) {
      if (!name.isTypeOnly && (name.propertyName ?? name.name).text === consumer.exportName) locals.add(name.name.text);
    }
  }
  const slot = array('builders').find(e => ts.isIdentifier(e) && locals.has(e.text));
  if (!slot) return unknown('Adapter not proven as a member of builders (a mere import is insufficient).');
  return { ...base, status: 'passed', line: src.getLineAndCharacterOfPosition(slot.getStart(src)).line + 1 };
}

export function checkRegistrations({ ts, files, rules, findings, resolveImport }) {
  const sources = files instanceof Map ? files : new Map(Object.entries(files));
  return findings.map(finding => {
    const rule = rules.find(r => r.id === finding.id);
    const registrations = rule?.consumers.filter(c => c.registration)
      .map(c => registrationEvidence(ts, sources, c, resolveImport)) ?? [];
    if (!registrations.length) return finding;
    if (registrations.some(r => r.status !== 'passed')) {
      return { ...finding, status: 'not_checked', registrations,
        message: 'Cannot attribute this renderer comparison to all requested pages: their builder registrations were not established.' };
    }
    return { ...finding, registrations };
  });
}
