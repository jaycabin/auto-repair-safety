import { useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  CircleAlert,
  Crosshair,
  Info,
  MapPin,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  DEFAULT_GENERAL,
  DEFAULT_RULES,
  RULE_KEYS,
  RULE_META,
  SENSITIVITY_LABELS,
  THRESHOLDS,
  cloneRules,
} from '../../shared/defaults';
import type {
  AppConfig,
  CameraProfile,
  GeneralSettings,
  RuleKey,
  RuleSettingsMap,
  Sensitivity,
  Zone,
} from '../../shared/types';
import type { ToastKind } from '../appTypes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  EmptyState,
  PageHeader,
  RULE_ICON,
  SeverityBadge,
  Spinner,
  Toggle,
  ZoneKindBadge,
} from '../components/ui';
import { clamp, friendlyError } from '../lib/format';

interface RuleDraft {
  enabled: boolean;
  confirmSec: string;
  cooldownSec: string;
}

type RuleDraftMap = Record<RuleKey, RuleDraft>;

function toRuleDrafts(rules: RuleSettingsMap): RuleDraftMap {
  const out = {} as RuleDraftMap;
  for (const key of RULE_KEYS) {
    out[key] = {
      enabled: rules[key].enabled,
      confirmSec: String(rules[key].confirmSec),
      cooldownSec: String(rules[key].cooldownSec),
    };
  }
  return out;
}

function numeric(raw: string): number {
  const value = Number(raw);
  return Number.isFinite(value) ? value : Number.NaN;
}

/** 规范化规则草稿；无效或为空的值回退到当前已保存配置 */
function sanitizeRules(drafts: RuleDraftMap, saved: RuleSettingsMap): RuleSettingsMap {
  const out = cloneRules(saved);
  for (const key of RULE_KEYS) {
    const draft = drafts[key];
    const confirmRaw = numeric(draft.confirmSec);
    const cooldownRaw = numeric(draft.cooldownSec);
    out[key] = {
      enabled: draft.enabled,
      confirmSec:
        Number.isFinite(confirmRaw) && draft.confirmSec.trim() !== ''
          ? Math.round(clamp(confirmRaw, 0.2, 15) * 10) / 10
          : saved[key].confirmSec,
      cooldownSec:
        Number.isFinite(cooldownRaw) && draft.cooldownSec.trim() !== ''
          ? Math.round(clamp(cooldownRaw, 1, 600))
          : saved[key].cooldownSec,
    };
  }
  return out;
}

function rulesEqual(drafts: RuleDraftMap, saved: RuleSettingsMap): boolean {
  for (const key of RULE_KEYS) {
    const draft = drafts[key];
    const target = saved[key];
    if (draft.enabled !== target.enabled) return false;
    const confirmRaw = numeric(draft.confirmSec);
    if (!Number.isFinite(confirmRaw) || confirmRaw !== target.confirmSec) return false;
    const cooldownRaw = numeric(draft.cooldownSec);
    if (!Number.isFinite(cooldownRaw) || cooldownRaw !== target.cooldownSec) return false;
  }
  return true;
}

function generalEqual(a: GeneralSettings, b: GeneralSettings): boolean {
  return (
    a.analysisFps === b.analysisFps &&
    a.sensitivity === b.sensitivity &&
    a.audioEnabled === b.audioEnabled &&
    a.speechEnabled === b.speechEnabled &&
    a.showSkeleton === b.showSkeleton
  );
}

export interface RulesPageProps {
  config: AppConfig;
  camera: CameraProfile;
  isDemo: boolean;
  liveReady: boolean;
  notify: (kind: ToastKind, message: string) => void;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  saveZones: (zones: Zone[]) => Promise<AppConfig>;
  onEditZones: () => void;
}

const SENSITIVITY_OPTIONS: Sensitivity[] = ['low', 'standard', 'high'];

export function RulesPage({
  config,
  camera,
  isDemo,
  liveReady,
  notify,
  saveConfig,
  saveZones,
  onEditZones,
}: RulesPageProps) {
  const [draftRules, setDraftRules] = useState<RuleDraftMap>(() => toRuleDrafts(camera.rules));
  const [draftGeneral, setDraftGeneral] = useState<GeneralSettings>({ ...config.general });
  const [saving, setSaving] = useState(false);
  const [zoneBusyId, setZoneBusyId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Zone | null>(null);
  const [deletingZone, setDeletingZone] = useState(false);
  const [activeTab, setActiveTab] = useState<'rules' | 'zones'>('rules');

  const rulesSignature = RULE_KEYS.map(
    (key) =>
      `${key}:${camera.rules[key].enabled}:${camera.rules[key].confirmSec}:${camera.rules[key].cooldownSec}`,
  ).join('|');
  const generalSignature = [
    config.general.analysisFps,
    config.general.sensitivity,
    config.general.audioEnabled,
    config.general.speechEnabled,
    config.general.showSkeleton,
  ].join('|');

  /* 外部配置（保存/其他页面修改）变化时同步草稿；仅区域变化不会重置规则草稿 */
  useEffect(() => {
    setDraftRules(toRuleDrafts(camera.rules));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulesSignature]);

  useEffect(() => {
    setDraftGeneral({ ...config.general });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generalSignature]);

  const rulesEqualNow = useMemo(() => rulesEqual(draftRules, camera.rules), [draftRules, camera.rules]);
  const generalEqualNow = useMemo(
    () => generalEqual(draftGeneral, config.general),
    [draftGeneral, config.general],
  );
  const dirty = !rulesEqualNow || !generalEqualNow;

  const updateRuleDraft = (key: RuleKey, patch: Partial<RuleDraft>) => {
    setDraftRules((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
  };

  const handleRuleNumberChange = (key: RuleKey, field: 'confirmSec' | 'cooldownSec', raw: string) => {
    // 允许输入过程中出现空串或末尾小数点，保存/失焦时再规范化
    if (!/^\d*\.?\d*$/.test(raw)) return;
    updateRuleDraft(key, { [field]: raw } as Partial<RuleDraft>);
  };

  const handleRuleNumberBlur = (key: RuleKey, field: 'confirmSec' | 'cooldownSec') => {
    setDraftRules((prev) => {
      const draft = prev[key];
      const raw = draft[field];
      const value = numeric(raw);
      if (!Number.isFinite(value) || raw.trim() === '') {
        return {
          ...prev,
          [key]: { ...draft, [field]: String(camera.rules[key][field]) },
        };
      }
      const normalized =
        field === 'confirmSec'
          ? Math.round(clamp(value, 0.2, 15) * 10) / 10
          : Math.round(clamp(value, 1, 600));
      return { ...prev, [key]: { ...draft, [field]: String(normalized) } };
    });
  };

  const handleResetDefaults = () => {
    setDraftRules(toRuleDrafts({ ...cloneRules(DEFAULT_RULES) }));
    setDraftGeneral({ ...DEFAULT_GENERAL });
    notify('info', '已恢复默认规则与通用设置，请点击「保存配置」后生效。');
  };

  const handleSave = async () => {
    if (saving || zoneBusyId) return;
    setSaving(true);
    try {
      const sanitizedRules = sanitizeRules(draftRules, camera.rules);
      const sanitizedGeneral: GeneralSettings = {
        ...draftGeneral,
        analysisFps: Math.round(clamp(Number.isFinite(draftGeneral.analysisFps) ? draftGeneral.analysisFps : 3, 1, 8)),
        sensitivity: SENSITIVITY_OPTIONS.includes(draftGeneral.sensitivity)
          ? draftGeneral.sensitivity
          : 'standard',
      };
      const next: AppConfig = {
        ...config,
        cameras: config.cameras.map((item) =>
          item.id === camera.id ? { ...item, rules: sanitizedRules } : item,
        ),
        general: sanitizedGeneral,
      };
      const saved = await saveConfig(next);
      const savedCamera = saved.cameras.find((item) => item.id === camera.id) ?? saved.cameras[0];
      if (savedCamera) setDraftRules(toRuleDrafts(savedCamera.rules));
      setDraftGeneral({ ...saved.general });
      notify('success', '规则与通用设置已保存，并对实时画面立即生效。');
    } catch (error) {
      notify('error', `保存配置失败：${friendlyError(error)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleZone = async (zone: Zone, enabled: boolean) => {
    if (zoneBusyId || saving) return;
    setZoneBusyId(zone.id);
    try {
      await saveZones(camera.zones.map((item) => (item.id === zone.id ? { ...item, enabled } : item)));
      notify('success', `区域「${zone.name}」已${enabled ? '启用' : '停用'}。`);
    } catch (error) {
      notify('error', `更新区域状态失败：${friendlyError(error)}`);
    } finally {
      setZoneBusyId(null);
    }
  };

  const handleDeleteZone = async () => {
    if (!pendingDelete || deletingZone) return;
    setDeletingZone(true);
    try {
      const target = pendingDelete;
      await saveZones(camera.zones.filter((zone) => zone.id !== target.id));
      setPendingDelete(null);
      notify('success', `区域「${target.name}」已删除。`);
    } catch (error) {
      notify('error', `删除区域失败：${friendlyError(error)}`);
    } finally {
      setDeletingZone(false);
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = activeTab === 'rules' ? 'zones' : 'rules';
    setActiveTab(next);
    document.getElementById(next === 'rules' ? 'rules-tab-rules' : 'rules-tab-zones')?.focus();
  };

  return (
    <div className="page rules-page" data-testid="page-rules">
      <PageHeader
        title="规则与区域"
        description="开关检测规则，调整确认与冷却时间；划定禁区与车下作业区。"
        actions={
          dirty ? (
            <>
              <span className="save-state is-dirty" data-testid="rules-dirty">
                <CircleAlert size={13} aria-hidden="true" />
                有未保存的修改
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleResetDefaults}
                disabled={saving}
                title="将规则与通用参数恢复为默认值（保存后生效）"
              >
                <RotateCcw size={14} aria-hidden="true" />
                恢复默认值
              </button>
              <button
                type="button"
                data-testid="save-config"
                className="btn btn-primary btn-sm"
                onClick={() => void handleSave()}
                disabled={saving || zoneBusyId !== null}
                title="保存规则与通用设置"
              >
                {saving ? <Spinner size={14} /> : <Save size={14} aria-hidden="true" />}
                保存配置
              </button>
            </>
          ) : (
            <>
              <span className="save-state is-saved">
                <CheckCircle2 size={13} aria-hidden="true" />
                配置已保存
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleResetDefaults}
                disabled={saving}
                title="将规则与通用参数恢复为默认值（保存后生效）"
              >
                <RotateCcw size={14} aria-hidden="true" />
                恢复默认值
              </button>
            </>
          )
        }
      />

      <div className="rules-tabs" role="tablist" aria-label="规则与区域设置">
        <button
          type="button"
          role="tab"
          id="rules-tab-rules"
          aria-selected={activeTab === 'rules'}
          aria-controls="rules-panel-rules"
          tabIndex={activeTab === 'rules' ? 0 : -1}
          className={`rules-tab ${activeTab === 'rules' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('rules')}
          onKeyDown={handleTabKeyDown}
        >
          检测规则
          <span className="tab-count">5</span>
        </button>
        <button
          type="button"
          role="tab"
          id="rules-tab-zones"
          aria-selected={activeTab === 'zones'}
          aria-controls="rules-panel-zones"
          tabIndex={activeTab === 'zones' ? 0 : -1}
          className={`rules-tab ${activeTab === 'zones' ? 'is-active' : ''}`}
          onClick={() => setActiveTab('zones')}
          onKeyDown={handleTabKeyDown}
        >
          区域
          <span className="tab-count">{camera.zones.length}</span>
        </button>
        <span className="rules-tab-note">
          {activeTab === 'rules'
            ? '条件持续达到确认时长后生成事件；冷却时间内不重复提醒。'
            : '绘制在实时画面中进行；区域随当前摄像头保存。'}
        </span>
      </div>

      {activeTab === 'rules' ? (
        <div
          className="rules-view"
          role="tabpanel"
          id="rules-panel-rules"
          aria-labelledby="rules-tab-rules"
        >
          <section className="sheet rules-sheet" aria-label="检测规则">
            <header className="sheet-head">
              <h2>检测规则</h2>
              <span className="head-count">5</span>
              <span className="sheet-head-note">关闭某条规则后不再生成事件；实时画面仍显示检测状态。</span>
            </header>

            <div className="rule-table" role="table" aria-label="检测规则配置">
              <div className="rule-head" role="row">
                <span role="columnheader">规则</span>
                <span role="columnheader">启用</span>
                <span role="columnheader">确认时长</span>
                <span role="columnheader">冷却时长</span>
                <span role="columnheader">默认强度</span>
              </div>
              {RULE_KEYS.map((key) => {
                const meta = RULE_META[key];
                const Icon = RULE_ICON[key];
                const draft = draftRules[key];
                const enabled = draft.enabled;
                return (
                  <div
                    key={key}
                    role="row"
                    className={`rule-row tone-${meta.severity} ${enabled ? '' : 'is-disabled'}`}
                    data-testid={`rule-row-${key}`}
                  >
                    <div className="rule-info" role="cell">
                      <span className="rule-icon" aria-hidden="true">
                        <Icon size={18} strokeWidth={1.8} />
                      </span>
                      <span className="rule-text">
                        <span className="rule-label">{meta.label}</span>
                        <span className="rule-desc">{meta.description}</span>
                      </span>
                    </div>

                    <div className="rule-cell rule-switch" role="cell">
                      <span className="cell-label">启用</span>
                      <Toggle
                        checked={enabled}
                        onChange={(next) => updateRuleDraft(key, { enabled: next })}
                        label={`启用规则：${meta.label}`}
                        disabled={saving}
                      />
                      <span className={`rule-state ${enabled ? 'on' : 'off'}`}>
                        {enabled ? '已启用' : '已停用'}
                      </span>
                    </div>

                    <div className="rule-cell" role="cell">
                      <span className="cell-label">确认时长</span>
                      <label className="unit-input">
                        <input
                          type="text"
                          inputMode="decimal"
                          className="input input-unit"
                          value={draft.confirmSec}
                          aria-label={`${meta.label} 确认时长（秒）`}
                          onChange={(event) => handleRuleNumberChange(key, 'confirmSec', event.target.value)}
                          onBlur={() => handleRuleNumberBlur(key, 'confirmSec')}
                          disabled={saving}
                          spellCheck={false}
                        />
                        <span className="unit">秒</span>
                      </label>
                    </div>

                    <div className="rule-cell" role="cell">
                      <span className="cell-label">冷却时长</span>
                      <label className="unit-input">
                        <input
                          type="text"
                          inputMode="decimal"
                          className="input input-unit"
                          value={draft.cooldownSec}
                          aria-label={`${meta.label} 冷却时长（秒）`}
                          onChange={(event) => handleRuleNumberChange(key, 'cooldownSec', event.target.value)}
                          onBlur={() => handleRuleNumberBlur(key, 'cooldownSec')}
                          disabled={saving}
                          spellCheck={false}
                        />
                        <span className="unit">秒</span>
                      </label>
                    </div>

                    <div className="rule-cell rule-strength" role="cell">
                      <span className="cell-label">默认强度</span>
                      <SeverityBadge severity={meta.severity} short />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="sheet-note">
              <Info size={13} aria-hidden="true" />
              <span>
                确认时长 0.2–15 秒，冷却时长 1–600 秒。默认提醒强度由规则类型决定：跌倒、禁区为高，安全帽、反光背心为中，手机为低。
              </span>
            </div>
          </section>

          <details className="sheet advanced-sheet">
            <summary className="advanced-summary">
              <span className="advanced-title">
                <SlidersHorizontal size={15} aria-hidden="true" />
                高级检测参数
              </span>
              <span className="advanced-current">
                {SENSITIVITY_LABELS[draftGeneral.sensitivity]} · {draftGeneral.analysisFps} FPS
              </span>
              <ChevronDown size={15} className="advanced-chevron" aria-hidden="true" />
            </summary>
            <div className="advanced-body">
          <div className="general-grid">
            <div className="general-block">
              <h3 className="block-title">
                检测灵敏度
                <span className="block-hint">越高越灵敏，误报可能增加</span>
              </h3>
              <div className="sensitivity-options" role="radiogroup" aria-label="检测灵敏度">
                {SENSITIVITY_OPTIONS.map((option) => {
                  const active = draftGeneral.sensitivity === option;
                  const threshold = THRESHOLDS[option];
                  return (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      className={`sensitivity-card ${active ? 'is-active' : ''}`}
                      onClick={() => setDraftGeneral((prev) => ({ ...prev, sensitivity: option }))}
                      disabled={saving}
                    >
                      <span className="sensitivity-radio" aria-hidden="true">
                        <span className="sensitivity-dot" />
                      </span>
                      <span className="sensitivity-body">
                        <span className="sensitivity-title">{SENSITIVITY_LABELS[option]}</span>
                        <span className="sensitivity-desc">
                          人员 {threshold.person.toFixed(2)} · PPE {threshold.ppe.toFixed(2)} · 手机{' '}
                          {threshold.phone.toFixed(2)} · 姿态 {threshold.pose.toFixed(2)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="general-block">
              <h3 className="block-title">
                分析帧率
                <span className="block-hint">每秒送入模型的帧数，建议 1–5 FPS</span>
              </h3>
              <div className="fps-control">
                <input
                  type="range"
                  className="range"
                  min={1}
                  max={8}
                  step={1}
                  value={draftGeneral.analysisFps}
                  onChange={(event) =>
                    setDraftGeneral((prev) => ({
                      ...prev,
                      analysisFps: clamp(Number(event.target.value) || 3, 1, 8),
                    }))
                  }
                  aria-label="分析帧率（FPS）"
                  disabled={saving}
                />
                <span className="fps-value num">
                  {draftGeneral.analysisFps}
                  <small>FPS</small>
                </span>
              </div>
              <div className="fps-scale" aria-hidden="true">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <span key={n} className={n === draftGeneral.analysisFps ? 'is-current' : ''}>
                    {n}
                  </span>
                ))}
              </div>
              <p className="block-note">
                帧率越高越及时，但 CPU 占用越高；保存后立即生效，实际帧率受推理耗时影响。
              </p>
            </div>
          </div>
            </div>
          </details>
        </div>
      ) : (
        <div
          className="rules-view"
          role="tabpanel"
          id="rules-panel-zones"
          aria-labelledby="rules-tab-zones"
        >
          <section className="sheet zones-sheet" aria-label="区域管理">
            <header className="sheet-head">
              <h2>
                区域管理 <span className="head-count">{camera.zones.length}</span>
              </h2>
              <span className="sheet-head-note">禁区触发闯入告警；车下作业区抑制「疑似跌倒」。</span>
              <button
                type="button"
                className="btn btn-sm btn-outline"
                onClick={onEditZones}
                title={
                  liveReady
                    ? '跳转到实时画面并进入区域编辑'
                    : '跳转到实时画面；请先启动视频源，再点击「编辑区域」'
                }
              >
                <Crosshair size={14} aria-hidden="true" />
                在实时画面中编辑
              </button>
            </header>

            {camera.zones.length === 0 ? (
              <EmptyState
                icon={MapPin}
                title="尚未设置区域"
                description="在实时画面点击「编辑区域」，依次点选多边形顶点，即可划出禁区或车下作业区。"
                action={
                  <button type="button" className="btn btn-outline" onClick={onEditZones}>
                    <Crosshair size={14} aria-hidden="true" />
                    前往实时画面编辑
                  </button>
                }
              />
            ) : (
              <ul className="zone-manage-list">
                {camera.zones.map((zone) => {
                  const Icon = zone.kind === 'undercar' ? Wrench : MapPin;
                  const busy = zoneBusyId === zone.id;
                  return (
                    <li
                      key={zone.id}
                      className={`zone-manage-row ${zone.enabled ? '' : 'is-off'}`}
                      data-testid={`zone-row-${zone.id}`}
                    >
                      <span className={`zone-kind-icon zone-kind-${zone.kind}`} aria-hidden="true">
                        <Icon size={16} />
                      </span>
                      <span className="zone-manage-main">
                        <span className="zone-manage-name" title={zone.name}>
                          {zone.name}
                        </span>
                        <span className="zone-manage-meta">
                          <ZoneKindBadge kind={zone.kind} />
                          <span className={`zone-state ${zone.enabled ? 'on' : 'off'}`}>
                            {zone.enabled ? '已启用' : '已停用'}
                          </span>
                          <span>{zone.points.length} 个顶点</span>
                        </span>
                      </span>
                      <span className="zone-manage-actions">
                        <Toggle
                          checked={zone.enabled}
                          onChange={(next) => void handleToggleZone(zone, next)}
                          label={`${zone.enabled ? '停用' : '启用'}区域：${zone.name}`}
                          size="sm"
                          busy={busy}
                          disabled={saving || (zoneBusyId !== null && !busy)}
                        />
                        <button
                          type="button"
                          className="icon-btn danger"
                          onClick={() => setPendingDelete(zone)}
                          aria-label={`删除区域 ${zone.name}`}
                          title={`删除区域「${zone.name}」`}
                          disabled={busy || saving}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}

      <details className="rules-explainer">
        <summary>判定与边界说明</summary>
        <div className="rules-explainer-body">
        <ul className="explain-list">
          <li>
            <strong>可见性门控：</strong>头部或躯干不可见、人物过小时显示「无法判定」，不会因为未检出 PPE 而告警。
          </li>
          <li>
            <strong>车下作业区：</strong>人员位于车下作业区且姿态为躺地时，不触发「疑似跌倒」告警；其他规则仍按条件判定。
          </li>
          <li>
            <strong>禁区：</strong>人员脚点进入已启用的禁区多边形，并持续达到确认时长后生成告警。
          </li>
          <li>
            <strong>确认与冷却：</strong>条件消失后计时复位；同一人员与同一规则在冷却时间内不重复生成事件。
          </li>
          <li>
            <strong>演示基线与调优：</strong>公开模型未在汽修场地训练，当前阈值为初始经验值，需现场复核与调优后再评估效果。
          </li>
        </ul>
        <p className="explain-foot">
          {isDemo
            ? '演示模式使用模拟人员，不计入真实准确率。'
            : '所有数据仅保存在本机；不接入云端，不做人脸识别。'}
        </p>
        </div>
      </details>

      <ConfirmDialog
        open={pendingDelete !== null}
        title="删除区域"
        description={
          <span>
            确定删除区域「<strong>{pendingDelete?.name}</strong>」吗？删除后，该区域将不再参与「禁区闯入」判定或车下作业区跌倒抑制，且无法恢复。
          </span>
        }
        confirmLabel="删除区域"
        busy={deletingZone}
        onConfirm={() => void handleDeleteZone()}
        onCancel={() => {
          if (!deletingZone) setPendingDelete(null);
        }}
      />
    </div>
  );
}
