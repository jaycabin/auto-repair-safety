import { useEffect, useMemo, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  Camera,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock3,
  Download,
  FileDown,
  Flag,
  History,
  ImageOff,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import { RULE_KEYS, RULE_META } from '../../shared/defaults';
import type {
  AutoRepairApi,
  EventRecord,
  ReviewStatus,
  RuleKey,
} from '../../shared/types';
import type { PageKey, ToastKind } from '../appTypes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import {
  EmptyState,
  InlineNotice,
  PageHeader,
  ReviewBadge,
  RULE_ICON,
  SeverityBadge,
  Spinner,
} from '../components/ui';
import {
  buildEventsCsv,
  eventMessage,
  eventTitle,
  formatDateStamp,
  formatDateTime,
  formatShortDateTime,
  friendlyError,
  isToday,
  ruleMeta,
} from '../lib/format';

type TypeFilter = 'all' | RuleKey;
type StatusFilter = 'all' | ReviewStatus;

export interface EventsPageProps {
  api: AutoRepairApi;
  isDemo: boolean;
  events: EventRecord[];
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onReview: (id: string, status: ReviewStatus, note?: string) => Promise<EventRecord | null>;
  onClear: () => Promise<void>;
  notify: (kind: ToastKind, message: string) => void;
  navigate: (page: PageKey) => void;
}

type ReviewAction = 'confirmed' | 'false_positive' | 'open' | 'note';

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string; icon: LucideIcon }> = [
  { value: 'all', label: '全部状态', icon: History },
  { value: 'open', label: '待处理', icon: CircleAlert },
  { value: 'confirmed', label: '已确认', icon: CircleCheck },
  { value: 'false_positive', label: '误报', icon: Flag },
];

export function EventsPage({
  api,
  isDemo,
  events,
  loading,
  error,
  onRefresh,
  onReview,
  onClear,
  notify,
  navigate,
}: EventsPageProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [reviewBusy, setReviewBusy] = useState<ReviewAction | null>(null);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const sorted = useMemo(
    () => [...events].sort((a, b) => b.triggeredAt - a.triggeredAt),
    [events],
  );

  const filtered = useMemo(
    () =>
      sorted.filter(
        (event) =>
          (typeFilter === 'all' || event.type === typeFilter) &&
          (statusFilter === 'all' || event.reviewStatus === statusFilter),
      ),
    [sorted, typeFilter, statusFilter],
  );

  const selected = useMemo(
    () => sorted.find((event) => event.id === selectedId) ?? null,
    [sorted, selectedId],
  );

  /* 统计 */
  const todayCount = useMemo(() => sorted.filter((e) => isToday(e.triggeredAt)).length, [sorted]);
  const openCount = sorted.filter((e) => e.reviewStatus === 'open').length;
  const confirmedCount = sorted.filter((e) => e.reviewStatus === 'confirmed').length;
  const falsePositiveCount = sorted.filter((e) => e.reviewStatus === 'false_positive').length;
  const typeCounts = useMemo(() => {
    const counts: Record<RuleKey, number> = { helmet: 0, vest: 0, fall: 0, phone: 0, zone: 0 };
    for (const event of sorted) counts[event.type] += 1;
    return counts;
  }, [sorted]);
  const statusCounts = useMemo(
    () => ({
      all: sorted.length,
      open: openCount,
      confirmed: confirmedCount,
      false_positive: falsePositiveCount,
    }),
    [sorted.length, openCount, confirmedCount, falsePositiveCount],
  );

  /* 筛选/数据变化时维护选中项 */
  useEffect(() => {
    if (loading) return;
    if (filtered.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!selectedId || !filtered.some((event) => event.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId, loading]);

  /* 选中事件变化时同步复核备注 */
  useEffect(() => {
    setNote(selected?.reviewNote ?? '');
  }, [selected?.id, selected?.reviewNote]);

  const filtersActive = typeFilter !== 'all' || statusFilter !== 'all';
  const resetFilters = () => {
    setTypeFilter('all');
    setStatusFilter('all');
  };

  const handleRefresh = async () => {
    if (refreshing || loading) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleReview = async (status: ReviewStatus, action: ReviewAction) => {
    if (!selected || reviewBusy) return;
    const trimmed = note.trim();
    setReviewBusy(action);
    try {
      await onReview(selected.id, status, trimmed);
      const label = status === 'confirmed' ? '已确认事件' : status === 'false_positive' ? '已标记为误报' : '已恢复为待处理';
      notify('success', `${label}${trimmed ? '，并保存复核备注' : ''}。`);
    } catch (err) {
      notify('error', `更新事件状态失败：${friendlyError(err)}`);
    } finally {
      setReviewBusy(null);
    }
  };

  const handleSaveNote = async () => {
    if (!selected || reviewBusy) return;
    setReviewBusy('note');
    try {
      await onReview(selected.id, selected.reviewStatus, note.trim());
      notify('success', '复核备注已保存。');
    } catch (err) {
      notify('error', `保存复核备注失败：${friendlyError(err)}`);
    } finally {
      setReviewBusy(null);
    }
  };

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await onClear();
      setClearOpen(false);
      setSelectedId(null);
      setNote('');
      notify('success', '事件已清空，告警队列也已关闭。');
    } catch (err) {
      notify('error', `清空事件失败：${friendlyError(err)}`);
    } finally {
      setClearing(false);
    }
  };

  const handleExport = async () => {
    if (exportBusy || sorted.length === 0) return;
    setExportBusy(true);
    try {
      const csv = buildEventsCsv(sorted);
      const fileName = `安修卫士-事件-${formatDateStamp(Date.now())}.csv`;
      const result = await api.saveCsv(csv, fileName);
      if (result.saved) {
        const pathPart = result.path ? ` · ${result.path}` : '';
        notify(
          'success',
          isDemo
            ? `CSV 已生成（演示模式：通过浏览器下载，共 ${sorted.length} 条）${pathPart}`
            : `CSV 已导出（共 ${sorted.length} 条）${pathPart}`,
        );
      } else {
        notify('error', `CSV 导出失败：${result.error ?? '未保存（可能已取消）'}`);
      }
    } catch (err) {
      notify('error', `CSV 导出失败：${friendlyError(err)}`);
    } finally {
      setExportBusy(false);
    }
  };

  const confidenceText = (() => {
    if (!selected) return '—';
    const confidence = selected.meta?.confidence;
    return typeof confidence === 'number' ? `${Math.round(confidence * 100)}%` : '—';
  })();
  const zoneName = (() => {
    const name = selected?.meta?.zoneName;
    return typeof name === 'string' && name ? name : '—';
  })();
  const noteDirty = Boolean(selected && note.trim() !== (selected.reviewNote ?? '').trim());
  const reviewButtonsDisabled = reviewBusy !== null;
  const SelectedRuleIcon = selected ? (RULE_ICON[selected.type] ?? History) : History;

  return (
    <div className="page events-page" data-testid="page-events">
      <PageHeader
        title="事件中心"
        description="查看、核对并标记每条告警。事件只保留触发时刻的快照和必要的检测信息，不做连续录像。"
        actions={
          <>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void handleRefresh()}
              disabled={refreshing || loading}
              title="重新读取事件列表"
            >
              <RefreshCw size={15} className={refreshing ? 'spin' : ''} aria-hidden="true" />
              刷新
            </button>
            <button
              type="button"
              data-testid="events-export"
              className="btn btn-outline btn-sm"
              onClick={() => void handleExport()}
              disabled={exportBusy || sorted.length === 0}
              title={sorted.length === 0 ? '暂无可导出事件' : '导出全部事件为 CSV（含复核状态与备注）'}
            >
              {exportBusy ? <Spinner size={14} /> : <FileDown size={15} aria-hidden="true" />}
              导出 CSV
            </button>
            <button
              type="button"
              data-testid="events-clear"
              className="btn btn-danger-soft btn-sm"
              onClick={() => setClearOpen(true)}
              disabled={sorted.length === 0 || clearing}
              title={sorted.length === 0 ? '暂无事件可清空' : '清空全部事件记录与快照'}
            >
              <Trash2 size={15} aria-hidden="true" />
              清空事件
            </button>
          </>
        }
      />

      {isDemo ? (
        <div className="mode-note">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>
            <strong>演示模式</strong>：以下事件为模拟生成，仅保存在当前页面内存中，刷新后清空；CSV
            导出会触发浏览器下载。
          </span>
        </div>
      ) : null}

      {error ? (
        <InlineNotice
          tone="error"
          action={
            <button type="button" className="btn btn-xs btn-outline" onClick={() => void handleRefresh()}>
              重试
            </button>
          }
        >
          <strong>事件读取失败：</strong>
          {error}
        </InlineNotice>
      ) : null}

      <div className="events-summary" aria-label="事件统计">
        <div className="summary-item">
          <span className="summary-label">今日事件</span>
          <span className="summary-value num">{todayCount}</span>
        </div>
        <div className="summary-item">
          <span className="summary-label">待处理</span>
          <span className="summary-value num">{openCount}</span>
        </div>
        <div className="summary-item">
          <span className="summary-label">已确认</span>
          <span className="summary-value num">{confirmedCount}</span>
        </div>
        <div className="summary-item">
          <span className="summary-label">已标记误报</span>
          <span className="summary-value num">{falsePositiveCount}</span>
        </div>
      </div>

      <div className="filter-bar">
        <div className="filter-row">
          <span className="filter-label">类型</span>
          <div className="filter-set" role="group" aria-label="按事件类型筛选">
            <button
              type="button"
              className={`filter-tab ${typeFilter === 'all' ? 'is-active' : ''}`}
              aria-pressed={typeFilter === 'all'}
              onClick={() => setTypeFilter('all')}
            >
              全部
              <span className="filter-count">{sorted.length}</span>
            </button>
            {RULE_KEYS.map((key) => {
              const Icon = RULE_ICON[key];
              return (
                <button
                  key={key}
                  type="button"
                  className={`filter-tab ${typeFilter === key ? 'is-active' : ''}`}
                  aria-pressed={typeFilter === key}
                  onClick={() => setTypeFilter(key)}
                  title={RULE_META[key].label}
                >
                  <Icon size={13} aria-hidden="true" />
                  {RULE_META[key].shortLabel}
                  <span className="filter-count">{typeCounts[key]}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="filter-row">
          <span className="filter-label">状态</span>
          <div className="filter-set" role="group" aria-label="按复核状态筛选">
            {STATUS_FILTERS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.value}
                  type="button"
                  className={`filter-tab ${statusFilter === item.value ? 'is-active' : ''}`}
                  aria-pressed={statusFilter === item.value}
                  onClick={() => setStatusFilter(item.value)}
                >
                  <Icon size={13} aria-hidden="true" />
                  {item.label}
                  <span className="filter-count">{statusCounts[item.value]}</span>
                </button>
              );
            })}
          </div>
          {filtersActive ? (
            <button type="button" className="link-btn filter-reset" onClick={resetFilters}>
              重置筛选
            </button>
          ) : null}
        </div>
      </div>

      <div className="events-workspace">
        <section className="event-queue" aria-label="事件列表">
          <header className="queue-head">
            <h2>
              事件列表 <span className="head-count">{filtered.length}</span>
            </h2>
            <span>按触发时间倒序</span>
          </header>

          {loading && sorted.length === 0 ? (
            <div className="loading-row">
              <Spinner size={18} />
              <span>正在读取本地事件…</span>
            </div>
          ) : sorted.length === 0 ? (
            <EmptyState
              icon={History}
              title={error ? '事件读取失败' : '还没有事件'}
              description={
                error
                  ? '请检查主进程与事件存储，然后点击重试。'
                  : '启动实时监控后，触发规则并达到确认时长的事件会保存在本机，并附带一帧事件快照。'
              }
              action={
                error ? (
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => void handleRefresh()}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    重试
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary" onClick={() => navigate('live')}>
                    <Camera size={15} aria-hidden="true" />
                    前往实时监控
                  </button>
                )
              }
            />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon={History}
              title="没有符合筛选条件的事件"
              description="调整类型或状态筛选，查看其他事件。"
              action={
                <button type="button" className="btn btn-outline" onClick={resetFilters}>
                  重置筛选
                </button>
              }
            />
          ) : (
            <div className="event-list" role="list">
              {filtered.map((event) => {
                const active = event.id === selectedId;
                const RuleIcon = RULE_ICON[event.type] ?? History;
                return (
                  <button
                    key={event.id}
                    type="button"
                    role="listitem"
                    className={`event-row ${active ? 'is-selected' : ''}`}
                    aria-pressed={active}
                    onClick={() => setSelectedId(event.id)}
                    data-testid={`event-row-${event.id}`}
                  >
                    <span className="event-row-thumb">
                      {event.snapshotDataUrl ? (
                        <img src={event.snapshotDataUrl} alt="" draggable={false} />
                      ) : (
                        <span className={`event-thumb-fallback sev-${event.severity}`}>
                          <RuleIcon size={18} aria-hidden="true" />
                        </span>
                      )}
                    </span>
                    <span className="event-row-body">
                      <span className="event-row-top">
                        <span className="event-row-title">{eventTitle(event)}</span>
                        <SeverityBadge severity={event.severity} short />
                      </span>
                      <span className="event-row-meta">
                        <span>
                          <Clock3 size={11} aria-hidden="true" />
                          {formatShortDateTime(event.triggeredAt)}
                        </span>
                        <span>
                          <UserRound size={11} aria-hidden="true" />#{event.trackId}
                        </span>
                        <span className="event-row-camera">
                          <Camera size={11} aria-hidden="true" />
                          {event.cameraName || event.cameraId}
                        </span>
                      </span>
                      <span className="event-row-state">
                        <ReviewBadge status={event.reviewStatus} />
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="event-case" aria-label="事件详情">
          {!selected ? (
            <EmptyState
              icon={ImageOff}
              title={sorted.length === 0 ? '暂无可查看的事件' : '选择一条事件查看详情'}
              description={
                sorted.length === 0
                  ? '事件生成后，可在这里查看快照、核对信息并确认或标记误报。'
                  : '点击左侧列表中的事件，查看快照与完整信息。'
              }
            />
          ) : (
            <article className="event-case-inner">
              <div className="case-media">
                {selected.snapshotDataUrl ? (
                  <img
                    src={selected.snapshotDataUrl}
                    alt={`事件快照：${eventTitle(selected)}`}
                    draggable={false}
                  />
                ) : (
                  <div className="case-noimg">
                    <ImageOff size={26} aria-hidden="true" />
                    <span>该事件没有可用快照</span>
                  </div>
                )}
                <div className="case-media-caption">
                  <SelectedRuleIcon size={14} aria-hidden="true" />
                  {ruleMeta(selected.type).label} · 人员 #{selected.trackId}
                </div>
              </div>

              <div className="case-body">
                <div className="case-title-row">
                  <h2 className="case-title">{eventTitle(selected)}</h2>
                  <div className="case-flags">
                    <SeverityBadge severity={selected.severity} />
                    <ReviewBadge status={selected.reviewStatus} />
                  </div>
                </div>
                <p className="case-message">{eventMessage(selected)}</p>
                {selected.detail ? <p className="case-detail">{selected.detail}</p> : null}

                <dl className="case-meta">
                  <div>
                    <dt>触发时间</dt>
                    <dd className="num">{formatDateTime(selected.triggeredAt)}</dd>
                  </div>
                  <div>
                    <dt>开始时间</dt>
                    <dd className="num">{formatDateTime(selected.startedAt)}</dd>
                  </div>
                  <div>
                    <dt>摄像头</dt>
                    <dd>
                      {selected.cameraName || selected.cameraId}
                      {selected.cameraId ? (
                        <span className="case-id"> · {selected.cameraId}</span>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt>置信度</dt>
                    <dd className="num">{confidenceText}</dd>
                  </div>
                  <div>
                    <dt>所属区域</dt>
                    <dd>{zoneName}</dd>
                  </div>
                  <div>
                    <dt>快照文件</dt>
                    <dd className="mono">{selected.snapshotFile || '—（随事件保存在本机）'}</dd>
                  </div>
                </dl>

                <div className="case-review">
                  <div className="review-head">
                    <label className="field-label" htmlFor="review-note">
                      复核备注
                    </label>
                    <span className="char-count">{note.length}/300</span>
                  </div>
                  <textarea
                    id="review-note"
                    data-testid="event-note"
                    className="textarea"
                    rows={3}
                    value={note}
                    onChange={(event) => setNote(event.target.value.slice(0, 300))}
                    placeholder="填写现场核实情况（可选）：已提醒当事人、误报原因、处置结果等"
                    disabled={reviewBusy !== null}
                  />
                  <div className="review-actions">
                    <button
                      type="button"
                      data-testid="event-confirm"
                      className="btn btn-sm btn-primary"
                      onClick={() => void handleReview('confirmed', 'confirmed')}
                      disabled={
                        reviewButtonsDisabled ||
                        (selected.reviewStatus === 'confirmed' && !noteDirty)
                      }
                      title={
                        selected.reviewStatus === 'confirmed' && !noteDirty
                          ? '事件已确认'
                          : '确认为真实事件并保存备注'
                      }
                    >
                      {reviewBusy === 'confirmed' ? (
                        <Spinner size={14} />
                      ) : (
                        <Check size={14} aria-hidden="true" />
                      )}
                      确认事件
                    </button>
                    <button
                      type="button"
                      data-testid="event-false-positive"
                      className="btn btn-sm btn-outline"
                      onClick={() => void handleReview('false_positive', 'false_positive')}
                      disabled={
                        reviewButtonsDisabled ||
                        (selected.reviewStatus === 'false_positive' && !noteDirty)
                      }
                      title={
                        selected.reviewStatus === 'false_positive' && !noteDirty
                          ? '事件已标记误报'
                          : '标记为误报并保存备注'
                      }
                    >
                      {reviewBusy === 'false_positive' ? (
                        <Spinner size={14} />
                      ) : (
                        <Flag size={14} aria-hidden="true" />
                      )}
                      标记误报
                    </button>
                    {selected.reviewStatus !== 'open' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        onClick={() => void handleReview('open', 'open')}
                        disabled={reviewButtonsDisabled}
                        title="恢复为待处理"
                      >
                        {reviewBusy === 'open' ? (
                          <Spinner size={14} />
                        ) : (
                          <RotateCcw size={14} aria-hidden="true" />
                        )}
                        恢复待处理
                      </button>
                    ) : null}
                    {noteDirty ? (
                      <button
                        type="button"
                        data-testid="event-save-note"
                        className="btn btn-sm btn-outline"
                        onClick={() => void handleSaveNote()}
                        disabled={reviewButtonsDisabled}
                        title="仅保存复核备注，不改变状态"
                      >
                        {reviewBusy === 'note' ? (
                          <Spinner size={14} />
                        ) : (
                          <Save size={14} aria-hidden="true" />
                        )}
                        保存备注
                      </button>
                    ) : null}
                    <span className="review-current">
                      当前状态
                      <ReviewBadge status={selected.reviewStatus} />
                    </span>
                  </div>
                  <p className="review-hint">
                    <TriangleAlert size={12} aria-hidden="true" />
                    系统只做检测、提醒与留证，不自动处罚；请由现场人员核实后确认或标记误报。
                  </p>
                </div>
              </div>
            </article>
          )}
        </section>
      </div>

      <div className="events-footnote">
        <Download size={13} aria-hidden="true" />
        <span>
          CSV 导出包含事件 ID、触发与开始时间、摄像头、规则类型、严重级别、复核状态、提醒内容、人员编号、置信度、所属区域、复核备注与快照路径；不包含快照二进制。
        </span>
      </div>

      <ConfirmDialog
        open={clearOpen}
        title="清空全部事件？"
        description={
          <span>
            将删除全部 <strong>{sorted.length}</strong> 条事件记录、复核状态与本地快照，并关闭当前告警队列。此操作
            <strong>无法恢复</strong>；已导出的 CSV 不受影响。
            {isDemo ? ' 演示模式下仅清空当前页面内存中的模拟事件。' : ''}
          </span>
        }
        confirmLabel="清空全部事件"
        busy={clearing}
        onConfirm={() => void handleClear()}
        onCancel={() => {
          if (!clearing) setClearOpen(false);
        }}
      />
    </div>
  );
}
