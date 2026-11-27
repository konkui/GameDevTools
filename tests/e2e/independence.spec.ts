import { test, expect, type Page } from '@playwright/test';

const workbench = 'http://127.0.0.1:5181';
const standalone = 'http://127.0.0.1:5182';

async function png(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#a855f7';
    context.fillRect(2, 2, 12, 12);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(data, 'base64');
}

async function importFrames(page: Page) {
  await expect(page.getByRole('button', { name: '导入序列帧', exact: true })).toBeVisible();
  const buffer = await png(page);
  await page.locator('input[type=file][multiple]').setInputFiles([
    { name: 'first.png', mimeType: 'image/png', buffer },
    { name: 'second.png', mimeType: 'image/png', buffer },
  ]);
  await expect(page.locator('.frame-row')).toHaveCount(2);
}

for (const [mode, url] of [['工作台', `${workbench}/#/tools/frame-animator`], ['独立版', standalone]]) {
  test(`${mode}：导入、编辑、项目文件往返、刷新恢复`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    await importFrames(page);
    await page.locator('.fa-props input:not([type])').fill(`${mode}项目`);
    await page.locator('.prop-group').filter({ hasText: '当前帧' }).locator('input[type=number]').first().fill('250');
    await page.getByTitle('播放 (空格)', { exact: true }).click();
    await page.getByRole('button', { name: '已保存', exact: true }).waitFor();
    await expect(page.getByTitle('暂停 (空格)', { exact: true })).toBeVisible();
    await page.getByTitle('暂停 (空格)', { exact: true }).click();
    await page.locator('.fa-project-menu summary').click();
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: '下载项目文件' }).click();
    const download = await downloadPromise;
    const path = testInfo.outputPath('roundtrip.gdk-animation');
    await download.saveAs(path);
    page.on('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '清空项目', exact: true }).click();
    await expect(page.locator('.frame-row')).toHaveCount(0);
    await page.locator('input[accept=".gdk-animation"]').setInputFiles(path);
    await expect(page.locator('.frame-row')).toHaveCount(2);
    await expect(page.locator('.fa-props input:not([type])')).toHaveValue(`${mode}项目`);
    await expect(page.locator('.frame-row').first()).toContainText('250 ms');
    await page.getByRole('button', { name: '已保存', exact: true }).waitFor();
    await page.reload();
    await expect(page.locator('.frame-row')).toHaveCount(2);
    await expect(page.locator('.fa-props input:not([type])')).toHaveValue(`${mode}项目`);
    if (mode === '独立版') await expect(page.getByRole('button', { name: '返回', exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath('editor.png'), fullPage: true });
  });
}

test('工作台：快速返回与浏览器后退均等待保存', async ({ page }) => {
  await page.goto(workbench);
  await page.locator('.card').filter({ hasText: '帧动画生成器' }).click();
  await importFrames(page);
  await page.locator('.fa-props input:not([type])').fill('立即返回保存');
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page.locator('.hub')).toBeVisible();
  await page.locator('.card').filter({ hasText: '帧动画生成器' }).click();
  await expect(page.locator('.fa-props input:not([type])')).toHaveValue('立即返回保存');
  await page.locator('.fa-props input:not([type])').fill('后退保存');
  await page.goBack();
  await expect(page.locator('.hub')).toBeVisible();
  await page.locator('.card').filter({ hasText: '帧动画生成器' }).click();
  await expect(page.locator('.fa-props input:not([type])')).toHaveValue('后退保存');
});

test('同源双标签页遵守单写者锁，关闭工具后可接管', async ({ page, context }) => {
  await page.goto(`${workbench}/#/tools/frame-animator`);
  await importFrames(page);
  await page.getByRole('button', { name: '已保存', exact: true }).waitFor();
  const second = await context.newPage();
  await second.goto(`${workbench}/#/tools/frame-animator`);
  await expect(second.getByRole('status')).toContainText('释放编辑锁');
  await expect(second.getByRole('button', { name: '导入序列帧', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(second.locator('.frame-row')).toHaveCount(2);
});

test('旧数据库迁移后仍保留源数据，空项目可保存恢复', async ({ page }) => {
  await page.goto(workbench);
  await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('gamedevkit', 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('project'); request.result.createObjectStore('animLib'); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['project', 'animLib'], 'readwrite');
      const project = { name: '旧版项目', loop: 'loop', frames: [{ name: 'legacy', blob, durationMs: 90, anchorX: 0.5, anchorY: 1 }] };
      tx.objectStore('project').put(project, 'frame-animator:current');
      tx.objectStore('animLib').put({ ...project, id: 'legacy-library', tags: [], updatedAt: 1 }, 'legacy-library');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  });
  await page.locator('.card').filter({ hasText: '帧动画生成器' }).click();
  await expect(page.locator('.frame-row')).toHaveCount(1);
  await expect(page.locator('.fa-props input:not([type])')).toHaveValue('旧版项目');
  const databases = await page.evaluate(() => indexedDB.databases());
  expect(databases.some((db) => db.name === 'gamedevkit')).toBe(true);
  expect(databases.some((db) => db.name === 'gdk:frame-animator')).toBe(true);
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '清空项目', exact: true }).click();
  await page.getByRole('button', { name: '已保存', exact: true }).waitFor();
  await page.reload();
  await expect(page.getByRole('button', { name: '导入序列帧', exact: true })).toBeVisible();
  await expect(page.locator('.frame-row')).toHaveCount(0);
});
