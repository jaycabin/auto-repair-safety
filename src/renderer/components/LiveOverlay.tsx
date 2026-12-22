import type { CSSProperties } from 'react';
import { MapPin, Wrench } from 'lucide-react';
import type {
  Keypoint,
  NormalizedPoint,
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

function personFlags(person: PersonAnalysis): string[] {
  const flags: string[] = [];
  if (person.restricted) flags.push('进入禁区');
  if (person.posture === 'lying') flags.push('疑似跌倒');
  if (person.phone) flags.push('使用手机');
  if (person.helmet === 'missing') flags.push('未戴安全帽');
  if (person.vest === 'missing') flags.push('未穿反光背心');
  return flags;
}

function personStatus(person: PersonAnalysis): string | null {
  const flags = personFlags(person);
  if (flags.length > 0) return flags.slice(0, 2).join(' · ');
  if (
    person.helmet === 'unknown' ||
    person.vest === 'unknown' ||
    person.posture === 'unknown'
  ) {
    return '无法判定';
  }
  return null;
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

      {!editing &&
        persons.map((person) => {
          const tone = personTone(person);
          const status = personStatus(person);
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
