import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  Film,
  Image as ImageIcon,
  RefreshCw,
  VideoOff,
} from 'lucide-react';
import type { AutoRepairApi, EventRecord } from '../../shared/types';
import { RULE_ICON, Spinner } from './ui';
import { friendlyError, ruleMeta } from '../lib/format';
import { eventTrackTag } from '../lib/overlayModel';

type MediaTab = 'snapshot' | 'video';

type ClipState =
  | { status: 'idle' }
  | { status: 'none' }
  | { status: 'pending' }
  | { status: 'loading' }
  | { status: 'ready'; url: string }
  | { status: 'missing' }
  | { status: 'error'; message: string };

const CLIP_POLL_MS = 5000;
const CLIP_POLL_MAX = 12;

/**
 * 事件案卷媒体区：快照 / 视频片段两个标签。
 * 视频片段按需加载（只有切到“视频”标签才调用 getEventClip），
 * 事件 props 里的 clipReady / clipFile 就绪后会自动重新加载；
 * 片段仍在生成时在视频标签激活期间定时刷新事件列表。
 */
export function EventsCaseMedia({
  event,
  api,
  onRefresh,
}: {
  event: EventRecord;
  api: AutoRepairApi;
  onRefresh?: () => void | Promise<void>;
}) {
  const [tab, setTab] = useState<MediaTab>('snapshot');
  const [clipState, setClipState] = useState<ClipState>({ status: 'idle' });
  const [reloadKey, setReloadKey] = useState(0);
  const tabSnapshotRef = useRef<HTMLButtonElement | null>(null);
  const tabVideoRef = useRef<HTMLButtonElement | null>(null);
  const baseId = useId();
  const snapshotId = `${baseId}-tab-snapshot`;
  const videoId = `${baseId}-tab-video`;
  const panelId = `${baseId}-panel`;
  const [pollAttempts, setPollAttempts] = useState(0);

  const hasClipSignal =
    event.clipFile !== undefined ||
    event.clipReady !== undefined ||
    event.clipDurationMs !== undefined;
  const clipIsPending = event.clipReady === false && !event.clipFile;
  const RuleIcon = RULE_ICON[event.type] ?? ImageIcon;

  /* 切换事件时回到快照标签（组件也会按 event.id 重新挂载，这里是额外保险） */
  useEffect(() => {
    setTab('snapshot');
    setClipState({ status: 'idle' });
    setReloadKey(0);
    setPollAttempts(0);
  }, [event.id]);

  /* 懒加载片段：只在“视频”标签激活且事件给出片段信息时请求 */
  useEffect(() => {
    if (tab !== 'video') return undefined;
    let cancelled = false;
    if (!hasClipSignal) {
      setClipState({ status: 'none' });
      return undefined;
    }
    if (clipIsPending) {
      setClipState({ status: 'pending' });
      return undefined;
    }
    setClipState({ status: 'loading' });
    Promise.resolve()
      .then(() => api.getEventClip(event.id))
      .then((url) => {
        if (cancelled) return;
        if (typeof url === 'string' && url.length > 0) setClipState({ status: 'ready', url });
        else setClipState({ status: 'missing' });
      })
      .catch((error) => {
        if (cancelled) return;
        setClipState({ status: 'error', message: friendlyError(error, '片段加载失败') });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    tab,
    api,
    event.id,
    event.clipFile,
    event.clipReady,
    event.clipDurationMs,
    hasClipSignal,
    clipIsPending,
    reloadKey,
  ]);

  /* 片段还没就绪时，在视频标签激活期间定期刷新事件（最多 12 次 / 60 秒） */
  useEffect(() => {
    if (tab !== 'video' || clipState.status !== 'pending' || !onRefresh) return undefined;
    if (pollAttempts >= CLIP_POLL_MAX) return undefined;
    const timer = window.setTimeout(() => {
      setPollAttempts((count) => count + 1);
      try {
        void Promise.resolve(onRefresh()).catch(() => undefined);
      } catch {
        /* 刷新失败时等待下一次事件更新或用户重试 */
      }
    }, CLIP_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [tab, clipState.status, onRefresh, pollAttempts]);

  const selectTab = (next: MediaTab, focus = false) => {
    setTab(next);
    if (focus) {
      const target = next === 'snapshot' ? tabSnapshotRef.current : tabVideoRef.current;
      target?.focus();
    }
  };

  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: MediaTab = tab === 'snapshot' ? 'video' : 'snapshot';
    selectTab(next, true);
  };

  const retryClip = () => {
    setClipState({ status: 'loading' });
    setReloadKey((key) => key + 1);
  };

  const clipStatusText = (() => {
    switch (clipState.status) {
      case 'none':
        return '无片段';
      case 'pending':
        return '片段生成中';
      case 'loading':
        return '加载片段中';
      case 'missing':
        return '片段不可用';
      case 'error':
        return '片段加载失败';
      default:
        return '';
    }
  })();

  const canRetry = clipState.status === 'error' || clipState.status === 'missing';
  const showState = tab === 'video' && clipState.status !== 'ready' && clipState.status !== 'idle';

  return (
    <div className="case-media" data-testid="case-media">
      <div className="case-media-tabs" role="tablist" aria-label="事件媒体">
        <button
          ref={tabSnapshotRef}
          type="button"
          role="tab"
          id={snapshotId}
          className="case-media-tab"
          aria-selected={tab === 'snapshot'}
          aria-controls={panelId}
          tabIndex={tab === 'snapshot' ? 0 : -1}
          onClick={() => selectTab('snapshot')}
          onKeyDown={onTabKeyDown}
          data-testid="snapshot-tab"
        >
          <ImageIcon size={13} aria-hidden="true" />
          快照
        </button>
        <button
          ref={tabVideoRef}
          type="button"
          role="tab"
          id={videoId}
          className="case-media-tab"
          aria-selected={tab === 'video'}
          aria-controls={panelId}
          tabIndex={tab === 'video' ? 0 : -1}
          onClick={() => selectTab('video')}
          onKeyDown={onTabKeyDown}
          data-testid="clip-tab"
        >
          <Film size={13} aria-hidden="true" />
          视频
        </button>
      </div>

      <div
        className="case-media-panel"
        id={panelId}
        role="tabpanel"
        aria-labelledby={tab === 'snapshot' ? snapshotId : videoId}
      >
        {tab === 'snapshot' ? (
          event.snapshotDataUrl ? (
            <img
              src={event.snapshotDataUrl}
              alt={`${event.title} 事件快照`}
              draggable={false}
              data-testid="case-snapshot"
            />
          ) : (
            <div className="case-noimg">
              <ImageIcon size={22} aria-hidden="true" />
              <span>无快照</span>
            </div>
          )
        ) : clipState.status === 'ready' ? (
          <video
            key={`${event.id}-${event.clipFile ?? 'clip'}-${event.clipDurationMs ?? 0}`}
            className="case-clip-video"
            src={clipState.url}
            controls
            playsInline
            preload="metadata"
            aria-label="事件前后短视频"
            data-testid="clip-video"
            onError={() => setClipState({ status: 'error', message: '片段无法播放' })}
          />
        ) : showState ? (
          <div className={`case-clip-state case-clip-${clipState.status}`} role="status" data-testid="clip-status">
            {clipState.status === 'none' ? (
              <VideoOff size={26} aria-hidden="true" />
            ) : clipState.status === 'pending' || clipState.status === 'loading' ? (
              <Spinner size={24} />
            ) : (
              <VideoOff size={26} aria-hidden="true" />
            )}
            <span>{clipStatusText}</span>
            {canRetry ? (
              <button
                type="button"
                className="case-clip-retry"
                onClick={retryClip}
                data-testid="clip-retry"
              >
                <RefreshCw size={13} aria-hidden="true" />
                重试
              </button>
            ) : null}
          </div>
        ) : (
          <div className="case-noimg">
            <Film size={22} aria-hidden="true" />
            <span>加载片段中</span>
          </div>
        )}
      </div>

      {tab === 'snapshot' ? (
        <div className="case-media-caption">
          <RuleIcon size={12} aria-hidden="true" />
          {ruleMeta(event.type).label}
          {eventTrackTag(event) ? ` · ${eventTrackTag(event)}` : ' · 场景级事件'}
        </div>
      ) : null}
    </div>
  );
}
