import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--disable-webgpu']
});
try {
  const page = await browser.newPage();
  const origin = 'http://127.0.0.1:8876';
  const problems = [];
  page.on('pageerror', error => problems.push(error.message));
  page.on('console', message => {
    if (/violates.*Content Security Policy|refused to.*policy/i.test(message.text())) problems.push(message.text());
  });
  page.context().on('request', request => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) problems.push(request.url());
  });
  const status = page.locator('#status');
  async function expectStatus(pattern) {
    try {
      await status.filter({hasText: pattern}).waitFor({timeout: 120000});
    } catch (error) {
      throw new Error('Unexpected editor status: ' + await status.innerText() + ' ' + problems.join('; '), {cause:error});
    }
  }
  await page.goto(origin);
  await page.locator('#sample').click();
  await page.locator('#detailsView summary').click();
  await page.locator('#test').click();
  await expectStatus(/Ball candidate in \d+ of [1-9]\d* sampled frames/);
  await page.selectOption('#method', 'sound');
  await page.locator('#scan').click();
  await expectStatus(/Suggested cuts are ready/);
  await page.selectOption('#preset', 'original');
  await page.locator('#export').click();
  await expectStatus(/Original video and audio copied/);
  const result = await page.locator('#download').getAttribute('href');
  assert.ok(result.startsWith('blob:'));
  assert.deepEqual(problems, []);
  console.log('Sample inference, audio detection and original-quality export passed.');
} finally {
  await browser.close();
}
