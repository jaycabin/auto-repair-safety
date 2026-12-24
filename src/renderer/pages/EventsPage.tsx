import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  Check,
  Clock3,
  FileDown,
  Flag,
  History,
  ImageOff,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { RULE_KEYS, RULE_META } from '../../shared/defaults';
import type {
  AutoRepairApi,
  EventRecord,
  EventReviewChange,
  ReviewStatus,
  RuleKey,
} from '../../shared/types';
import type { PageKey, ToastKind } from '../appTypes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EventsBulkDock, type BulkReviewStatus } from '../components/events-BulkDock';
import { EventsCaseMedia } from '../components/events-CaseMedia';
import { EventsCheckbox } from '../components/events-Checkbox';
import { EventsEmptySearch } from '../components/events-EmptySearch';
import { EventsShortcuts } from '../components/events-Shortcuts';
import { EventsUndoBar } from '../components/events-UndoBar';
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
  RULE_ENGINE_LABEL,
  RULE_SCOPE_LABEL,
  buildEventsCsv,
  eventMessage,
  eventTitle,
  formatDateStamp,
  formatDateTime,
  formatShortDateTime,
  friendlyError,
  ruleMeta,
} from '../lib/format';
import { eventMetaFacts, eventTrackTag } from '../lib/overlayModel';
import {
  countByRule,
  countByStatus,
  filterEvents,
  getCameraOptions,
  getFilterSuggestions,
  isEventFilterActive,
  sortEventsByTimeDesc,
  type EventFilter,
  type FilterSuggestion,
} from '../lib/reports';

type TypeFilter = 'all' | RuleKey;
type StatusFilter = 'all' | ReviewStatus;

export interface EventsPageProps {
  api: AutoRepairApi;
  /** 页面是否处于激活状态；隐藏页面不得响应全局快捷键。 */
  active: boolean;
  isDemo: boolean;
  events: EventRecord[];
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  /** 批量复核/撤销/样本后刷新事件列表；不传时回退到 onRefresh。 */
  onEventsRefresh?: () => Promise<void> | void;
  onReview: (id: string, status: ReviewStatus, note?: string) => Promise<EventRecord | null>;
  onClear: () => Promise<void>;
  notify: (kind: ToastKind, message: string) => void;
  navigate: (page: PageKey) => void;
  focusEvent?: { id: string; seq: number } | null;
}

type ReviewAction = 'confirmed' | 'false_positive' | 'open' | 'note';

interface UndoState {
  key: number;
  label: string;
  items: EventReviewChange[];
  focusOnMount: boolean;
}

const STATUS_OPTIONS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部状态' },
  { value: 'open', label: '待处理' },
  { value: 'confirmed', label: '已确认' },
  { value: 'false_positive', label: '误报' },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  // 文本 / 日期 / 搜索 / 下拉等输入控件聚焦时不触发快捷键，避免输入时误触。
  // 复选框、单选框不承载文本输入，聚焦时仍允许 Esc 取消选择、J/K 切换条目等操作。
  if (tag === 'INPUT') {
    const type = (target as HTMLInputElement).type;
    return type !== 'checkbox' && type !== 'radio';
  }
  return tag === 'TEXTAREA' || tag === 'SELECT';
}

function reviewStatusLabel(status: ReviewStatus): string {
  if (status === 'confirmed') return '已确认';
  if (status === 'false_positive') return '已标记误报';
  return '已恢复待处理';
}

export function EventsPage({
  api,
  active,
  isDemo,
  events,
  loading,
  error,
  onRefresh,
  onEventsRefresh,
  onReview,
  onClear,
  notify,
  navigate,
  focusEvent,
}: EventsPageProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [cameraFilter, setCameraFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [note, setNote] = useState('');
  const [reviewBusy, setReviewBusy] = useState<ReviewAction | null>(null);
  const [batchBusy, setBatchBusy] = useState<BulkReviewStatus | null>(null);
  const [undoState, setUndoState] = useState<UndoState | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [localSamples, setLocalSamples] = useState<Record<string, number>>({});

  const searchRef = useRef<HTMLInputElement | null>(null);
  const queueRef = useRef<HTMLElement | null>(null);
  const undoKeyRef = useRef(0);
  const handleKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => undefined);

  /* ---------------- 数据派生 ---------------- */
  const sorted = useMemo(() => sortEventsByTimeDesc(events), [events]);
  const cameraOptions = useMemo(() => getCameraOptions(events), [events]);
  const filter = useMemo<EventFilter>(
    () => ({
      query,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      cameraId: cameraFilter === 'all' ? 'all' : cameraFilter,
      type: typeFilter,
      status: statusFilter,
    }),
    [query, fromDate, toDate, cameraFilter, typeFilter, statusFilter],
  );
  const filtered = useMemo(() => filterEvents(sorted, filter), [sorted, filter]);
  const selected = useMemo(
    () => sorted.find((event) => event.id === selectedId) ?? null,
    [sorted, selectedId],
  );
  const typeCounts = useMemo(() => countByRule(sorted), [sorted]);
  const statusCounts = useMemo(
    () => ({ all: sorted.length, ...countByStatus(sorted) }),
    [sorted],
  );
  const suggestions = useMemo<FilterSuggestion[]>(
    () => getFilterSuggestions(sorted, filter),
    [sorted, filter],
  );
  const filtersActive = isEventFilterActive(filter);
  const selectedVisible = Boolean(selected && filtered.some((event) => event.id === selected.id));
  const allVisibleSelected =
    filtered.length > 0 && filtered.every((event) => selectedIds.has(event.id));
  const someVisibleSelected =
    filtered.some((event) => selectedIds.has(event.id)) && !allVisibleSelected;
  const sampleSaved = Boolean(
    selected && (localSamples[selected.id] || selected.sampleSavedAt),
  );
  const noteDirty = Boolean(selected && note.trim() !== (selected.reviewNote ?? '').trim());
  const reviewButtonsDisabled =
    reviewBusy !== null || batchBusy !== null || clearing;

  /* ---------------- 基础动作 ---------------- */
  const focusSelectedOrQueue = useCallback(() => {
    if (selectedId) {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.event-row-open'));
      const target = buttons.find((button) => button.dataset.eventOpen === selectedId);
      if (target) {
        target.focus({ preventScroll: false });
        target.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
    queueRef.current?.focus({ preventScroll: false });
  }, [selectedId]);

  const focusQueue = useCallback(() => {
    window.requestAnimationFrame(() => {
      queueRef.current?.focus({ preventScroll: false });
    });
  }, []);

  /** 操作后按钮可能被禁用或卸载；若焦点落回 body 或禁用控件，则归还到当前事件/队列。 */
  const restoreFocusAfterAction = useCallback(() => {
    window.setTimeout(() => {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || (active as HTMLButtonElement).disabled) {
        focusSelectedOrQueue();
      }
    }, 0);
  }, [focusSelectedOrQueue]);

  const resetFilters = useCallback(() => {
    setTypeFilter('all');
    setStatusFilter('all');
    setCameraFilter('all');
    setQuery('');
    setFromDate('');
    setToDate('');
  }, []);

  const removeFilterSuggestion = (key: FilterSuggestion['key']) => {
    switch (key) {
      case 'query':
        setQuery('');
        break;
      case 'type':
        setTypeFilter('all');
        break;
      case 'status':
        setStatusFilter('all');
        break;
      case 'camera':
        setCameraFilter('all');
        break;
      case 'date':
        setFromDate('');
        setToDate('');
        break;
      default:
        break;
    }
    focusQueue();
  };

  /* ---------------- 同步 effects ---------------- */
  /* 从总览等页面跳转时：清除全部筛选并直接选中目标事件 */
  useEffect(() => {
    if (!focusEvent) return;
    const target = events.find((event) => event.id === focusEvent.id);
    if (!target) return;
    setTypeFilter('all');
    setStatusFilter('all');
    setCameraFilter('all');
    setQuery('');
    setFromDate('');
    setToDate('');
    setKeysOpen(false);
    setSelectedIds(new Set());
    setSelectedId(target.id);
  }, [focusEvent, events]);

  /* 摄像头筛选指向的工位不再存在时回到全部 */
  useEffect(() => {
    if (cameraFilter !== 'all' && !cameraOptions.some((option) => option.id === cameraFilter)) {
      setCameraFilter('all');
    }
  }, [cameraFilter, cameraOptions]);

  /* 筛选结果变化时：只保留仍可见的已选项（批量只作用于当前筛选结果） */
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const visible = new Set(filtered.map((event) => event.id));
    let changed = false;
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (visible.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) setSelectedIds(next);
  }, [filtered, selectedIds]);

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

  /* ---------------- 刷新 / 复核 ---------------- */
  const refreshAfterMutation = async () => {
    if (onEventsRefresh) await onEventsRefresh();
    else await onRefresh();
  };

  const pushUndo = (label: string, items: EventReviewChange[], focusOnMount: boolean) => {
    if (items.length === 0) return;
    undoKeyRef.current += 1;
    setUndoState({ key: undoKeyRef.current, label, items, focusOnMount });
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
    if (!selected || reviewBusy || batchBusy || clearing) return;
    const target = selected;
    const previous: EventReviewChange = {
      id: target.id,
      status: target.reviewStatus,
      note: target.reviewNote ?? '',
    };
    const trimmed = note.trim();
    setReviewBusy(action);
    try {
      await onReview(target.id, status, trimmed);
      pushUndo(`${reviewStatusLabel(status)} 1 条`, [previous], false);
      const label = reviewStatusLabel(status);
      notify('success', `${label}${trimmed ? '，并保存复核备注' : ''}。`);
      restoreFocusAfterAction();
    } catch (err) {
      notify('error', `更新事件状态失败：${friendlyError(err)}`);
    } finally {
      setReviewBusy(null);
    }
  };

  const handleSaveNote = async () => {
    if (!selected || reviewBusy || batchBusy || clearing) return;
    setReviewBusy('note');
    try {
      await onReview(selected.id, selected.reviewStatus, note.trim());
      notify('success', '复核备注已保存。');
      restoreFocusAfterAction();
    } catch (err) {
      notify('error', `保存复核备注失败：${friendlyError(err)}`);
    } finally {
      setReviewBusy(null);
    }
  };

  const handleBatch = async (status: BulkReviewStatus) => {
    if (batchBusy || reviewBusy || clearing) return;
    const targets = filtered.filter((event) => selectedIds.has(event.id));
    if (targets.length === 0) return;
    const previousById = new Map(
      targets.map((event) => [
        event.id,
        { id: event.id, status: event.reviewStatus, note: event.reviewNote ?? '' } as EventReviewChange,
      ]),
    );
    setBatchBusy(status);
    try {
      const changes: EventReviewChange[] = targets.map((event) => ({
        id: event.id,
        status,
      }));
      const result = await api.updateEventReviews(changes);
      const updatedIds = new Set(result.updated.map((event) => event.id));
      const undoItems = changes
        .filter((change) => updatedIds.has(change.id))
        .map((change) => previousById.get(change.id))
        .filter((item): item is EventReviewChange => Boolean(item));
      setSelectedIds(new Set());
      const actionLabel = status === 'confirmed' ? '已确认' : '已标记误报';
      if (undoItems.length > 0) {
        pushUndo(`${actionLabel} ${undoItems.length} 条`, undoItems, true);
      }
      try {
        await refreshAfterMutation();
      } catch {
        /* 列表刷新失败由 App 的错误状态承接；复核结果已写入 API */
      }
      if (updatedIds.size > 0) {
        notify('success', `${actionLabel} ${updatedIds.size} 条事件${result.missing.length ? '，其余事件已不存在' : ''}。`);
      } else if (result.missing.length > 0) {
        notify('error', '所选事件已不存在，未更新任何记录。');
      }
      if (updatedIds.size === 0) focusSelectedOrQueue();
    } catch (err) {
      notify('error', `批量复核失败：${friendlyError(err)}`);
    } finally {
      setBatchBusy(null);
    }
  };

  const handleUndo = async () => {
    if (!undoState || undoBusy || reviewBusy || batchBusy || clearing) return;
    const current = undoState;
    setUndoBusy(true);
    try {
      const result = await api.updateEventReviews(current.items);
      try {
        await refreshAfterMutation();
      } catch {
        /* 列表刷新失败不撤销已成功的恢复操作 */
      }
      setUndoState((prev) => (prev?.key === current.key ? null : prev));
      const restored = result.updated.length;
      const missingCount = result.missing.length;
      if (restored > 0 && missingCount > 0) {
        notify('info', `已撤销 ${restored} 条记录；${missingCount} 条事件已不存在。`);
      } else if (restored > 0) {
        notify('success', `已撤销上一批复核（${restored} 条）。`);
      } else {
        notify('error', '未能撤销：相关事件已不存在。');
      }
      window.setTimeout(() => {
        focusSelectedOrQueue();
      }, 0);
    } catch (err) {
      notify('error', `撤销失败：${friendlyError(err)}`);
    } finally {
      setUndoBusy(false);
    }
  };

  const handleSample = async () => {
    if (!selected || sampleBusy || clearing) return;
    if (sampleSaved) return;
    const target = selected;
    setSampleBusy(true);
    try {
      const result = await api.addMisreportSample(target.id, note.trim() || undefined);
      if (!result.saved) {
        notify('error', `加入误报样本失败：${result.error ?? '未知错误'}`);
        return;
      }
      setLocalSamples((prev) => ({ ...prev, [target.id]: Date.now() }));
      try {
        await refreshAfterMutation();
      } catch {
        /* 事件列表稍后由 App 刷新；本地样本状态已更新 */
      }
      notify(
        'success',
        `已加入误报样本${typeof result.count === 'number' ? `（样本库共 ${result.count} 条）` : ''}。`,
      );
      restoreFocusAfterAction();
    } catch (err) {
      notify('error', `加入误报样本失败：${friendlyError(err)}`);
    } finally {
      setSampleBusy(false);
    }
  };

  const handleClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await onClear();
      setClearOpen(false);
      setSelectedId(null);
      setSelectedIds(new Set());
      setUndoState(null);
      setLocalSamples({});
      setNote('');
      setKeysOpen(false);
      notify('success', '事件已清空，告警队列也已关闭。');
    } catch (err) {
      notify('error', `清空事件失败：${friendlyError(err)}`);
    } finally {
      setClearing(false);
    }
  };

  const handleExport = async () => {
    if (exportBusy || filtered.length === 0) return;
    setExportBusy(true);
    try {
      const csv = buildEventsCsv(filtered);
      const fileName = `安修卫士-事件-${formatDateStamp(Date.now())}.csv`;
      const result = await api.saveCsv(csv, fileName);
      if (result.saved) {
        const pathPart = result.path ? ` · ${result.path}` : '';
        notify(
          'success',
          isDemo
            ? `CSV 已生成（演示模式：通过浏览器下载，当前筛选 ${filtered.length} 条）${pathPart}`
            : `CSV 已导出（当前筛选 ${filtered.length} 条）${pathPart}`,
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

  /* ---------------- 选择 / 日期 / 快捷键 ---------------- */
  const toggleSelect = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const handleToggleAll = (checked: boolean) => {
    if (checked) setSelectedIds(new Set(filtered.map((event) => event.id)));
    else setSelectedIds(new Set());
  };

  const clearBatchSelection = () => {
    const active = document.activeElement;
    const inBottom =
      active instanceof HTMLElement && active.closest('.ev-bottom-stack') !== null;
    setSelectedIds(new Set());
    if (inBottom) {
      window.requestAnimationFrame(() => focusSelectedOrQueue());
    }
  };

  const handleFromDate = (value: string) => {
    setFromDate(value);
    if (value && toDate && value > toDate) setToDate(value);
  };

  const handleToDate = (value: string) => {
    setToDate(value);
    if (value && fromDate && value < fromDate) setFromDate(value);
  };

  handleKeyDownRef.current = (event: KeyboardEvent) => {
    if (!active) return;
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (keysOpen) return; // EventsShortcuts 负责 Esc/关闭，期间抑制其他快捷键
    if (document.querySelector('.modal-backdrop')) return;
    if (isEditableTarget(event.target)) return;

    const key = event.key;
    if (key === '?' || key === '？') {
      event.preventDefault();
      setKeysOpen(true);
      return;
    }
    if (key === '/' || key === '／') {
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
      return;
    }
    if (key === 'Escape') {
      if (selectedIds.size > 0) {
        event.preventDefault();
        clearBatchSelection();
      }
      return;
    }
    if (event.shiftKey) return;
    const lower = key.toLowerCase();
    if (lower === 'j' || lower === 'k') {
      if (filtered.length === 0) return;
      event.preventDefault();
      const currentIndex = filtered.findIndex((item) => item.id === selectedId);
      let nextIndex: number;
      if (lower === 'j') nextIndex = currentIndex < 0 ? 0 : Math.min(filtered.length - 1, currentIndex + 1);
      else nextIndex = currentIndex < 0 ? filtered.length - 1 : Math.max(0, currentIndex - 1);
      const nextEvent = filtered[nextIndex];
      if (!nextEvent) return;
      setSelectedId(nextEvent.id);
      window.requestAnimationFrame(() => {
        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.event-row-open'));
        const target = buttons.find((button) => button.dataset.eventOpen === nextEvent.id);
        if (target) {
          target.focus({ preventScroll: false });
          target.scrollIntoView({ block: 'nearest' });
        }
      });
      return;
    }
    if (lower === 'c' || lower === 'f') {
      if (!selected || !selectedVisible) return;
      if (reviewBusy || batchBusy || clearing || loading) return;
      const status: ReviewStatus = lower === 'c' ? 'confirmed' : 'false_positive';
      if (selected.reviewStatus === status && !noteDirty) return;
      event.preventDefault();
      void handleReview(status, status);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKeyDownRef.current(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /* ---------------- 展示辅助 ---------------- */
  const confidenceText = (() => {
    if (!selected) return '—';
    const confidence = selected.meta?.confidence;
    return typeof confidence === 'number' ? `${Math.round(confidence * 100)}%` : '—';
  })();
  const zoneName = (() => {
    const name = selected?.meta?.zoneName;
    return typeof name === 'string' && name ? name : '—';
  })();
  /** v1.2 扩展规则的关键证据（车辆类型/间距、人数/上限、启发式分数等） */
  const selectedFacts = selected ? eventMetaFacts(selected) : [];
  const selectedEngine = selected
    ? `${RULE_ENGINE_LABEL[ruleMeta(selected.type).engine]} · ${RULE_SCOPE_LABEL[ruleMeta(selected.type).scope]}`
    : '—';

  return (
    <div
      className={`page events-page ${selectedIds.size > 0 || undoState ? 'has-bottom-bar' : ''}`.trim()}
      data-testid="page-events"
    >
      <PageHeader
        title="事件中心"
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
              disabled={exportBusy || filtered.length === 0}
              title={
                filtered.length === 0
                  ? '当前筛选没有可导出事件'
                  : `导出当前筛选（${filtered.length} 条）为 CSV`
              }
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

      <div className="events-filters events-toolbar" data-testid="events-toolbar">
        <div className="ev-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={searchRef}
            type="search"
            className="ev-search-input"
            data-testid="events-search"
            placeholder="搜索标题、规则、人员、摄像头"
            aria-label="搜索事件"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="ev-search-clear icon-plain"
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              aria-label="清空搜索"
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <label className="filter-group ev-filter">
          <span className="filter-label">类型</span>
          <select
            className="select filter-select"
            data-testid="type-filter"
            aria-label="按事件类型筛选"
            value={typeFilter}
            onChange={(event) => setTypeFilter(event.target.value as TypeFilter)}
          >
            <option value="all">全部类型（{sorted.length}）</option>
            {RULE_KEYS.map((key) => (
              <option key={key} value={key}>
                {RULE_META[key].label}（{typeCounts[key]}）
              </option>
            ))}
          </select>
        </label>

        <label className="filter-group ev-filter">
          <span className="filter-label">状态</span>
          <select
            className="select filter-select"
            data-testid="status-filter"
            aria-label="按复核状态筛选"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
          >
            {STATUS_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}（{statusCounts[item.value]}）
              </option>
            ))}
          </select>
        </label>

        <label className="filter-group ev-filter">
          <span className="filter-label">摄像头</span>
          <select
            className="select filter-select ev-camera-select"
            data-testid="camera-filter"
            aria-label="按摄像头筛选"
            value={cameraFilter}
            onChange={(event) => setCameraFilter(event.target.value)}
          >
            <option value="all">全部摄像头（{sorted.length}）</option>
            {cameraOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}（{option.count}）
              </option>
            ))}
            {cameraFilter !== 'all' &&
            !cameraOptions.some((option) => option.id === cameraFilter) ? (
              <option value={cameraFilter}>{cameraFilter}（0）</option>
            ) : null}
          </select>
        </label>

        <div className="ev-date" role="group" aria-label="日期范围">
          <span className="filter-label">日期</span>
          <input
            type="date"
            className="input ev-date-input"
            lang="zh-CN"
            data-testid="date-from"
            aria-label="开始日期"
            value={fromDate}
            max={toDate || undefined}
            onChange={(event) => handleFromDate(event.target.value)}
          />
          <span className="ev-date-sep" aria-hidden="true">
            –
          </span>
          <input
            type="date"
            className="input ev-date-input"
            lang="zh-CN"
            data-testid="date-to"
            aria-label="结束日期"
            value={toDate}
            min={fromDate || undefined}
            onChange={(event) => handleToDate(event.target.value)}
          />
        </div>

        <div className="ev-toolbar-end">
          <span className="filter-summary ev-count" aria-live="polite">
            显示 <b>{filtered.length}</b> 条
          </span>
          {filtersActive ? (
            <button type="button" className="link-btn filter-reset" onClick={resetFilters}>
              重置筛选
            </button>
          ) : null}
          <EventsShortcuts open={keysOpen} onOpenChange={setKeysOpen} />
        </div>
      </div>

      <div className="events-workspace">
        <section
          className="event-queue"
          aria-label="事件列表"
          ref={queueRef}
          tabIndex={-1}
          data-testid="event-queue"
        >
          <header className="queue-head">
            <h2>
              事件列表 <span className="head-count">{filtered.length}</span>
            </h2>
            {filtered.length > 0 ? (
              <EventsCheckbox
                className="queue-select-all"
                inputTestId="select-all-events"
                checked={allVisibleSelected}
                indeterminate={someVisibleSelected}
                onChange={handleToggleAll}
                label={allVisibleSelected ? '取消全选当前筛选结果' : '全选当前筛选结果'}
                disabled={batchBusy !== null || loading}
              >
                全选
              </EventsCheckbox>
            ) : null}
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
                    前往实时画面
                  </button>
                )
              }
            />
          ) : filtered.length === 0 ? (
            <EventsEmptySearch
              suggestions={suggestions}
              onRemove={removeFilterSuggestion}
              onReset={() => {
                resetFilters();
                focusQueue();
              }}
            />
          ) : (
            <div className="event-list" role="list">
              {filtered.map((event) => {
                const active = event.id === selectedId;
                const checked = selectedIds.has(event.id);
                const RuleIcon = RULE_ICON[event.type] ?? History;
                return (
                  <div
                    key={event.id}
                    role="listitem"
                    className={`event-row ${active ? 'is-selected' : ''}`}
                    onClick={() => setSelectedId(event.id)}
                    data-testid={`event-row-${event.id}`}
                  >
                    <span
                      className="event-row-pick"
                      onClick={(clickEvent) => clickEvent.stopPropagation()}
                    >
                      <EventsCheckbox
                        checked={checked}
                        onChange={(next) => toggleSelect(event.id, next)}
                        label={`${checked ? '取消选择' : '选择'}事件：${eventTitle(event)}`}
                        inputTestId={`event-check-${event.id}`}
                        disabled={batchBusy !== null || loading}
                      />
                    </span>
                    <button
                      type="button"
                      className="event-row-open"
                      aria-pressed={active}
                      data-event-open={event.id}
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
                          {eventTrackTag(event) ? (
                            <span>
                              <UserRound size={11} aria-hidden="true" />
                              {eventTrackTag(event)!.replace(/^人员\s*/, '')}
                            </span>
                          ) : null}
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
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="event-case" aria-label="事件详情">
          {!selected ? (
            <EmptyState
              icon={ImageOff}
              title={
                sorted.length === 0
                  ? '暂无可查看的事件'
                  : filtered.length === 0
                    ? '当前筛选下没有可查看的详情'
                    : '选择一条事件查看详情'
              }
            />
          ) : (
            <article className="event-case-inner">
              <EventsCaseMedia
                key={selected.id}
                event={selected}
                api={api}
                onRefresh={onEventsRefresh ?? onRefresh}
              />

              <div className="case-body">
                <div className="case-title-row">
                  <h2 className="case-title">{eventTitle(selected)}</h2>
                  <div className="case-flags">
                    <SeverityBadge severity={selected.severity} />
                    <ReviewBadge status={selected.reviewStatus} />
                    {sampleSaved ? (
                      <span className="case-sample-saved" data-testid="sample-saved">
                        <BookmarkCheck size={14} aria-hidden="true" />
                        已加入样本
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm btn-outline case-sample-btn"
                        data-testid="add-sample"
                        onClick={() => void handleSample()}
                        disabled={sampleBusy || clearing}
                        title="将本条事件加入误报样本库"
                      >
                        {sampleBusy ? (
                          <Spinner size={14} />
                        ) : (
                          <BookmarkPlus size={14} aria-hidden="true" />
                        )}
                        加入误报样本
                      </button>
                    )}
                  </div>
                </div>
                <p className="case-message">{eventMessage(selected)}</p>
                {selected.detail ? <p className="case-detail">{selected.detail}</p> : null}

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
                    disabled={reviewBusy !== null || batchBusy !== null}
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
                </div>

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
                    <dt>规则引擎</dt>
                    <dd>{selectedEngine}</dd>
                  </div>
                  <div>
                    <dt>所属区域</dt>
                    <dd>{zoneName}</dd>
                  </div>
                  {selectedFacts.map((fact) => (
                    <div key={fact.label} className="case-meta-fact">
                      <dt>{fact.label}</dt>
                      <dd className="num">{fact.value}</dd>
                    </div>
                  ))}
                  <div>
                    <dt>快照文件</dt>
                    <dd className="mono">{selected.snapshotFile || '—'}</dd>
                  </div>
                </dl>
              </div>
            </article>
          )}
        </section>
      </div>

      {selectedIds.size > 0 || undoState ? (
        <div className="ev-bottom-stack" data-testid="events-bottom-stack">
          {selectedIds.size > 0 ? (
            <EventsBulkDock
              count={selectedIds.size}
              busy={batchBusy}
              onConfirm={() => void handleBatch('confirmed')}
              onFalsePositive={() => void handleBatch('false_positive')}
              onClear={clearBatchSelection}
            />
          ) : null}
          {undoState ? (
            <EventsUndoBar
              key={undoState.key}
              label={undoState.label}
              busy={undoBusy || reviewBusy !== null || batchBusy !== null}
              onUndo={() => void handleUndo()}
              onExpire={() =>
                setUndoState((prev) => (prev?.key === undoState.key ? null : prev))
              }
              focusOnMount={undoState.focusOnMount}
            />
          ) : null}
        </div>
      ) : null}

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
