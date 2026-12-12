import path from 'node:path';

// Only read pinned blobs supplied by the caller. The TS binder resolves lexical
// bindings, barrel aliases, default and named exports (not just tag spellings).
function snapshotProgram(ts, files, entries) {
  const clean = name => path.posix.normalize(name).replace(/^\/+/, '');
  const options = { jsx: ts.JsxEmit.Preserve, allowJs: true, noLib: true, types: [],
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext };
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
  const host = {
    getCurrentDirectory: () => '/', getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
    getDefaultLibFileName: () => '/lib.d.ts', getNewLine: () => '\n', writeFile() {},
    fileExists: name => files.has(clean(name)), readFile: name => files.get(clean(name)),
    getSourceFile(name) {
      const text = files.get(clean(name));
      if (typeof text !== 'string') return undefined;
      const kind = /\.[cm]?jsx?$/.test(name) ? ts.ScriptKind.JSX : name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      return ts.createSourceFile(name, text, options.target, true, kind);
    },
    resolveModuleNames(names, from) {
      return names.map(spec => {
        const base = spec.startsWith('@/') ? spec.slice(2) : spec.startsWith('.') ?
          clean(path.posix.join(path.posix.dirname(from), spec)) : null;
        if (!base) return undefined;
        const file = [base, ...extensions.map(ext => base + ext), ...extensions.map(ext => base + '/index' + ext)]
          .find(candidate => /\.[cm]?[jt]sx?$/.test(candidate) && files.has(candidate));
        return file ? { resolvedFileName: '/' + file, extension: path.posix.extname(file) } : undefined;
      });
    },
  };
  const program = ts.createProgram(entries.filter(file => files.has(file)).map(file => '/' + clean(file)), options, host);
  const checker = program.getTypeChecker();
  const declaration = symbol => {
    if (symbol && (symbol.flags & ts.SymbolFlags.Alias)) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  };
  const exported = ({ file, exportName }) => {
    const source = program.getSourceFile('/' + clean(file));
    const module = source && checker.getSymbolAtLocation(source);
    return module && declaration(checker.getExportsOfModule(module).find(symbol => symbol.name === exportName));
  };
  return { declaration, checker, exported, clean };
}

// A rule's owners are reviewed whole-section declarations, not every shared
// node in an import graph. Listing two during a migration does NOT allow two
// owners to pass. Unrecognised render patterns deliberately require review.
export function checkSectionReuse({ ts, files, rules }) {
  if (!rules.length) return [];
  const { checker, declaration, exported, clean } = snapshotProgram(ts, files,
    [...new Set(rules.flatMap(rule => [...rule.consumers, ...rule.owners].map(entry => entry.file)))]);
  const unparen = node => {
    while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node))) node = node.expression;
    return node;
  };
  const isJsx = node => ts.isJsxElement(node) || ts.isJsxFragment(node) || ts.isJsxSelfClosingElement(node);
  const someNode = (node, predicate) => !!(predicate(node) || ts.forEachChild(node, child => someNode(child, predicate) || undefined));
  const symbolOf = node => declaration(checker.getSymbolAtLocation(node));
  const location = node => ({ file: clean(node.getSourceFile().fileName),
    line: node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1 });
  const constant = decl => decl && ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const);
  const resolveValue = (decl, seen = new Set()) => {
    while (constant(decl) && decl.initializer && ts.isIdentifier(unparen(decl.initializer))) {
      if (seen.has(decl)) return undefined;
      seen.add(decl);
      decl = symbolOf(unparen(decl.initializer));
    }
    return decl;
  };
  const returned = fn => {
    if (!fn?.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const result = [];
    const walk = node => {
      if (ts.isReturnStatement(node)) { if (node.expression) result.push(node.expression); return; }
      if (!ts.isFunctionLike(node) && !ts.isClassLike(node)) ts.forEachChild(node, walk);
    };
    walk(fn.body);
    return result;
  };
  return rules.map(rule => {
    const approved = new Map(rule.owners.map(owner => [resolveValue(exported(owner)), owner]).filter(([decl]) => decl));
    const distinct = new Set();
    const consumers = rule.consumers.map(consumer => {
      const paths = [], unresolved = new Set(), owners = new Map();
      const unknown = (reason, node) => unresolved.add(node ? `${reason} (${location(node).file}:${location(node).line})` : reason);
      const render = (initial, trace = [], seen = new Set()) => {
        const decl = resolveValue(initial);
        if (!decl || seen.has(decl)) return unknown('Unresolved or cyclic render function', initial);
        if (decl.getSourceFile().parseDiagnostics.length) return unknown('Malformed source', decl);
        const owner = approved.get(decl);
        const loc = { ...location(decl), exportName: owner?.exportName ?? decl.name?.getText() ?? 'default' };
        const chain = [...trace, loc];
        const fn = constant(decl) ? unparen(decl.initializer) : decl;
        if (!fn || !ts.isFunctionLike(fn) || !fn.body) return unknown('Unsupported render function', decl);
        const expressions = returned(fn);
        if (!expressions.length) return unknown('No static return expression', decl);
        const visited = new Set(seen).add(decl);
        const bodySites = new Set();
        const inspect = (raw, visiting = new Set()) => {
          const expr = unparen(raw);
          if (!expr || visiting.has(expr)) return unknown('Unresolved render expression', decl);
          const next = new Set(visiting).add(expr);
          if (expr.kind === ts.SyntaxKind.NullKeyword || expr.kind === ts.SyntaxKind.FalseKeyword) return;
          if (ts.isConditionalExpression(expr)) { inspect(expr.whenTrue, next); inspect(expr.whenFalse, next); return; }
          if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            inspect(expr.right, next); return;
          }
          if (ts.isIdentifier(expr)) {
            const local = symbolOf(expr);
            if (constant(local) && local.initializer) return inspect(local.initializer, next);
          }
          if (ts.isObjectLiteralExpression(expr) && !trace.length) {
            const field = consumer.field ?? 'section';
            const matches = expr.properties.filter(p => p.name && (p.name.text ?? p.name.getText()) === field);
            if (matches.length === 1 && !expr.properties.some(p => ts.isSpreadAssignment(p) || (p.name && ts.isComputedPropertyName(p.name)))) {
              const p = matches[0];
              if (ts.isPropertyAssignment(p)) return inspect(p.initializer, next);
              if (ts.isShorthandPropertyAssignment(p)) {
                const binding = declaration(checker.getShorthandAssignmentValueSymbol(p));
                if (constant(binding)) return inspect(binding.initializer, next);
              }
            }
            return unknown('Cannot uniquely resolve section property', expr);
          }
          if (!isJsx(expr)) return unknown('Unsupported or dynamic return path', expr);
          const tag = ts.isJsxElement(expr) ? expr.openingElement : ts.isJsxSelfClosingElement(expr) ? expr : null;
          const tagDecl = tag && resolveValue(symbolOf(tag.tagName));
          const children = ts.isJsxElement(expr) && expr.children.some(child =>
            (!ts.isJsxText(child) || child.text.trim()) && (!ts.isJsxExpression(child) || child.expression));
          // Allow data-only adapters (including aliased imports), not shells to
          // which each page supplies JSX, styles, slot components or renderers.
          if (tag && !children && !/^[a-z][\w-]*$/.test(tag.tagName.getText())) {
            const hasSlot = tag.attributes.properties.some(p => ts.isJsxSpreadAttribute(p) ||
              /^(?:children|as|component|slots?|className|style|render\w*)$/.test(p.name.text) ||
              (p.initializer && someNode(p.initializer, isJsx)));
            if (hasSlot) return unknown('Page-defined slot, spread or presentation on renderer', tag);
            if (tagDecl) return render(tagDecl, chain, visited);
            return unknown('Unresolved returned JSX component', tag);
          }
          if (!owner) return unknown('Non-approved function owns JSX composition, not a data adapter', expr);
          const tags = new Set();
          const collect = node => {
            // Optional slots (e.g. the home-only CTA) must not establish a
            // mandatory part. In particular a hidden alternate layout or a
            // JSX-valued prop cannot supply evidence for the section body.
            if (ts.isJsxAttribute(node) || ts.isJsxSpreadAttribute(node) ||
              ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) &&
                [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))) return;
            // Inspect a callback only when its result actually maps items in
            // the JSX (a helper/lambda declared but not executed is not proof).
            if (ts.isFunctionLike(node)) {
              if (!ts.isCallExpression(node.parent) || !ts.isPropertyAccessExpression(node.parent.expression) ||
                node.parent.expression.name.text !== 'map' || node.parent.arguments[0] !== node) return;
              const values = returned(node);
              if (values.length === 1) collect(unparen(values[0]));
              return;
            }
            if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
              const definition = resolveValue(symbolOf(node.tagName));
              if (definition?.name) tags.add(definition.name.getText());
              else if (/^[a-z][\w-]*$/.test(node.tagName.getText())) tags.add(node.tagName.getText());
            }
            ts.forEachChild(node, collect);
          };
          collect(expr);
          if ((rule.parts ?? []).some(group => [group].flat().filter(name => tags.has(name)).length !== 1)) {
            return unknown('Reviewed section composition/parts not established', expr);
          }
          if (someNode(expr, n => ts.isConditionalExpression(n) && someNode(n.whenTrue, isJsx) && someNode(n.whenFalse, isJsx))) {
            return unknown('Alternative JSX layouts inside owner require review', expr);
          }
          bodySites.add(expr);
          paths.push(chain);
          owners.set(decl, loc);
          distinct.add(decl);
        };
        expressions.forEach(expr => inspect(expr));
        if (bodySites.size > 1) unknown('Several non-empty layout bodies in reviewed renderer', decl);
      };
      render(exported(consumer));
      if (!owners.size && !unresolved.size) unknown('No non-empty section render found');
      return { ...consumer, paths, owners: [...owners.values()], unresolved: [...unresolved] };
    });
    const status = distinct.size > 1 ? 'violation' :
      consumers.length >= 2 && consumers.every(c => c.owners.length === 1 && !c.unresolved.length) ? 'passed' : 'not_checked';
    return { rule: 'whole_section_reuse', id: rule.id, status, consumers,
      message: { violation: 'Consumers render different whole-section implementations.',
        not_checked: 'Reuse of one reviewed whole-section implementation was not established.',
        passed: 'Every configured builder renders the same reviewed whole-section implementation.' }[status] };
  });
}
