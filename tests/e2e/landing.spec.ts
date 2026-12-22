import { expect, test } from '@playwright/test';

test('says what the site is for, without browser errors or horizontal overflow', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Meetings' })).toBeVisible();
  await expect(page.getByText('Open the link its organizers sent you.')).toBeVisible();
  await expect(page.getByText(/its votes are not binding and not secret/)).toBeVisible();
  const { viewport, content } = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(content).toBeLessThanOrEqual(viewport);
  expect(errors).toEqual([]);
});
