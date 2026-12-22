#!/usr/bin/env node
/**
 * 安修卫士 — 视觉推理样例检查
 *
 * 用 esbuild 将 src/vision/check.ts 临时打包为 CJS（onnxruntime-node 保持 external），
 * 在 Node 中运行三个 ONNX 模型并打印样例检测摘要。无需构建整个应用，也无需 Electron。
 *
 * 用法:
 *   node scripts/vision-check.mjs
 *   npm run vision:check
 *   node scripts/vision-check.mjs --sample tests/fixtures/sample-ppe.jpg --model-dir models
 *
 * 退出码: 0 = 通过；1 = 检查失败/运行错误。
 */
import { build } from 'esbuild';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function readArg(name) {
  const prefix = `--${name}=`;
  const inline = args.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = args.indexOf(`--${name}`);
  if (index >= 0) {
    const value = args[index + 1];
    if (value && !value.startsWith('--')) return value;
  }
  return undefined;
}

const samplePath = resolve(repoRoot, readArg('sample') ?? 'tests/fixtures/sample-ppe.jpg');
const modelDir = resolve(repoRoot, readArg('model-dir') ?? 'models');

if (!existsSync(samplePath)) {
  console.error(`样例图不存在: ${samplePath}`);
  process.exit(1);
}
for (const name of ['coco-yolo11n.onnx', 'ppe-yolo11n.onnx', 'pose-yolo11n.onnx']) {
  if (!existsSync(join(modelDir, name))) {
    console.error(`模型文件缺失: ${join(modelDir, name)}`);
    process.exit(1);
  }
}

const cacheRoot = join(repoRoot, 'node_modules', '.cache');
mkdirSync(cacheRoot, { recursive: true });
const tempDir = mkdtempSync(join(cacheRoot, 'vision-check-'));
const bundlePath = join(tempDir, 'check.cjs');
const requireFromRepo = createRequire(import.meta.url);

try {
  await build({
    entryPoints: [join(repoRoot, 'src', 'vision', 'check.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: bundlePath,
    external: ['onnxruntime-node'],
    logLevel: 'silent',
  });

  const { runVisionCheck } = requireFromRepo(bundlePath);
  const started = performance.now();
  const report = await runVisionCheck({ samplePath, modelDir });
  const elapsed = performance.now() - started;

  console.log(report.lines.join('\n'));
  console.log(`端到端耗时(含模型加载): ${elapsed.toFixed(1)}ms`);

  const ppeLabels = new Set(
    report.result.detections.filter((d) => d.model === 'ppe').map((d) => d.label),
  );
  const passed =
    ppeLabels.has('person') &&
    ppeLabels.has('hat') &&
    ppeLabels.has('vest') &&
    report.result.poses.length >= 1;
  if (!passed) {
    console.error('样例检查未通过：需要 ppe person/hat/vest 各 >= 1 且 pose >= 1。');
    process.exitCode = 1;
  }
} catch (error) {
  console.error('视觉检查失败:', error);
  process.exitCode = 1;
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
