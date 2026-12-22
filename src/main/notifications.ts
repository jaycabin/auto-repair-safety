import { createHmac } from 'node:crypto';
import type {
  EventRecord,
  NotificationSettings,
  NotificationTestResult,
  Severity,
  WebhookChannel,
} from '../shared/types';

/**
 * 通知集成（#13）：企业微信 / 钉钉 / 飞书 / 通用 webhook。
 *
 * - 不依赖 Electron；可用注入的 fetchImpl 做本地 mock HTTP 单测。
 * - 默认关闭：`NotificationSettings.enabled !== true` 时 **零出站请求**。
 * - 仅当 `settings.enabled` 开启、事件严重级别达到 `minSeverity`、且存在
 *   已启用渠道时才发送；渠道 `enabled=false` 永远不发送（测试接口除外）。
 * - 加签：钉钉（URL timestamp+sign）、飞书（body timestamp+sign）；企业微信
 *   使用 webhook URL 自带 key；通用 webhook 发送结构化 JSON。
 * - 去重：同一 `event.id + channel.id` 成功送达后不再重复发送（进程内，
 *   默认保留 24 小时 / 最多 2000 条）；发送失败不记入去重，可重试。
 * - 超时：每个请求独立 AbortController，默认 10 秒，超时返回错误而不抛出。
 * - 不做自动审计：主进程可根据返回结果写 AuditLog（见完成消息）。
 *
 * 企业微信/钉钉/飞书响应中的业务错误（errcode/code/StatusCode != 0）即使
 * HTTP 200 也按失败返回；通用 webhook 不解析业务字段（只要 HTTP 2xx 即成功）。
 */

export type NotificationProvider = WebhookChannel['provider'];

export interface NotificationFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export interface NotificationFetchResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type NotificationFetch = (url: string, init?: NotificationFetchInit) => Promise<NotificationFetchResponse>;

export interface NotificationServiceOptions {
  /** 单次请求超时（毫秒），默认 10000 */
  timeoutMs?: number;
  /** 可注入时钟（签名时间戳与去重 TTL），默认 Date.now */
  now?: () => number;
  /** 可注入 fetch（测试/特殊运行环境）；默认 globalThis.fetch */
  fetchImpl?: NotificationFetch;
  /** 去重记录保留时间（毫秒），默认 24 小时 */
  dedupeTtlMs?: number;
  /** 去重 Map 上限（默认 2000；超出时淘汰最旧） */
  maxDedupeEntries?: number;
}

export interface NotificationDeliveryResult {
  channelId: string;
  channelName: string;
  provider: NotificationProvider;
  ok: boolean;
  status?: number;
  error?: string;
}

export interface NotificationDispatchResult {
  attempted: boolean;
  skipped?: 'disabled' | 'severity' | 'no-channels' | 'duplicate' | 'invalid-event';
  sent: number;
  failed: number;
  results: NotificationDeliveryResult[];
}

export interface WebhookRequest {
  url: string;
  headers: Record<string, string>;
  payload: Record<string, unknown>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_DEDUPE_ENTRIES = 2000;
const SEVERITY_RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3 };
const PROVIDERS: NotificationProvider[] = ['generic', 'wecom', 'dingtalk', 'feishu'];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatLocalTime(ms: number): string {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(
    date.getMinutes(),
  )}:${pad2(date.getSeconds())}`;
}

/** 事件通知正文（纯函数，便于单测）。includeDetail=false 时只发标题。 */
export function formatEventText(
  event: Pick<EventRecord, 'title' | 'message' | 'cameraName' | 'triggeredAt'>,
  includeDetail: boolean,
): string {
  const title = String(event.title || '安全事件');
  if (!includeDetail) return `【安修卫士】${title}`;
  return [
    `【安修卫士】${title}`,
    event.message || '',
    `工位：${event.cameraName || '未知工位'}`,
    `时间：${formatLocalTime(event.triggeredAt)}`,
  ]
    .filter((line) => line.length > 0)
    .join('\n');
}

/** 测试通知正文。 */
export function formatTestText(channel: Pick<WebhookChannel, 'name' | 'provider'>): string {
  return [
    '【安修卫士】测试通知',
    `渠道：${channel.name || channel.provider}`,
    '这是一条测试消息，收到即表示 Webhook 配置可用。',
  ].join('\n');
}

/** 校验渠道配置；返回错误文案，合法时返回 null。 */
export function validateWebhookChannel(channel: unknown): string | null {
  if (!channel || typeof channel !== 'object') return '通知渠道配置无效';
  const candidate = channel as Partial<WebhookChannel>;
  if (!PROVIDERS.includes(candidate.provider as NotificationProvider)) return '不支持的 Webhook 类型';
  if (typeof candidate.url !== 'string' || !candidate.url.trim()) return 'Webhook 地址需以 http:// 或 https:// 开头';
  const raw = candidate.url.trim();
  if (!/^https?:\/\//i.test(raw)) return 'Webhook 地址需以 http:// 或 https:// 开头';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Webhook 地址需以 http:// 或 https:// 开头';
    }
  } catch {
    return 'Webhook 地址格式不正确';
  }
  return null;
}

/**
 * 构造某个渠道的 HTTP 请求（URL/headers/payload）。
 * DingTalk：签名放在 URL 查询参数；Feishu：签名放在 JSON body；两者都使用
 * 渠道的 secret。WeCom 使用 URL 自带 key；通用 webhook 发送结构化事件 JSON。
 */
export function buildWebhookRequest(
  channel: WebhookChannel,
  text: string,
  options: { now?: number; event?: EventRecord } = {},
): WebhookRequest {
  const now = typeof options.now === 'number' && Number.isFinite(options.now) ? options.now : Date.now();
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  const provider = channel.provider;
  const secret = typeof channel.secret === 'string' ? channel.secret : '';

  if (provider === 'dingtalk') {
    let url = channel.url.trim();
    if (secret) {
      const timestamp = String(now);
      const stringToSign = `${timestamp}\n${secret}`;
      const sign = createHmac('sha256', secret).update(stringToSign).digest('base64');
      const signedUrl = new URL(url);
      signedUrl.searchParams.set('timestamp', timestamp);
      signedUrl.searchParams.set('sign', sign);
      url = signedUrl.toString();
    }
    return { url, headers, payload: { msgtype: 'text', text: { content: text } } };
  }

  if (provider === 'feishu') {
    const payload: Record<string, unknown> = { msg_type: 'text', content: { text } };
    if (secret) {
      const timestamp = String(Math.floor(now / 1000));
      const stringToSign = `${timestamp}\n${secret}`;
      const sign = createHmac('sha256', stringToSign).update('').digest('base64');
      payload.timestamp = timestamp;
      payload.sign = sign;
    }
    return { url: channel.url.trim(), headers, payload };
  }

  if (provider === 'wecom') {
    return { url: channel.url.trim(), headers, payload: { msgtype: 'text', text: { content: text } } };
  }

  const payload: Record<string, unknown> = {
    source: 'autorepairguard',
    kind: options.event ? 'event' : 'test',
    text,
    sentAt: now,
  };
  if (options.event) {
    const event = options.event;
    payload.event = {
      id: event.id,
      type: event.type,
      severity: event.severity,
      title: event.title,
      message: event.message,
      cameraId: event.cameraId,
      cameraName: event.cameraName,
      triggeredAt: event.triggeredAt,
    };
  }
  return { url: channel.url.trim(), headers, payload };
}

/** 从企业微信/钉钉/飞书响应中提取业务错误；无错误返回 undefined。 */
function extractBusinessError(rawBody: string): string | undefined {
  let body: unknown;
  try {
    body = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    return undefined;
  }
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  const code = record.errcode ?? record.code ?? record.StatusCode;
  if (typeof code === 'number' && code !== 0) {
    const message = record.errmsg ?? record.msg ?? record.StatusMessage ?? '';
    return `服务返回错误 ${code}${typeof message === 'string' && message ? `：${message.slice(0, 200)}` : ''}`;
  }
  return undefined;
}

export class NotificationService {
  private readonly timeoutMs: number;
  private readonly nowFn: () => number;
  private readonly fetchImpl: NotificationFetch | undefined;
  private readonly dedupeTtlMs: number;
  private readonly maxDedupeEntries: number;
  private readonly sent = new Map<string, number>();
  private readonly inflight = new Set<string>();

  constructor(options: NotificationServiceOptions = {}) {
    this.timeoutMs = Math.max(1, Math.floor(Number(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS));
    this.nowFn = options.now ?? (() => Date.now());
    this.fetchImpl =
      options.fetchImpl ??
      (typeof globalThis.fetch === 'function'
        ? (globalThis.fetch as unknown as NotificationFetch)
        : undefined);
    this.dedupeTtlMs = Math.max(
      1,
      Math.floor(Number(options.dedupeTtlMs ?? DEFAULT_DEDUPE_TTL_MS) || DEFAULT_DEDUPE_TTL_MS),
    );
    this.maxDedupeEntries = Math.max(
      1,
      Math.floor(Number(options.maxDedupeEntries ?? DEFAULT_MAX_DEDUPE_ENTRIES) || DEFAULT_MAX_DEDUPE_ENTRIES),
    );
  }

  /* ----------------------------- 测试接口 ----------------------------- */

  /**
   * 发送一条测试消息到给定渠道（忽略 channel.enabled 与全局通知开关；
   * 用于设置页“测试”按钮）。不抛出异常。
   */
  async testChannel(channel: WebhookChannel): Promise<NotificationTestResult> {
    const invalid = validateWebhookChannel(channel);
    if (invalid) return { ok: false, error: invalid };
    const text = formatTestText(channel);
    const result = await this.sendText(channel, text);
    return {
      ok: result.ok,
      ...(result.status !== undefined ? { status: result.status } : {}),
      ...(result.error ? { error: result.error } : {}),
    };
  }

  /** 与 preload API `testNotification` 对齐的别名。 */
  async testNotification(channel: WebhookChannel): Promise<NotificationTestResult> {
    return this.testChannel(channel);
  }

  /* ----------------------------- 事件通知 ----------------------------- */

  /**
   * 按配置推送一条新事件。永不抛出异常。
   * - 全局关闭 → attempted:false skipped:'disabled'（零出站请求）
   * - 严重级别不足 → skipped:'severity'
   * - 无已启用渠道 → skipped:'no-channels'
   * - 全部渠道已送达过该事件 → skipped:'duplicate'
   */
  async notifyEvent(event: EventRecord, settings: NotificationSettings): Promise<NotificationDispatchResult> {
    const skipped = (reason: NonNullable<NotificationDispatchResult['skipped']>): NotificationDispatchResult => ({
      attempted: false,
      skipped: reason,
      sent: 0,
      failed: 0,
      results: [],
    });
    if (!event || typeof event !== 'object' || typeof event.id !== 'string' || !event.id) return skipped('invalid-event');
    if (!settings || settings.enabled !== true) return skipped('disabled');

    const minRank = SEVERITY_RANK[settings.minSeverity] ?? SEVERITY_RANK.high;
    const eventRank = SEVERITY_RANK[event.severity] ?? 0;
    if (eventRank < minRank) return skipped('severity');

    const enabledChannels = (Array.isArray(settings.channels) ? settings.channels : []).filter(
      (channel) => !!channel && channel.enabled === true,
    );
    if (enabledChannels.length === 0) return skipped('no-channels');

    const now = this.nowFn();
    this.pruneDedupe(now);
    const targets: WebhookChannel[] = [];
    const keys: string[] = [];
    const seen = new Set<string>();
    for (const channel of enabledChannels) {
      const key = `${event.id}:${channel.id}`;
      if (seen.has(key) || this.sent.has(key) || this.inflight.has(key)) continue;
      seen.add(key);
      targets.push(channel);
      keys.push(key);
    }
    if (targets.length === 0) return skipped('duplicate');

    for (const key of keys) this.inflight.add(key);
    const includeDetail = settings.includeDetail !== false;
    const text = formatEventText(event, includeDetail);

    const results = await Promise.all(
      targets.map(async (channel, index): Promise<NotificationDeliveryResult> => {
        const key = keys[index];
        const base = {
          channelId: channel.id,
          channelName: channel.name || channel.provider,
          provider: channel.provider,
        };
        const invalid = validateWebhookChannel(channel);
        if (invalid) {
          this.inflight.delete(key);
          return { ...base, ok: false, error: invalid };
        }
        const delivery = await this.sendText(channel, text, event);
        this.inflight.delete(key);
        if (delivery.ok) this.markSent(key, this.nowFn());
        return {
          ...base,
          ok: delivery.ok,
          ...(delivery.status !== undefined ? { status: delivery.status } : {}),
          ...(delivery.error ? { error: delivery.error } : {}),
        };
      }),
    );

    const sent = results.filter((item) => item.ok).length;
    return { attempted: true, sent, failed: results.length - sent, results };
  }

  /** 清空去重记录（测试/管理员重置用）。 */
  resetDedupe(): void {
    this.sent.clear();
    this.inflight.clear();
  }

  /* ----------------------------- 内部 ----------------------------- */

  private async sendText(
    channel: WebhookChannel,
    text: string,
    event?: EventRecord,
  ): Promise<{ ok: boolean; status?: number; error?: string }> {
    const fetchImpl = this.fetchImpl;
    if (!fetchImpl) return { ok: false, error: '当前运行环境不支持网络请求（fetch 不可用）' };

    let request: WebhookRequest;
    try {
      request = buildWebhookRequest(channel, text, { now: this.nowFn(), ...(event ? { event } : {}) });
    } catch (error) {
      return { ok: false, error: `构建通知请求失败：${error instanceof Error ? error.message : String(error)}` };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetchImpl(request.url, {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify(request.payload),
        signal: controller.signal,
      });
      let rawBody = '';
      try {
        rawBody = await response.text();
      } catch {
        rawBody = '';
      }
      if (!response.ok) {
        const detail = rawBody.trim() ? `：${rawBody.trim().slice(0, 200)}` : '';
        return { ok: false, status: response.status, error: `HTTP ${response.status}${detail}` };
      }
      // 企业微信/钉钉/飞书在 HTTP 200 时也可能返回业务错误码；通用 webhook 不解析业务字段。
      const businessError = channel.provider === 'generic' ? undefined : extractBusinessError(rawBody);
      if (businessError) return { ok: false, status: response.status, error: businessError };
      return { ok: true, status: response.status };
    } catch (error) {
      if (controller.signal.aborted) {
        return { ok: false, error: `请求超时（${this.timeoutMs} ms）` };
      }
      return { ok: false, error: `发送失败：${error instanceof Error ? error.message : String(error)}` };
    } finally {
      clearTimeout(timer);
    }
  }

  private pruneDedupe(now: number): void {
    for (const [key, expiresAt] of this.sent) {
      if (expiresAt <= now) this.sent.delete(key);
    }
    while (this.sent.size > this.maxDedupeEntries) {
      const oldest = this.sent.keys().next().value;
      if (oldest === undefined) break;
      this.sent.delete(oldest);
    }
  }

  private markSent(key: string, now: number): void {
    this.pruneDedupe(now);
    this.sent.delete(key);
    this.sent.set(key, now + this.dedupeTtlMs);
    while (this.sent.size > this.maxDedupeEntries) {
      const oldest = this.sent.keys().next().value;
      if (oldest === undefined) break;
      this.sent.delete(oldest);
    }
  }
}
