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
  credentialSlot?: string;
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

const profileFields = new Set(['id', 'name', 'kind', 'model', 'nodeType', 'credentialSlot']);
const credentialLike = /\b(?:bearer\s+|(?:sk|tk|tl|rk)[-_][\w-]{6,}|AKID[A-Za-z0-9]{12,}|(?:api[_ -]?key|access[_ -]?token|secret[_ -]?key)\s*[:=]|eyJ[\w-]+\.eyJ[\w-]+\.)/i;
const registeredName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/** Shared boundary for settings, IndexedDB and .gdk-art imports: store aliases, never credentials. */
export function assertModelProfile(value: unknown): asserts value is ModelProfile {
  if (!isRecord(value) || Object.keys(value).some((key) => !profileFields.has(key))) throw new Error('模型配置含未知字段；项目中不能保存密钥。');
  for (const key of ['id', 'name', 'kind', 'model', 'nodeType']) {
    const field = value[key];
    requireString(field, `modelProfile.${key}`);
    if (!field.trim()) throw new Error('模型名称、模型标识和 ComfyUI 节点类型均需填写。');
    if (credentialLike.test(field.trim())) throw new Error('模型配置疑似包含密钥。请移除密钥，只填写模型信息和服务端凭据别名。');
  }
  if (!['local-checkpoint', 'cloud-image-api', 'cloud-multimodal-api'].includes(value.kind as string)) throw new Error('模型类型无效。');
  if (value.nodeType === 'GDKConfiguredModel') {
    if (value.kind !== 'cloud-multimodal-api' || !registeredName.test(value.model as string)) throw new Error('服务端模型配置需要有效注册名：1–64 位，以字母或数字开头，只能包含英文字母、数字、点、下划线和短横线。');
    if (value.credentialSlot !== undefined) throw new Error('注册模型的凭据由 ComfyUI 服务端配置，项目不能另设凭据别名。');
  }
  if ((value.nodeType === 'GDKTokenLinkChat' && value.model !== 'hy4-flash') || (value.nodeType === 'GDKHunyuanImage' && value.model !== 'hy-image-v3.5-preview')) throw new Error('受控云端节点的模型标识不匹配。模型标识不是密钥。');
  if (value.credentialSlot !== undefined && (typeof value.credentialSlot !== 'string' || !/^[A-Z][A-Z0-9_]{0,23}$/.test(value.credentialSlot))) throw new Error('凭据别名须以大写字母开头，限 1–24 位大写字母、数字或下划线。请勿填写密钥。');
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
    assertModelProfile(profile);
    if (profileIds.has(profile.id)) throw new Error('模型配置 ID 重复。');
    profileIds.add(profile.id);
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
