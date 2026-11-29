import { normalizeProject, type ArtProject, type StoredImage } from './types';

const FORMAT = 'gdk-art-project';
const FORMAT_VERSION = 1;
const MAX_IMAGE_BYTES = 128 * 1024 * 1024;
const MAX_FILE_BYTES = 192 * 1024 * 1024;

interface SerializedImage extends Omit<StoredImage, 'content'> {
  contentBase64: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error('项目文件图片编码无效。');
  try {
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    throw new Error('项目文件图片编码无效。');
  }
}

async function encodeImage(image: StoredImage): Promise<SerializedImage> {
  return {
    name: image.name,
    mime: image.mime,
    width: image.width,
    height: image.height,
    contentBase64: bytesToBase64(new Uint8Array(await image.content.arrayBuffer())),
  };
}

function decodeImage(value: unknown): StoredImage {
  if (typeof value !== 'object' || value === null) throw new Error('项目文件图片无效。');
  const image = value as Record<string, unknown>;
  if (typeof image.contentBase64 !== 'string') throw new Error('项目文件缺少图片内容。');
  const content = base64ToBytes(image.contentBase64);
  return {
    name: image.name as string,
    mime: image.mime as string,
    width: image.width as number,
    height: image.height as number,
    content: new Blob([content], { type: image.mime as string }),
  };
}

export async function encodeProjectFile(project: ArtProject): Promise<Blob> {
  const normalized = normalizeProject(project);
  const imageBytes = [
    ...normalized.items.flatMap((item) => item.versions.map((version) => version.image.content.size)),
    ...normalized.references.map((reference) => reference.image.content.size),
  ].reduce((sum, size) => sum + size, 0);
  if (imageBytes > MAX_IMAGE_BYTES) throw new Error('项目图片总量超过 128 MiB，暂不能导出为单文件。');
  const serialized = {
    ...normalized,
    items: await Promise.all(normalized.items.map(async (item) => ({
      ...item,
      versions: await Promise.all(item.versions.map(async (version) => ({ ...version, image: await encodeImage(version.image) }))),
    }))),
    references: await Promise.all(normalized.references.map(async (reference) => ({ ...reference, image: await encodeImage(reference.image) }))),
  };
  const content = JSON.stringify({ format: FORMAT, formatVersion: FORMAT_VERSION, exportedAt: new Date().toISOString(), project: serialized });
  if (new Blob([content]).size > MAX_FILE_BYTES) throw new Error('项目文件超过 192 MiB，暂不能导出。');
  return new Blob([content], { type: 'application/json' });
}

export async function decodeProjectFile(file: Blob): Promise<ArtProject> {
  if (file.size === 0 || file.size > MAX_FILE_BYTES) throw new Error('项目文件为空或超过 192 MiB。');
  let value: unknown;
  try { value = JSON.parse(await file.text()); } catch { throw new Error('项目文件不是有效的 JSON。'); }
  if (typeof value !== 'object' || value === null) throw new Error('项目文件结构无效。');
  const envelope = value as Record<string, unknown>;
  if (envelope.format !== FORMAT || envelope.formatVersion !== FORMAT_VERSION) throw new Error('不支持的美术项目文件版本。');
  const source = envelope.project;
  if (typeof source !== 'object' || source === null) throw new Error('项目文件缺少项目内容。');
  const project = source as Record<string, unknown>;
  const items = Array.isArray(project.items) ? project.items.map((item) => {
    if (typeof item !== 'object' || item === null || !Array.isArray((item as Record<string, unknown>).versions)) return item;
    return { ...item, versions: ((item as Record<string, unknown>).versions as unknown[]).map((version) => {
      if (typeof version !== 'object' || version === null) return version;
      return { ...version, image: decodeImage((version as Record<string, unknown>).image) };
    }) };
  }) : project.items;
  const references = Array.isArray(project.references) ? project.references.map((reference) => {
    if (typeof reference !== 'object' || reference === null) return reference;
    return { ...reference, image: decodeImage((reference as Record<string, unknown>).image) };
  }) : project.references;
  return normalizeProject({ ...project, items, references });
}
