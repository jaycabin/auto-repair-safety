import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Bell, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import type {
  AppConfig,
  AutoRepairApi,
  NotificationSettings,
  Severity,
  WebhookChannel,
} from '../../../shared/types';
import type { ToastKind } from '../../appTypes';
import { friendlyError } from '../../lib/format';
import { ConfirmDialog } from '../ConfirmDialog';
import { Modal } from '../Modal';
import { Spinner, Toggle } from '../ui';

const PROVIDERS: Array<{ value: WebhookChannel['provider']; label: string }> = [
  { value: 'wecom', label: '企业微信' },
  { value: 'dingtalk', label: '钉钉' },
  { value: 'feishu', label: '飞书' },
  { value: 'generic', label: '通用 webhook' },
];

const PROVIDER_LABEL: Record<WebhookChannel['provider'], string> = {
  wecom: '企业微信',
  dingtalk: '钉钉',
  feishu: '飞书',
  generic: '通用 webhook',
};

const SEVERITY_OPTIONS: Array<{ value: Severity; label: string }> = [
  { value: 'high', label: '仅高优先级' },
  { value: 'medium', label: '中及以上' },
  { value: 'low', label: '全部告警' },
];

interface ChannelDraft {
  id: string;
  name: string;
  provider: WebhookChannel['provider'];
  url: string;
  secret: string;
  enabled: boolean;
}

function newChannelDraft(): ChannelDraft {
  return {
    id: `ch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    provider: 'wecom',
    url: '',
    secret: '',
    enabled: true,
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function NotificationsPanel({
  api,
  config,
  saveConfig,
  notify,
}: {
  api: AutoRepairApi;
  config: AppConfig;
  saveConfig: (next: AppConfig) => Promise<AppConfig>;
  notify: (kind: ToastKind, message: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ChannelDraft | null>(null);
  const [editingExisting, setEditingExisting] = useState(false);
  const [formError, setFormError] = useState('');
  const [formBusy, setFormBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WebhookChannel | null>(null);
  const [deleting, setDeleting] = useState(false);

  const notifications = config.notifications;

  const saveNotifications = async (next: NotificationSettings) => {
    setSaving(true);
    try {
      await saveConfig({ ...config, notifications: next });
      return true;
    } catch (err) {
      notify('error', `保存通知设置失败：${friendlyError(err)}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const updateChannel = async (id: string, patch: Partial<WebhookChannel>) => {
    const channels = notifications.channels.map((channel) =>
      channel.id === id ? { ...channel, ...patch } : channel,
    );
    await saveNotifications({ ...notifications, channels });
  };

  const openAdd = () => {
    setEditingExisting(false);
    setDraft(newChannelDraft());
    setFormError('');
    setFormBusy(false);
  };

  const openEdit = (channel: WebhookChannel) => {
    setEditingExisting(true);
    setDraft({
      id: channel.id,
      name: channel.name,
      provider: channel.provider,
      url: channel.url,
      secret: channel.secret ?? '',
      enabled: channel.enabled,
    });
    setFormError('');
    setFormBusy(false);
  };

  const validateDraft = (value: ChannelDraft): string => {
    if (!value.name.trim()) return '填写渠道名称';
    if (!/^https?:\/\//i.test(value.url.trim())) return 'Webhook 地址需以 http:// 或 https:// 开头';
    return '';
  };

  const saveDraft = async () => {
    if (!draft || formBusy) return;
    const validation = validateDraft(draft);
    if (validation) {
      setFormError(validation);
      return;
    }
    setFormBusy(true);
    setFormError('');
    const channel: WebhookChannel = {
      id: draft.id,
      name: draft.name.trim(),
      provider: draft.provider,
      url: draft.url.trim(),
      enabled: draft.enabled,
      ...(draft.secret.trim() && (draft.provider === 'dingtalk' || draft.provider === 'feishu')
        ? { secret: draft.secret.trim() }
        : {}),
    };
    const channels = editingExisting
      ? notifications.channels.map((item) => (item.id === channel.id ? channel : item))
      : [...notifications.channels, channel];
    const ok = await saveNotifications({ ...notifications, channels });
    setFormBusy(false);
    if (ok) {
      setDraft(null);
      notify('success', editingExisting ? '渠道已保存。' : '渠道已添加。');
    }
  };

  const testChannel = async (channel: WebhookChannel) => {
    if (testingId) return;
    setTestingId(channel.id);
    try {
      const result = await api.testNotification(channel);
      if (result.ok) notify('success', `测试已发送（HTTP ${result.status ?? 200}）。`);
      else notify('error', `测试发送失败：${result.error || '未知错误'}`);
    } catch (err) {
      notify('error', `测试发送失败：${friendlyError(err)}`);
    } finally {
      setTestingId(null);
    }
  };

  const testDraft = async () => {
    if (!draft || formBusy) return;
    const validation = validateDraft(draft);
    if (validation) {
      setFormError(validation);
      return;
    }
    setFormBusy(true);
    setFormError('');
    try {
      const result = await api.testNotification({
        id: draft.id,
        name: draft.name.trim(),
        provider: draft.provider,
        url: draft.url.trim(),
        enabled: draft.enabled,
        ...(draft.secret.trim() && (draft.provider === 'dingtalk' || draft.provider === 'feishu')
          ? { secret: draft.secret.trim() }
          : {}),
      });
      if (result.ok) notify('success', `测试已发送（HTTP ${result.status ?? 200}）。`);
      else setFormError(result.error || '测试发送失败');
    } catch (err) {
      setFormError(friendlyError(err, '测试发送失败'));
    } finally {
      setFormBusy(false);
    }
  };

  const toggleChannel = async (channel: WebhookChannel, enabled: boolean) => {
    try {
      await updateChannel(channel.id, { enabled });
    } catch (err) {
      notify('error', `保存渠道失败：${friendlyError(err)}`);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const next = notifications.channels.filter((channel) => channel.id !== deleteTarget.id);
      const ok = await saveNotifications({ ...notifications, channels: next });
      if (ok) notify('success', '渠道已删除。');
      setDeleteTarget(null);
    } catch (err) {
      notify('error', `删除渠道失败：${friendlyError(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section
      className="sheet reveal notifications-sheet"
      style={{ '--i': 5 } as CSSProperties}
      aria-label="通知集成"
    >
      <header className="sheet-head">
        <h2>通知集成</h2>
        <span className="sheet-head-note">{notifications.channels.length} 个渠道</span>
      </header>

      <div className="setting-list">
        <div className="setting-row">
          <span className="setting-icon" aria-hidden="true">
            <Bell size={18} />
          </span>
          <span className="setting-text">
            <span className="setting-title">
              出站通知
              <span className={`setting-state ${notifications.enabled ? 'on' : 'off'}`}>
                {notifications.enabled ? '已开启' : '已关闭'}
              </span>
            </span>
          </span>
          <Toggle
            checked={notifications.enabled}
            onChange={(next) => void saveNotifications({ ...notifications, enabled: next })}
            label={`出站通知：${notifications.enabled ? '已开启' : '已关闭'}`}
            busy={saving}
          />
        </div>
      </div>

      <div className="setting-extra notify-settings">
        <div className="setting-field-pair">
          <label className="setting-field">
            <span className="setting-field-label">推送级别</span>
            <select
              className="input setting-select"
              value={notifications.minSeverity}
              onChange={(event) =>
                void saveNotifications({
                  ...notifications,
                  minSeverity: event.target.value as Severity,
                })
              }
              aria-label="推送级别"
              disabled={saving}
            >
              {SEVERITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <div className="setting-field setting-toggle-field">
            <span className="setting-field-label">事件详情</span>
            <div className="setting-inline">
              <span className="setting-inline-value">{notifications.includeDetail ? '附带' : '仅标题'}</span>
              <Toggle
                checked={notifications.includeDetail}
                onChange={(next) => void saveNotifications({ ...notifications, includeDetail: next })}
                label={`事件详情：${notifications.includeDetail ? '附带' : '仅标题'}`}
                size="sm"
                disabled={saving}
              />
            </div>
          </div>
        </div>
      </div>

      <div className="channel-block">
        <div className="channel-head">
          <h3>渠道</h3>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            onClick={openAdd}
            disabled={notifications.channels.length >= 20}
          >
            <Plus size={14} aria-hidden="true" />
            添加渠道
          </button>
        </div>
        {notifications.channels.length === 0 ? (
          <div className="channel-empty">未添加渠道</div>
        ) : (
          <ul className="channel-list">
            {notifications.channels.map((channel) => (
              <li key={channel.id} className="channel-row">
                <span className="channel-provider">{PROVIDER_LABEL[channel.provider]}</span>
                <span className="channel-copy">
                  <strong>{channel.name}</strong>
                  <code>{hostOf(channel.url)}</code>
                </span>
                <Toggle
                  checked={channel.enabled}
                  onChange={(next) => void toggleChannel(channel, next)}
                  label={`${channel.name}：${channel.enabled ? '已启用' : '已停用'}`}
                  size="sm"
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => void testChannel(channel)}
                  disabled={testingId !== null}
                  aria-label={`测试 ${channel.name}`}
                  title="测试发送"
                >
                  {testingId === channel.id ? <Spinner size={14} /> : <Send size={14} aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => openEdit(channel)}
                  aria-label={`编辑 ${channel.name}`}
                  title="编辑"
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setDeleteTarget(channel)}
                  aria-label={`删除 ${channel.name}`}
                  title="删除"
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Modal
        open={draft !== null}
        title={editingExisting ? '编辑渠道' : '添加渠道'}
        onClose={() => {
          if (!formBusy) setDraft(null);
        }}
        busy={formBusy}
        width={520}
        testId="notification-channel-dialog"
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)} disabled={formBusy}>
              取消
            </button>
            <button type="button" className="btn btn-outline" onClick={() => void testDraft()} disabled={formBusy}>
              {formBusy ? <Spinner size={14} /> : <Send size={14} aria-hidden="true" />}
              测试
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void saveDraft()} disabled={formBusy}>
              保存
            </button>
          </>
        }
      >
        {draft ? (
          <div className="ds-form">
            <div className="ds-form-pair">
              <label className="ds-form-row">
                <span className="ds-form-label">渠道名称</span>
                <input
                  className="input"
                  type="text"
                  maxLength={60}
                  value={draft.name}
                  onChange={(event) => {
                    setDraft({ ...draft, name: event.target.value });
                    setFormError('');
                  }}
                  aria-label="渠道名称"
                />
              </label>
              <label className="ds-form-row">
                <span className="ds-form-label">渠道类型</span>
                <select
                  className="input"
                  value={draft.provider}
                  onChange={(event) => {
                    setDraft({ ...draft, provider: event.target.value as WebhookChannel['provider'] });
                    setFormError('');
                  }}
                  aria-label="渠道类型"
                >
                  {PROVIDERS.map((provider) => (
                    <option key={provider.value} value={provider.value}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="ds-form-row">
              <span className="ds-form-label">Webhook 地址</span>
              <input
                className="input"
                type="url"
                inputMode="url"
                maxLength={600}
                value={draft.url}
                onChange={(event) => {
                  setDraft({ ...draft, url: event.target.value });
                  setFormError('');
                }}
                aria-label="Webhook 地址"
              />
            </label>
            {draft.provider === 'dingtalk' || draft.provider === 'feishu' ? (
              <label className="ds-form-row">
                <span className="ds-form-label">加签密钥</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="off"
                  maxLength={200}
                  value={draft.secret}
                  onChange={(event) => setDraft({ ...draft, secret: event.target.value })}
                  aria-label="加签密钥"
                />
              </label>
            ) : null}
            <div className="ds-form-inline">
              <span className="ds-form-label">启用</span>
              <Toggle
                checked={draft.enabled}
                onChange={(next) => setDraft({ ...draft, enabled: next })}
                label={`启用渠道：${draft.enabled ? '已启用' : '已停用'}`}
                size="sm"
              />
            </div>
            {formError ? (
              <p className="ds-form-error" role="alert">
                {formError}
              </p>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="删除渠道"
        description={deleteTarget ? <>删除「{deleteTarget.name}」？</> : null}
        confirmLabel="删除"
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}
