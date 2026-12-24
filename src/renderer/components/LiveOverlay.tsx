import { useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { MapPin, Wrench } from 'lucide-react';
import type {
  Keypoint,
  NormalizedPoint,
  PersonAnalysis,
  Zone,
  ZoneKind,
} from '../../shared/types';
import { clamp } from '../lib/format';
import { polygonCentroid } from '../lib/demoScene';
import {
  SKELETON_EDGES,
  mergeSceneBoxes,
  personStatus,
  personTone,
  type SceneDetectionBox,
  type SceneHint,
} from '../lib/overlayModel';

function Skeleton({
  keypoints,
  width,
  height,
}: {
  keypoints: Keypoint[];
  width: number;
  height: number;
}) {
  const valid = (index: number) => {
    const point = keypoints[index];
    return point && point.score >= 0.25;
  };
  return (
    <g className="person-skeleton">
      {SKELETON_EDGES.map(([a, b]) => {
        if (!valid(a) || !valid(b)) return null;
        const pa = keypoints[a];
        const pb = keypoints[b];
        return (
          <line
            key={`${a}-${b}`}
            x1={pa.x * width}
            y1={pa.y * height}
            x2={pb.x * width}
            y2={pb.y * height}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      {keypoints.map((point, index) => {
        if (!valid(index)) return null;
        return (
          <circle
            key={index}
            cx={point.x * width}
            cy={point.y * height}
            r={Math.min(width, height) * 0.006}
          />
        );
      })}
    </g>
  );
}

export function LiveOverlay({
  frameSize,
  persons,
  zones,
  showSkeleton,
  editing,
  draftPoints,
  editKind,
  onMoveDraftPoint,
  sceneBoxes,
  sceneHints,
  personExtraFlags,
}: {
  frameSize: { width: number; height: number };
  persons: PersonAnalysis[];
  zones: Zone[];
  showSkeleton: boolean;
  editing: boolean;
  draftPoints: NormalizedPoint[];
  editKind: ZoneKind;
  onMoveDraftPoint?: (index: number, point: NormalizedPoint) => void;
  /** 逐帧场景框（t6 DetectResult.sceneBoxes）；与事件派生框合并绘制 */
  sceneBoxes?: SceneDetectionBox[];
  /** 最近窗口内的场景提示（事件派生）；用于场景框兜底与顶部提示条 */
  sceneHints?: SceneHint[];
  /** 人员轨迹 → 额外标签（车辆接近） */
  personExtraFlags?: Record<number, string[]>;
}) {
  const width = frameSize.width || 1280;
  const height = frameSize.height || 720;
  const rootRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const extraFlags = personExtraFlags ?? {};
  const mergedSceneBoxes = editing ? [] : mergeSceneBoxes(sceneBoxes, sceneHints);
  const draftPointsAttr = draftPoints
    .map((p) => `${clamp(p.x, 0, 1) * width},${clamp(p.y, 0, 1) * height}`)
    .join(' ');

  return (
    <div ref={rootRef} className={`live-overlay ${editing ? 'is-editing' : ''}`}>
      <svg
        className="overlay-svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        {editing ? (
          <g className="edit-grid">
            {Array.from({ length: 19 }, (_, index) => {
              const ratio = (index + 1) / 20;
              return (
                <g key={index}>
                  <line x1={ratio * width} y1={0} x2={ratio * width} y2={height} />
                  <line x1={0} y1={ratio * height} x2={width} y2={ratio * height} />
                </g>
              );
            })}
          </g>
        ) : null}
        {zones.map((zone) => (
          <polygon
            key={zone.id}
            className={`zone-shape zone-${zone.kind} ${zone.enabled ? '' : 'is-disabled'}`}
            points={zone.points
              .map((p) => `${clamp(p.x, 0, 1) * width},${clamp(p.y, 0, 1) * height}`)
              .join(' ')}
            vectorEffect="non-scaling-stroke"
          />
        ))}

        {!editing &&
          mergedSceneBoxes.map((scene) => {
            const x = clamp(scene.box.x, 0, 1) * width;
            const y = clamp(scene.box.y, 0, 1) * height;
            const w = clamp(scene.box.w, 0, 1) * width;
            const h = clamp(scene.box.h, 0, 1) * height;
            return (
              <g key={scene.id} className={`scene-box-group scene-${scene.type}`}>
                <rect
                  className="scene-box"
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          })}

        {!editing &&
          persons.map((person) => {
            const tone = personTone(person, extraFlags[person.trackId] ?? []);
            const box = person.box;
            const x = clamp(box.x, 0, 1) * width;
            const y = clamp(box.y, 0, 1) * height;
            const w = clamp(box.w, 0, 1) * width;
            const h = clamp(box.h, 0, 1) * height;
            const rx = Math.min(w, h) * 0.035;
            return (
              <g key={person.trackId} className={`person-group tone-${tone}`}>
                {showSkeleton && person.keypoints && person.keypoints.length >= 17 ? (
                  <Skeleton keypoints={person.keypoints} width={width} height={height} />
                ) : null}
                <rect
                  className="person-box"
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  rx={rx}
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  className="person-corner"
                  d={`M ${x} ${y + Math.min(18, h * 0.3)} L ${x} ${y} L ${x + Math.min(18, w * 0.3)} ${y}`}
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  className="person-corner"
                  d={`M ${x + w - Math.min(18, w * 0.3)} ${y + h} L ${x + w} ${y + h} L ${x + w} ${y + h - Math.min(18, h * 0.3)}`}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          })}

        {editing && draftPoints.length >= 3 ? (
          <polygon
            className={`draft-fill draft-${editKind}`}
            points={draftPointsAttr}
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {editing && draftPoints.length >= 2 ? (
          <polyline
            className="draft-line"
            points={draftPointsAttr}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
        {editing && draftPoints.length >= 3 ? (
          <line
            className="draft-closing"
            x1={clamp(draftPoints[draftPoints.length - 1].x, 0, 1) * width}
            y1={clamp(draftPoints[draftPoints.length - 1].y, 0, 1) * height}
            x2={clamp(draftPoints[0].x, 0, 1) * width}
            y2={clamp(draftPoints[0].y, 0, 1) * height}
            vectorEffect="non-scaling-stroke"
          />
        ) : null}
      </svg>

      {!editing &&
        zones.map((zone) => {
          const centroid = polygonCentroid(zone.points);
          const Icon = zone.kind === 'undercar' ? Wrench : MapPin;
          return (
            <div
              key={zone.id}
              className={`zone-tag zone-tag-${zone.kind} ${zone.enabled ? '' : 'is-off'}`}
              style={{ left: `${centroid.x * 100}%`, top: `${centroid.y * 100}%` }}
            >
              <Icon size={12} aria-hidden="true" />
              <span className="zone-tag-name">{zone.name}</span>
              {!zone.enabled ? <span className="zone-tag-off">停用</span> : null}
            </div>
          );
        })}

      {!editing && (sceneHints?.length ?? 0) > 0 ? (
        <div className="scene-tags" aria-hidden="true">
          {sceneHints!.map((hint) => (
            <span key={hint.id} className={`scene-tag scene-${hint.type}`}>
              <span className="scene-tag-title">{hint.label}</span>
              {hint.text ? <span className="scene-tag-text">{hint.text}</span> : null}
            </span>
          ))}
        </div>
      ) : null}

      {!editing &&
        persons.map((person) => {
          const tone = personTone(person, extraFlags[person.trackId] ?? []);
          const status = personStatus(person, extraFlags[person.trackId] ?? []);
          const box = person.box;
          const labelLeft = clamp(box.x * 100, 1, 62);
          const above = box.y > 0.18;
          const labelTop = above
            ? Math.max(0.5, box.y * 100 - 0.8)
            : Math.min(97, (box.y + box.h) * 100 + 0.8);
          const style: CSSProperties = {
            left: `${labelLeft}%`,
            top: `${labelTop}%`,
            transform: above ? 'translateY(-100%)' : undefined,
          };
          return (
            <div key={person.trackId} className={`person-tag tone-${tone}`} style={style}>
              <span className="person-id">#{person.trackId}</span>
              {status ? <span className="person-flag">{status}</span> : null}
            </div>
          );
        })}

      {editing
        ? draftPoints.map((point, index) => (
            <div
              key={`point-${index}`}
              className={`draft-point ${dragging === index ? 'is-dragging' : ''}`.trim()}
              style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
              role="button"
              tabIndex={0}
              aria-label={`顶点 ${index + 1}`}
              title="拖动调整顶点"
              onPointerDown={(event) => {
                if (!onMoveDraftPoint) return;
                event.stopPropagation();
                event.preventDefault();
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  /* 忽略捕获失败 */
                }
                setDragging(index);
              }}
              onPointerMove={(event) => {
                if (dragging !== index || !onMoveDraftPoint) return;
                event.stopPropagation();
                const rect = rootRef.current?.getBoundingClientRect();
                if (!rect || !rect.width || !rect.height) return;
                onMoveDraftPoint(index, {
                  x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
                  y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
                });
              }}
              onPointerUp={(event) => {
                if (dragging !== index) return;
                event.stopPropagation();
                try {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                } catch {
                  /* 忽略释放失败 */
                }
                setDragging(null);
              }}
              onPointerCancel={() => setDragging(null)}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (!onMoveDraftPoint) return;
                const step = event.shiftKey ? 0.01 : 0.02;
                const dx =
                  event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
                const dy =
                  event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
                if (!dx && !dy) return;
                event.preventDefault();
                event.stopPropagation();
                onMoveDraftPoint(index, {
                  x: clamp(point.x + dx, 0, 1),
                  y: clamp(point.y + dy, 0, 1),
                });
              }}
            >
              {index + 1}
            </div>
          ))
        : null}

    </div>
  );
}
