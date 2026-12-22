#!/usr/bin/env node
/**
 * CI post-packaging verification + checksum generation (Windows x64).
 *
 * Run after `electron-builder --win nsis portable --x64 --publish never`.
 *
 * It verifies that the two expected .exe deliverables exist and that the
 * unpacked app contains everything the runtime needs with asar disabled:
 *   - resources/app/{package.json,dist,dist-electron,node_modules}
 *   - resources/models/*.onnx + README.md (extraResources)
 *   - onnxruntime-node win32-x64 DLL/binding (platform pruning kept x64)
 *   - ffmpeg-static/ffmpeg.exe and a loadable packaged node_modules
 *
 * Then writes release/SHA256SUMS.txt in `sha256sum` format. Failures are
 * aggregated so a single CI run reports every packaging problem it can see.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(root, 'release');
const unpackedDir = path.join(releaseDir, 'win-unpacked');
const problems = [];
const notes = [];

const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const setupName = `AutoRepairGuard-Setup-${version}.exe`;
const portableName = `AutoRepairGuard-${version}-portable.exe`;

function rel(file) {
  return path.relative(root, file).split(path.sep).join('/');
}
function sizeMb(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}
function fail(message) {
  problems.push(message);
  console.error(`[fail] ${message}`);
}
function ok(message) {
  console.log(`[ok]   ${message}`);
}
function note(message) {
  notes.push(message);
  console.log(`[note] ${message}`);
}
function requireFile(file, label, { minBytes = 0 } = {}) {
  if (!existsSync(file)) {
    fail(`${label} missing: ${rel(file)}`);
    return false;
  }
  const stat = statSync(file);
  if (!stat.isFile()) {
    fail(`${label} is not a file: ${rel(file)}`);
    return false;
  }
  if (minBytes > 0 && stat.size < minBytes) {
    fail(`${label} is too small (${stat.size} bytes): ${rel(file)}`);
    return false;
  }
  ok(`${label} (${sizeMb(stat.size)}): ${rel(file)}`);
  return true;
}

console.log('== 安修卫士 Windows artifact verification ==');
console.log(`platform: ${process.platform}/${process.arch}  version: ${version}`);

/* ------------------------------------------------------------------ */
/* 1. Source build outputs                                             */
/* ------------------------------------------------------------------ */
for (const [file, label] of [
  ['dist/index.html', 'renderer bundle'],
  ['dist-electron/main.cjs', 'Electron main bundle'],
  ['dist-electron/preload.cjs', 'preload bundle'],
  ['dist-electron/vision-worker.cjs', 'vision worker bundle'],
]) {
  requireFile(path.join(root, file), label, { minBytes: 100 });
}
if (existsSync(path.join(root, 'dist/assets'))) {
  const assets = readdirSync(path.join(root, 'dist/assets'));
  if (assets.length === 0) fail('dist/assets is empty; Vite renderer build looks incomplete.');
  else ok(`renderer assets present (${assets.length} file(s) in dist/assets)`);
} else {
  fail('dist/assets directory missing; Vite renderer build looks incomplete.');
}

/* ------------------------------------------------------------------ */
/* 2. The two expected .exe deliverables                               */
/* ------------------------------------------------------------------ */
const expectedExes = [setupName, portableName];
for (const name of expectedExes) {
  const file = path.join(releaseDir, name);
  if (requireFile(file, `deliverable ${name}`, { minBytes: 1024 * 1024 })) {
    const header = readFileSync(file).subarray(0, 2).toString('ascii');
    if (header !== 'MZ') fail(`${name} does not look like a Windows PE executable (header=${JSON.stringify(header)}).`);
  }
}
if (problems.length > 0 && !existsSync(releaseDir)) {
  fail('release/ directory was not created by electron-builder.');
} else if (existsSync(releaseDir)) {
  const listing = readdirSync(releaseDir).filter((n) => n.endsWith('.exe'));
  note(`release/*.exe: ${listing.length > 0 ? listing.join(', ') : '(none)'}`);
}

/* ------------------------------------------------------------------ */
/* 3. Unpacked app layout (asar: false)                                */
/* ------------------------------------------------------------------ */
if (!existsSync(unpackedDir)) {
  fail('release/win-unpacked is missing; cannot verify packaged runtime layout.');
} else {
  const unpackedExes = readdirSync(unpackedDir).filter((n) => n.toLowerCase().endsWith('.exe'));
  const appExeCandidates = unpackedExes.filter((n) => !/^(uninstall|unins|elevate|chrome_crashpad_handler|squirrel)/i.test(n));
  const appExeName =
    appExeCandidates.find((n) => /安修|AutoRepairGuard|auto-repair-guard/i.test(n)) || appExeCandidates[0];
  if (!appExeName) {
    fail(`no application .exe found in release/win-unpacked (found: ${unpackedExes.join(', ') || 'none'}).`);
  } else {
    note(`unpacked application executable: release/win-unpacked/${appExeName}`);
  }

  const resourcesDir = path.join(unpackedDir, 'resources');
  const appDir = path.join(resourcesDir, 'app');
  if (existsSync(path.join(resourcesDir, 'app.asar'))) {
    fail('resources/app.asar exists, but asar: false is required so worker_threads and onnxruntime-node load from plain files.');
  } else {
    ok('resources/app.asar absent (asar: false)');
  }

  const packagedPkgPath = path.join(appDir, 'package.json');
  if (requireFile(packagedPkgPath, 'packaged package.json', { minBytes: 50 })) {
    let packagedPkg = null;
    try {
      packagedPkg = JSON.parse(readFileSync(packagedPkgPath, 'utf8'));
    } catch (error) {
      fail(`packaged package.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (packagedPkg) {
      if (packagedPkg.version !== version) fail(`packaged package.json version ${packagedPkg.version} != root ${version}`);
      const mainRel = packagedPkg.main || 'index.js';
      if (!existsSync(path.join(appDir, mainRel))) fail(`packaged main entry missing: resources/app/${mainRel}`);
      else ok(`packaged main entry present: resources/app/${mainRel}`);
    }
  }

  for (const [file, label] of [
    ['dist/index.html', 'packaged renderer index.html'],
    ['dist-electron/main.cjs', 'packaged Electron main'],
    ['dist-electron/preload.cjs', 'packaged preload'],
    ['dist-electron/vision-worker.cjs', 'packaged vision worker'],
  ]) {
    requireFile(path.join(appDir, file), label, { minBytes: 50 });
  }
  if (!existsSync(path.join(appDir, 'dist', 'assets'))) fail('packaged renderer assets missing: resources/app/dist/assets');
  else ok('packaged renderer assets present');

  const ortDir = path.join(appDir, 'node_modules', 'onnxruntime-node');
  requireFile(path.join(ortDir, 'bin', 'napi-v6', 'win32', 'x64', 'onnxruntime.dll'), 'packaged onnxruntime.dll', {
    minBytes: 1_000_000,
  });
  requireFile(path.join(ortDir, 'bin', 'napi-v6', 'win32', 'x64', 'onnxruntime_binding.node'), 'packaged onnxruntime binding', {
    minBytes: 100_000,
  });
  const nonWindowsOrt = [
    ['bin/napi-v6/linux', 'Linux'],
    ['bin/napi-v6/darwin', 'macOS'],
    ['bin/napi-v6/win32/arm64', 'Windows arm64'],
  ];
  for (const [relative, label] of nonWindowsOrt) {
    if (existsSync(path.join(ortDir, relative))) {
      note(`onnxruntime-node still contains ${label} binaries (${rel(path.join(ortDir, relative))}); build is valid but larger than intended. Check the files exclusions in electron-builder.yml.`);
    }
  }

  const packagedFfmpeg = path.join(appDir, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
  if (requireFile(packagedFfmpeg, 'packaged ffmpeg-static/ffmpeg.exe', { minBytes: 1_000_000 })) {
    const sourceFfmpeg = path.join(root, 'node_modules', 'ffmpeg-static', 'ffmpeg.exe');
    if (existsSync(sourceFfmpeg) && statSync(sourceFfmpeg).size !== statSync(packagedFfmpeg).size) {
      fail('packaged ffmpeg.exe size differs from node_modules/ffmpeg-static/ffmpeg.exe; the copy may be corrupted.');
    }
  }

  /* ------------------------------------------------------------------ */
  /* 4. models/ extraResources                                           */
  /* ------------------------------------------------------------------ */
  const modelFiles = ['coco-yolo11n.onnx', 'pose-yolo11n.onnx', 'ppe-yolo11n.onnx', 'README.md'];
  const packagedModelsDir = path.join(resourcesDir, 'models');
  for (const name of modelFiles) {
    const source = path.join(root, 'models', name);
    const packaged = path.join(packagedModelsDir, name);
    if (!existsSync(source)) {
      fail(`source model missing: models/${name}`);
      continue;
    }
    if (!requireFile(packaged, `packaged models/${name}`, { minBytes: name.endsWith('.onnx') ? 1_000_000 : 1 })) continue;
    const sourceHash = sha256(source);
    const packagedHash = sha256(packaged);
    if (sourceHash !== packagedHash) fail(`packaged models/${name} differs from models/${name} (sha256 mismatch)`);
    else ok(`models/${name} copied byte-identically`);
  }

  /* ------------------------------------------------------------------ */
  /* 5. Runtime probe against the packaged node_modules                  */
  /* ------------------------------------------------------------------ */
  if (problems.length === 0) {
    const probe = `
      const fs = require('node:fs');
      const path = require('node:path');
      const appDir = ${JSON.stringify(appDir)};
      const modelsDir = ${JSON.stringify(packagedModelsDir)};
      (async () => {
        const ffmpeg = require(path.join(appDir, 'node_modules', 'ffmpeg-static'));
        if (typeof ffmpeg !== 'string' || !fs.existsSync(ffmpeg)) throw new Error('packaged ffmpeg-static did not resolve to ffmpeg.exe: ' + ffmpeg);
        console.log('ffmpeg-static ->', path.basename(ffmpeg));
        const ort = require(path.join(appDir, 'node_modules', 'onnxruntime-node'));
        if (!ort.InferenceSession || typeof ort.InferenceSession.create !== 'function') throw new Error('InferenceSession.create unavailable in packaged onnxruntime-node');
        for (const file of ['coco-yolo11n.onnx', 'pose-yolo11n.onnx', 'ppe-yolo11n.onnx']) {
          const session = await ort.InferenceSession.create(path.join(modelsDir, file), { executionProviders: ['cpu'] });
          console.log('loaded', file, 'inputs:', Array.isArray(session.inputNames) ? session.inputNames.join(',') : 'n/a');
          if (typeof session.release === 'function') await session.release();
        }
        console.log('packaged runtime probe OK');
      })().catch((error) => { console.error(error && error.stack ? error.stack : error); process.exit(1); });
    `;
    const result = spawnSync(process.execPath, ['-e', probe], {
      cwd: appDir,
      encoding: 'utf8',
      timeout: 180_000,
      windowsHide: true,
    });
    if (result.error) {
      fail(`packaged runtime probe could not start: ${result.error.message}`);
    } else if (result.status !== 0) {
      fail(`packaged runtime probe failed (exit ${result.status}):\n${(result.stderr || '').trim().split('\n').slice(-12).join('\n')}`);
    } else {
      ok('packaged node_modules probe passed (ffmpeg-static + onnxruntime-node load 3 models)');
      for (const line of (result.stdout || '').trim().split('\n')) console.log(`       ${line}`);
    }
  } else {
    note('packaged runtime probe skipped because earlier checks failed.');
  }
}

/* ------------------------------------------------------------------ */
/* 6. SHA256SUMS.txt                                                   */
/* ------------------------------------------------------------------ */
const checksumPath = path.join(releaseDir, 'SHA256SUMS.txt');
let checksums = [];
const allExesExist = expectedExes.every((name) => existsSync(path.join(releaseDir, name)));
if (allExesExist) {
  checksums = expectedExes.map((name) => ({
    name,
    hash: sha256(path.join(releaseDir, name)),
    size: statSync(path.join(releaseDir, name)).size,
  }));
  const content = checksums.map((item) => `${item.hash}  ${item.name}`).join('\n') + '\n';
  writeFileSync(checksumPath, content, 'utf8');
  ok(`wrote release/SHA256SUMS.txt (${checksums.length} entries)`);
  for (const item of checksums) console.log(`       ${item.hash}  ${item.name}  (${sizeMb(item.size)})`);
} else {
  note('SHA256SUMS.txt not written because expected .exe files are missing.');
}

/* ------------------------------------------------------------------ */
/* Summary + GitHub step summary                                       */
/* ------------------------------------------------------------------ */
console.log('\n== artifact verification summary ==');
for (const message of notes) console.log(`  note: ${message}`);
if (problems.length > 0) {
  console.error(`Verification FAILED with ${problems.length} problem(s):`);
  for (const message of problems) console.error(`  - ${message}`);
  process.exit(1);
}
console.log('Artifact verification PASSED.');

if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    '## 安修卫士 Windows 构建产物',
    '',
    '| 文件 | 大小 | SHA256 |',
    '| --- | ---: | --- |',
    ...checksums.map((item) => `| \`${item.name}\` | ${sizeMb(item.size)} | \`${item.hash}\` |`),
    '',
    `- Electron 应用目录：\`release/win-unpacked/\`（asar: false）`,
    `- 模型：\`resources/models/*.onnx\` + \`README.md\``,
    `- 打包校验：通过（onnxruntime-node win32-x64、ffmpeg-static、3 个 ONNX 模型加载验证）`,
    '',
  ];
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n'), 'utf8');
  } catch (error) {
    note(`could not append to GITHUB_STEP_SUMMARY: ${error instanceof Error ? error.message : String(error)}`);
  }
}
