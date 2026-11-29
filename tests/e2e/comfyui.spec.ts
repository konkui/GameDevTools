import { test, expect } from '@playwright/test';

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

  await page.getByRole('button', { name: '添加模型', exact: true }).click();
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
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByLabel(/^配置名称 /).fill('腾讯混元生图');
  await page.getByLabel(/^模型类型 /).selectOption('cloud-image-api');
  await page.getByLabel(/^模型标识 /).fill('hy-image-v3.5-preview');
  await page.getByLabel(/^节点类型 /).fill('GDKHunyuanImage');
  await page.getByRole('button', { name: '保存模型配置' }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '打开美术工作区' }).click();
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
