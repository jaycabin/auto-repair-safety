#!/usr/bin/env node
/**
 * CI preflight for the Windows x64 build (run after `npm ci`, before
 * typecheck/test/build).
 *
 * Why this exists: npm ci can finish "successfully" while the native binaries
 * we depend on are unusable. This project needs:
 *   - Electron's platform binary (downloaded lazily by the electron package);
 *   - onnxruntime-node's bundled win32-x64 DLL/binding;
 *   - ffmpeg-static's ffmpeg.exe (downloaded by its install script);
 *   - esbuild / rolldown / lightningcss win32-x64 optional packages (needed by
 *     Vite/esbuild) — these are optionalDependencies, so a lockfile that lost
 *     its Windows entries produces a confusing failure much later.
 *
 * It is intentionally strict: it must only be run on a win32-x64 runner.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeModules = path.join(root, 'node_modules');

const failures = [];
const warnings = [];

function ok(message) {
  console.log(`[ok]   ${message}`);
}
function warn(message) {
  warnings.push(message);
  console.log(`[warn] ${message}`);
}
function fail(message) {
  failures.push(message);
  console.error(`[fail] ${message}`);
}
function rel(file) {
  return path.relative(root, file).split(path.sep).join('/');
}
function sizeMb(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Require a file to exist and (optionally) be at least minBytes. Returns absolute path or null. */
function requireFile(relativePath, { label = relativePath, minBytes = 0 } = {}) {
  const abs = path.join(root, relativePath);
  if (!existsSync(abs)) {
    fail(`${label} missing: ${relativePath}`);
    return null;
  }
  const stat = statSync(abs);
  if (!stat.isFile()) {
    fail(`${label} is not a file: ${relativePath}`);
    return null;
  }
  if (minBytes > 0 && stat.size < minBytes) {
    fail(`${label} looks truncated (${stat.size} bytes, expected >= ${minBytes}): ${relativePath}`);
    return null;
  }
  ok(`${label} present (${sizeMb(stat.size)})`);
  return abs;
}

/** Recursively find files with a suffix inside a package dir (depth-limited). */
function findFilesWithSuffix(dir, suffix, depth = 3) {
  if (depth < 0) return [];
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') found.push(...findFilesWithSuffix(full, suffix, depth - 1));
    } else if (entry.name.toLowerCase().endsWith(suffix)) {
      found.push(full);
    }
  }
  return found;
}

/** Require a package directory to contain at least one .node/.exe platform file. */
function requirePlatformPackage(packageName, fileSuffix, label = packageName) {
  const dir = path.join(nodeModules, ...packageName.split('/'));
  if (!existsSync(dir)) {
    fail(`${label} missing: node_modules/${packageName}. Windows optional dependency was not installed (check the package-lock.json and npm ci logs).`);
    return;
  }
  // esbuild puts its executable at the package root (bin/esbuild on POSIX,
  // esbuild.exe on Windows in some versions), so search the package tree.
  const files = findFilesWithSuffix(dir, fileSuffix);
  if (files.length === 0) {
    fail(`${label} has no ${fileSuffix} file in node_modules/${packageName}`);
    return;
  }
  ok(`${label} present (${path.relative(nodeModules, files[0]).split(path.sep).join('/')})`);
}

function runNodeProbe(label, code, timeout = 60_000) {
  const result = spawnSync(process.execPath, ['-e', code], {
    cwd: root,
    encoding: 'utf8',
    timeout,
    windowsHide: true,
  });
  if (result.error) {
    fail(`${label} probe could not run: ${result.error.message}`);
    return false;
  }
  if (result.status !== 0) {
    const detail = `${(result.stderr || '').trim()}\n${(result.stdout || '').trim()}`.trim().split('\n').slice(-8).join('\n');
    fail(`${label} probe failed (exit ${result.status}): ${detail || 'no output'}`);
    return false;
  }
  ok(`${label} probe passed: ${(result.stdout || '').trim().split('\n').pop() || 'ok'}`);
  return true;
}

console.log('== 安修卫士 Windows CI preflight ==');
console.log(`cwd: ${root}`);
console.log(`node: ${process.version}  platform: ${process.platform}/${process.arch}`);
if (process.env.npm_config_user_agent) {
  console.log(`npm user agent: ${process.env.npm_config_user_agent}`);
}

/* ------------------------------------------------------------------ */
/* 1. Runner / Node requirements                                       */
/* ------------------------------------------------------------------ */
if (process.platform !== 'win32' || process.arch !== 'x64') {
  fail(`this preflight only makes sense on the win32-x64 GitHub Actions runner (got ${process.platform}/${process.arch}).`);
  console.error('\nRun Windows packaging in CI (or on a real Windows machine); see docs/BUILD.md.');
  process.exit(1);
}

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 12)) {
  fail(`Node ${process.version} is too old: Electron 45 requires Node >= 22.12.0 (CI pins Node 22 LTS).`);
} else {
  ok(`Node ${process.version} satisfies Electron 45's >=22.12.0 requirement`);
}

/* ------------------------------------------------------------------ */
/* 2. package.json / lockfile basics                                   */
/* ------------------------------------------------------------------ */
let pkg;
try {
  pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  ok(`package.json: ${pkg.name}@${pkg.version}`);
} catch (error) {
  fail(`cannot read package.json: ${error instanceof Error ? error.message : String(error)}`);
}

if (!existsSync(path.join(root, 'package-lock.json'))) {
  fail('package-lock.json missing; npm ci requires a lockfile.');
} else {
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const winEntries = Object.keys(lock.packages || {}).filter((key) => /win32/.test(key));
  ok(`package-lock.json v${lock.lockfileVersion} parsed (${winEntries.length} win32 optional entries)`);
  for (const needed of ['@esbuild/win32-x64', '@rolldown/binding-win32-x64-msvc', 'lightningcss-win32-x64-msvc', '@electron-internal/extract-zip']) {
    const inLock = Object.keys(lock.packages || {}).some((key) => key.endsWith(`node_modules/${needed}`) || key.includes(`node_modules/${needed}/`));
    if (!inLock) warn(`lockfile has no entry for ${needed}; if a Windows build fails, regenerate package-lock.json on Windows.`);
  }
}

const requiredFiles = [
  ['electron-builder.yml', 'electron-builder config'],
  ['build/icon.ico', 'Windows application / installer icon'],
  ['build/installerSidebar.bmp', 'NSIS installer sidebar'],
  ['scripts/build-electron.mjs', 'esbuild main/preload/worker build script'],
  ['models/coco-yolo11n.onnx', 'COCO detection model'],
  ['models/pose-yolo11n.onnx', 'pose model'],
  ['models/ppe-yolo11n.onnx', 'PPE model'],
  ['models/README.md', 'model provenance README'],
];
for (const [file, label] of requiredFiles) {
  if (!existsSync(path.join(root, file))) fail(`${label} missing: ${file}`);
}
if (failures.length === 0) ok('required build inputs are present');

/* ------------------------------------------------------------------ */
/* 3. Electron                                                         */
/* ------------------------------------------------------------------ */
try {
  const electronPkg = JSON.parse(readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8'));
  ok(`electron ${electronPkg.version} installed`);
  for (const f of ['index.js', 'install.js', 'cli.js']) {
    if (!existsSync(path.join(root, 'node_modules/electron', f))) fail(`node_modules/electron/${f} missing; reinstall dependencies.`);
  }
  if (existsSync(path.join(root, 'node_modules/electron/dist/electron.exe'))) {
    ok('Electron runtime already downloaded (node_modules/electron/dist/electron.exe)');
  } else {
    warn('Electron runtime not downloaded yet (normal after npm ci): it is fetched lazily on first require. The smoke step triggers the download; electron-builder downloads its own copy for packaging.');
  }
} catch (error) {
  fail(`electron package is not installed correctly: ${error instanceof Error ? error.message : String(error)}`);
}
requireFile('node_modules/@electron-internal/extract-zip/index.win32-x64-msvc.node', {
  label: 'Electron zip extractor native binding',
  minBytes: 100_000,
});

/* ------------------------------------------------------------------ */
/* 4. onnxruntime-node (win32-x64 binaries are bundled in the npm pkg) */
/* ------------------------------------------------------------------ */
try {
  const ortPkg = JSON.parse(readFileSync(path.join(root, 'node_modules/onnxruntime-node/package.json'), 'utf8'));
  ok(`onnxruntime-node ${ortPkg.version} installed`);
} catch {
  fail('onnxruntime-node is not installed: node_modules/onnxruntime-node/package.json missing');
}
requireFile('node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll', {
  label: 'onnxruntime win32-x64 DLL',
  minBytes: 1_000_000,
});
requireFile('node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node', {
  label: 'onnxruntime win32-x64 binding',
  minBytes: 100_000,
});
requireFile('node_modules/onnxruntime-node/bin/napi-v6/win32/x64/DirectML.dll', {
  label: 'onnxruntime DirectML runtime (bundled, CPU fallback still works without it)',
  minBytes: 1_000_000,
});
// Load the native library in a child process so a broken DLL/binding fails
// here with a clear message instead of during vitest/build.
runNodeProbe(
  'onnxruntime-node load',
  "const ort=require('onnxruntime-node'); if(!ort.InferenceSession || typeof ort.InferenceSession.create!=='function'){console.error('InferenceSession.create is unavailable');process.exit(2);} console.log('InferenceSession.create available')",
);

/* ------------------------------------------------------------------ */
/* 5. ffmpeg-static (downloaded by its postinstall)                    */
/* ------------------------------------------------------------------ */
const ffmpegPath = requireFile('node_modules/ffmpeg-static/ffmpeg.exe', {
  label: 'ffmpeg-static win32-x64 binary',
  minBytes: 1_000_000,
});
if (ffmpegPath) {
  const result = spawnSync(ffmpegPath, ['-version'], { encoding: 'utf8', timeout: 30_000, windowsHide: true });
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (result.error) {
    fail(`ffmpeg.exe could not be executed: ${result.error.message}`);
  } else if (result.status !== 0 || !/ffmpeg version/i.test(output)) {
    fail(`ffmpeg.exe --version failed (exit ${result.status}): ${output.trim().split('\n').slice(0, 3).join(' | ')}`);
  } else {
    ok(`ffmpeg.exe runs: ${(output.match(/ffmpeg version[^\n]*/i) || ['ffmpeg version ?'])[0].trim()}`);
  }
} else {
  fail('ffmpeg-static postinstall likely did not run (or failed to download). Try `npm ci` again with install scripts enabled; CI pins Node 22 (npm 10). See docs/BUILD.md > npm install scripts.');
}

/* ------------------------------------------------------------------ */
/* 6. JS build toolchain (esbuild / rolldown / lightningcss)           */
/* ------------------------------------------------------------------ */
requirePlatformPackage('@esbuild/win32-x64', '.exe', 'esbuild win32-x64 binary');
requirePlatformPackage('@rolldown/binding-win32-x64-msvc', '.node', 'rolldown win32-x64 binding (Vite 8)');
requirePlatformPackage('lightningcss-win32-x64-msvc', '.node', 'lightningcss win32-x64 binding');
runNodeProbe(
  'esbuild transform',
  "const esbuild=require('esbuild'); const out=esbuild.transformSync('const x: number = 1', {loader:'ts', minify:false}); if(!out.code.includes('const x = 1') && !out.code.includes('const x=1')){console.error(out.code);process.exit(2);} console.log('esbuild', esbuild.version)",
);

for (const name of ['electron-builder', 'playwright-core', 'vite', 'vitest', 'typescript']) {
  try {
    // Read package.json directly rather than require('<pkg>/package.json'):
    // some packages do not export package.json through their "exports" map.
    const version = JSON.parse(readFileSync(path.join(nodeModules, ...name.split('/'), 'package.json'), 'utf8')).version;
    ok(`${name} ${version} installed`);
  } catch {
    if (name === 'playwright-core') warn('playwright-core is not installed; the (non-blocking) Electron smoke step will fail.');
    else fail(`${name} is not installed in node_modules; npm ci did not install devDependencies.`);
  }
}

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */
console.log('\n== preflight summary ==');
if (warnings.length > 0) {
  for (const message of warnings) console.log(`  warning: ${message}`);
}
if (failures.length > 0) {
  for (const message of failures) console.error(`  failure: ${message}`);
  console.error(`\nPreflight FAILED with ${failures.length} problem(s).`);
  process.exit(1);
}
console.log(`Preflight PASSED (${warnings.length} warning(s)).`);
