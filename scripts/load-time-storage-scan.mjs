// Finds dashboard code that touches browser storage while its file loads,
// instead of when it first needs the value.
//
// Why it matters: index.tsx puts saved settings back (utils/uiSettingsSync)
// before the first render. Every file the page imports has already loaded by
// then, so a value read during load is the one from before the restore, and a
// later write of it would replace the saved one.
//
// It follows the files index.tsx imports, and in each looks at the code outside
// functions: a direct use of localStorage or sessionStorage, a call to a
// function that uses one (in this file or an imported one), or `new` of a class
// that does. It reads names, not types, so an unusual shape can slip past it.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const STORAGE = /^(?:localStorage|sessionStorage)$/;
const EXTENSIONS = ['', '.ts', '.tsx', '.js', '.mjs', '/index.ts', '/index.tsx'];

function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = EXTENSIONS.map(extension => base + extension)
    .concat(/\.js$/.test(base) ? [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx')] : []);
  return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile() && /\.(?:tsx?|jsx?|mjs)$/.test(candidate)) || null;
}

function parse(file) {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.jsx$/.test(file) ? ts.ScriptKind.JSX : undefined;
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
}

const isImmediatelyCalled = node => {
  let outer = node.parent;
  while (outer && ts.isParenthesizedExpression(outer)) outer = outer.parent;
  return Boolean(outer && ts.isCallExpression(outer) && outer.expression !== undefined && (() => {
    let callee = outer.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    return callee === node;
  })());
};

// A real use of the storage object: not a property or label that happens to
// share its name, and not a bare `typeof` check.
const isStorageUse = node => {
  if (!ts.isIdentifier(node) || !STORAGE.test(node.text)) return false;
  const parent = node.parent;
  if (ts.isTypeOfExpression(parent)) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return /^(?:window|globalThis|self)$/.test(parent.expression.getText());
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent) || ts.isMethodDeclaration(parent) || ts.isMethodSignature(parent)) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  return true;
};

// Code that runs later: function bodies (unless called on the spot) and the
// per-object parts of a class.
const runsLater = node =>
  (ts.isFunctionLike(node) && !isImmediatelyCalled(node))
  || (ts.isPropertyDeclaration(node) && !node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword));

export function findLoadTimeStorageReads(projectRoot, entry = 'index.tsx') {
  // 1. The files the page loads up front.
  const modules = new Map();
  const queue = [path.resolve(projectRoot, entry)];
  while (queue.length) {
    const file = queue.pop();
    if (modules.has(file)) continue;
    const source = parse(file);
    const imports = new Map(); // local name -> { file, name }
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue;
      const target = resolveImport(file, statement.moduleSpecifier.text);
      if (!target) continue;
      queue.push(target);
      const clause = statement.importClause;
      if (clause?.name) imports.set(clause.name.text, { file: target, name: 'default' });
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (!element.isTypeOnly) imports.set(element.name.text, { file: target, name: (element.propertyName || element.name).text });
        }
      }
    }
    // Named things defined at the top of the file: functions, classes, and the
    // function-valued members of object literals ("store.load").
    const bodies = new Map();
    const add = (name, node) => { if (node) bodies.set(name, node); };
    for (const statement of source.statements) {
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) add(statement.name.text, statement);
      if (!ts.isVariableStatement(statement)) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        let value = declaration.initializer;
        while (ts.isParenthesizedExpression(value) || ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) value = value.expression;
        if (ts.isArrowFunction(value) || ts.isFunctionExpression(value) || ts.isClassExpression(value)) add(declaration.name.text, value);
        if (ts.isObjectLiteralExpression(value)) {
          for (const member of value.properties) {
            if (!member.name || !ts.isIdentifier(member.name)) continue;
            if (ts.isMethodDeclaration(member)) add(`${declaration.name.text}.${member.name.text}`, member);
            else if (ts.isPropertyAssignment(member) && (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer))) add(`${declaration.name.text}.${member.name.text}`, member.initializer);
          }
        }
      }
    }
    let defaultName = '';
    for (const statement of source.statements) {
      if (ts.isExportAssignment(statement) && ts.isIdentifier(statement.expression)) defaultName = statement.expression.text;
      if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name
        && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) defaultName = statement.name.text;
    }
    modules.set(file, { source, imports, bodies, defaultName, touching: new Set() });
  }

  const calleeName = expression => {
    if (ts.isIdentifier(expression)) return expression.text;
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && ts.isIdentifier(expression.name)) return `${expression.expression.text}.${expression.name.text}`;
    return '';
  };
  // Does calling `name` (as written in `file`) touch storage?
  const touches = (file, name) => {
    const module = modules.get(file);
    if (!module || !name) return false;
    if (module.touching.has(name)) return true;
    const [head, ...rest] = name.split('.');
    const imported = module.imports.get(head);
    if (!imported) return false;
    const target = modules.get(imported.file);
    if (!target) return false;
    const exportedAs = imported.name === 'default' ? target.defaultName : imported.name;
    return Boolean(exportedAs) && target.touching.has([exportedAs, ...rest].join('.'));
  };
  const usesStorage = (file, node, everywhere) => {
    let found = false;
    const visit = child => {
      if (found || (!everywhere && child !== node && runsLater(child))) return;
      if (isStorageUse(child)) found = true;
      else if ((ts.isCallExpression(child) || ts.isNewExpression(child)) && touches(file, calleeName(child.expression))) found = true;
      else ts.forEachChild(child, visit);
    };
    ts.forEachChild(node, visit);
    return found;
  };

  // 2. Which named things touch storage when called, followed through calls.
  for (let grew = true; grew;) {
    grew = false;
    for (const [file, module] of modules) {
      for (const [name, node] of module.bodies) {
        if (!module.touching.has(name) && usesStorage(file, node, true)) { module.touching.add(name); grew = true; }
      }
    }
  }

  // 3. Code outside functions that does so.
  const findings = [];
  for (const [file, module] of modules) {
    const report = node => {
      const { line } = module.source.getLineAndCharacterOfPosition(node.getStart());
      findings.push(`${path.relative(projectRoot, file)}:${line + 1}  ${node.getText().replace(/\s+/g, ' ').slice(0, 100)}`);
    };
    const visit = node => {
      if (runsLater(node)) return;
      if (isStorageUse(node)) {
        report(node.parent);
        return;
      }
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && touches(file, calleeName(node.expression))) report(node);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(module.source, visit);
  }
  return { files: modules.size, findings: [...new Set(findings)].sort() };
}
