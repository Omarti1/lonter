import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, devices } from 'playwright';
import { serveBuild } from '../tests/serve.mjs';

const directory = resolve(process.argv[2] ?? 'brag-output/composition/assets');
await mkdir(directory, { recursive: true });
const site = await serveBuild();
const browser = await chromium.launch({ channel: process.env.LONTER_BROWSER || undefined });
const capture = (page, name) => page.screenshot({ path: resolve(directory, `${name}.png`), animations: 'disabled' });
const settle = (page) => page.evaluate(() => document.fonts.ready);

try {
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 840 }, deviceScaleFactor: 1 });
  const page = await desktop.newPage();
  await page.goto(site.url);
  const input = page.getByRole('textbox', { name: 'Your translation' });
  await input.waitFor();
  await settle(page);
  await capture(page, 'practice');
  await page.getByRole('button', { name: 'Choose study language' }).click();
  await capture(page, 'choose');
  await page.keyboard.press('Escape');
  const answer = 'I am taking the train.';
  for (const length of [0, 3, 5, 9, 13, 17, answer.length]) {
    await input.fill(answer.slice(0, length));
    await capture(page, `type-${length}`);
  }
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByRole('heading', { name: 'Correct!' }).waitFor();
  await capture(page, 'correct');
  await page.getByRole('button', { name: 'Next card' }).click();
  await input.fill('Good night');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await page.getByRole('heading', { name: 'Keep at it' }).waitFor();
  await capture(page, 'missed');
  await page.getByRole('link', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: 'Save all offline' }).click();
  await page.getByRole('button', { name: 'Available offline' }).waitFor();
  await capture(page, 'library');
  await page.getByRole('link', { name: 'Progress', exact: true }).click();
  await capture(page, 'progress');

  const phoneContext = await browser.newContext({ ...devices['iPhone 14'], deviceScaleFactor: 2 });
  const phone = await phoneContext.newPage();
  await phone.goto(site.url);
  await phone.getByRole('button', { name: 'Choose study language' }).click();
  await phone.getByRole('button', { name: /Spanish/ }).click();
  await phone.getByText('Tengo ganas de viajar.', { exact: true }).waitFor();
  await settle(phone);
  await capture(phone, 'phone');
  const tabletContext = await browser.newContext({ ...devices['iPad Mini'], deviceScaleFactor: 1 });
  const tablet = await tabletContext.newPage();
  await tablet.goto(`${site.url}#library`);
  await tablet.getByRole('heading', { name: 'Spanish' }).waitFor();
  await settle(tablet);
  await capture(tablet, 'tablet');
  console.log(`Captured real Lonter screens in ${directory}`);
} finally {
  await browser.close();
  await site.close();
}
