import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHunyuanWorkflow, generateHunyuanImage, normalizeComfyUIUrl, testComfyUIConnection } from '../tools/asset-generator/comfyui';
import { createForestExample, createProductionBatch } from '../tools/asset-generator/logic';
import { encodeProjectFile, decodeProjectFile } from '../tools/asset-generator/projectFile';
import type { ModelProfile } from '../tools/asset-generator/types';

afterEach(() => vi.unstubAllGlobals());

describe('ComfyUI 连接与模型抽象', () => {
  it('规范化服务地址并拒绝不安全凭据', () => {
    expect(normalizeComfyUIUrl(' http://127.0.0.1:8188/ ')).toBe('http://127.0.0.1:8188');
    expect(() => normalizeComfyUIUrl('ftp://localhost')).toThrow('HTTP');
    expect(() => normalizeComfyUIUrl('http://user:secret@localhost:8188')).toThrow('账号或密码');
    expect(() => normalizeComfyUIUrl('not-a-url')).toThrow('有效的');
  });

  it('解析系统信息、本地 Checkpoint 和可能的 API 节点', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ system: { comfyui_version: '1.0' }, devices: [{ name: 'RTX', vram_total: 12 }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [['local.safetensors'], {}] } } },
        OpenAIImage: { input: {} },
        KSampler: { input: {} },
      })));
    vi.stubGlobal('fetch', fetchMock);
    const capabilities = await testComfyUIConnection('http://127.0.0.1:8188/');
    expect(capabilities.localCheckpoints).toEqual(['local.safetensors']);
    expect(capabilities.apiNodes).toEqual(['OpenAIImage']);
    expect(capabilities.nodeCount).toBe(3);
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:8188/system_stats', expect.anything());
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:8188/object_info', expect.anything());
  });

  it('连接失败返回可操作的跨域与服务检查提示', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    await expect(testComfyUIConnection('http://127.0.0.1:8188')).rejects.toThrow('跨域');
  });

  it('批次记录模型配置，完整项目文件保留本地与云端模型抽象', async () => {
    const profiles: ModelProfile[] = [
      { id: 'local', name: '本地素材模型', kind: 'local-checkpoint', model: 'art.safetensors', nodeType: 'CheckpointLoaderSimple' },
      { id: 'cloud', name: '云端通用模型', kind: 'cloud-multimodal-api', model: 'multimodal-model-id', nodeType: 'TrustedApiNode' },
    ];
    let project = { ...createForestExample(), modelProfiles: profiles };
    const item = project.items[0];
    project = createProductionBatch(project, [item.id], 2, 3, 'cloud');
    expect(project.batches[0].modelProfileId).toBe('cloud');
    const restored = await decodeProjectFile(await encodeProjectFile(project));
    expect(restored.modelProfiles).toEqual(profiles);
    expect(restored.batches[0].modelProfileId).toBe('cloud');
    expect(() => createProductionBatch(restored, [item.id], 2, 3, 'missing')).toThrow('不存在');
  });

  it('混元工作流显式映射模型、提示词、尺寸和输出节点', () => {
    const workflow = createHunyuanWorkflow({ prompt: '一棵树', model: 'hy-image-v3.5-preview', width: 512, height: 512, filenamePrefix: 'GameDevKit/T01' });
    expect(workflow['1'].class_type).toBe('GDKHunyuanImage');
    expect(workflow['1'].inputs).toMatchObject({ prompt: '一棵树', width: 512, height: 512 });
    expect(workflow['2'].inputs.images).toEqual(['1', 0]);
    expect(() => createHunyuanWorkflow({ prompt: '', model: 'hy-image-v3.5-preview', width: 512, height: 512, filenamePrefix: 'x' })).toThrow('提示词');
    expect(() => createHunyuanWorkflow({ prompt: 'x', model: 'other', width: 512, height: 512, filenamePrefix: 'x' })).toThrow('仅支持');
  });

  it('提交工作流后读取历史并下载正式输出图片', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ prompt_id: 'prompt-1' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ 'prompt-1': { status: { status_str: 'success', completed: true }, outputs: { '2': { images: [{ filename: 'T01.png', subfolder: 'GameDevKit', type: 'output' }] } } } })))
      .mockResolvedValueOnce(new Response(new Blob(['png-data'], { type: 'image/png' })));
    vi.stubGlobal('fetch', fetchMock);
    const result = await generateHunyuanImage('http://127.0.0.1:8188', { prompt: '一棵树', model: 'hy-image-v3.5-preview', width: 512, height: 512, filenamePrefix: 'GameDevKit/T01' });
    expect(result.promptId).toBe('prompt-1');
    expect(result.filename).toBe('T01.png');
    expect(await result.content.text()).toBe('png-data');
    const submitted = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(submitted.body as string).prompt['1'].class_type).toBe('GDKHunyuanImage');
    expect(fetchMock.mock.calls[2][0]).toContain('filename=T01.png');
  });
});
