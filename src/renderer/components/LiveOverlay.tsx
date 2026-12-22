import type { CSSProperties } from 'react';
import {
  CheckCircle2,
  CircleHelp,
  MapPin,
  Smartphone,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { POSTURE_LABELS } from '../../shared/defaults';
import type {
  Keypoint,
  NormalizedPoint,
  PpeState,
  PersonAnalysis,
  Zone,
  ZoneKind,
} from '../../shared/types';
import { ZONE_KIND_LABEL, clamp } from '../lib/format';
import { polygonCentroid } from '../lib/demoScene';

type Tone = 'ok' | 'warn' | 'low' | 'danger' | 'unknown';

const SKELETON_EDGES: Array<[number, number]> = [
  [0, 1],
  [0, 2],
  [1, 3],
  [2, 4],
  [0, 5],
  [0, 6],
  [5, 6],
  [5, 7],
  [7, 9],
  [6, 8],
  [8, 10],
  [5, 11],
  [6, 12],
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
];

function personTone(person: PersonAnalysis): Tone {
  if (person.posture === 'lying' || person.restricted) return 'danger';
  if (person.helmet === 'missing' || person.vest === 'missing') return 'warn';
  if (person.phone) return 'low';
  if (person.helmet === 'unknown' || person.vest === 'unknown' || person.posture === 'unknown') {
    return 'unknown';
  }
  return 'ok';
}

function ppeChip(label: string, state: PpeState, okText: string, missingText: string) {
  if (state === 'ok') {
    return (
      <span className="ppe-chip ppe-ok">
        <CheckCircle2 size={12} aria-hidden="true" />
        {label} {okText}
      </span>
    );
  }
  if (state === 'missing') {
    return (
      <span className="ppe-chip ppe-missing">
        <TriangleAlert size={12} aria-hidden="true" />
        {label} {missingText}
      </span>
    );
  }
  return (
    <span className="ppe-chip ppe-unknown">
      <CircleHelp size={12} aria-hidden="true" />
      {label} 无法判定
    </span>
  );
}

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
  editName,
}: {
  frameSize: { width: number; height: number };
  persons: PersonAnalysis[];
  zones: Zone[];
  showSkeleton: boolean;
  editing: boolean;
  draftPoints: NormalizedPoint[];
  editKind: ZoneKind;
  editName: string;
}) {
  const width = frameSize.width || 1280;
  const height = frameSize.height || 720;
  const draftPointsAttr = draftPoints
    .map((p) => `${clamp(p.x, 0, 1) * width},${clamp(p.y, 0, 1) * height}`)
    .join(' ');
  const zoneLabel = ZONE_KIND_LABEL[editKind];

  return (
    <div className={`live-overlay ${editing ? 'is-editing' : ''}`}>
      <svg
        className="overlay-svg"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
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
          persons.map((person) => {
            const tone = personTone(person);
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

      {zones.map((zone) => {
        const centroid = polygonCentroid(zone.points);
        const Icon = zone.kind === 'undercar' ? Wrench : MapPin;
        const label = `zone-tag zone-tag-${zone.kind} ${zone.enabled ? '' : 'is-off'}`;
        return (
          <div
            key={zone.id}
            className={label}
            style={{ left: `${centroid.x * 100}%`, top: `${centroid.y * 100}%` }}
          >
            <Icon size={12} aria-hidden="true" />
            <span className="zone-tag-kind">{ZONE_KIND_LABEL[zone.kind]}</span>
            <span className="zone-tag-name">{zone.name}</span>
            {!zone.enabled ? <span className="zone-tag-off">已停用</span> : null}
          </div>
        );
      })}

      {!editing &&
        persons.map((person) => {
          const tone = personTone(person);
          const box = person.box;
          const labelLeft = clamp(box.x * 100, 1, 62);
          const above = box.y > 0.24;
          const labelTop = above
            ? Math.max(0.5, box.y * 100 - 0.8)
            : Math.min(97, (box.y + box.h) * 100 + 0.8);
          const style: CSSProperties = {
            left: `${labelLeft}%`,
            top: `${labelTop}%`,
            transform: above ? 'translateY(-100%)' : undefined,
          };
          const postureLabel = POSTURE_LABELS[person.posture] ?? '识别中';
          return (
            <div key={person.trackId} className={`person-tag tone-${tone}`} style={style}>
              <div className="person-tag-head">
                <span className="person-id">#{person.trackId}</span>
                <span className="person-posture">{postureLabel}</span>
                <span className="person-score">{Math.round((person.score ?? 0) * 100)}%</span>
              </div>
              <div className="person-tag-chips">
                {ppeChip('安全帽', person.helmet, '已佩戴', '未佩戴')}
                {ppeChip('反光背心', person.vest, '已穿戴', '未穿戴')}
                {person.posture === 'lying' ? (
                  <span className="tag-chip chip-danger">
                    <TriangleAlert size={12} aria-hidden="true" />
                    疑似跌倒
                  </span>
                ) : null}
                {person.phone ? (
                  <span className="tag-chip chip-low">
                    <Smartphone size={12} aria-hidden="true" />
                    使用手机
                  </span>
                ) : null}
                {person.restricted ? (
                  <span className="tag-chip chip-danger">
                    <MapPin size={12} aria-hidden="true" />
                    禁区
                  </span>
                ) : null}
                {person.underCar ? (
                  <span className="tag-chip chip-cyan">
                    <Wrench size={12} aria-hidden="true" />
                    车下作业区
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}

      {editing
        ? draftPoints.map((point, index) => (
            <div
              key={`${index}-${point.x}-${point.y}`}
              className="draft-point"
              style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
            >
              {index + 1}
            </div>
          ))
        : null}

      {editing ? (
        <div className="edit-stage-hint">
          {draftPoints.length === 0
            ? '点击画面依次添加多边形顶点（至少 3 个）'
            : draftPoints.length < 3
              ? `已添加 ${draftPoints.length} 个顶点，至少还需 ${3 - draftPoints.length} 个`
              : `已添加 ${draftPoints.length} 个顶点 · 保存后生效（${zoneLabel}${editName.trim() ? ` · ${editName.trim()}` : ''}）`}
        </div>
      ) : null}
    </div>
  );
}
