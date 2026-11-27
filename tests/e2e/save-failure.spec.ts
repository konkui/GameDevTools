import { expect, test } from '@playwright/test';

test('保存失败阻止导航，用户重试后才离开', async ({ page }) => {
  await page.goto('http://127.0.0.1:5181/#/tools/frame-animator');
  await expect(page.getByRole('button', { name: '导入序列帧', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    Object.defineProperty(window, '__restorePut', { value: () => { IDBObjectStore.prototype.put = put; } });
    IDBObjectStore.prototype.put = function () { throw new DOMException('测试配额不足', 'QuotaExceededError'); };
  });
  await page.locator('.fa-props input:not([type])').fill('保存失败后仍保留');
  await page.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('测试配额不足');
  await expect(page.locator('.fa-props input:not([type])')).toHaveValue('保存失败后仍保留');
  await page.evaluate(() => (window as unknown as { __restorePut: () => void }).__restorePut());
  await page.getByRole('button', { name: '重试保存并离开' }).click();
  await expect(page.locator('.hub')).toBeVisible();
  await page.locator('.card').filter({ hasText: '帧动画生成器' }).click();
  await expect(page.locator('.fa-props input:not([type])')).toHaveValue('保存失败后仍保留');
});
