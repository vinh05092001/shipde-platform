import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const TAILWIND_HELPERS = new Set(['cn', 'clsx', 'cva', 'twMerge']);
const VND_NAME = /(?:^|_)(?:vnd|VND)(?:_|$)|(?:Vnd|VND)$/;
const SOURCE_PATH = /^(?:apps\/(?:api|web|worker)|packages\/[^/]+)\/src\/.*\.tsx?$/;
const TEST_PATH = /(?:\b(?:tests?|__tests__|test-support|fixtures)\/|\.(?:test|spec)\.tsx?$)/;

function utility(token) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    if (token[i] === '[') depth += 1;
    if (token[i] === ']') depth -= 1;
    if (token[i] === ':' && depth === 0) start = i + 1;
  }
  return token.slice(start).replace(/^!/, '');
}

function moneyWrite(node) {
  if (
    ts.isVariableDeclaration(node) ||
    ts.isPropertyAssignment(node) ||
    ts.isPropertyDeclaration(node)
  )
    return [node.name, node.initializer];
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return [ts.isPropertyAccessExpression(node.left) ? node.left.name : node.left, node.right];
  return [];
}

function obviousFloat(expr) {
  while (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr)
  )
    expr = expr.expression;
  if (ts.isNumericLiteral(expr)) return !Number.isInteger(Number(expr.text.replaceAll('_', '')));
  if (ts.isPrefixUnaryExpression(expr)) return obviousFloat(expr.operand);
  if (ts.isCallExpression(expr)) return /^(?:Number\.)?parseFloat$/.test(expr.expression.getText());
  if (ts.isBinaryExpression(expr)) {
    if (expr.operatorToken.kind === ts.SyntaxKind.SlashToken) return true;
    const math = [ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken];
    return (
      math.includes(expr.operatorToken.kind) &&
      (obviousFloat(expr.left) || obviousFloat(expr.right))
    );
  }
  return false;
}

export function scanStyleMoney(file, contents) {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true);
  const findings = [];
  const seen = new Set();
  const issue = (node, kind, value) =>
    findings.push({
      file,
      kind,
      value,
      line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    });
  const styles = file.startsWith('apps/web/src/') || file.startsWith('packages/ui/src/');
  const collectClasses = (node) => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && !seen.has(node.pos)) {
      seen.add(node.pos);
      for (const token of node.text.trim().split(/\s+/)) {
        const name = utility(token);
        if (/^(?:\[|[a-z0-9_-]+-\[)/i.test(name) && !/\[var\(--[a-z0-9-]+\)\]/i.test(name))
          issue(node, 'arbitrary-utility', name);
        if (/#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?![\da-f])/i.test(name))
          issue(node, 'hardcoded-color', name);
      }
    }
    ts.forEachChild(node, collectClasses);
  };
  const visit = (node) => {
    if (
      styles &&
      ts.isJsxAttribute(node) &&
      node.name.getText(source) === 'className' &&
      node.initializer
    )
      collectClasses(node.initializer);
    if (
      styles &&
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      TAILWIND_HELPERS.has(node.expression.text)
    )
      node.arguments.forEach(collectClasses);
    const [name, expr] = moneyWrite(node);
    if (
      name &&
      expr &&
      (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
      VND_NAME.test(name.text) &&
      obviousFloat(expr)
    )
      issue(expr, 'fractional-vnd', name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

const key = ({ file, kind, value }) => JSON.stringify([file, kind, value]);

export function newFindings(findings, baseline) {
  const debt = new Map(Object.entries(baseline));
  return findings.filter((finding) => {
    // VND has no grandfathered on-source violations.
    if (finding.kind === 'fractional-vnd') return true;
    const name = key(finding);
    const remaining = debt.get(name) ?? 0;
    debt.set(name, remaining - 1);
    return remaining <= 0;
  });
}

export function scanCheckout(root) {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
      encoding: 'utf8',
    }
  );
  return [...new Set(listed.split('\0'))]
    .filter((file) => SOURCE_PATH.test(file) && !TEST_PATH.test(file) && !file.endsWith('.d.ts'))
    .flatMap((file) => {
      const target = path.join(root, file);
      return fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()
        ? scanStyleMoney(file, fs.readFileSync(target, 'utf8'))
        : [];
    });
}

export function styleDebt(findings) {
  const debt = new Map();
  for (const entry of findings) {
    if (entry.kind === 'fractional-vnd') continue;
    const name = key(entry);
    debt.set(name, (debt.get(name) ?? 0) + 1);
  }
  return Object.fromEntries([...debt].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const baseline = JSON.parse(
    fs.readFileSync(new URL('./style-debt.json', import.meta.url), 'utf8')
  );
  const findings = scanCheckout(process.cwd());
  const violations = newFindings(findings, baseline);
  for (const issue of violations)
    console.error(issue.file + ':' + issue.line + ' ' + issue.kind + ' ' + issue.value);
  console.log(
    'Style and VND guard checked ' +
      findings.length +
      ' findings, ' +
      violations.length +
      ' violations.'
  );
  process.exitCode = violations.length ? 1 : 0;
}
