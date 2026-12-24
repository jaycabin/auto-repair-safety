/**
 * 安修卫士 — 视觉推理样例检查（供 scripts/vision-check.mjs 使用）
 *
 * 对样例图实跑三个 ONNX 模型，返回结构化结果与可直接打印的中文摘要。
 * 不依赖 Electron；由脚本用 esbuild 临时打包后执行。
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RawDetection, RawPose, VisionFrameResult } from '../shared/types';
import { VisionEngine } from './engine';
import { PPE_CLASS_NAMES } from './yolo';

export interface VisionCheckOptions {
  /** 样例 JPEG 路径，默认 tests/fixtures/sample-ppe.jpg（相对 cwd）。 */
  samplePath?: string;
  /** 模型目录，默认 models（相对 cwd）。 */
  modelDir?: string;
}

export interface VisionCheckReport {
  samplePath: string;
  modelDir: string;
  result: VisionFrameResult;
  counts: {
    coco: Record<string, number>;
    ppe: Record<string, number>;
    heuristic: Record<string, number>;
    poses: number;
  };
  /** 可直接 console.log 的中文摘要（已含样例/检出/耗时）。 */
  lines: string[];
}

function formatBox(detection: RawDetection | RawPose): string {
  const { x, y, w, h } = detection.box;
  return `(${x.toFixed(3)}, ${y.toFixed(3)}, ${w.toFixed(3)}, ${h.toFixed(3)})`;
}

function formatLabel(label: string): string {
  return `  ${label.padEnd(12)}`;
}

function poseLine(pose: RawPose, index: number): string {
  const visible = pose.keypoints.filter((keypoint) => keypoint.score >= 0.5).length;
  return `  #${String(index + 1).padEnd(3)} score=${pose.score.toFixed(3)}  box=${formatBox(pose)}  keypoints=${pose.keypoints.length} (visible>=0.5: ${visible})`;
}

/**
 * 运行样例检查。返回完整结果与摘要行；不打印、不修改全局状态。
 */
export async function runVisionCheck(options: VisionCheckOptions = {}): Promise<VisionCheckReport> {
  const samplePath = resolve(options.samplePath ?? 'tests/fixtures/sample-ppe.jpg');
  const modelDir = resolve(options.modelDir ?? 'models');
  const jpeg = readFileSync(samplePath);
  const engine = await VisionEngine.create({ modelDir });
  try {
    const result = await engine.analyzeJpeg(jpeg);

    const counts: VisionCheckReport['counts'] = {
      coco: { person: 0, 'cell phone': 0, car: 0, motorcycle: 0, bus: 0, truck: 0 },
      ppe: Object.fromEntries(PPE_CLASS_NAMES.map((name) => [name, 0])) as Record<string, number>,
      heuristic: {},
      poses: result.poses.length,
    };
    for (const detection of result.detections) {
      if (detection.model === 'coco') counts.coco[detection.label] = (counts.coco[detection.label] ?? 0) + 1;
      else if (detection.model === 'ppe') counts.ppe[detection.label] = (counts.ppe[detection.label] ?? 0) + 1;
      else counts.heuristic[detection.label] = (counts.heuristic[detection.label] ?? 0) + 1;
    }

    const coco = result.detections.filter((detection) => detection.model === 'coco');
    const ppe = result.detections.filter((detection) => detection.model === 'ppe');
    const lines: string[] = [];
    lines.push('安修卫士 — 视觉推理样例检查 (ONNX Runtime CPU)');
    lines.push(`样例: ${samplePath}`);
    lines.push(`模型目录: ${modelDir}`);
    lines.push(`图像: ${result.width}x${result.height}`);
    lines.push(
      `检出: coco ${coco.length} (${Object.entries(counts.coco)
        .map(([label, count]) => `${label} ${count}`)
        .join(', ')}) | ppe ${ppe.length} (${Object.entries(counts.ppe)
        .map(([label, count]) => `${label} ${count}`)
        .join(', ')}) | pose ${counts.poses}`,
    );

    lines.push('');
    lines.push('[coco] 保留 person / cell phone / car / motorcycle / bus / truck：');
    if (coco.length === 0) lines.push('  (无)');
    for (const detection of coco) {
      lines.push(
        `${formatLabel(detection.label)}score=${detection.score.toFixed(3)}  box=${formatBox(detection)}`,
      );
    }

    lines.push('');
    lines.push('[ppe] 5 类全部输出：');
    if (ppe.length === 0) lines.push('  (无)');
    for (const detection of ppe) {
      lines.push(
        `${formatLabel(detection.label)}score=${detection.score.toFixed(3)}  box=${formatBox(detection)}`,
      );
    }

    lines.push('');
    lines.push('[pose] 17 关键点，box 与关键点归一化 0..1：');
    if (result.poses.length === 0) lines.push('  (无)');
    for (let index = 0; index < result.poses.length; index++) {
      lines.push(poseLine(result.poses[index], index));
    }

    lines.push('');
    lines.push(
      `耗时: preprocess ${result.timings.preprocessMs.toFixed(1)}ms | detect ${result.timings.detectMs.toFixed(1)}ms | pose ${result.timings.poseMs.toFixed(1)}ms | total ${result.timings.totalMs.toFixed(1)}ms`,
    );

    const ppeLabels = new Set(ppe.map((detection) => detection.label));
    const checks: Array<[string, boolean]> = [
      ['ppe person >= 1', ppeLabels.has('person')],
      ['ppe hat >= 1', ppeLabels.has('hat')],
      ['ppe vest >= 1', ppeLabels.has('vest')],
      ['pose >= 1', result.poses.length >= 1],
    ];
    lines.push(
      `验收断言: ${checks.map(([name, pass]) => `${pass ? 'PASS' : 'FAIL'} ${name}`).join(' | ')}`,
    );

    return { samplePath, modelDir, result, counts, lines };
  } finally {
    await engine.dispose();
  }
}
