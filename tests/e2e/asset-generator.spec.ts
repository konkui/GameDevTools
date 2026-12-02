import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';

async function png(page: Page, width = 512, height = 512) {
  const data = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#78945e';
    context.beginPath();
    context.ellipse(width / 2, height / 2, width / 3, height / 4, 0, 0, Math.PI * 2);
    context.fill();
    return canvas.toDataURL('image/png').split(',')[1];
  }, { width, height });
  return Buffer.from(data, 'base64');
}

for (const [mode, url] of [['工作台', 'http://127.0.0.1:5181/#/tools/asset-generator'], ['独立版', 'http://127.0.0.1:5183']]) {
  test(`${mode}：需求、候选、返工、正式交付与刷新恢复`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('button', { name: '载入森林需求示例' }).click();
    await expect(page.getByRole('heading', { name: '森林环境素材', exact: true })).toBeVisible();
    await expect(page.locator('.ag-item-table .ag-tr:not(.ag-th)')).toHaveCount(20);
    await expect(page.locator('.ag-save')).toHaveText('已保存');

    await page.getByRole('button', { name: '打开美术工作区' }).click();
    const buffer = await png(page);
    await page.getByTestId('candidate-file-input').setInputFiles({ name: 'tree-v1.png', mimeType: 'image/png', buffer });
    await expect(page.locator('.ag-canvas-card')).toHaveCount(1);
    for (const selector of ['.ag-canvas-card img', '.ag-scene-preview img']) {
      const preview = page.locator(selector);
      await expect(preview).toHaveJSProperty('naturalWidth', 512);
      expect(await preview.evaluate(async (img: HTMLImageElement) => (await fetch(img.currentSrc)).ok)).toBe(true);
    }
    await expect(page.locator('.ag-pass')).toContainText('符合分类规范');
    await page.getByRole('button', { name: '确认通过', exact: true }).click();
    await expect(page.locator('.ag-canvas-card')).toContainText('正式版本');

    await page.getByRole('button', { name: '退回返工', exact: true }).click();
    await page.getByLabel('1. 问题').fill('叶片细节太碎');
    await page.getByLabel('2. 修改要求').fill('合并细碎叶片');
    await page.getByRole('button', { name: '确认退回返工' }).click();
    await expect(page.locator('.ag-rework-record')).toContainText('待返工');
    await expect(page.locator('.ag-canvas-card')).toContainText('正式版本');

    await page.getByTestId('candidate-file-input').setInputFiles({ name: 'tree-v2.png', mimeType: 'image/png', buffer });
    await expect(page.locator('.ag-canvas-card')).toHaveCount(2);
    await expect(page.locator('.ag-canvas-card.selected')).toContainText('候选 v2');
    await page.getByRole('button', { name: '确认通过', exact: true }).click();
    await expect(page.locator('.ag-canvas-card.selected')).toContainText('正式版本');
    await expect(page.locator('.ag-rework-record')).toContainText('已解决');
    await page.getByRole('button', { name: '设为制作基准' }).click();
    await expect(page.locator('.ag-save')).toHaveText('已保存');

    await page.reload();
    await expect(page.locator('.ag-metric').first()).toContainText('1 / 20 项已通过');
    await page.getByRole('button', { name: '打开美术工作区' }).click();
    await expect(page.locator('.ag-canvas-card.selected img')).toHaveJSProperty('naturalWidth', 512);
    await expect(page.locator('.ag-scene-preview img')).toHaveJSProperty('naturalWidth', 512);
    await page.locator('.ag-workspaces button').filter({ hasText: '交付区' }).click();
    await expect(page.locator('.ag-delivery-table .ag-tr:not(.ag-th)')).toHaveCount(1);
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出正式素材 ZIP' }).click();
    const download = await downloadPromise;
    const path = testInfo.outputPath('delivery.zip');
    await download.saveAs(path);
    const bytes = await readFile(path);
    expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
    expect(bytes.toString('utf8')).toContain('delivery-manifest.json');
    expect(bytes.toString('utf8')).toContain('T01');
    await expect(page.locator('.ag-save')).toHaveText('已保存');
    await page.reload();
    await page.locator('.ag-workspaces button').filter({ hasText: '交付区' }).click();
    await expect(page.locator('.ag-delivery-history')).toContainText('1 项');
    const projectDownloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '导出项目', exact: true }).click();
    const projectDownload = await projectDownloadPromise;
    const projectPath = testInfo.outputPath('roundtrip.gdk-art');
    await projectDownload.saveAs(projectPath);
    await page.getByTestId('project-file-input').setInputFiles(projectPath);
    await expect(page.locator('.modal')).toContainText('20 个交付项 · 2 个候选版本');
    await page.getByRole('button', { name: '确认替换当前项目' }).click();
    await expect(page.locator('.ag-save')).toHaveText('已保存');
    await page.locator('.ag-workspaces button').filter({ hasText: '交付区' }).click();
    await expect(page.locator('.ag-delivery-table .ag-tr:not(.ag-th)')).toHaveCount(1);
    await expect(page.locator('.ag-delivery-history')).toContainText('1 项');
    if (mode === '独立版') await expect(page.getByRole('button', { name: '返回', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('delivery.png'), fullPage: true });
  });
}

test('规范变更后需人工复核，复核前阻止正式交付', async ({ page }) => {
  await page.goto('http://127.0.0.1:5183');
  await page.getByRole('button', { name: '载入森林需求示例' }).click();
  await page.getByRole('button', { name: '打开美术工作区' }).click();
  const buffer = await png(page);
  await page.getByTestId('candidate-file-input').setInputFiles({ name: 'tree.png', mimeType: 'image/png', buffer });
  await page.getByRole('button', { name: '确认通过', exact: true }).click();
  await expect(page.locator('.ag-save')).toHaveText('已保存');
  await page.getByRole('button', { name: '项目规范', exact: true }).click();
  await page.getByLabel('整体风格').fill('改为秋季柔和手绘风');
  await page.getByRole('button', { name: '保存规范' }).click();
  await expect(page.locator('.ag-canvas-column > .ag-warning')).toContainText('规范 v1');
  await page.locator('.ag-workspaces button').filter({ hasText: '交付区' }).click();
  await expect(page.locator('.ag-export-panel .ag-warning')).toContainText('审核依据为规范 v1');
  await expect(page.locator('.ag-export-panel > .btn.primary')).toBeDisabled();
  await page.locator('.ag-workspaces button').filter({ hasText: '美术工作区' }).click();
  await page.getByRole('button', { name: '确认通过', exact: true }).click();
  await page.locator('.ag-workspaces button').filter({ hasText: '交付区' }).click();
  await expect(page.getByRole('button', { name: '导出正式素材 ZIP' })).toBeEnabled();
});
