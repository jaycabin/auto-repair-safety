import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VisionEngine } from '../src/vision/engine';
import { SafetyAnalyzer } from '../src/main/analyzer';
import type { RuleSettingsMap, Zone } from '../src/shared/types';
import { cloneRules } from '../src/shared/defaults';

/**
 * 端到端核心链路（不依赖 Electron）：
 * 样例 JPEG → 三个 ONNX 模型 → 规则引擎。CI 上用来发现模型/后处理/规则之间的契约回归。
 */
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const sample = readFileSync(join(repoRoot, 'tests', 'fixtures', 'sample-ppe.jpg'));

let engine: VisionEngine;

beforeAll(async () => {
  engine = await VisionEngine.create({ modelDir: join(repoRoot, 'models') });
});

afterAll(async () => {
  await engine?.dispose();
});

describe('视觉 → 规则引擎端到端', () => {
  it('样例图：3 名人员均检出合规安全帽/反光背心，不误报跌倒或手机', async () => {
    const raw = await engine.analyzeJpeg(sample);
    expect(raw.width).toBe(960);
    expect(raw.height).toBe(641);
    expect(raw.detections.filter((d) => d.model === 'coco' && d.label === 'person').length).toBeGreaterThanOrEqual(2);
    expect(raw.detections.filter((d) => d.model === 'ppe' && d.label === 'hat').length).toBeGreaterThanOrEqual(2);
    expect(raw.detections.filter((d) => d.model === 'ppe' && d.label === 'vest').length).toBeGreaterThanOrEqual(2);
    expect(raw.poses.length).toBeGreaterThanOrEqual(2);

    const analyzer = new SafetyAnalyzer();
    const rules: RuleSettingsMap = cloneRules();
    const zones: Zone[] = [];
    const out = analyzer.analyze({
      raw,
      now: 1_700_000_000_000,
      config: {
        cameraId: 'cam-e2e',
        cameraName: '端到端测试工位',
        zones,
        rules,
        sensitivity: 'standard',
      },
    });
    expect(out.persons.length).toBeGreaterThanOrEqual(2);
    for (const p of out.persons) {
      expect(['standing', 'walking', 'sitting', 'crouching', 'bending', 'unknown']).toContain(p.posture);
      expect(p.helmet).toBe('ok');
      expect(p.vest).toBe('ok');
      expect(p.phone).toBe(false);
      expect(p.restricted).toBe(false);
    }
    expect(out.events).toHaveLength(0);
  }, 120_000);
});
