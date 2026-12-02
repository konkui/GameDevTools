import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { createEmptyProject } from '../../tools/asset-generator/types';

test('ComfyUI 能力探测、模型配置与批次绑定', async ({ page }) => {
  await page.route('http://127.0.0.1:8188/system_stats', (route) => route.fulfill({ json: { system: { comfyui_version: '0.46.0', python_version: '3.12' }, devices: [{ name: 'RTX Test', type: 'cuda', vram_total: 12878086144 }] } }));
  await page.route('http://127.0.0.1:8188/object_info', (route) => route.fulfill({ json: {
    CheckpointLoaderSimple: { input: { required: { ckpt_name: [['local.safetensors'], {}] } } },
    OpenAIImage: { input: {} },
    KSampler: { input: {} },
  } }));
  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '载入森林需求示例' }).click();
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.getByRole('button', { name: '测试连接', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('连接成功');
  await expect(page.locator('.ag-capabilities')).toContainText('0.46.0');
  await expect(page.locator('.ag-capabilities')).toContainText('RTX Test');
  await expect(page.locator('.ag-api-nodes')).toContainText('OpenAIImage');

  await page.getByRole('button', { name: '添加本地或旧版节点', exact: true }).click();
  await page.getByLabel(/^配置名称 /).fill('本地测试模型');
  await page.getByLabel(/^模型标识 /).fill('local.safetensors');
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await expect(page.getByRole('status')).toContainText('模型配置已保存');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.locator('.ag-save')).toHaveText('已保存');
  await page.getByRole('checkbox', { name: '选择 树木 01' }).check();
  await page.getByRole('button', { name: '新建制作批次' }).click();
  await page.getByLabel('批次模型配置').selectOption({ label: '本地测试模型 · local.safetensors' });
  await page.getByRole('button', { name: '确认批次计划' }).click();
  await expect(page.locator('.ag-batch-bar')).toContainText('模型：本地测试模型');

  await page.reload();
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await expect(page.getByLabel(/^配置名称 /)).toHaveValue('本地测试模型');
  await expect(page.getByLabel(/^模型标识 /)).toHaveValue('local.safetensors');
});

test('项目导入可恢复旧模型配置，但拒绝额外密钥字段、密钥形模型名或非法别名', async ({ page }) => {
  await page.goto('http://127.0.0.1:5183');
  const legacy = { id: 'old-profile', name: '旧混元配置', kind: 'cloud-image-api', model: 'hy-image-v3.5-preview', nodeType: 'GDKHunyuanImage' };
  const project = createEmptyProject();
  const importProfile = (profile: Record<string, unknown>) => page.getByTestId('project-file-input').setInputFiles({ name: 'profiles.gdk-art', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'gdk-art-project', formatVersion: 1, project: { ...project, modelProfiles: [profile] } })) });
  await importProfile({ ...legacy, apiKey: 'mock-only' });
  await expect(page.getByRole('alert')).toContainText('未知字段');
  await importProfile({ ...legacy, model: 'sk-test-not-a-real-key' });
  await expect(page.getByRole('alert')).toContainText('疑似包含密钥');
  await importProfile({ ...legacy, credentialSlot: 'not-an-alias' });
  await expect(page.getByRole('alert')).toContainText('凭据别名');
  await importProfile({ ...legacy, kind: 'cloud-multimodal-api', nodeType: 'GDKConfiguredModel', model: 'test-model', credentialSlot: 'DEFAULT' });
  await expect(page.getByRole('alert')).toContainText('项目不能另设凭据别名');
  await expect(page.getByRole('button', { name: '确认替换当前项目' })).toHaveCount(0);
  await importProfile(legacy);
  await page.getByRole('button', { name: '确认替换当前项目' }).click();
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await expect(page.getByLabel(/^配置名称 /)).toHaveValue('旧混元配置');
  await expect(page.getByLabel(/^凭据别名 /)).toHaveValue('DEFAULT');
});

test('本机真实 ComfyUI 连接验证（服务不可用时跳过）', async ({ page }) => {
  const response = await page.request.get('http://127.0.0.1:8188/system_stats').catch(() => undefined);
  test.skip(!response?.ok(), '本机 ComfyUI 未启动');
  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.getByRole('button', { name: '测试连接', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('连接成功');
  await expect(page.locator('.ag-capabilities')).toContainText('0.46.0');
  await expect(page.locator('.ag-capabilities')).toContainText('NVIDIA GeForce RTX 4070 SUPER');
  await expect(page.locator('.ag-capabilities')).toContainText('models/checkpoints 中尚未发现模型');
});

test('注册模型：发现并手动添加未预设名称，项目往返后仅调用所选注册名', async ({ page }, testInfo) => {
  const service = 'http://127.0.0.1:8188';
  const discovered = `CustomModel${randomUUID().replaceAll('-', '')}`;
  const manual = randomUUID();
  const fakeKey = 'sk-not-a-real-credential';
  const urls: string[] = [];
  const workflows: unknown[] = [];
  await page.route(`${service}/**`, (route) => {
    const url = route.request().url();
    urls.push(url);
    switch (new URL(url).pathname) {
      case '/system_stats': return route.fulfill({ json: {} });
      case '/object_info': return route.fulfill({ json: { GDKConfiguredModel: { input: { required: { profile: [[discovered], {}] } } } } });
      case '/prompt':
        workflows.push(route.request().postDataJSON());
        return route.fulfill({ json: { prompt_id: 'registered-run' } });
      case '/history/registered-run': return route.fulfill({ json: { 'registered-run': { status: { completed: true }, outputs: { '1': { text: ['注册模型的文本响应'] } } } } });
      default: return route.abort();
    }
  });
  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '载入森林需求示例' }).click();
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.getByLabel('ComfyUI 服务地址').fill(`${service}/${fakeKey}`);
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(urls).toHaveLength(0);
  await page.getByLabel('ComfyUI 服务地址').fill(service);
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByRole('status')).toContainText('连接成功');
  await page.getByLabel('服务端已注册的模型').selectOption(discovered);
  const alias = page.getByLabel('模型注册名', { exact: true });
  await expect(alias).toHaveValue(discovered);
  await page.getByRole('button', { name: '添加注册模型' }).click();
  await alias.fill(fakeKey);
  await page.getByRole('button', { name: '添加注册模型' }).click();
  await expect(page.getByRole('alert')).toContainText('疑似包含密钥');
  await alias.fill('unsupported/format');
  await page.getByRole('button', { name: '添加注册模型' }).click();
  await expect(page.getByRole('alert')).toContainText('有效注册名');
  await alias.fill(manual);
  await page.getByRole('button', { name: '添加注册模型' }).click();
  await expect(page.getByLabel(/^凭据别名 /)).toHaveCount(0);
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await expect(page.getByRole('status')).toContainText('模型配置已保存');
  await page.getByRole('button', { name: '关闭', exact: true }).click();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出项目', exact: true }).click();
  const file = testInfo.outputPath('registered-models.gdk-art');
  await (await downloadPromise).saveAs(file);
  const exported = await readFile(file, 'utf8');
  expect(exported).not.toContain(fakeKey);
  expect(exported).not.toContain(service);
  expect(JSON.parse(exported).project.modelProfiles).toEqual([discovered, manual].map((model) => ({ id: expect.any(String), name: model, kind: 'cloud-multimodal-api', nodeType: 'GDKConfiguredModel', model })));
  await page.getByTestId('project-file-input').setInputFiles(file);
  await page.getByRole('button', { name: '确认替换当前项目' }).click();
  await page.getByRole('button', { name: '打开美术工作区' }).click();
  const select = page.getByLabel('生成模型配置');
  const run = page.getByRole('button', { name: '调用所选模型' });
  await expect(select).toHaveValue('');
  await expect(run).toBeDisabled();
  await select.selectOption({ label: manual });
  let message = '';
  page.once('dialog', async (dialog) => { message = dialog.message(); await dialog.dismiss(); });
  await run.click();
  expect(message).toContain(`服务端配置：${manual}`);
  expect(message).not.toMatch(/DEFAULT|Hy4|凭据别名/);
  expect(workflows).toHaveLength(0);
  await select.selectOption({ label: discovered });
  page.once('dialog', async (dialog) => { message = dialog.message(); await dialog.accept(); });
  await run.click();
  await expect(page.getByRole('status')).toContainText('注册模型的文本响应');
  await expect(page.locator('.ag-canvas-card')).toHaveCount(0);
  expect(message).toContain(`服务端配置：${discovered}`);
  expect(workflows).toEqual([{ prompt: { '1': { class_type: 'GDKConfiguredModel', inputs: { profile: discovered, prompt: expect.stringContaining('树木 01'), width: 512, height: 512 } } } }]);
  expect(urls).toEqual(['/system_stats', '/object_info', '/prompt', '/history/registered-run'].map((path) => `${service}${path}`));
  expect(await page.evaluate(() => localStorage.getItem('gdk:asset-generator:comfyui-url'))).toBe(service);
});

test('注册模型：空列表显示服务端诊断，未安装通用节点时提示重启', async ({ page }) => {
  const diagnostic = '请检查本机配置文件中的 models。';
  let installed = true;
  await page.route('http://127.0.0.1:8188/system_stats', (route) => route.fulfill({ json: {} }));
  await page.route('http://127.0.0.1:8188/object_info', (route) => route.fulfill({ json: installed ? { GDKConfiguredModel: { input: { required: { profile: [[], { tooltip: diagnostic }] } } } } : {} }));
  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByText(diagnostic, { exact: false })).toBeVisible();
  installed = false;
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByText('请更新并重启 ComfyUI', { exact: false })).toBeVisible();
  await expect(page.getByLabel('模型注册名', { exact: true })).toBeEnabled();
});

test('混元云端工作流下载结果并保存为候选版本', async ({ page }) => {
  const buffer = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 512;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#6f8f62'; context.fillRect(0, 0, 512, 512);
    return canvas.toDataURL('image/png').split(',')[1];
  }).then((data) => Buffer.from(data, 'base64'));
  let submittedWorkflow: Record<string, { class_type: string; inputs: Record<string, unknown> }> | undefined;
  await page.route('http://127.0.0.1:8188/prompt', (route) => {
    submittedWorkflow = route.request().postDataJSON().prompt;
    return route.fulfill({ json: { prompt_id: 'prompt-cloud-1' } });
  });
  await page.route('http://127.0.0.1:8188/history/prompt-cloud-1', (route) => route.fulfill({ json: {
    'prompt-cloud-1': { status: { status_str: 'success', completed: true }, outputs: { '2': { images: [{ filename: 'T01.png', subfolder: 'GameDevKit', type: 'output' }] } } },
  } }));
  await page.route('http://127.0.0.1:8188/view?*', (route) => route.fulfill({ contentType: 'image/png', body: buffer }));

  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '载入森林需求示例' }).click();
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.getByRole('button', { name: '添加本地或旧版节点', exact: true }).click();
  await page.getByLabel(/^配置名称 /).fill('腾讯混元生图');
  await page.getByLabel(/^模型类型 /).selectOption('cloud-image-api');
  await page.getByLabel(/^模型标识 /).fill('hy-image-v3.5-preview');
  await page.getByLabel(/^节点类型 /).fill('GDKHunyuanImage');
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '打开美术工作区' }).click();
  await expect(page.getByRole('button', { name: '调用所选模型', exact: true })).toBeDisabled();
  await page.getByLabel('生成模型配置').selectOption({ label: '腾讯混元生图 · hy-image-v3.5-preview' });
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '云端生成 1 候选', exact: true }).click();

  await expect(page.locator('.ag-canvas-card')).toHaveCount(1);
  await expect(page.locator('.ag-inspector')).toContainText('ComfyUI');
  await expect(page.locator('.ag-inspector')).toContainText('prompt-cloud-1');
  expect(submittedWorkflow?.['1'].class_type).toBe('GDKHunyuanImage');
  expect(submittedWorkflow?.['1'].inputs.model).toBe('hy-image-v3.5-preview');
  expect(submittedWorkflow?.['1'].inputs.prompt).toContain('树木 01');
  expect(submittedWorkflow?.['2'].class_type).toBe('SaveImage');
  await expect(page.locator('.ag-save')).toHaveText('已保存');
  await page.reload();
  await page.locator('.ag-workspaces button').filter({ hasText: '美术工作区' }).click();
  await expect(page.locator('.ag-inspector')).toContainText('prompt-cloud-1');
});

test('Hy4 Flash 仅使用明确选择的模型和凭据别名，文本不会成为候选或串到其他交付项', async ({ page }) => {
  const workflows: Array<Record<string, { class_type: string; inputs: Record<string, unknown> }>> = [];
  let views = 0;
  await page.route('http://127.0.0.1:8188/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/prompt') {
      workflows.push(route.request().postDataJSON().prompt);
      return route.fulfill({ json: { prompt_id: `chat-${workflows.length}` } });
    }
    if (pathname === '/history/chat-1') return route.fulfill({ json: { 'chat-1': { status: { completed: true }, outputs: { '1': { text: ['树木轮廓建议：降低枝叶密度。'] } } } } });
    if (pathname === '/history/chat-2') return route.fulfill({ status: 503 });
    if (pathname === '/view') views++;
    return route.abort();
  });
  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '载入森林需求示例' }).click();
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.getByRole('button', { name: '添加本地或旧版节点' }).click();
  await page.getByLabel(/^配置名称 /).fill('Hy4 Flash');
  await page.getByLabel(/^模型类型 /).selectOption('cloud-multimodal-api');
  await page.getByLabel(/^模型标识 /).fill('hy4-flash');
  await page.getByLabel(/^节点类型 /).fill('GDKTokenLinkChat');
  await expect(page.getByLabel(/^模型标识 /)).toHaveValue('hy4-flash');
  await expect(page.getByLabel(/^节点类型 /)).toHaveValue('GDKTokenLinkChat');
  await expect(page.getByLabel(/^模型类型 /)).toHaveValue('cloud-multimodal-api');
  await expect(page.getByLabel(/^凭据别名 /)).toHaveValue('DEFAULT');
  await page.getByLabel(/^凭据别名 /).fill('invalid-slot');
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await expect(page.getByRole('alert')).toContainText('请勿填写密钥');
  await page.getByLabel(/^凭据别名 /).fill('ART_TEAM');
  await page.getByRole('button', { name: '添加本地或旧版节点', exact: true }).click();
  const other = page.locator('.ag-model-card').last();
  await other.getByLabel(/^配置名称 /).fill('备选图像模型');
  await other.getByLabel(/^模型类型 /).selectOption('cloud-image-api');
  await other.getByLabel(/^模型标识 /).fill('hy-image-v3.5-preview');
  await other.getByLabel(/^节点类型 /).fill('GDKHunyuanImage');
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await expect(page.getByRole('status')).toContainText('模型配置已保存');
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '打开美术工作区' }).click();
  const select = page.getByLabel('生成模型配置');
  await expect(select).toHaveValue('');
  await expect(page.getByRole('button', { name: '调用所选模型' })).toBeDisabled();
  await select.selectOption({ label: 'Hy4 Flash · hy4-flash' });
  const confirmations: string[] = [];
  page.on('dialog', async (dialog) => { confirmations.push(dialog.message()); await dialog.accept(); });
  await page.getByRole('button', { name: '调用所选模型' }).click();
  const response = page.getByRole('status');
  await expect(response).toContainText('树木轮廓建议：降低枝叶密度。');
  await expect(response).toContainText('文本响应 · 树木 01（未添加候选）');
  expect(confirmations[0]).toContain('hy4-flash');
  expect(confirmations[0]).toContain('ART_TEAM');
  expect(confirmations[0]).toContain('费用');
  expect(workflows[0]).toMatchObject({ '1': { class_type: 'GDKTokenLinkChat', inputs: { model: 'hy4-flash', credential_slot: 'ART_TEAM', prompt: expect.stringContaining('树木 01') } } });
  await expect(page.locator('.ag-canvas-card')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '确认通过' })).toBeDisabled();
  await page.locator('.ag-side-items button').filter({ hasText: '树木 02' }).click();
  await expect(page.getByText('树木轮廓建议：降低枝叶密度。')).not.toBeVisible();
  await page.locator('.ag-side-items button').filter({ hasText: '树木 01' }).click();
  await page.getByRole('button', { name: '调用所选模型' }).click();
  await expect(page.getByRole('alert')).toContainText('503');
  await expect(page.getByText('树木轮廓建议：降低枝叶密度。')).not.toBeVisible();
  await expect(page.locator('.ag-side-items button.on')).toContainText('0 候选');
  expect(workflows).toHaveLength(2);
  expect(workflows[1]).toEqual(workflows[0]);
  expect(views).toBe(0);

  // Removing the selected profile cannot silently authorize the remaining paid model.
  await page.getByRole('button', { name: '生成服务', exact: true }).click();
  await page.locator('.ag-model-card').first().getByTitle('删除模型配置').click();
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(select).toHaveValue('');
  await expect(page.getByRole('button', { name: '调用所选模型' })).toBeDisabled();
});
