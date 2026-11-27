import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('请通过 npm run check:portability 执行');
const sandbox = path.join(root, '.portability', `${Date.now()}`);
const archives = path.join(sandbox, 'archives');
fs.mkdirSync(archives, { recursive: true });

function npm(args, cwd, capture = false) {
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit',
    env: { ...process.env, NODE_PATH: '' },
  });
  if (result.status !== 0) {
    if (capture) process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`);
    throw new Error(`npm ${args.join(' ')} failed (${result.status})`);
  }
  return result.stdout;
}
function pack(dir) {
  const result = JSON.parse(npm(['pack', '--json', '--pack-destination', archives], dir, true));
  return path.join(archives, result[0].filename);
}
function copy(from, to) {
  fs.cpSync(from, to, { recursive: true, filter: (name) => !['node_modules', 'dist', 'package-lock.json'].includes(path.basename(name)) });
}
const packages = fs.readdirSync(path.join(root, 'packages'))
  .filter((name) => fs.existsSync(path.join(root, 'packages', name, 'package.json')));
const dependencies = Object.fromEntries(packages.map((name) => {
  const dir = path.join(root, 'packages', name);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return [manifest.name, pack(dir)];
}));
const tools = fs.readdirSync(path.join(root, 'tools'))
  .filter((name) => fs.existsSync(path.join(root, 'tools', name, 'package.json')));

for (const tool of tools) {
  const archive = pack(path.join(root, 'tools', tool));
  const dir = path.join(sandbox, tool);
  fs.mkdirSync(dir, { recursive: true });
  const unpack = spawnSync('tar', ['-xf', archive, '-C', dir, '--strip-components=1'], { stdio: 'inherit' });
  if (unpack.status !== 0) throw new Error(`解包失败 ${tool}`);
  const manifestPath = path.join(dir, 'package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  for (const [name, archivePath] of Object.entries(dependencies)) {
    if (manifest.dependencies?.[name] || name === '@gdk/tool-contracts') manifest.dependencies[name] = `file:${archivePath.replaceAll('\\', '/')}`;
  }
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  npm(['install', '--no-audit', '--no-fund'], dir);
  const installedRoot = `${fs.realpathSync(path.join(dir, 'node_modules'))}${path.sep}`;
  const checked = new Set();
  function verifyDependencies(packagePath, includeDev = false) {
    if (checked.has(packagePath)) return;
    checked.add(packagePath);
    const pkg = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
    const require = createRequire(packagePath);
    const declared = { ...pkg.dependencies, ...pkg.peerDependencies, ...(includeDev ? pkg.devDependencies : {}) };
    for (const dependency of Object.keys(declared)) {
      const optional = pkg.optionalDependencies?.[dependency] || pkg.peerDependenciesMeta?.[dependency]?.optional;
      const candidate = require.resolve.paths(dependency)?.map((base) => path.join(base, dependency, 'package.json'))
        .find((file) => fs.existsSync(file));
      if (!candidate && optional) continue;
      if (!candidate) throw new Error(`${tool} 缺少依赖 ${pkg.name} -> ${dependency}`);
      const resolved = fs.realpathSync(candidate);
      if (!resolved.startsWith(installedRoot)) throw new Error(`${tool} 隐式使用父目录依赖: ${dependency} -> ${resolved}`);
      verifyDependencies(resolved);
    }
  }
  verifyDependencies(manifestPath, true);
  npm(['run', 'build'], dir);
  if (!fs.existsSync(path.join(dir, 'dist', 'index.html'))) throw new Error(`${tool} 缺少独立产物`);
  console.log(`迁出构建通过：${tool}（所有依赖解析到隔离安装目录）`);
}

const removedTool = tools.find((name) => name !== 'frame-animator') ?? tools[0];
const removed = path.join(sandbox, 'without-one-tool');
fs.mkdirSync(removed, { recursive: true });
copy(path.join(root, 'apps'), path.join(removed, 'apps'));
copy(path.join(root, 'packages'), path.join(removed, 'packages'));
fs.mkdirSync(path.join(removed, 'tools'), { recursive: true });
for (const tool of tools.filter((name) => name !== removedTool)) copy(path.join(root, 'tools', tool), path.join(removed, 'tools', tool));
fs.copyFileSync(path.join(root, 'tsconfig.base.json'), path.join(removed, 'tsconfig.base.json'));
const rootManifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(removed, 'package.json'), JSON.stringify(rootManifest, null, 2));
npm(['install', '--workspaces=true', '--no-audit', '--no-fund'], removed);
npm(['run', 'build', '--workspace=@gdk/workbench', '--workspaces=true'], removed);
console.log(`工具移除构建通过：隔离副本不包含 ${removedTool}；真实工作区未移除任何工具。`);
console.log(`验收产物：${path.relative(root, sandbox)}`);
