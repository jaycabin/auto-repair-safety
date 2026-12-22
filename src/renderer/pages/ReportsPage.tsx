import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  ArrowRight,
  CalendarDays,
  Camera,
  ChartColumn,
  FileDown,
  Printer,
  RefreshCw,
} from 'lucide-react';
import type { AutoRepairApi, EventRecord } from '../../shared/types';
import type { PageKey, ToastKind } from '../appTypes';
import { RollingNumber } from '../components/RollingNumber';
import { ReportsPeriodControl, type PeriodOption } from '../components/reports-PeriodControl';
import { EmptyState, InlineNotice, PageHeader, Spinner } from '../components/ui';
import { friendlyError } from '../lib/format';
import {
  buildReport,
  buildReportCsv,
  defaultCustomRange,
  resolveReportRange,
  type ReportPeriod,
  type ReportRuleRow,
  type ReportCameraRow,
} from '../lib/reports';
import '../styles/reports.css';

export interface ReportsPageProps {
  events: EventRecord[];
  loading: boolean;
  error: string | null;
  api: AutoRepairApi;
  notify: (kind: ToastKind, message: string) => void;
  onRefresh?: () => Promise<void> | void;
  isDemo?: boolean;
  navigate?: (page: PageKey) => void;
}

const PERIOD_OPTIONS: ReadonlyArray<PeriodOption<ReportPeriod>> = [
  { value: 'today', label: '今日' },
  { value: 'week', label: '本周' },
  { value: 'custom', label: '自定义' },
];

function ReportKpi({
  label,
  value,
  tone,
  testId,
}: {
  label: string;
  value: number;
  tone?: 'danger' | 'warn' | 'ok';
  testId?: string;
}) {
  return (
    <div className={`rpt-kpi ${tone ? `is-${tone}` : ''}`.trim()} data-testid={testId}>
      <div className="rpt-kpi-value">
        <span className="rpt-kpi-roll">
          <RollingNumber value={value} />
        </span>
        <span className="rpt-kpi-plain num">{value}</span>
      </div>
      <div className="rpt-kpi-label">{label}</div>
    </div>
  );
}

function CountCell({ value, strong = false }: { value: number; strong?: boolean }) {
  return <td className={strong ? 'rpt-num is-strong' : 'rpt-num'}>{value}</td>;
}

function RuleRows({ rows, total }: { rows: ReportRuleRow[]; total: number }) {
  return (
    <>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row" title={row.label}>
              {row.label}
            </th>
            <CountCell value={row.count} strong />
            <CountCell value={row.open} />
            <CountCell value={row.confirmed} />
            <CountCell value={row.falsePositive} />
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">合计</th>
          <CountCell value={total} />
          <CountCell value={rows.reduce((sum, row) => sum + row.open, 0)} />
          <CountCell value={rows.reduce((sum, row) => sum + row.confirmed, 0)} />
          <CountCell value={rows.reduce((sum, row) => sum + row.falsePositive, 0)} />
        </tr>
      </tfoot>
    </>
  );
}

function CameraRows({ rows, total }: { rows: ReportCameraRow[]; total: number }) {
  return (
    <>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <th scope="row" title={row.label}>
              {row.label}
            </th>
            <CountCell value={row.count} strong />
            <CountCell value={row.open} />
            <CountCell value={row.confirmed} />
            <CountCell value={row.falsePositive} />
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">合计</th>
          <CountCell value={total} />
          <CountCell value={rows.reduce((sum, row) => sum + row.open, 0)} />
          <CountCell value={rows.reduce((sum, row) => sum + row.confirmed, 0)} />
          <CountCell value={rows.reduce((sum, row) => sum + row.falsePositive, 0)} />
        </tr>
      </tfoot>
    </>
  );
}

export function ReportsPage({
  events,
  loading,
  error,
  api,
  notify,
  onRefresh,
  isDemo = false,
  navigate,
}: ReportsPageProps) {
  const [period, setPeriod] = useState<ReportPeriod>('week');
  const [customRange, setCustomRange] = useState(() => defaultCustomRange());
  const [rangeTick, setRangeTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  const range = useMemo(
    () =>
      resolveReportRange({
        period,
        fromDate: customRange.fromDate,
        toDate: customRange.toDate,
      }),
    [period, customRange, rangeTick],
  );
  const report = useMemo(() => buildReport(events, range), [events, range]);
  const hasEvents = events.length > 0;
  const hasRangeEvents = report.total > 0;
  const ruleRows = useMemo(() => report.byRule.filter((row) => row.count > 0), [report]);
  const cameraRows = report.byCamera;

  const showBarValues = report.range.dayCount <= 14;
  const labelEvery =
    report.range.dayCount <= 7
      ? 1
      : report.range.dayCount <= 14
        ? 2
        : Math.ceil(report.range.dayCount / 10);
  const chartMinWidth =
    report.range.dayCount > 7 ? `${report.range.dayCount * 36}px` : undefined;

  const handleRefresh = async () => {
    if (!onRefresh || refreshing || loading) return;
    setRefreshing(true);
    try {
      await onRefresh();
      setRangeTick((tick) => tick + 1);
    } catch (err) {
      notify('error', `刷新事件失败：${friendlyError(err)}`);
    } finally {
      setRefreshing(false);
    }
  };

  const handleCustomFrom = (value: string) => {
    setCustomRange((prev) => {
      let toDate = prev.toDate;
      if (value && toDate && value > toDate) toDate = value;
      return { fromDate: value, toDate };
    });
  };

  const handleCustomTo = (value: string) => {
    setCustomRange((prev) => {
      let fromDate = prev.fromDate;
      if (value && fromDate && value < fromDate) fromDate = value;
      return { fromDate, toDate: value };
    });
  };

  const handleExport = async () => {
    if (exportBusy || !hasRangeEvents) return;
    setExportBusy(true);
    try {
      const csv = buildReportCsv(report);
      const fileName = `安修卫士-报表-${range.fromDate}_${range.toDate}.csv`;
      const result = await api.saveCsv(csv, fileName);
      if (result.saved) {
        const pathPart = result.path ? ` · ${result.path}` : '';
        notify(
          'success',
          isDemo
            ? `CSV 已生成（演示模式：通过浏览器下载，共 ${report.total} 条）${pathPart}`
            : `CSV 已导出（共 ${report.total} 条）${pathPart}`,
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

  const handlePrint = () => {
    if (!hasRangeEvents) return;
    window.print();
  };

  return (
    <div className="page reports-page" data-testid="page-reports" aria-busy={loading}>
      <PageHeader
        title="报表"
        actions={
          <>
            {onRefresh ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="reports-refresh"
                onClick={() => void handleRefresh()}
                disabled={refreshing || loading}
                title="重新读取事件列表"
              >
                <RefreshCw
                  size={15}
                  className={refreshing || loading ? 'spin' : ''}
                  aria-hidden="true"
                />
                刷新
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-outline btn-sm"
              data-testid="reports-export"
              onClick={() => void handleExport()}
              disabled={exportBusy || !hasRangeEvents}
              title={
                hasRangeEvents
                  ? `导出当前区间（${report.total} 条）为 CSV`
                  : '当前区间没有可导出事件'
              }
            >
              {exportBusy ? <Spinner size={14} /> : <FileDown size={15} aria-hidden="true" />}
              导出 CSV
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="reports-print"
              onClick={handlePrint}
              disabled={!hasRangeEvents}
              title={hasRangeEvents ? '打印当前报表' : '当前区间没有可打印事件'}
            >
              <Printer size={15} aria-hidden="true" />
              打印
            </button>
          </>
        }
      />

      {error ? (
        <InlineNotice
          tone="error"
          action={
            onRefresh ? (
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={() => void handleRefresh()}
              >
                重试
              </button>
            ) : undefined
          }
        >
          <strong>事件读取失败：</strong>
          {error}
        </InlineNotice>
      ) : null}

      {loading && !hasEvents ? (
        <div className="reports-loading" data-testid="reports-loading">
          <Spinner size={18} />
          <span>正在读取事件…</span>
        </div>
      ) : !hasEvents ? (
        <div className="rpt-state-card" data-testid="reports-empty">
          <EmptyState
            icon={ChartColumn}
            title="还没有可汇总的事件"
            action={
              navigate ? (
                <button type="button" className="btn btn-primary" onClick={() => navigate('live')}>
                  <Camera size={15} aria-hidden="true" />
                  前往实时画面
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <div className="reports-controls" data-testid="reports-controls">
            <ReportsPeriodControl
              value={period}
              options={PERIOD_OPTIONS}
              onChange={setPeriod}
              label="报表周期"
            />

            {period === 'custom' ? (
              <div className="rpt-custom-range" role="group" aria-label="自定义日期范围">
                <input
                  type="date"
                  className="input rpt-date"
                  lang="zh-CN"
                  data-testid="reports-date-from"
                  aria-label="开始日期"
                  value={customRange.fromDate}
                  max={customRange.toDate || undefined}
                  onChange={(event) => handleCustomFrom(event.target.value)}
                />
                <span className="rpt-date-sep" aria-hidden="true">
                  –
                </span>
                <input
                  type="date"
                  className="input rpt-date"
                  lang="zh-CN"
                  data-testid="reports-date-to"
                  aria-label="结束日期"
                  value={customRange.toDate}
                  min={customRange.fromDate || undefined}
                  onChange={(event) => handleCustomTo(event.target.value)}
                />
              </div>
            ) : null}

            <span className="rpt-range" data-testid="reports-range">
              <CalendarDays size={13} aria-hidden="true" />
              {range.rangeText}
              <span className="rpt-range-days">· {range.dayCount} 天</span>
            </span>

            {loading || refreshing ? (
              <span className="rpt-updating" role="status">
                <Spinner size={12} />
                更新中
              </span>
            ) : null}
          </div>

          {!hasRangeEvents ? (
            <div className="rpt-state-card" data-testid="reports-empty">
              <EmptyState
                icon={ChartColumn}
                title="该区间暂无事件"
                action={
                  navigate ? (
                    <button
                      type="button"
                      className="btn btn-outline"
                      onClick={() => navigate('events')}
                    >
                      <ArrowRight size={15} aria-hidden="true" />
                      查看事件中心
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className="reports-kpis" data-testid="reports-kpis">
                <ReportKpi label="事件总数" value={report.total} testId="report-kpi-total" />
                <ReportKpi
                  label="高优先级"
                  value={report.high}
                  tone={report.high > 0 ? 'danger' : undefined}
                  testId="report-kpi-high"
                />
                <ReportKpi
                  label="待处理"
                  value={report.open}
                  tone={report.open > 0 ? 'warn' : undefined}
                  testId="report-kpi-open"
                />
                <ReportKpi
                  label="已确认"
                  value={report.confirmed}
                  tone={report.confirmed > 0 ? 'ok' : undefined}
                  testId="report-kpi-confirmed"
                />
                <ReportKpi
                  label="误报"
                  value={report.falsePositive}
                  testId="report-kpi-false-positive"
                />
              </div>

              <section
                className="rpt-card rpt-trend"
                aria-labelledby="rpt-trend-title"
                data-testid="reports-trend"
              >
                <header className="rpt-card-head">
                  <h2 id="rpt-trend-title">按日趋势</h2>
                  <div className="rpt-legend" aria-label="严重级别">
                    <span className="rpt-legend-item">
                      <i className="rpt-legend-dot is-high" aria-hidden="true" />
                      高
                    </span>
                    <span className="rpt-legend-item">
                      <i className="rpt-legend-dot is-medium" aria-hidden="true" />
                      中
                    </span>
                    <span className="rpt-legend-item">
                      <i className="rpt-legend-dot is-low" aria-hidden="true" />
                      低
                    </span>
                  </div>
                </header>

                <div
                  className="rpt-chart-scroll"
                  tabIndex={chartMinWidth ? 0 : undefined}
                  aria-label={chartMinWidth ? '按日趋势图，可横向滚动' : undefined}
                >
                  <div
                    key={`${range.fromDate}-${range.toDate}`}
                    className={`rpt-bars ${report.byDay.length === 1 ? 'is-single' : ''}`.trim()}
                    style={{ minWidth: chartMinWidth }}
                    data-testid="reports-bars"
                  >
                    {report.byDay.map((day, index) => {
                      const heightPct =
                        report.maxDayCount > 0
                          ? Math.max(2, (day.count / report.maxDayCount) * 100)
                          : 0;
                      const tick = report.range.period === 'week' ? day.weekday : day.label;
                      const showTick =
                        index % labelEvery === 0 || index === report.byDay.length - 1;
                      return (
                        <div
                          key={day.key}
                          className="rpt-bar-col"
                          role="img"
                          title={`${day.date}：${day.count} 条（高 ${day.high} / 中 ${day.medium} / 低 ${day.low}）`}
                          aria-label={`${day.date}：${day.count} 条，高 ${day.high}，中 ${day.medium}，低 ${day.low}`}
                        >
                          <span className="rpt-bar-value">
                            {showBarValues && day.count > 0 ? day.count : ''}
                          </span>
                          <span className="rpt-bar-track">
                            {day.count > 0 ? (
                              <span
                                className="rpt-bar-stack"
                                style={
                                  {
                                    height: `${heightPct}%`,
                                    '--i': index,
                                  } as CSSProperties
                                }
                              >
                                {day.low > 0 ? (
                                  <span
                                    className="rpt-bar-seg is-low"
                                    style={{ flexGrow: day.low }}
                                  />
                                ) : null}
                                {day.medium > 0 ? (
                                  <span
                                    className="rpt-bar-seg is-medium"
                                    style={{ flexGrow: day.medium }}
                                  />
                                ) : null}
                                {day.high > 0 ? (
                                  <span
                                    className="rpt-bar-seg is-high"
                                    style={{ flexGrow: day.high }}
                                  />
                                ) : null}
                              </span>
                            ) : null}
                          </span>
                          <span className={`rpt-bar-label ${showTick ? '' : 'is-muted'}`.trim()}>
                            {showTick ? tick : ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </section>

              <div className="rpt-tables">
                <section
                  className="rpt-card rpt-table-card"
                  aria-labelledby="rpt-rule-title"
                  data-testid="reports-rule-table"
                >
                  <header className="rpt-card-head">
                    <h2 id="rpt-rule-title">按规则</h2>
                  </header>
                  <div className="rpt-table-wrap">
                    <table className="rpt-table">
                      <caption className="visually-hidden">按规则统计事件</caption>
                      <thead>
                        <tr>
                          <th scope="col">规则</th>
                          <th scope="col">事件</th>
                          <th scope="col">待处理</th>
                          <th scope="col">已确认</th>
                          <th scope="col">误报</th>
                        </tr>
                      </thead>
                      <RuleRows rows={ruleRows} total={report.total} />
                    </table>
                  </div>
                </section>

                <section
                  className="rpt-card rpt-table-card"
                  aria-labelledby="rpt-camera-title"
                  data-testid="reports-camera-table"
                >
                  <header className="rpt-card-head">
                    <h2 id="rpt-camera-title">按工位</h2>
                  </header>
                  <div className="rpt-table-wrap">
                    <table className="rpt-table">
                      <caption className="visually-hidden">按工位统计事件</caption>
                      <thead>
                        <tr>
                          <th scope="col">工位</th>
                          <th scope="col">事件</th>
                          <th scope="col">待处理</th>
                          <th scope="col">已确认</th>
                          <th scope="col">误报</th>
                        </tr>
                      </thead>
                      <CameraRows rows={cameraRows} total={report.total} />
                    </table>
                  </div>
                </section>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
