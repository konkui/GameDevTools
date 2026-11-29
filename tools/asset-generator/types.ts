export const ART_PROJECT_SCHEMA_VERSION = 1;

export type ReviewStatus = 'not-ready' | 'pending' | 'approved' | 'changes-requested';
export type VersionSource = 'manual-import' | 'comfyui';
export type ReferencePurpose = 'style' | 'shape' | 'color' | 'viewpoint' | 'material' | 'negative';

export interface StoredImage {
  name: string;
  mime: string;
  width: number;
  height: number;
  content: Blob;
}

export interface ArtCategory {
  id: string;
  name: string;
  width: number;
  height: number;
  format: 'png' | 'jpeg';
  anchor: string;
}

export interface ArtSpec {
  version: number;
  style: string;
  viewpoint: string;
  lighting: string;
  background: string;
  naming: string;
}

export interface RegionAnnotation {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GenerationRecipe {
  provider: 'comfyui';
  modelProfileId: string;
  model: string;
  nodeType: string;
  promptId: string;
}

export interface AssetVersion {
  id: string;
  label: string;
  createdAt: string;
  source: VersionSource;
  image: StoredImage;
  recipe?: GenerationRecipe;
}

export interface ReworkOrder {
  id: string;
  versionId: string;
  problem: string;
  changeRequest: string;
  preserve: string;
  region?: RegionAnnotation;
  status: 'open' | 'resolved';
  createdAt: string;
}

export interface AssetItem {
  id: string;
  code: string;
  name: string;
  categoryId: string;
  usage: string;
  difference: string;
  required: string;
  forbidden: string;
  reviewStatus: ReviewStatus;
  baseline: boolean;
  officialVersionId?: string;
  approvedSpecVersion?: number;
  plannedBatchId?: string;
  versions: AssetVersion[];
  reworkOrders: ReworkOrder[];
}

export type ModelKind = 'local-checkpoint' | 'cloud-image-api' | 'cloud-multimodal-api';

export interface ModelProfile {
  id: string;
  name: string;
  kind: ModelKind;
  model: string;
  nodeType: string;
}

export interface ProductionBatch {
  id: string;
  itemIds: string[];
  candidateLimit: number;
  attemptLimit: number;
  modelProfileId?: string;
  status: 'planned';
  createdAt: string;
}

export interface ReferenceImage {
  id: string;
  purpose: ReferencePurpose;
  note: string;
  image: StoredImage;
}

export interface DeliveryEntry {
  itemId: string;
  versionId: string;
}

export interface DeliveryRecord {
  id: string;
  createdAt: string;
  filename: string;
  entries: DeliveryEntry[];
}

export interface ArtProject {
  schemaVersion: typeof ART_PROJECT_SCHEMA_VERSION;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  spec: ArtSpec;
  categories: ArtCategory[];
  items: AssetItem[];
  batches: ProductionBatch[];
  modelProfiles?: ModelProfile[];
  references: ReferenceImage[];
  deliveries: DeliveryRecord[];
}

export function createId(prefix: string): string {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${id}`;
}

export function createEmptyProject(): ArtProject {
  const now = new Date().toISOString();
  return {
    schemaVersion: ART_PROJECT_SCHEMA_VERSION,
    id: createId('art'),
    name: '未命名美术项目',
    createdAt: now,
    updatedAt: now,
    spec: {
      version: 1,
      style: '',
      viewpoint: '',
      lighting: '',
      background: '按素材分类约定',
      naming: '{category}/{id}.png',
    },
    categories: [{ id: createId('category'), name: '通用图像', width: 1024, height: 1024, format: 'png', anchor: '中心' }],
    items: [],
    batches: [],
    modelProfiles: [],
    references: [],
    deliveries: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function requireString(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string') throw new Error(`项目字段 ${label} 无效。`);
}

function requireImage(value: unknown, label: string): asserts value is StoredImage {
  if (!isRecord(value)) throw new Error(`项目图片 ${label} 无效。`);
  requireString(value.name, `${label}.name`);
  requireString(value.mime, `${label}.mime`);
  if (!value.mime.startsWith('image/') || !(value.content instanceof Blob) || value.content.size === 0 || value.content.type !== value.mime) {
    throw new Error(`项目图片 ${label} 内容无效。`);
  }
  if (!Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) || (value.width as number) <= 0 || (value.height as number) <= 0) {
    throw new Error(`项目图片 ${label} 尺寸无效。`);
  }
}

/** Validate data crossing IndexedDB or future project-file boundaries. */
export function normalizeProject(value: unknown): ArtProject {
  if (!isRecord(value) || value.schemaVersion !== ART_PROJECT_SCHEMA_VERSION) throw new Error('不支持的美术项目格式。');
  requireString(value.id, 'id');
  requireString(value.name, 'name');
  requireString(value.createdAt, 'createdAt');
  requireString(value.updatedAt, 'updatedAt');
  if (!isRecord(value.spec) || !Number.isSafeInteger(value.spec.version)) throw new Error('项目规范无效。');
  for (const key of ['style', 'viewpoint', 'lighting', 'background', 'naming']) requireString(value.spec[key], `spec.${key}`);
  if (!Array.isArray(value.categories) || value.categories.length === 0 || !Array.isArray(value.items) || !Array.isArray(value.batches) || !Array.isArray(value.references) || !Array.isArray(value.deliveries)) {
    throw new Error('项目集合字段无效。');
  }
  const categoryIds = new Set<string>();
  for (const category of value.categories) {
    if (!isRecord(category)) throw new Error('素材分类无效。');
    requireString(category.id, 'category.id');
    requireString(category.name, 'category.name');
    requireString(category.anchor, 'category.anchor');
    if (categoryIds.has(category.id) || !Number.isSafeInteger(category.width) || !Number.isSafeInteger(category.height) || (category.width as number) <= 0 || (category.height as number) <= 0 || (category.format !== 'png' && category.format !== 'jpeg')) {
      throw new Error('素材分类规格无效。');
    }
    categoryIds.add(category.id);
  }
  const itemIds = new Set<string>();
  for (const item of value.items) {
    if (!isRecord(item)) throw new Error('交付项无效。');
    for (const key of ['id', 'code', 'name', 'categoryId', 'usage', 'difference', 'required', 'forbidden', 'reviewStatus']) requireString(item[key], `item.${key}`);
    if (itemIds.has(item.id as string) || !categoryIds.has(item.categoryId as string) || !['not-ready', 'pending', 'approved', 'changes-requested'].includes(item.reviewStatus as string) || typeof item.baseline !== 'boolean' || !Array.isArray(item.versions) || !Array.isArray(item.reworkOrders)) {
      throw new Error('交付项内容无效。');
    }
    itemIds.add(item.id as string);
    const versionIds = new Set<string>();
    for (const version of item.versions) {
      if (!isRecord(version)) throw new Error('素材版本无效。');
      for (const key of ['id', 'label', 'createdAt', 'source']) requireString(version[key], `version.${key}`);
      if (versionIds.has(version.id as string) || !['manual-import', 'comfyui'].includes(version.source as string)) throw new Error('素材版本内容无效。');
      requireImage(version.image, version.id as string);
      if (version.recipe !== undefined) {
        if (!isRecord(version.recipe) || version.recipe.provider !== 'comfyui') throw new Error('生成配方无效。');
        for (const key of ['modelProfileId', 'model', 'nodeType', 'promptId']) requireString(version.recipe[key], `recipe.${key}`);
      }
      versionIds.add(version.id as string);
    }
    if (item.officialVersionId !== undefined && (typeof item.officialVersionId !== 'string' || !versionIds.has(item.officialVersionId))) throw new Error('正式版本引用无效。');
    if (item.reviewStatus === 'approved' && !item.officialVersionId) throw new Error('已通过交付项缺少正式版本。');
    if (item.approvedSpecVersion !== undefined && (!Number.isSafeInteger(item.approvedSpecVersion) || (item.approvedSpecVersion as number) < 1)) throw new Error('审核依据规范版本无效。');
    for (const order of item.reworkOrders) {
      if (!isRecord(order)) throw new Error('返工单无效。');
      for (const key of ['id', 'versionId', 'problem', 'changeRequest', 'preserve', 'createdAt', 'status']) requireString(order[key], `rework.${key}`);
      if (!versionIds.has(order.versionId as string) || !['open', 'resolved'].includes(order.status as string)) throw new Error('返工单内容无效。');
      if (order.region !== undefined) {
        const region = order.region;
        if (!isRecord(region) || !['x', 'y', 'width', 'height'].every((key) => typeof region[key] === 'number' && Number.isFinite(region[key]))) throw new Error('返工区域无效。');
      }
    }
  }
  if (value.modelProfiles !== undefined && !Array.isArray(value.modelProfiles)) throw new Error('模型配置集合无效。');
  const profileIds = new Set<string>();
  for (const profile of value.modelProfiles ?? []) {
    if (!isRecord(profile)) throw new Error('模型配置无效。');
    for (const key of ['id', 'name', 'kind', 'model', 'nodeType']) requireString(profile[key], `modelProfile.${key}`);
    if (profileIds.has(profile.id as string) || !['local-checkpoint', 'cloud-image-api', 'cloud-multimodal-api'].includes(profile.kind as string)) throw new Error('模型配置内容无效。');
    profileIds.add(profile.id as string);
  }
  for (const batch of value.batches) {
    if (!isRecord(batch) || !Array.isArray(batch.itemIds) || batch.itemIds.some((id) => typeof id !== 'string' || !itemIds.has(id))) throw new Error('制作批次无效。');
    requireString(batch.id, 'batch.id');
    requireString(batch.createdAt, 'batch.createdAt');
    if (batch.status !== 'planned' || !Number.isSafeInteger(batch.candidateLimit) || !Number.isSafeInteger(batch.attemptLimit) || (batch.candidateLimit as number) < 1 || (batch.attemptLimit as number) < 1) throw new Error('制作批次限制无效。');
    if (batch.modelProfileId !== undefined && (typeof batch.modelProfileId !== 'string' || !profileIds.has(batch.modelProfileId))) throw new Error('批次引用的模型配置无效。');
  }
  for (const reference of value.references) {
    if (!isRecord(reference)) throw new Error('参考图无效。');
    requireString(reference.id, 'reference.id');
    requireString(reference.note, 'reference.note');
    if (!['style', 'shape', 'color', 'viewpoint', 'material', 'negative'].includes(reference.purpose as string)) throw new Error('参考用途无效。');
    requireImage(reference.image, reference.id as string);
  }
  for (const delivery of value.deliveries) {
    if (!isRecord(delivery) || !Array.isArray(delivery.entries)) throw new Error('交付记录无效。');
    requireString(delivery.id, 'delivery.id');
    requireString(delivery.createdAt, 'delivery.createdAt');
    requireString(delivery.filename, 'delivery.filename');
  }
  return value as unknown as ArtProject;
}
