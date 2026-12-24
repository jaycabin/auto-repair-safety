/**
 * T5 独立验收补充测试（v1.2）：跨模块契约与发布一致性。
 *
 * 这些断言不复用 T1–T4 的实现细节，而是从“已批计划 + 交付契约”出发，
 * 交叉检查共享默认值、detect → sceneBoxes、导出通道接线、前端场景事件展示、
 * 标注录制尺寸/命名约定与发布版本，避免单模块测试全绿但集成契约漂移。
 *
 * 仅新增测试文件；不修改任何功能源码。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_VERSION,
  DEFAULT_OCCUPANCY_LIMIT,
  DEFAULT_VEHICLE_PROXIMITY,
  EXTENDED_RULE_KEYS,
  RULE_META,
  SCENE_RULE_KEYS,
  THRESHOLDS,
  createDefaultConfig,
  isRuleSupportedByProfile,
  normalizeConfig,
} from '../src/shared/defaults';
import type { AppConfig, EventRecord, RawDetection } from '../src/shared/types';
import { AnnotatedExportError, ensureMp4Extension, normalizeAnnotatedVideoBuffer, sanitizeAnnotatedVideoName } from '../src/main/annotatedExport';
import { buildSceneBoxes } from '../src/main/sceneBoxes';
import { annotationCanvasSize, defaultAnnotatedVideoName, pickWebmMimeType } from '../src/renderer/lib/annotationRecorder';
import { eventMetaFacts, eventTrackTag } from '../src/renderer/lib/overlayModel';

const ROOT = process.cwd();
const readRepoFile = (relativePath: string): string => readFileSync(join(ROOT, relativePath), 'utf8');

const BOX = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

describe('T5 独立验收 — 发布与跨模块契约', () => {
  it('发布版本 1.2.0 与 package.json、v1.2 计划/README 验收入口一致', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as { version?: string };
    expect(APP_VERSION).toBe('1.2.0');
    expect(pkg.version).toBe(APP_VERSION);
    const readme = readRepoFile('README.md');
    const plan = readRepoFile('docs/功能扩展-v1.2.md');
    expect(plan).toContain('v1.2 验收报告');
    expect(readme).toContain('v1.2 验收报告');
    expect(plan).toContain('护目镜、防护手套、口罩、人数超限、车辆接近人员、火焰、烟雾');
  });

  it('标注视频导出通道在 preload / main / 审计 / 前端标签之间保持一致', () => {
    const preload = readRepoFile('src/main/preload.ts');
    const main = readRepoFile('src/main/main.ts');
    const livePage = readRepoFile('src/renderer/pages/LivePage.tsx');
    const security = readRepoFile('src/renderer/components/settings/SecurityPanel.tsx');
    expect(preload).toContain('exportAnnotatedVideo');
    expect(preload).toContain("ipcRenderer.invoke('video:export-annotated'");
    expect(main).toMatch(/ipcMain\.handle\(\s*'video:export-annotated'/);
    expect(main).toContain("'annotated_video_exported'");
    expect(livePage).toContain('export-annotated-video');
    expect(security).toContain("annotated_video_exported: '导出标注视频'");
  });

  it('7 条扩展规则的引擎/作用域/实验性/档位矩阵与默认参数符合已批计划', () => {
    expect(EXTENDED_RULE_KEYS).toEqual(['goggles', 'gloves', 'mask', 'occupancy', 'vehicle', 'fire', 'smoke']);
    expect(SCENE_RULE_KEYS).toEqual(['occupancy', 'fire', 'smoke']);
    const expected: Record<string, { engine: string; scope: string }> = {
      goggles: { engine: 'heuristic', scope: 'person' },
      gloves: { engine: 'heuristic', scope: 'person' },
      mask: { engine: 'heuristic', scope: 'person' },
      occupancy: { engine: 'rule', scope: 'scene' },
      vehicle: { engine: 'model', scope: 'person' },
      fire: { engine: 'heuristic', scope: 'scene' },
      smoke: { engine: 'heuristic', scope: 'scene' },
    };
    for (const [key, meta] of Object.entries(expected)) {
      expect(RULE_META[key as keyof typeof RULE_META]).toMatchObject({ ...meta, experimental: true });
    }

    const config = createDefaultConfig();
    const rules = config.cameras[0].rules;
    for (const key of EXTENDED_RULE_KEYS) expect(rules[key].enabled).toBe(false);
    expect(rules.occupancy.params?.limit).toBe(DEFAULT_OCCUPANCY_LIMIT);
    expect(rules.vehicle.params?.proximity).toBe(DEFAULT_VEHICLE_PROXIMITY);

    for (const profile of ['standard', 'behavior'] as const) {
      for (const key of EXTENDED_RULE_KEYS) expect(isRuleSupportedByProfile(profile, key)).toBe(true);
    }
    for (const key of ['goggles', 'gloves', 'mask'] as const) {
      expect(isRuleSupportedByProfile('lite', key)).toBe(false);
    }
    for (const key of ['occupancy', 'vehicle', 'fire', 'smoke'] as const) {
      expect(isRuleSupportedByProfile('lite', key)).toBe(true);
    }

    expect(THRESHOLDS.low.vehicle).toBe(0.5);
    expect(THRESHOLDS.standard.vehicle).toBe(0.4);
    expect(THRESHOLDS.high.vehicle).toBe(0.3);
    expect(THRESHOLDS.low.heuristic).toBe(0.65);
    expect(THRESHOLDS.standard.heuristic).toBe(0.55);
    expect(THRESHOLDS.high.heuristic).toBe(0.45);
  });

  it('旧配置归一化：补齐 7 条扩展规则默认值并保留 schedule；参数越界被夹取', () => {
    const legacy = {
      version: 2,
      activeCameraId: 'cam-legacy',
      cameras: [
        {
          id: 'cam-legacy',
          name: '旧配置工位',
          zones: [],
          rules: {
            helmet: {
              enabled: true,
              confirmSec: 2,
              cooldownSec: 60,
              schedule: [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }],
            },
            occupancy: { enabled: true, confirmSec: 2, cooldownSec: 60, params: { limit: 999 } },
            vehicle: { enabled: true, confirmSec: 1, cooldownSec: 45, params: { proximity: 0.9 } },
          },
        },
      ],
    };
    const normalized = normalizeConfig(legacy as unknown as AppConfig);
    expect(normalized.version).toBe(2);
    const rules = normalized.cameras[0].rules;
    expect(rules.helmet.schedule).toEqual([{ days: [1, 2, 3, 4, 5], start: '08:00', end: '18:00' }]);
    for (const key of EXTENDED_RULE_KEYS) {
      if (key === 'occupancy' || key === 'vehicle') continue;
      expect(rules[key].enabled).toBe(false);
    }
    expect(rules.occupancy.params?.limit).toBe(50);
    expect(rules.vehicle.params?.proximity).toBe(0.3);
  });

  it('detect → sceneBoxes：默认关闭不产生框；启用且达阈值才透传，保留原始 label/score/box', () => {
    const detections: RawDetection[] = [
      { model: 'coco', label: 'car', score: 0.9, box: { ...BOX } },
      { model: 'heuristic', label: 'fire', score: 0.9, box: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } },
      { model: 'heuristic', label: 'smoke', score: 0.9, box: { x: 0.2, y: 0.2, w: 0.1, h: 0.1 } },
      { model: 'heuristic', label: 'nogoggles', score: 0.99, box: { ...BOX } },
    ];
    const config = createDefaultConfig();
    const rules = config.cameras[0].rules;
    expect(buildSceneBoxes(detections, { rules, sensitivity: 'standard', modelProfile: 'standard' })).toEqual([]);

    const enabled = {
      ...rules,
      vehicle: { ...rules.vehicle, enabled: true },
      fire: { ...rules.fire, enabled: true },
      smoke: { ...rules.smoke, enabled: true },
    };
    const boxes = buildSceneBoxes(detections, { rules: enabled, sensitivity: 'standard', modelProfile: 'standard' });
    expect(boxes.map((item) => item.kind)).toEqual(['vehicle', 'fire', 'smoke']);
    expect(boxes.map((item) => item.label)).toEqual(['car', 'fire', 'smoke']);
    expect(boxes[0].score).toBe(0.9);
    expect(boxes[0].box).toEqual(BOX);
    expect(boxes[0].box).not.toBe(detections[0].box);

    const below = buildSceneBoxes(
      [{ model: 'heuristic', label: 'fire', score: THRESHOLDS.standard.heuristic - 0.0001, box: { ...BOX } }],
      { rules: enabled, sensitivity: 'standard', modelProfile: 'standard' },
    );
    expect(below).toEqual([]);
  });

  it('标注导出输入校验/文件名清理/扩展名兜底符合约定', () => {
    const webm = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]);
    const fromUint8 = normalizeAnnotatedVideoBuffer(webm);
    expect(fromUint8.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    expect(normalizeAnnotatedVideoBuffer(webm.buffer)).toBeInstanceOf(Buffer);
    expect(() => normalizeAnnotatedVideoBuffer(Uint8Array.from([1, 2, 3, 4]))).toThrow(AnnotatedExportError);
    expect(() => normalizeAnnotatedVideoBuffer(webm, { maxBytes: 4 })).toThrow(/上限|MB|字节/);
    expect(() => normalizeAnnotatedVideoBuffer('not-a-buffer')).toThrow(AnnotatedExportError);

    expect(sanitizeAnnotatedVideoName('CON.webm')).toBe('_CON.mp4');
    expect(sanitizeAnnotatedVideoName('../..\\bad:name?.webm')).toBe('bad_name_.mp4');
    expect(sanitizeAnnotatedVideoName('')).toBe('标注视频.mp4');
    expect(ensureMp4Extension('D:/exports/标注视频')).toBe('D:/exports/标注视频.mp4');
    expect(ensureMp4Extension('D:/exports/out.MP4')).toBe('D:/exports/out.MP4');
    expect(ensureMp4Extension('D:/exports/out.')).toBe('D:/exports/out.mp4');
  });

  it('渲染层录制约定：画布上限 640、偶数、VP8 优先、默认文件名可读且为 .mp4', () => {
    expect(annotationCanvasSize({ width: 1280, height: 720 })).toEqual({ width: 640, height: 360 });
    expect(annotationCanvasSize({ width: 1920, height: 1080 })).toEqual({ width: 640, height: 360 });
    expect(annotationCanvasSize({ width: 1000, height: 1000 })).toEqual({ width: 640, height: 640 });
    expect(annotationCanvasSize({ width: 300, height: 200 })).toEqual({ width: 300, height: 200 });
    const odd = annotationCanvasSize({ width: 333, height: 111 });
    expect(odd.width % 2).toBe(0);
    expect(odd.height % 2).toBe(0);
    expect(annotationCanvasSize({ width: Number.NaN, height: 0 })).toEqual({ width: 640, height: 360 });

    expect(pickWebmMimeType(() => true)).toBe('video/webm;codecs=vp8');
    expect(pickWebmMimeType((mime) => mime === 'video/webm')).toBe('video/webm');
    expect(pickWebmMimeType(() => false)).toBeNull();

    const stem = defaultAnnotatedVideoName('1 号工位', Date.UTC(2026, 11, 23, 12, 0, 0));
    expect(stem).toMatch(/^安修卫士-标注视频-1 号工位-\d{8}-\d{6}\.mp4$/);
    // 默认名只是保存对话框的建议名；主进程还会再次清理（见 sanitizeAnnotatedVideoName 断言）
    expect(defaultAnnotatedVideoName('', Date.UTC(2026, 0, 2, 3, 4, 5))).toMatch(/^安修卫士-标注视频-工位-\d{8}-\d{6}\.mp4$/);
  });

  it('场景级事件在事件中心/证据字段中不绑定人员编号，扩展证据可读', () => {
    const occupancy: Pick<EventRecord, 'type' | 'trackId' | 'meta'> = {
      type: 'occupancy',
      meta: { count: 3, limit: 1, trackIds: [1, 2, 3] },
    };
    expect(eventTrackTag(occupancy)).toBeNull();
    const facts = eventMetaFacts(occupancy);
    expect(facts.map((fact) => fact.label)).toEqual(expect.arrayContaining(['当前人数', '人数上限', '画面人员']));
    expect(facts.find((fact) => fact.label === '当前人数')?.value).toBe('3 人');

    // 历史/异常数据即使误带 trackId，场景规则仍不显示人员编号
    expect(eventTrackTag({ type: 'fire', trackId: 7 })).toBeNull();
    expect(eventTrackTag({ type: 'smoke', trackId: 7 })).toBeNull();
    expect(eventTrackTag({ type: 'vehicle', trackId: 7 })).toBe('人员 #7');
    expect(eventTrackTag({ type: 'goggles', trackId: 2 })).toBe('人员 #2');

    const vehicleFacts = eventMetaFacts({
      type: 'vehicle',
      meta: { vehicleType: 'car', gap: 0.05, proximity: 0.06, speed: 0.12, vehicleTrackId: 4 },
    });
    expect(vehicleFacts.map((fact) => fact.label)).toEqual(
      expect.arrayContaining(['车辆类型', '近似框间距', '接近阈值', '车辆估速', '车辆轨迹']),
    );
    expect(vehicleFacts.find((fact) => fact.label === '车辆类型')?.value).toBe('轿车');
  });
});
