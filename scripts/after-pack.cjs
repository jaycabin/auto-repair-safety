/*
 * electron-builder afterPack hook: keep only the target Linux architecture's
 * onnxruntime-node native payload.
 *
 * electron-builder file patterns cannot depend on the target architecture.
 * linux.files therefore packs both Linux prebuilds (x64 + arm64) and this hook
 * removes the non-target one after packing. Windows keeps its own pruning in
 * win.files and returns immediately here. asar is disabled, so the payload
 * lives at resources/app/node_modules/... and can be pruned in place before
 * the .deb / AppImage targets are assembled.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// builder-util Arch enum (numeric in electron-builder hook contexts).
const ARCH_NAME = { 1: 'x64', 3: 'arm64' };

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'linux') return;

  const targetArch = ARCH_NAME[context.arch];
  if (!targetArch) {
    throw new Error(`[afterPack] unsupported Linux target arch id: ${context.arch}`);
  }

  const linuxDir = path.join(
    context.appOutDir,
    'resources',
    'app',
    'node_modules',
    'onnxruntime-node',
    'bin',
    'napi-v6',
    'linux',
  );
  const required = ['libonnxruntime.so.1', 'onnxruntime_binding.node'];
  for (const file of required) {
    const target = path.join(linuxDir, targetArch, file);
    if (!fs.existsSync(target)) {
      throw new Error(`[afterPack] missing onnxruntime-node ${targetArch} payload: ${target}`);
    }
  }

  const removed = [];
  for (const entry of fs.readdirSync(linuxDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === targetArch) continue;
    fs.rmSync(path.join(linuxDir, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }

  console.log(
    `  • afterPack onnxruntime-node Linux payload: kept ${targetArch}` +
      (removed.length ? `, removed ${removed.join(', ')}` : ''),
  );
};
