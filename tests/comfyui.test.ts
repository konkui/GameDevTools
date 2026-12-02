import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHunyuanWorkflow, generateHunyuanImage, normalizeComfyUIUrl, runCloudModel, testComfyUIConnection } from '../tools/asset-generator/comfyui';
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
    expect(() => normalizeComfyUIUrl('https://localhost/proxy/sk-dummy-path/')).toThrow('密钥');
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

  it('发现通用服务端注册名，忽略无效项，不要求内置厂商名称', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({
      GDKConfiguredModel: { input: { required: { profile: ['COMBO', { options: ['my-new.endpoint-v1', 'Other_2', null, 'https://not-an-alias', 'Other_2'] }] } } },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const info = await testComfyUIConnection('http://localhost');
    expect(info.configuredModels).toEqual(['my-new.endpoint-v1', 'Other_2']);
    expect(info.apiNodes).toContain('GDKConfiguredModel');
  });

  it('注册表无效时保留诊断，不把故障当成整台服务不可用', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({
      GDKConfiguredModel: { input: { required: { profile: ['COMBO', { options: [], tooltip: 'invalid registry at line 4' }] } } },
    })));
    expect(await testComfyUIConnection('http://localhost')).toMatchObject({ configuredModels: [], configuredModelsNotice: 'invalid registry at line 4' });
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

  const tokenLink = { nodeType: 'GDKTokenLinkChat', model: 'hy4-flash', credentialSlot: 'ART', prompt: '提炼图标需求', width: 1024, height: 1024, filenamePrefix: 'example' };

  it.each(['text', 'image'] as const)('未预设的模型只发送注册名并处理 %s 输出', async (kind) => {
    const alias = `custom-${crypto.randomUUID()}`;
    const out = kind === 'text' ? { text: ['仅返回文字'] } : { images: [{ type: 'output', filename: 'custom.png', subfolder: '' }] };
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ prompt_id: 'job' }))
      .mockResolvedValueOnce(Response.json({ job: { status: { completed: true }, outputs: { '1': out } } }))
      .mockResolvedValueOnce(new Response(new Blob(['mock image data'], { type: 'image/png' })));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runCloudModel('http://localhost', { ...tokenLink, nodeType: 'GDKConfiguredModel', credentialSlot: undefined, model: alias });
    expect(result).toMatchObject({ kind, promptId: 'job' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).prompt).toEqual({ '1': { class_type: 'GDKConfiguredModel', inputs: { profile: alias, prompt: tokenLink.prompt, width: 1024, height: 1024 } } });
    expect(fetchMock).toHaveBeenCalledTimes(kind === 'text' ? 2 : 3);
  });

  it('TokenLink 只提交所选模型和槽位；文本响应不会误读成其他节点的图片', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ prompt_id: 'chat' }))
      .mockResolvedValueOnce(Response.json({ chat: { status: { completed: true }, outputs: { '1': { text: ['蓝色水晶瓶'] }, '2': { images: [{ type: 'output' }] } } } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(runCloudModel('http://localhost:8188', tokenLink)).resolves.toEqual({ kind: 'text', promptId: 'chat', text: '蓝色水晶瓶' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ prompt: { '1': { class_type: 'GDKTokenLinkChat', inputs: { credential_slot: 'ART', prompt: '提炼图标需求', model: 'hy4-flash' } } } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('TokenLink 图片结果从本次节点下载；不会因为图片是可接受输出而调用生图节点', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ prompt_id: 'chat-image' }))
      .mockResolvedValueOnce(Response.json({ 'chat-image': { outputs: { '1': { images: [{ filename: 'icon.png', subfolder: 'GameDevKit', type: 'output' }] } } } }))
      .mockResolvedValueOnce(new Response(new Blob(['sample'], { type: 'image/png' })));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runCloudModel('http://localhost', tokenLink);
    expect(result).toMatchObject({ kind: 'image', filename: 'icon.png', promptId: 'chat-image' });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });

  it('未知组合或非法槽位不会提交，节点鉴权失败也不回退', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ prompt_id: 'failed' })).mockResolvedValueOnce(Response.json({ failed: { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'TokenLink HTTP 401' }]] } } }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(runCloudModel('http://localhost', { ...tokenLink, model: 'other' })).rejects.toThrow('不会改用');
    await expect(runCloudModel('http://localhost', { ...tokenLink, credentialSlot: 'invalid/key' })).rejects.toThrow('槽位');
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(runCloudModel('http://localhost', tokenLink)).rejects.toThrow('401');
    expect(fetchMock).toHaveBeenCalledTimes(2);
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
