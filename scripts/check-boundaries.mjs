import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const groups = ['apps', 'tools', 'packages'];
const units = groups.flatMap((group) => fs.readdirSync(path.join(root, group), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(root, group, entry.name, 'package.json')))
  .map((entry) => {
    const dir = path.join(root, group, entry.name);
    return { group, dir, manifest: JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) };
  }));
const byName = new Map(units.map((unit) => [unit.manifest.name, unit]));
const errors = [];
const relative = (file) => path.relative(root, file).replaceAll('\\', '/');
const contains = (dir, file) => file === dir || file.startsWith(`${dir}${path.sep}`);
const owner = (file) => units.find((unit) => contains(unit.dir, file));
const report = (file, message) => errors.push(`${relative(file)}: ${message}`);
const graph = new Map(units.map((unit) => [unit.manifest.name, new Set()]));

function checkDirection(from, target, file) {
  if (from === target) return;
  graph.get(from.manifest.name).add(target.manifest.name);
  if (from.group === 'packages' && target.group !== 'packages') report(file, '公共包不能反向引用业务包');
  if (from.group === 'tools' && target.group !== 'packages') report(file, '工具不能引用宿主或其他工具');
}

function checkImport(unit, file, specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const resolved = path.resolve(path.dirname(file), specifier);
    if (!contains(unit.dir, resolved)) report(file, `禁止跨包相对/绝对路径 ${specifier}`);
    return;
  }
  if (specifier.startsWith('node:')) return;
  const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
  const declared = { ...unit.manifest.dependencies, ...unit.manifest.peerDependencies, ...unit.manifest.devDependencies };
  if (!declared[name]) report(file, `依赖未声明 ${name}`);
  const target = byName.get(name);
  if (!target) return;
  checkDirection(unit, target, file);
  const entry = specifier === name ? '.' : `.${specifier.slice(name.length)}`;
  if (!Object.hasOwn(target.manifest.exports ?? {}, entry)) report(file, `引用未公开入口 ${specifier}`);
  if (unit.group === 'apps' && target.group === 'tools' && entry !== './manifest' && entry !== '.') report(file, '宿主不能访问工具内部');
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'dist'].includes(entry.name)) return [];
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : [file];
  });
}

for (const unit of units) {
  for (const name of Object.keys({ ...unit.manifest.dependencies, ...unit.manifest.peerDependencies })) {
    const target = byName.get(name);
    if (target) checkDirection(unit, target, path.join(unit.dir, 'package.json'));
  }
  for (const file of walk(unit.dir).filter((file) => /\.[cm]?[jt]sx?$/.test(file))) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        checkImport(unit, file, node.moduleSpecifier.text);
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword || callee === 'require') {
          if (node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) checkImport(unit, file, node.arguments[0].text);
          else report(file, '动态模块路径必须为静态字符串');
        }
        if (callee.startsWith('import.meta.glob')) {
          const allowed = relative(file) === 'apps/workbench/src/core/registry.ts'
            && node.arguments[0] && ts.isStringLiteral(node.arguments[0])
            && node.arguments[0].text === '../../../../tools/*/manifest.ts';
          if (!allowed) report(file, '只有宿主注册表允许受控 manifest glob');
        }
      }
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) checkImport(unit, file, node.argument.literal.text);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}

function cycles(name, visiting = new Set(), done = new Set()) {
  if (visiting.has(name)) { errors.push(`包依赖环: ${[...visiting, name].join(' -> ')}`); return; }
  if (done.has(name)) return;
  visiting.add(name);
  for (const dependency of graph.get(name) ?? []) cycles(dependency, visiting, done);
  visiting.delete(name);
  done.add(name);
}
for (const name of graph.keys()) cycles(name);
if (errors.length) {
  console.error([...new Set(errors)].join('\n'));
  process.exitCode = 1;
} else console.log(`依赖边界检查通过：${units.length} 个包，无跨工具/宿主耦合或依赖环。`);
