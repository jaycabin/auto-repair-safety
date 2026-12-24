/**
 * 安修卫士 — 扩展规则启发式阈值常量（worker 与 analyzer 共用，避免两处漂移）。
 *
 * 这里只放与像素/关键点判定相关的阈值；全局分数门限 THRESHOLDS.heuristic 在
 * shared/defaults.ts（按灵敏度分档），由分析器应用。
 * 所有阈值均为保守取值：公开模型未在汽修现场训练/验证，启发式结果仅作提示，需现场核实。
 */

/** 关键点可见性下限（与 analyzer 的 KP_MIN 保持一致）。 */
export const HEURISTIC_KP_MIN = 0.35;

/**
 * 分析器对 goggles/gloves/mask 做“缺失兜底”所需的最小人物框高度（归一化）。
 * 低于该高度或面部/手部关键点不可见时保持 unknown，不凭“没有证据”判缺失。
 * 注意：worker 仍可为 0.1..0.15 的人物输出明确证据（正/负向），分析器会采信证据。
 */
export const PPE_HEURISTIC_MIN_PERSON_HEIGHT = 0.15;

/** 面部宽度（像素）下限：低于该值不输出护目镜/口罩证据。 */
export const MIN_FACE_WIDTH_PX = 10;
/** 局部采样区域边长下限（像素）。 */
export const MIN_FACE_REGION_PX = 5;
/** 手部采样区域边长下限（像素）。 */
export const MIN_HAND_REGION_PX = 6;
/** 局部采样区域最少像素数。 */
export const MIN_FACE_REGION_PIXELS = 25;
export const MIN_HAND_REGION_PIXELS = 36;

/**
 * 局部“非肤色覆盖率”判定阈值：
 * - coverage >= coveragePositive → 正证据（已佩戴）；
 * - coverage <= coverageNegative → 负证据（明确未佩戴）；
 * - 两者之间 → 证据不足，不输出（由分析器按可见性兜底为 missing 或保持 unknown）。
 */
export const PPE_COVERAGE_POSITIVE = 0.55;
export const PPE_COVERAGE_NEGATIVE = 0.35;

/** 对外暴露的启发式阈值快照（报告/测试用）。 */
export const HEURISTIC_THRESHOLDS = {
  kpMin: HEURISTIC_KP_MIN,
  ppeMinPersonHeight: PPE_HEURISTIC_MIN_PERSON_HEIGHT,
  minFaceWidthPx: MIN_FACE_WIDTH_PX,
  minFaceRegionPx: MIN_FACE_REGION_PX,
  minHandRegionPx: MIN_HAND_REGION_PX,
  minFaceRegionPixels: MIN_FACE_REGION_PIXELS,
  minHandRegionPixels: MIN_HAND_REGION_PIXELS,
  coveragePositive: PPE_COVERAGE_POSITIVE,
  coverageNegative: PPE_COVERAGE_NEGATIVE,
} as const;
