import { afterEach, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  NotificationService,
  buildWebhookRequest,
  formatEventText,
  validateWebhookChannel,
  type NotificationFetch,
} from '../src/main/notifications';
import type { EventRecord, NotificationSettings, WebhookChannel } from '../src/shared/types';

const FIXED_NOW = 1_700_000_000_000;

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: any;
  raw: string;
}

const servers: Server[] = [];

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function defaultResponder(captured: CapturedRequest, res: ServerResponse): void {
  if (captured.url.startsWith('/wecom')) return sendJson(res, 200, { errcode: 0, errmsg: 'ok' });
  if (captured.url.startsWith('/dingtalk')) return sendJson(res, 200, { errcode: 0, errmsg: 'ok' });
  if (captured.url.startsWith('/feishu')) return sendJson(res, 200, { code: 0, msg: 'success' });
  if (captured.url.startsWith('/generic')) return sendJson(res, 200, { ok: true });
  if (captured.url.startsWith('/bad-business')) return sendJson(res, 200, { errcode: 93000, errmsg: 'invalid webhook' });
  if (captured.url.startsWith('/http-500')) return sendJson(res, 500, { errcode: 1, errmsg: 'server exploded' });
  return sendJson(res, 200, { ok: true });
}

async function startServer(
  responder: (captured: CapturedRequest, res: ServerResponse, index: number) => void = defaultResponder,
): Promise<{ baseUrl: string; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = raw;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      const captured: CapturedRequest = {
        url: req.url ?? '',
        method: req.method ?? '',
        headers: req.headers,
        body,
        raw,
      };
      requests.push(captured);
      responder(captured, res, requests.length - 1);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${address.port}`, requests };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    try {
      server.closeAllConnections?.();
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }
});

function makeChannel(
  provider: WebhookChannel['provider'],
  baseUrl: string,
  path: string,
  overrides: Partial<WebhookChannel> = {},
): WebhookChannel {
  return {
    id: `ch-${provider}`,
    name: `${provider} 渠道`,
    provider,
    url: `${baseUrl}${path}`,
    enabled: true,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<EventRecord> = {}): EventRecord {
  return {
    id: 'evt-1',
    type: 'helmet',
    severity: 'high',
    cameraId: 'cam-1',
    cameraName: '1 号工位',
    trackId: 1,
    startedAt: 2500,
    triggeredAt: 3000,
    title: '未佩戴安全帽',
    message: '请佩戴安全帽',
    detail: '测试事件',
    reviewStatus: 'open',
    ...overrides,
  };
}

function makeSettings(channels: WebhookChannel[], overrides: Partial<NotificationSettings> = {}): NotificationSettings {
  return { enabled: true, minSeverity: 'low', includeDetail: true, channels, ...overrides };
}

describe('通知发送 — 纯函数/签名', () => {
  it('formatEventText：附带详情包含标题/说明/工位/时间；仅标题模式只有标题', () => {
    const event = makeEvent({ triggeredAt: FIXED_NOW });
    const detailed = formatEventText(event, true);
    expect(detailed).toContain('【安修卫士】未佩戴安全帽');
    expect(detailed).toContain('请佩戴安全帽');
    expect(detailed).toContain('工位：1 号工位');
    expect(detailed).toMatch(/时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    expect(formatEventText(event, false)).toBe('【安修卫士】未佩戴安全帽');
  });

  it('validateWebhookChannel 校验 provider 与 http(s) 地址', () => {
    expect(validateWebhookChannel(makeChannel('wecom', 'https://example.com', '/hook'))).toBeNull();
    expect(validateWebhookChannel(null)).toContain('无效');
    expect(validateWebhookChannel({ id: 'x', name: 'x', provider: 'email', url: 'https://x', enabled: true })).toContain(
      '不支持',
    );
    expect(validateWebhookChannel({ id: 'x', name: 'x', provider: 'generic', url: 'ftp://x/hook', enabled: true })).toContain(
      'http',
    );
    expect(validateWebhookChannel({ id: 'x', name: 'x', provider: 'generic', url: 'not a url', enabled: true })).toContain(
      'http',
    );
  });

  it('buildWebhookRequest：钉钉 URL 加签、飞书 body 加签、时间戳使用注入时钟', () => {
    const ding = buildWebhookRequest(
      makeChannel('dingtalk', 'https://example.com', '/robot?access_token=abc', { secret: 'ding-secret' }),
      '你好',
      { now: FIXED_NOW },
    );
    const dingUrl = new URL(ding.url);
    expect(dingUrl.searchParams.get('access_token')).toBe('abc');
    expect(dingUrl.searchParams.get('timestamp')).toBe(String(FIXED_NOW));
    expect(dingUrl.searchParams.get('sign')).toBe(
      createHmac('sha256', 'ding-secret').update(`${FIXED_NOW}\nding-secret`).digest('base64'),
    );
    expect(ding.payload).toEqual({ msgtype: 'text', text: { content: '你好' } });

    const feishu = buildWebhookRequest(
      makeChannel('feishu', 'https://example.com', '/hook', { secret: 'feishu-secret' }),
      '你好',
      { now: FIXED_NOW },
    );
    const timestamp = String(Math.floor(FIXED_NOW / 1000));
    expect(feishu.payload).toMatchObject({
      msg_type: 'text',
      content: { text: '你好' },
      timestamp,
      sign: createHmac('sha256', `${timestamp}\nfeishu-secret`).update('').digest('base64'),
    });
    // 无 secret 时不应携带签名参数
    const plainDing = buildWebhookRequest(makeChannel('dingtalk', 'https://example.com', '/robot'), '你好', {
      now: FIXED_NOW,
    });
    expect(new URL(plainDing.url).searchParams.has('sign')).toBe(false);
  });
});

describe('NotificationService — HTTP mock 四渠道与错误处理', () => {
  it('四种 provider 的请求格式与钉钉/飞书加签均正确发出', async () => {
    const { baseUrl, requests } = await startServer();
    const service = new NotificationService({ now: () => FIXED_NOW });

    const wecom = await service.testChannel(makeChannel('wecom', baseUrl, '/wecom', { secret: 'ignored' }));
    const ding = await service.testChannel(makeChannel('dingtalk', baseUrl, '/dingtalk', { secret: 'ding-secret' }));
    const feishu = await service.testChannel(makeChannel('feishu', baseUrl, '/feishu', { secret: 'feishu-secret' }));
    const generic = await service.testChannel(makeChannel('generic', baseUrl, '/generic'));

    for (const result of [wecom, ding, feishu, generic]) {
      expect(result).toEqual({ ok: true, status: 200 });
    }
    expect(requests).toHaveLength(4);
    expect(requests.every((r) => r.method === 'POST')).toBe(true);
    for (const request of requests) {
      expect(String(request.headers['content-type'])).toContain('application/json');
    }

    const wecomRequest = requests.find((r) => r.url.startsWith('/wecom'))!;
    expect(wecomRequest.body).toMatchObject({ msgtype: 'text', text: { content: expect.stringContaining('测试通知') } });
    expect(String(wecomRequest.body.text.content)).toContain('测试通知');
    expect(String(wecomRequest.body.text.content)).toContain('渠道：wecom 渠道');

    const dingRequest = requests.find((r) => r.url.startsWith('/dingtalk'))!;
    expect(dingRequest.body).toMatchObject({ msgtype: 'text', text: { content: expect.stringContaining('测试通知') } });
    const dingUrl = new URL(dingRequest.url, baseUrl);
    expect(dingUrl.searchParams.get('timestamp')).toBe(String(FIXED_NOW));
    expect(dingUrl.searchParams.get('sign')).toBe(
      createHmac('sha256', 'ding-secret').update(`${FIXED_NOW}\nding-secret`).digest('base64'),
    );

    const feishuRequest = requests.find((r) => r.url.startsWith('/feishu'))!;
    const expectedFeishuTimestamp = String(Math.floor(FIXED_NOW / 1000));
    expect(feishuRequest.body).toMatchObject({
      msg_type: 'text',
      content: { text: expect.stringContaining('测试通知') },
      timestamp: expectedFeishuTimestamp,
      sign: createHmac('sha256', `${expectedFeishuTimestamp}\nfeishu-secret`).update('').digest('base64'),
    });

    const genericRequest = requests.find((r) => r.url.startsWith('/generic'))!;
    expect(genericRequest.body).toMatchObject({
      source: 'autorepairguard',
      kind: 'test',
      text: expect.stringContaining('测试通知'),
      sentAt: FIXED_NOW,
    });
  });

  it('测试接口：非法地址/类型不发请求；业务错误与 HTTP 错误按失败返回；渠道禁用也可测试；超时返回错误', async () => {
    const { baseUrl, requests } = await startServer();
    const service = new NotificationService({ now: () => FIXED_NOW });

    const badUrl = await service.testChannel({
      id: 'bad',
      name: 'bad',
      provider: 'generic',
      url: 'ftp://example.com/hook',
      enabled: true,
    });
    expect(badUrl.ok).toBe(false);
    expect(badUrl.error).toContain('http');
    expect(requests).toHaveLength(0);

    const badProvider = await service.testChannel({
      id: 'bad',
      name: 'bad',
      provider: 'email' as never,
      url: `${baseUrl}/generic`,
      enabled: true,
    });
    expect(badProvider.ok).toBe(false);
    expect(badProvider.error).toContain('不支持');
    expect(requests).toHaveLength(0);

    const business = await service.testChannel(makeChannel('wecom', baseUrl, '/bad-business'));
    expect(business.ok).toBe(false);
    expect(business.status).toBe(200);
    expect(business.error).toContain('93000');
    expect(business.error).toContain('服务返回错误');

    const httpError = await service.testChannel(makeChannel('generic', baseUrl, '/http-500'));
    expect(httpError.ok).toBe(false);
    expect(httpError.status).toBe(500);
    expect(httpError.error).toContain('HTTP 500');

    // 禁用渠道仍允许显式“测试”
    const disabled = await service.testChannel(makeChannel('wecom', baseUrl, '/wecom', { enabled: false }));
    expect(disabled).toEqual({ ok: true, status: 200 });

    // 超时：注入永不返回且响应 abort 的 fetch
    const stuckFetch: NotificationFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const timeoutService = new NotificationService({ fetchImpl: stuckFetch, timeoutMs: 25 });
    const timeout = await timeoutService.testChannel(makeChannel('wecom', baseUrl, '/wecom'));
    expect(timeout.ok).toBe(false);
    expect(timeout.error).toContain('超时');
  });
});

describe('NotificationService — 事件通知开关/阈值/去重/重试', () => {
  it('全局关闭、严重级别不足、无启用渠道时不产生任何出站请求', async () => {
    const { baseUrl, requests } = await startServer();
    const service = new NotificationService({ now: () => FIXED_NOW });
    const enabled = makeChannel('wecom', baseUrl, '/wecom');
    const disabled = makeChannel('generic', baseUrl, '/generic', { enabled: false });

    const off = await service.notifyEvent(makeEvent(), makeSettings([enabled], { enabled: false }));
    expect(off).toMatchObject({ attempted: false, skipped: 'disabled', sent: 0, failed: 0, results: [] });

    const below = await service.notifyEvent(
      makeEvent({ severity: 'medium' }),
      makeSettings([enabled], { minSeverity: 'high' }),
    );
    expect(below).toMatchObject({ attempted: false, skipped: 'severity', sent: 0, failed: 0 });
    expect(below.results).toHaveLength(0);

    const none = await service.notifyEvent(makeEvent(), makeSettings([disabled]));
    expect(none).toMatchObject({ attempted: false, skipped: 'no-channels', sent: 0, failed: 0 });

    // 即使禁用渠道与低阈值，关闭时也绝不请求
    await service.notifyEvent(makeEvent(), makeSettings([enabled], { enabled: false, minSeverity: 'low' }));
    expect(requests).toHaveLength(0);
  });

  it('按严重级别阈值与 enable 发送；同事件去重；不同事件可再次发送；并发不重复', async () => {
    const { baseUrl, requests } = await startServer();
    const service = new NotificationService({ now: () => FIXED_NOW });
    const wecom = makeChannel('wecom', baseUrl, '/wecom');
    const generic = makeChannel('generic', baseUrl, '/generic');
    const disabled = makeChannel('feishu', baseUrl, '/feishu', { enabled: false });
    const settings = makeSettings([wecom, disabled, generic], { minSeverity: 'high', includeDetail: true });
    const event = makeEvent({ id: 'evt-dedupe', severity: 'high' });

    const first = await service.notifyEvent(event, settings);
    expect(first.attempted).toBe(true);
    expect(first.sent).toBe(2);
    expect(first.failed).toBe(0);
    expect(first.results.map((r) => r.channelId).sort()).toEqual(['ch-generic', 'ch-wecom']);
    expect(requests).toHaveLength(2);
    expect(requests.every((r) => r.url !== '/feishu')).toBe(true);

    const wecomRequest = requests.find((r) => r.url.startsWith('/wecom'))!;
    expect(wecomRequest.body.text.content).toContain('请佩戴安全帽');
    expect(wecomRequest.body.text.content).toContain('工位：1 号工位');
    const genericRequest = requests.find((r) => r.url.startsWith('/generic'))!;
    expect(genericRequest.body).toMatchObject({
      source: 'autorepairguard',
      kind: 'event',
      sentAt: FIXED_NOW,
      event: {
        id: 'evt-dedupe',
        type: 'helmet',
        severity: 'high',
        title: '未佩戴安全帽',
        message: '请佩戴安全帽',
        cameraName: '1 号工位',
      },
    });
    expect(genericRequest.body.text).toContain('【安修卫士】未佩戴安全帽');

    // 重复调用：全部去重，无新请求
    const second = await service.notifyEvent(event, settings);
    expect(second).toMatchObject({ attempted: false, skipped: 'duplicate', sent: 0, failed: 0 });
    expect(requests).toHaveLength(2);

    // 不同事件 → 正常发送
    const other = await service.notifyEvent(makeEvent({ id: 'evt-other', severity: 'high' }), settings);
    expect(other.attempted).toBe(true);
    expect(other.sent).toBe(2);
    expect(requests).toHaveLength(4);

    // 并发调用同一事件：只发出一次（in-flight 去重）
    service.resetDedupe();
    const concurrent = await Promise.all([
      service.notifyEvent(makeEvent({ id: 'evt-concurrent', severity: 'high' }), settings),
      service.notifyEvent(makeEvent({ id: 'evt-concurrent', severity: 'high' }), settings),
    ]);
    const attempted = concurrent.filter((r) => r.attempted);
    const skipped = concurrent.filter((r) => !r.attempted);
    expect(attempted).toHaveLength(1);
    expect(attempted[0].sent).toBe(2);
    expect(skipped).toHaveLength(1);
    expect(skipped[0].skipped).toBe('duplicate');
    expect(requests).toHaveLength(6);
  });

  it('includeDetail=false 只发标题；严重级别阈值 medium 允许 medium 事件', async () => {
    const { baseUrl, requests } = await startServer();
    const service = new NotificationService({ now: () => FIXED_NOW });
    const wecom = makeChannel('wecom', baseUrl, '/wecom');
    const settings = makeSettings([wecom], { minSeverity: 'medium', includeDetail: false });
    const event = makeEvent({ id: 'evt-title-only', severity: 'medium', message: '不应出现在通知中' });

    const result = await service.notifyEvent(event, settings);
    expect(result).toMatchObject({ attempted: true, sent: 1, failed: 0 });
    expect(requests).toHaveLength(1);
    expect(requests[0].body).toEqual({ msgtype: 'text', text: { content: '【安修卫士】未佩戴安全帽' } });
    expect(requests[0].raw).not.toContain('不应出现在通知中');

    const low = await service.notifyEvent(makeEvent({ id: 'evt-low', severity: 'low' }), settings);
    expect(low).toMatchObject({ attempted: false, skipped: 'severity' });
    expect(requests).toHaveLength(1);
  });

  it('发送失败不计入去重，后续可重试；失败结果包含状态与错误', async () => {
    let attempt = 0;
    const { baseUrl, requests } = await startServer((captured, res) => {
      attempt += 1;
      if (attempt === 1) {
        sendJson(res, 500, { errcode: 1, errmsg: 'flaky' });
        return;
      }
      sendJson(res, 200, { ok: true });
    });
    const service = new NotificationService({ now: () => FIXED_NOW });
    const channel = makeChannel('generic', baseUrl, '/flaky');
    const settings = makeSettings([channel], { minSeverity: 'low' });
    const event = makeEvent({ id: 'evt-retry', severity: 'high' });

    const first = await service.notifyEvent(event, settings);
    expect(first.attempted).toBe(true);
    expect(first.sent).toBe(0);
    expect(first.failed).toBe(1);
    expect(first.results[0].ok).toBe(false);
    expect(first.results[0].status).toBe(500);
    expect(first.results[0].error).toContain('HTTP 500');
    expect(requests).toHaveLength(1);

    const second = await service.notifyEvent(event, settings);
    expect(second.attempted).toBe(true);
    expect(second.sent).toBe(1);
    expect(second.failed).toBe(0);
    expect(requests).toHaveLength(2);

    // 成功后第三次应被去重
    const third = await service.notifyEvent(event, settings);
    expect(third.skipped).toBe('duplicate');
    expect(requests).toHaveLength(2);
  });
});
