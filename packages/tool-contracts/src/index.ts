import type { ComponentType, LazyExoticComponent } from 'react';

export type TagTone = 'green' | 'purple' | 'amber' | 'dim';

export interface ToolActivity {
  id: string;
  name: string;
  detail?: string;
  resourceId?: string;
}

export interface ToolHost {
  onBack?: () => void;
  onActivity?: (activity: ToolActivity) => void;
  registerBeforeLeave?: (handler: () => Promise<void>) => () => void;
}

export interface ToolProps {
  host?: ToolHost;
}

export interface ToolTag {
  label: string;
  tone: TagTone;
}

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  icon: string;
  accent: string;
  tags: ToolTag[];
  order: number;
  enabled?: boolean;
  accepts?: AssetKind[];
  component: LazyExoticComponent<ComponentType<ToolProps>>;
}

export type AssetKind = 'image' | 'frame-sequence';

export interface ImageAsset {
  name: string;
  mime: string;
  width: number;
  height: number;
  content: Blob;
}

export interface SequenceFrame {
  image: ImageAsset;
  durationMs?: number;
  /** 归一化坐标，左上角 (0,0)，右下角 (1,1)。 */
  anchor?: { x: number; y: number };
}

export type AssetTransfer = {
  contractVersion: 1;
  requestId: string;
  source?: string;
} & (
  | { kind: 'image'; image: ImageAsset }
  | { kind: 'frame-sequence'; frames: SequenceFrame[]; loop?: 'loop' | 'once' | 'pingpong' }
);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function image(value: unknown): value is ImageAsset {
  return record(value) && typeof value.name === 'string' && typeof value.mime === 'string'
    && value.mime.startsWith('image/') && value.content instanceof Blob
    && value.content.type === value.mime && value.content.size > 0
    && Number.isSafeInteger(value.width) && (value.width as number) > 0
    && Number.isSafeInteger(value.height) && (value.height as number) > 0;
}

export function isAssetTransfer(value: unknown): value is AssetTransfer {
  if (!record(value) || value.contractVersion !== 1
    || typeof value.requestId !== 'string' || !value.requestId
    || (value.source !== undefined && typeof value.source !== 'string')) return false;
  if (value.kind === 'image') return image(value.image);
  if (value.kind !== 'frame-sequence' || !Array.isArray(value.frames) || !value.frames.length
    || (value.loop !== undefined && !['loop', 'once', 'pingpong'].includes(value.loop as string))) return false;
  return value.frames.every((frame: unknown) => record(frame) && image(frame.image)
    && (frame.durationMs === undefined || (typeof frame.durationMs === 'number'
      && Number.isFinite(frame.durationMs) && frame.durationMs > 0))
    && (frame.anchor === undefined || (record(frame.anchor)
      && typeof frame.anchor.x === 'number' && frame.anchor.x >= 0 && frame.anchor.x <= 1
      && typeof frame.anchor.y === 'number' && frame.anchor.y >= 0 && frame.anchor.y <= 1)));
}
