import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { addImportedVersion, approveVersion, buildDeliveryManifest, createForestExample, createProductionBatch, getDeliveryEntries, getDeliveryReadiness, getProjectStats, outputPath, requestRework } from '../tools/asset-generator/logic';
import { decodeProjectFile, encodeProjectFile } from '../tools/asset-generator/projectFile';
import { createArtRepository } from '../tools/asset-generator/repository';
import { createEmptyProject, normalizeProject, type StoredImage } from '../tools/asset-generator/types';
import { createZip } from '../tools/asset-generator/zip';

function image(width = 512, height = 512, mime = 'image/png'): StoredImage {
  return { name: 'candidate.png', mime, width, height, content: new Blob(['image-data'], { type: mime }) };
}

let repository: ReturnType<typeof createArtRepository> | undefined;
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });
afterEach(() => { repository?.close(); repository = undefined; });

describe('AI 美术生产核心规则', () => {
  it('森林示例只有需求，不伪造候选、审核或交付进度', () => {
    const project = createForestExample();
    expect(project.items).toHaveLength(20);
    expect(project.categories).toHaveLength(4);
    expect(getProjectStats(project)).toEqual({ total: 20, approved: 0, pending: 0, rework: 0, baselines: 0 });
    expect(project.items.every((item) => item.versions.length === 0 && !item.officialVersionId)).toBe(true);
  });

  it('人工审核选择正式版本，返工不覆盖旧正式版，新版通过后解决返工', () => {
    let project = createForestExample();
    const item = project.items[0];
    project = addImportedVersion(project, item.id, image());
    const first = project.items[0].versions[0];
    expect(project.items[0].reviewStatus).toBe('pending');
    project = approveVersion(project, item.id, first.id);
    expect(project.items[0].officialVersionId).toBe(first.id);
    project = requestRework(project, item.id, first.id, { problem: '轮廓碎', changeRequest: '合并叶片', preserve: '主色与视角', region: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 } });
    expect(project.items[0].officialVersionId).toBe(first.id);
    expect(project.items[0].reviewStatus).toBe('changes-requested');
    project = addImportedVersion(project, item.id, image());
    const second = project.items[0].versions[1];
    expect(project.items[0].officialVersionId).toBe(first.id);
    project = approveVersion(project, item.id, second.id);
    expect(project.items[0].officialVersionId).toBe(second.id);
    expect(project.items[0].reworkOrders[0].status).toBe('resolved');
    expect(normalizeProject(project).items[0].versions).toHaveLength(2);
  });

  it('批次跳过已通过项并限制候选与尝试上限', () => {
    let project = createForestExample();
    const [first, second] = project.items;
    project = addImportedVersion(project, first.id, image());
    project = approveVersion(project, first.id, project.items[0].versions[0].id);
    project = createProductionBatch(project, [first.id, second.id], 2, 3);
    expect(project.batches[0].itemIds).toEqual([second.id]);
    expect(project.batches[0].candidateLimit).toBe(2);
    expect(() => createProductionBatch(project, [second.id], 0, 3)).toThrow('候选数');
    expect(() => createProductionBatch(project, [second.id], 2, 21)).toThrow('尝试上限');
  });

  it('部分交付只包含正式且规格通过的版本，清单明确未完成项', () => {
    let project = createForestExample();
    const [first, second] = project.items;
    project = addImportedVersion(project, first.id, image());
    project = approveVersion(project, first.id, project.items[0].versions[0].id);
    project = addImportedVersion(project, second.id, image(256, 256));
    project = approveVersion(project, second.id, project.items[1].versions[0].id);
    const entries = getDeliveryEntries(project);
    const readiness = getDeliveryReadiness(project, entries);
    expect(readiness.valid).toHaveLength(1);
    expect(readiness.invalid[0].error).toContain('512×512');
    const manifest = buildDeliveryManifest(project, readiness.valid);
    expect(manifest.complete).toBe(false);
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.incomplete).toHaveLength(19);
    const item = project.items[0];
    expect(outputPath(project, item, item.versions[0])).toBe('forest/树木/T01.png');
  });

  it('规范变更不覆写正式版本，重新人工确认前阻止交付', () => {
    let project = createForestExample();
    const item = project.items[0];
    project = addImportedVersion(project, item.id, image());
    project = approveVersion(project, item.id, project.items[0].versions[0].id);
    const officialId = project.items[0].officialVersionId;
    expect(getDeliveryReadiness(project, getDeliveryEntries(project)).valid).toHaveLength(1);
    project = { ...project, spec: { ...project.spec, version: 2, lighting: '改为侧光' } };
    expect(project.items[0].officialVersionId).toBe(officialId);
    const stale = getDeliveryReadiness(project, getDeliveryEntries(project));
    expect(stale.valid).toHaveLength(0);
    expect(stale.invalid[0].error).toContain('规范 v1');
    project = approveVersion(project, item.id, officialId!);
    expect(project.items[0].approvedSpecVersion).toBe(2);
    expect(getDeliveryReadiness(project, getDeliveryEntries(project)).valid).toHaveLength(1);
  });
});

describe('AI 美术生产持久化与交付包', () => {
  it('保存并恢复图片 Blob，过期修订号不能覆盖新项目', async () => {
    repository = createArtRepository();
    let project = createEmptyProject();
    expect(await repository.save(project, 0)).toBe(1);
    project = { ...project, name: '已修改项目' };
    expect(await repository.save(project, 1)).toBe(2);
    await expect(repository.save(createEmptyProject(), 0)).rejects.toThrow('另一个页面');
    const restored = await repository.load();
    expect(restored?.revision).toBe(2);
    expect(restored?.project.name).toBe('已修改项目');
  });

  it('完整项目文件保留候选、参考、审核状态与图片字节', async () => {
    let project = createForestExample();
    const item = project.items[0];
    project = addImportedVersion(project, item.id, image());
    project = approveVersion(project, item.id, project.items[0].versions[0].id);
    project = { ...project, references: [{ id: 'reference-1', purpose: 'style', note: '只参考风格', image: image(64, 64) }] };
    const file = await encodeProjectFile(project);
    const restored = await decodeProjectFile(file);
    expect(restored.items).toHaveLength(20);
    expect(restored.items[0].reviewStatus).toBe('approved');
    expect(restored.items[0].approvedSpecVersion).toBe(1);
    expect(restored.references[0].note).toBe('只参考风格');
    expect(await restored.items[0].versions[0].image.content.text()).toBe('image-data');
    expect(await restored.references[0].image.content.text()).toBe('image-data');
    await expect(decodeProjectFile(new Blob(['{"format":"wrong"}']))).rejects.toThrow('版本');
  });

  it('ZIP 包含原始图片字节和 UTF-8 清单', async () => {
    const zip = await createZip([{ name: 'forest/tree.png', data: new Blob(['png-data'], { type: 'image/png' }) }, { name: 'delivery-manifest.json', data: '{"complete":false}' }]);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    expect(new DataView(bytes.buffer).getUint32(0, true)).toBe(0x04034b50);
    expect(new TextDecoder().decode(bytes)).toContain('png-data');
    expect(new TextDecoder().decode(bytes)).toContain('delivery-manifest.json');
    expect(new DataView(bytes.buffer).getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    await expect(createZip([{ name: '../escape.png', data: 'bad' }])).rejects.toThrow('路径');
  });
});
