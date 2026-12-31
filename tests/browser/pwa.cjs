// node tests/browser/pwa.cjs [--webkit] [--dist]。仅监听本机随机端口，不读取密钥或访问高德。
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { chromium, webkit } = require('playwright');

const root = path.resolve(__dirname, '../..', process.argv.includes('--dist') ? 'dist' : '.');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const style = html.match(/rel="stylesheet" href="\.\/([^"]+)"/)[1];
const assets = new Set(['', style, 'manifest.webmanifest', 'assets/shop.svg',
  'assets/shop-180.png', 'assets/shop-192.png', 'assets/shop-512.png']);
for (const [, file] of html.matchAll(/<script (?:defer )?src="\.\/([^"]+)"/g)) {
  assert.notEqual(file, 'config.local.js');
  assets.add(file);
}
const types = { '.webmanifest': 'application/manifest+json', '.css': 'text/css',
  '.js': 'application/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };
let version = 1;
let offline = false;
let configRequests = 0;
let configScript = 'window.MAP_CONFIG = {};';
const server = http.createServer((req, res) => {
  const file = req.url.slice('/preview/'.length);
  if (offline || !req.url.startsWith('/preview/') || (version === 2 && file === 'assets/shop-192.png')) {
    return res.writeHead(503).end();
  }
  res.setHeader('Cache-Control', file.startsWith('bundles/') ? 'public, max-age=31536000, immutable' : 'no-store');
  res.setHeader('Content-Type', types[path.extname(file)] || 'text/html; charset=utf-8');
  if (file === 'config.local.js') {
    configRequests++;
    return res.end(configScript);
  }
  if (file === 'sw.js') {
    const worker = fs.readFileSync(path.join(root, file), 'utf8');
    return res.end(worker.replace(/const VERSION = '[^']+';/, "const VERSION = 'test-" + version + "';"));
  }
  if (file === '' || file === 'index.html') return res.end(html.replace('<body>', '<body data-build="' + version + '">'));
  if (!assets.has(file) || !fs.existsSync(path.join(root, file))) return res.writeHead(404).end();
  res.end(fs.readFileSync(path.join(root, file)));
});

async function run(browser) {
  console.log(browser.browserType().name());
  const base = 'http://127.0.0.1:' + server.address().port + '/preview/';
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  const keys = await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys()).find(key => key.endsWith(':test-1')));
    return (await cache.keys()).map(request => request.url);
  });
  assert.deepEqual(new Set(keys), new Set(Array.from(assets, name => base + name)));
  assert.equal(configRequests, 0);
  console.log('仅预存应用静态文件，清单与页面引用一致');

  const notice = page.locator('#app-notice');
  const search = page.locator('#city-picker input');
  async function setOffline(value) {
    offline = value;
    await page.context().setOffline(value);
    await page.waitForFunction(value => navigator.onLine !== value, value);
  }
  // Windows WebKit 的模拟断网会直接拦截导航。先让服务器对所有文件返回 503，
  // 验证缓存单独启动，再切换浏览器离线状态。Chromium 直接在断网时导航。
  const isWebKit = browser.browserType() === webkit;
  offline = true;
  if (!isWebKit) await setOffline(true);
  await page.goto(base + 'index.html');
  await page.waitForSelector('#city-picker[open]');
  if (isWebKit) await setOffline(true);
  await notice.waitFor({ state: 'visible' });
  assert.match(await notice.innerText(), /离线/);
  assert.ok(await page.locator('#city-options').evaluate(list => list.inert));
  await search.fill('shenzhen');
  assert.match(await page.locator('#city-options').innerText(), /深圳/);
  await setOffline(false);
  await notice.waitFor({ state: 'hidden' });
  assert.equal(await search.inputValue(), 'shenzhen');
  assert.equal(configRequests, 0);
  assert.ok(await page.locator('#city-options').evaluate(list => !list.inert));
  console.log('断网重开可搜索城市，恢复联网后保留输入');

  const checkUpdate = () => page.evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => true));
  version = 2;
  await checkUpdate();
  await page.waitForFunction(async () => !(await navigator.serviceWorker.ready).installing);
  assert.ok(await notice.isHidden());
  await page.reload();
  assert.equal(await page.locator('body').getAttribute('data-build'), '1');
  console.log('新版缺失图标时整批安装失败，旧版仍可用');

  version = 3;
  await search.fill('hangzhou');
  await checkUpdate();
  await page.locator('#update-later').click();
  assert.ok(await notice.isHidden());
  assert.equal(await search.inputValue(), 'hangzhou');
  assert.equal(await page.locator('body').getAttribute('data-build'), '1');
  await page.reload();
  await page.locator('#update-apply').waitFor();
  await page.evaluate(() => document.querySelector('#city-picker').close());
  await setOffline(true);
  await page.waitForSelector('#search-panel #app-notice.offline');
  assert.ok(await page.locator('#update-apply').isHidden());
  await setOffline(false);
  await page.locator('#search-panel #update-apply').click();
  await page.waitForSelector('body[data-build="3"] #city-picker[open]');
  assert.deepEqual(await page.evaluate(() => caches.keys()), ['metro-shops:' + base + ':test-3']);
  assert.equal(configRequests, 0);
  // 空的测试配置会触发本地缺少 key 提示，不加载外部 SDK。
  await page.locator('#city-options button').first().click();
  await page.locator('#error.show').waitFor();
  assert.equal(configRequests, 1);
  await page.locator('#reload-map').click();
  await page.waitForSelector('#city-picker[open]');
  // 第二次选城改用 Netlify 函数生成的脚本，仍拦住 SDK，不发送真实高德请求。
  const { default: amap } = await import('../../netlify/edge-functions/amap.js');
  globalThis.Netlify = { env: new Map([
    ['AMAP_JS_KEY', 'mock-web'], ['AMAP_SECURITY_JS_CODE', 'mock-secret'],
  ]) };
  const config = await amap(new Request(new URL('/config.local.js', base)));
  delete globalThis.Netlify;
  assert.equal(config.status, 200);
  configScript = await config.text();
  await page.evaluate(() => {
    delete window.MAP_CONFIG;
    const append = document.head.appendChild.bind(document.head);
    document.head.appendChild = node => {
      if (node.src !== 'https://webapi.amap.com/loader.js') return append(node);
      window.AMapLoader = { load(options) {
        window.testKey = options.key;
        window.testProxy = window._AMapSecurityConfig;
        return Promise.reject(new Error('mock'));
      } };
      node.onload();
      return node;
    };
  });
  await page.locator('#city-options button').first().click();
  await page.locator('#error.show').waitFor();
  assert.equal(await page.evaluate(() => window.testKey), 'mock-web');
  assert.deepEqual(await page.evaluate(() => window.testProxy), { serviceHost: new URL('/_AMapService', base).href });
  assert.equal(configRequests, 2);
  console.log('重新选城后从 Netlify 配置脚本取得 Web Key，SDK 使用同源代理');
  assert.deepEqual(errors, []);
  console.log('稍后保留当前页面，确认更新后切换版本并清除旧缓存，选城才请求配置');
}

(async () => {
  for (const name of assets) assert.ok(fs.existsSync(path.join(root, name)), '缺少 ' + name + '，请先生成图标');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let browser;
  try {
    browser = process.argv.includes('--webkit') ? await webkit.launch()
      : await chromium.launch({ executablePath: process.env.CHROME_BIN });
    await run(browser);
  } finally {
    server.close();
    server.closeAllConnections();
    if (browser) await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
