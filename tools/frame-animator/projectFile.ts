import { normalizeProject } from './repository';
import type { StoredProject } from './types';

const MAX_BYTES = 128 * 1024 * 1024;
interface EncodedBlob { mime: string; base64: string }

async function encodeBlob(blob: Blob): Promise<EncodedBlob> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return { mime: blob.type, base64: btoa(binary) };
}

function decodeBlob(value: unknown): Blob {
  if (!value || typeof value !== 'object') throw new Error('项目素材不正确');
  const blob = value as EncodedBlob;
  if (typeof blob.mime !== 'string' || (blob.mime !== '' && !blob.mime.startsWith('image/'))
    || typeof blob.base64 !== 'string' || !blob.base64
    || blob.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(blob.base64)) throw new Error('项目素材编码不正确');
  const binary = atob(blob.base64);
  if (btoa(binary) !== blob.base64) throw new Error('项目素材编码不正确');
  return new Blob([Uint8Array.from(binary, (char) => char.charCodeAt(0))], { type: blob.mime });
}

export async function encodeProjectFile(input: StoredProject): Promise<Blob> {
  const project = normalizeProject(input);
  const bytes = project.frames.reduce((size, frame) => size + frame.blob.size, project.sheet?.size ?? 0);
  if (bytes * 4 / 3 > MAX_BYTES) throw new Error('项目过大，项目文件上限为 128 MiB');
  const frames = await Promise.all(project.frames.map(async (frame) => ({ ...frame, blob: await encodeBlob(frame.blob) })));
  const output = new Blob([JSON.stringify({
    format: 'gdk-animation', version: 1,
    project: { ...project, frames, sheet: project.sheet ? await encodeBlob(project.sheet) : undefined },
  })], { type: 'application/json' });
  if (output.size > MAX_BYTES) throw new Error('项目过大，项目文件上限为 128 MiB');
  return output;
}

export async function decodeProjectFile(file: Blob): Promise<StoredProject> {
  if (file.size > MAX_BYTES) throw new Error('项目文件超过 128 MiB');
  const value = JSON.parse(await file.text()) as Record<string, unknown> | null;
  if (!value || value.format !== 'gdk-animation' || value.version !== 1) throw new Error('不是受支持的 GameDevKit 动画项目文件');
  const project = value.project as Record<string, unknown> | null;
  if (!project || project.schemaVersion !== 1 || !Array.isArray(project.frames) || project.frames.length > 10000) throw new Error('项目数据或版本不正确');
  return normalizeProject({
    ...project,
    frames: project.frames.map((frame: Record<string, unknown>) => ({ ...frame, blob: decodeBlob(frame?.blob) })),
    sheet: project.sheet === undefined ? undefined : decodeBlob(project.sheet),
  });
}
