// Run with Playwright/Chrome after building demo/dist and demo/dist/docs.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.MCCS_TEST_DIST || '/app-dist');
const prefix = '/MultiCamStudio/';
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  if (!url.pathname.startsWith(prefix)) return response.writeHead(404).end();
  const path = resolve(dist, decodeURIComponent(url.pathname.slice(prefix.length)) || 'index.html');
  if (!path.startsWith(dist + sep)) return response.writeHead(404).end();
  try {
    const file = (await stat(path)).isDirectory() ? resolve(path, 'index.html') : path;
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
      '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json',
      '.mp4': 'video/mp4', '.gif': 'image/gif' }[extname(file)] || 'text/html';
    response.writeHead(200, { 'Content-Type': type }).end(await readFile(file));
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

// Every generated documentation link and image must resolve under a project
// subpath, including links from nested tutorials back to the root demo.
for (const name of await readdir(resolve(dist, 'docs'), { recursive: true })) {
  if (!name.endsWith('.html')) continue;
  const html = await readFile(resolve(dist, 'docs', name), 'utf8');
  for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
    const url = new URL(match[1].replaceAll('&amp;', '&'), `${origin}${prefix}docs/${name}`);
    if (url.origin !== origin) continue;
    assert.ok(url.pathname.startsWith(prefix), `${name} escapes the project subpath: ${url}`);
    const path = resolve(dist, decodeURIComponent(url.pathname.slice(prefix.length)) || 'index.html');
    const entry = await stat(path).catch(() => null);
    assert.ok(entry, `Broken local link in ${name}: ${match[1]}`);
    if (entry.isDirectory()) await stat(resolve(path, 'index.html'));
  }
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${origin}${prefix}docs/`);
  await page.getByRole('heading', { name: 'MultiCam Control Studio', level: 1, exact: true }).waitFor();
  const menu = page.locator('.sidebar-tree');
  for (const name of ['Introduction and advantages', 'Installation', 'Camera interface requirements', 'Tutorials', 'Hardware']) {
    assert.equal(await menu.getByRole('link', { name, exact: true }).count(), 1);
  }
  const sidebar = await page.locator('.sidebar-drawer').boundingBox();
  const article = await page.locator('article').boundingBox();
  assert.ok(sidebar.x + sidebar.width <= article.x, 'Section navigation sits to the left of the content');
  await menu.getByRole('link', { name: 'Installation', exact: true }).click();
  await page.getByRole('heading', { name: 'Installation', level: 1, exact: true }).waitFor();
  const search = page.getByRole('textbox', { name: 'Search', exact: true });
  await search.fill('synchronization');
  await search.press('Enter');
  await page.locator('#search-results li').first().waitFor();
  await page.goto(`${origin}${prefix}docs/tutorials/calibration.html`);
  const demo = page.getByRole('link', { name: 'Open interactive demo', exact: true });
  assert.equal(new URL(await demo.getAttribute('href'), page.url()).pathname, prefix);
  await page.screenshot({ path: '/artifacts/documentation-desktop.png', fullPage: true });
  await page.getByRole('link', { name: 'Open the Calibration workspace', exact: true }).click();
  await page.locator('.nav-item.active').filter({ hasText: 'Calibration' }).waitFor();
  await page.getByRole('link', { name: 'Documentation', exact: true }).click();
  await page.getByRole('heading', { name: 'MultiCam Control Studio', level: 1, exact: true }).waitFor();
  await page.goto(`${origin}${prefix}?tab=record`);
  await page.locator('.nav-item.active').filter({ hasText: 'Record' }).waitFor();
  await page.goto(`${origin}${prefix}?tab=unknown`);
  await page.locator('.nav-item.active').filter({ hasText: 'Streamer' }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}${prefix}docs/`);
  await page.locator('label.nav-overlay-icon').click();
  await menu.getByRole('link', { name: 'Hardware', exact: true }).click();
  await page.getByRole('heading', { name: 'Hardware', level: 1, exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    'Documentation fits the mobile viewport');
  await page.screenshot({ path: '/artifacts/documentation-mobile.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: documentation links/assets, left section menu, search, mobile navigation, tutorial demo tabs, and demo return link');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
