import {
  ART_PROJECT_SCHEMA_VERSION,
  createEmptyProject,
  createId,
  type ArtCategory,
  type ArtProject,
  type AssetItem,
  type AssetVersion,
  type DeliveryEntry,
  type GenerationRecipe,
  type RegionAnnotation,
  type ReviewStatus,
  type ReworkOrder,
  type StoredImage,
} from './types';

export interface ProjectStats {
  total: number;
  approved: number;
  pending: number;
  rework: number;
  baselines: number;
}

export function getProjectStats(project: ArtProject): ProjectStats {
  return {
    total: project.items.length,
    approved: project.items.filter((item) => item.reviewStatus === 'approved').length,
    pending: project.items.filter((item) => item.reviewStatus === 'pending').length,
    rework: project.items.filter((item) => item.reviewStatus === 'changes-requested').length,
    baselines: project.items.filter((item) => item.baseline).length,
  };
}

export function getCategory(project: ArtProject, item: AssetItem): ArtCategory | undefined {
  return project.categories.find((category) => category.id === item.categoryId);
}

export function getOfficialVersion(item: AssetItem): AssetVersion | undefined {
  return item.versions.find((version) => version.id === item.officialVersionId);
}

export function getVersionSpecError(project: ArtProject, item: AssetItem, version: AssetVersion): string | undefined {
  const category = getCategory(project, item);
  if (!category) return '分类不存在';
  if (version.image.width !== category.width || version.image.height !== category.height) return `尺寸应为 ${category.width}×${category.height}`;
  const expectedMime = category.format === 'png' ? 'image/png' : 'image/jpeg';
  if (version.image.mime !== expectedMime) return `格式应为 ${category.format.toUpperCase()}`;
  return undefined;
}

export function isApprovalSpecStale(project: ArtProject, item: AssetItem): boolean {
  return item.reviewStatus === 'approved' && item.approvedSpecVersion !== project.spec.version;
}

export function getOfficialVersionError(project: ArtProject, item: AssetItem, version: AssetVersion): string | undefined {
  const specError = getVersionSpecError(project, item, version);
  if (specError) return specError;
  if (isApprovalSpecStale(project, item)) return `审核依据为规范 v${item.approvedSpecVersion ?? '未知'}，当前为 v${project.spec.version}`;
  return undefined;
}

function updateItem(project: ArtProject, itemId: string, update: (item: AssetItem) => AssetItem): ArtProject {
  return { ...project, updatedAt: new Date().toISOString(), items: project.items.map((item) => item.id === itemId ? update(item) : item) };
}

export function addImportedVersion(project: ArtProject, itemId: string, image: StoredImage, generation?: { source?: 'manual-import' | 'comfyui'; recipe?: GenerationRecipe }): ArtProject {
  return updateItem(project, itemId, (item) => {
    const version: AssetVersion = {
      id: createId('version'),
      label: `v${item.versions.length + 1}`,
      createdAt: new Date().toISOString(),
      source: generation?.source ?? 'manual-import',
      image,
      recipe: generation?.recipe,
    };
    return { ...item, reviewStatus: 'pending', versions: [...item.versions, version] };
  });
}

export function approveVersion(project: ArtProject, itemId: string, versionId: string): ArtProject {
  return updateItem(project, itemId, (item) => {
    if (!item.versions.some((version) => version.id === versionId)) throw new Error('候选版本不存在。');
    return {
      ...item,
      officialVersionId: versionId,
      approvedSpecVersion: project.spec.version,
      reviewStatus: 'approved',
      reworkOrders: item.reworkOrders.map((order) => order.status === 'open' ? { ...order, status: 'resolved' as const } : order),
    };
  });
}

export function requestRework(
  project: ArtProject,
  itemId: string,
  versionId: string,
  input: { problem: string; changeRequest: string; preserve: string; region?: RegionAnnotation },
): ArtProject {
  if (!input.problem.trim() || !input.changeRequest.trim() || !input.preserve.trim()) throw new Error('问题、修改要求和保留要求均需填写。');
  return updateItem(project, itemId, (item) => {
    if (!item.versions.some((version) => version.id === versionId)) throw new Error('返工目标版本不存在。');
    const order: ReworkOrder = {
      id: createId('rework'),
      versionId,
      problem: input.problem.trim(),
      changeRequest: input.changeRequest.trim(),
      preserve: input.preserve.trim(),
      region: input.region,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    return { ...item, reviewStatus: 'changes-requested', reworkOrders: [...item.reworkOrders, order] };
  });
}

export function createProductionBatch(project: ArtProject, itemIds: string[], candidateLimit: number, attemptLimit: number, modelProfileId?: string): ArtProject {
  const ids = [...new Set(itemIds)].filter((id) => project.items.some((item) => item.id === id && item.reviewStatus !== 'approved'));
  if (ids.length === 0) throw new Error('请至少选择一个未通过的交付项。');
  if (!Number.isSafeInteger(candidateLimit) || candidateLimit < 1 || candidateLimit > 8) throw new Error('每项候选数应为 1～8。');
  if (!Number.isSafeInteger(attemptLimit) || attemptLimit < 1 || attemptLimit > 20) throw new Error('尝试上限应为 1～20。');
  if (modelProfileId && !project.modelProfiles?.some((profile) => profile.id === modelProfileId)) throw new Error('所选模型配置不存在。');
  const batch = { id: createId('batch'), itemIds: ids, candidateLimit, attemptLimit, modelProfileId, status: 'planned' as const, createdAt: new Date().toISOString() };
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    batches: [...project.batches, batch],
    items: project.items.map((item) => ids.includes(item.id) ? { ...item, plannedBatchId: batch.id } : item),
  };
}

export function sanitizeFilePart(value: string): string {
  const cleaned = value.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/\s+/g, '_');
  return cleaned || 'asset';
}

export function getDeliveryEntries(project: ArtProject, selectedItemIds?: Set<string>): DeliveryEntry[] {
  return project.items.flatMap((item) => {
    if (selectedItemIds && !selectedItemIds.has(item.id)) return [];
    return item.reviewStatus === 'approved' && item.officialVersionId ? [{ itemId: item.id, versionId: item.officialVersionId }] : [];
  });
}

export function getDeliveryReadiness(project: ArtProject, entries: DeliveryEntry[]): { valid: DeliveryEntry[]; invalid: Array<{ entry: DeliveryEntry; error: string }> } {
  const valid: DeliveryEntry[] = [];
  const invalid: Array<{ entry: DeliveryEntry; error: string }> = [];
  for (const entry of entries) {
    const item = project.items.find((candidate) => candidate.id === entry.itemId);
    const version = item?.versions.find((candidate) => candidate.id === entry.versionId);
    const error = item && version ? getOfficialVersionError(project, item, version) : '正式版本不存在';
    if (error) invalid.push({ entry, error });
    else valid.push(entry);
  }
  return { valid, invalid };
}

export function buildDeliveryManifest(project: ArtProject, entries: DeliveryEntry[]) {
  const entryKeys = new Set(entries.map((entry) => `${entry.itemId}:${entry.versionId}`));
  return {
    contractVersion: 1,
    project: { id: project.id, name: project.name, specVersion: project.spec.version },
    exportedAt: new Date().toISOString(),
    complete: entryKeys.size > 0 && project.items.every((item) => item.officialVersionId && entryKeys.has(`${item.id}:${item.officialVersionId}`)),
    entries: entries.map((entry) => {
      const item = project.items.find((candidate) => candidate.id === entry.itemId)!;
      const version = getOfficialVersion(item)!;
      const category = getCategory(project, item)!;
      return {
        id: item.code,
        name: item.name,
        category: category.name,
        version: version.label,
        approvedSpecVersion: item.approvedSpecVersion,
        file: outputPath(project, item, version),
        width: version.image.width,
        height: version.image.height,
        mime: version.image.mime,
      };
    }),
    incomplete: project.items.filter((item) => !item.officialVersionId || !entryKeys.has(`${item.id}:${item.officialVersionId}`)).map((item) => ({
      id: item.code,
      name: item.name,
      reviewStatus: item.reviewStatus,
      reason: item.officialVersionId ? '未纳入本次交付' : '尚未确认正式版本',
    })),
  };
}

export function outputPath(project: ArtProject, item: AssetItem, version: AssetVersion): string {
  const category = getCategory(project, item);
  const extension = category?.format ?? 'png';
  const template = project.spec.naming.trim() || '{category}/{id}.{ext}';
  return template
    .replace(/\{category\}/g, sanitizeFilePart(category?.name ?? 'uncategorized'))
    .replace(/\{id\}/g, sanitizeFilePart(item.code))
    .replace(/\{name\}/g, sanitizeFilePart(item.name))
    .replace(/\{version\}/g, sanitizeFilePart(version.label))
    .replace(/\{ext\}/g, extension)
    .replace(/\.(png|jpe?g)$/i, `.${extension}`);
}

export function reviewLabel(status: ReviewStatus): string {
  return ({ 'not-ready': '未审核', pending: '待审核', approved: '已通过', 'changes-requested': '需修改' })[status];
}

export function createForestExample(): ArtProject {
  const project = createEmptyProject();
  const categories: ArtCategory[] = [
    { id: createId('category'), name: '树木', width: 512, height: 512, format: 'png', anchor: '底部接地点' },
    { id: createId('category'), name: '灌木', width: 256, height: 256, format: 'png', anchor: '底部接地点' },
    { id: createId('category'), name: '草丛', width: 256, height: 256, format: 'png', anchor: '底部接地点' },
    { id: createId('category'), name: '石头', width: 256, height: 256, format: 'png', anchor: '底部中心' },
  ];
  const counts = [4, 6, 6, 4];
  const prefixes = ['T', 'G', 'C', 'R'];
  const items: AssetItem[] = categories.flatMap((category, categoryIndex) => Array.from({ length: counts[categoryIndex] }, (_, index): AssetItem => ({
    id: createId('item'),
    code: `${prefixes[categoryIndex]}${String(index + 1).padStart(2, '0')}`,
    name: `${category.name} ${String(index + 1).padStart(2, '0')}`,
    categoryId: category.id,
    usage: '森林环境素材',
    difference: index % 3 === 0 ? '紧凑轮廓' : index % 3 === 1 ? '横向展开' : '稀疏不规则',
    required: '完整主体，清新手绘风，统一光照',
    forbidden: '文字、水印、额外主体',
    reviewStatus: 'not-ready',
    baseline: false,
    versions: [],
    reworkOrders: [],
  })));
  return {
    ...project,
    schemaVersion: ART_PROJECT_SCHEMA_VERSION,
    name: '森林环境素材',
    categories,
    items,
    spec: { version: 1, style: '清新手绘，轮廓清楚，细节适合游戏显示尺寸', viewpoint: '高角度 3/4 微俯', lighting: '清晨柔光，统一左上方主光', background: '透明背景；效果预览背景不参与生成', naming: 'forest/{category}/{id}.{ext}' },
  };
}
