import assert from 'node:assert/strict';
import { chromium, devices, webkit } from 'playwright';
import { serveBuild } from './serve.mjs';

const site = await serveBuild('/apps/lonter/');
const browser = await chromium.launch({ channel: process.env.LONTER_BROWSER || undefined });
const safari = process.env.LONTER_TEST_WEBKIT ? await webkit.launch() : null;
const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
page.on('pageerror', (error) => errors.push(error));

try {
  await page.goto(site.url);
  await page.getByText('Je prends le train.', { exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'Your translation' }).fill('I’m taking the train!');
  await page.getByRole('textbox', { name: 'Your translation' }).press('Enter');
  await page.getByRole('heading', { name: 'Correct!' }).waitFor();
  await page.locator('.review-badge').getByText('In 1 hour').waitFor();
  await page.getByRole('button', { name: 'Next card' }).click();
  await page.getByRole('textbox', { name: 'Your translation' }).fill('Good night');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByText('Hello, how are you?', { exact: true }).waitFor();
  await page.locator('.review-badge').getByText('In 1 hour').waitFor();
  await page.getByRole('link', { name: 'Progress' }).click();
  assert.equal(await page.locator('.summary-grid strong').allTextContents().then((values) => values.join(',')), '2,1,50%');

  await page.getByRole('button', { name: 'Choose study language' }).click();
  await page.getByRole('button', { name: /Spanish/ }).click();
  await page.getByText('Tengo ganas de viajar.', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Library' }).click();
  await page.getByRole('button', { name: 'Save all offline' }).click();
  await page.getByRole('button', { name: 'Available offline' }).waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('heading', { name: 'Language library' }).waitFor();
  await page.getByRole('button', { name: 'Available offline' }).waitFor();
  await page.getByRole('link', { name: 'Practice', exact: true }).click();
  await page.getByText('Tengo ganas de viajar.', { exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'Your translation' }).fill('I feel like travelling');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByRole('heading', { name: 'Correct!' }).waitFor();
  await page.getByRole('link', { name: 'Progress' }).click();
  assert.equal(await page.locator('.summary-grid strong').allTextContents().then((values) => values.join(',')), '3,2,67%');

  await page.clock.install({ time: Date.now() + 3_601_000 });
  await page.getByRole('link', { name: 'Practice', exact: true }).click();
  // Reload picks due reviews before any new card, even offline.
  await page.reload();
  await page.getByText('Tengo ganas de viajar.', { exact: true }).waitFor();
  await page.getByRole('textbox', { name: 'Your translation' }).fill('I feel like traveling');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.locator('.review-badge').getByText('In 4 hours').waitFor();

  for (const device of ['Desktop Chrome', 'iPad Mini', 'Pixel 7', 'iPhone 14']) {
    const engine = safari && /iPad|iPhone/u.test(device) ? safari : browser;
    const viewport = await engine.newContext(devices[device]);
    const demo = await viewport.newPage();
    try {
      await demo.goto(site.url);
      await demo.getByRole('textbox', { name: 'Your translation' }).waitFor();
      for (const route of ['Practice', 'Library', 'Progress']) {
        await demo.getByRole('link', { name: route, exact: true }).click();
        assert.ok(await demo.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${device} / ${route} overflows`);
      }
      if (device === 'iPhone 14') {
        await demo.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
        await demo.getByRole('link', { name: 'Library', exact: true }).click();
        const french = demo.getByRole('article').filter({ has: demo.getByRole('heading', { name: 'French', exact: true }) });
        await french.getByText('Saved offline').waitFor();
        await viewport.setOffline(true);
        await demo.getByRole('link', { name: 'Practice', exact: true }).click();
        await demo.reload();
        await demo.getByText('Je prends le train.', { exact: true }).waitFor();
      }
    } finally {
      await viewport.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log('Browser checks passed: typed feedback, language selection, persistence, offline reload, and four viewport profiles.');
} finally {
  await safari?.close();
  await browser.close();
  await site.close();
}
