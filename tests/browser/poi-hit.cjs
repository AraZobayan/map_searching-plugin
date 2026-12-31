// 用法：安装 Playwright 并配好本地高德配置后，运行 node tests/browser/poi-hit.cjs。
// 注入相邻、独立和同坐标的测试店铺。绘制标点和打开详情均走实际实现。
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const baseline = process.argv[2];
const screenshotDir = process.env.POI_SCREENSHOT_DIR || path.join(root, 'assets/media/poi-hit', baseline ? 'before' : 'after');

// 只使用 SDK 的地图和覆盖物，不调用路线或周边搜索。远站比测试店铺离路线更远。
async function checkRouteFrame(page) {
  await page.evaluate(() => {
    const app = window.__metroPoiDebug;
    const walk = (a, b) => ({ transit_mode: 'WALK', transit: { path: [[a, 22.55], [b, 22.55]] } });
    app.render({
      origin: { name: '起点', lng: 114.03, lat: 22.55 }, dest: { name: '终点', lng: 114.05, lat: 22.55 },
      plans: [{ time: 1200, segments: [walk(114.03, 114.04), walk(114.04, 114.05)] }],
    });
    app.state.poiStations = [{ name: '远站', key: 'far', lng: 114.7, lat: 22.55 }];
    app.drawFullLineStage();
    app.mergePoiShops([{ id: 'outside', name: '测试店铺', category: '美食', lng: 114.18, lat: 22.55 }]);
    app.renderPoiMarkers();
    app.fitOverlays('poi-shops');
  });
  await page.waitForFunction(() => Math.abs(window.__map.getCenter().getLng() - 114.105) < 0.025);
  const before = await page.evaluate(() => window.__map.getZoom());
  await page.locator('[data-leg="1"]').click();
  await page.locator('#fit-btn').click();
  await page.waitForFunction(zoom => window.__map.getZoom() > zoom &&
    Math.abs(window.__map.getCenter().getLng() - 114.04) < 0.01, before);
  assert.equal(await page.locator('[data-leg="-1"]').getAttribute('aria-pressed'), 'true');
  console.log('route frame: excluded distant stops, restored whole trip');
}

async function check(browser, input) {
  const context = await browser.newContext({ viewport: { width: 960, height: 760 }, hasTouch: input === 'touch' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', () => errors.push('pageerror'));
  page.on('console', msg => { if (msg.type() === 'error') errors.push('console.error'); });
  try {
    if (baseline) {
      await page.route('**/app.js', route => route.fulfill({ path: path.resolve(baseline), contentType: 'application/javascript' }));
      // 选城前的旧版入口依赖 HTML 预先加载高德 Loader。
      if (!(await fs.readFile(baseline, 'utf8')).includes('MetroCityPicker')) {
        const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
        const body = html.replace('<script src="./app.js">',
          '<script src="https://webapi.amap.com/loader.js"></script><script src="./app.js">');
        await page.route('**/index.html', route => route.fulfill({ body, contentType: 'text/html; charset=utf-8' }));
      }
    }
    await page.goto(pathToFileURL(path.join(root, 'index.html')).href, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (await page.locator('#city-picker').isVisible()) {
      await page.getByRole('button', { name: '杭州', exact: true }).click();
    }
    await page.waitForFunction(() => !!window.__metroPoiDebug?.state.map, null, { timeout: 45000 });
    await page.evaluate(() => window.__map.setZoomAndCenter(16, [120.365, 30.309], true));
    await page.waitForFunction(() => Math.abs(window.__map.getZoom() - 16) < 0.01 &&
      Math.abs(window.__map.getCenter().getLng() - 120.365) < 0.001 && document.querySelector('#status').hidden);
    // 取点以 CSS 像素为单位：前两枚 14px 方块可完全分辨，但 44px 热区互相覆盖。
    await page.evaluate(() => {
      const app = window.__metroPoiDebug;
      const { map, AMap } = app.state;
      const container = map.getContainer();
      const x = Math.floor(container.clientWidth / 2);
      const y = Math.floor(container.clientHeight / 2);
      const station = { key: 'test-station', name: '下沙江滨(地铁站)', lng: 120.365, lat: 30.309 };
      for (const [id, name, dx] of [['west', '测试西店', 0], ['east', '测试东店', 18], ['isolated', '测试独立店', 100]]) {
        const position = map.containerToLngLat(new AMap.Pixel(x + dx, y));
        app.mergePoiShops([{ id, name, category: '美食', lng: position.getLng(), lat: position.getLat(),
          address: name + '地址', distance: 100 }], station);
      }
      app.renderPoiMarkers();
      app.renderPoiList();
    });
    const dots = page.locator('#map .shop-mk .shop-dot');
    await dots.nth(2).waitFor({ state: 'visible' });
    const centers = () => dots.evaluateAll(nodes => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }).sort((a, b) => a.x - b.x));
    const points = await centers();
    assert.equal(points.length, 3);
    assert.ok(Math.abs(points[1].x - points[0].x - 18) < 2);
    assert.equal(await page.locator('#poi-list .poi-item').count(), 3);
    const snap = suffix => page.screenshot({ path: path.join(screenshotDir, input + '-' + suffix + '.png') });
    const activate = locator => input === 'touch' ? locator.tap() : locator.click();
    await snap('map');
    const results = [];
    for (const [index, dx, label] of [[0, 0, 'west'], [1, 0, 'east'], [2, 18, 'isolated-edge']]) {
      const point = (await centers())[index];
      const x = point.x + dx;
      const y = point.y;
      if (input === 'touch') await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
      try {
        await page.locator('#shop-card').waitFor({ state: 'visible', timeout: 4000 });
      } catch (err) {
        await snap(label + '-missed');
        throw err;
      }
      results.push(await page.locator('#shop-card-name').innerText());
      console.log(input, label, '=>', results.at(-1));
      await snap(label);
      await activate(page.locator('#shop-card-close'));
      // 高德会把短间隔内的紧邻点击识别为双击缩放，模拟实际读完详情卡再点下一家。
      await page.waitForTimeout(550);
    }
    if (!baseline) {
      await page.evaluate(() => {
        const app = window.__metroPoiDebug;
        const { lng, lat } = app.state.poiShops.west;
        app.mergePoiShops([{ id: 'shared', name: '测试同址店', category: '美食',
          address: '同栋另一商铺', lng, lat, distance: 100 }],
        { key: 'test-station', name: '下沙江滨(地铁站)', lng, lat });
        app.renderPoiMarkers();
        app.renderPoiList();
      });
      await dots.nth(3).waitFor({ state: 'visible' });
      for (const [id, name] of [['west', '测试西店'], ['shared', '测试同址店']]) {
        const pt = (await centers())[0];
        if (input === 'touch') await page.touchscreen.tap(pt.x, pt.y);
        else await page.mouse.click(pt.x, pt.y);
        const chooser = page.locator('#shop-picker');
        await chooser.waitFor({ state: 'visible', timeout: 4000 });
        const options = chooser.locator('.shop-picker-options button');
        assert.equal(await options.count(), 2);
        await snap('same-location-picker');
        await activate(chooser.locator('[data-shop-id="' + id + '"]'));
        await page.locator('#shop-card').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#shop-card-name').innerText(), name);
        await snap('same-location-' + id);
        await activate(page.locator('#shop-card-close'));
        await page.waitForTimeout(550);
      }
      console.log(input, 'same-location selection: passed both shops');
      await activate(page.locator('#city-change'));
      await activate(page.locator('#city-cancel'));
      assert.equal(await dots.count(), 4);
      await activate(page.locator('#city-change'));
      await activate(page.getByRole('button', { name: '深圳', exact: true }));
      await page.waitForFunction(() => {
        const s = window.__metroPoiDebug.state;
        return s.city.name === '深圳' && Math.abs(s.map.getCenter().getLng() - 114.086) < 0.01;
      });
      assert.equal(await dots.count(), 0);
      assert.equal(await page.locator('#poi-list .poi-item').count(), 0);
      console.log(input, 'city switch: cancelled preserves shops, confirmed clears shops');
      await checkRouteFrame(page);
    }
    console.log(input, 'west/east/isolated edge:', results.join(' / '), 'errors:', errors.length);
    return { results, errors };
  } finally {
    await context.close();
  }
}

async function main() {
  await fs.mkdir(screenshotDir, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.POI_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    const checks = [];
    for (const input of ['mouse', 'touch']) checks.push(await check(browser, input));
    for (const result of checks) {
      assert.deepEqual(result.results, ['测试西店', '测试东店', '测试独立店']);
      assert.equal(result.errors.length, 0);
    }
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  // SDK 和网络报错可能包含带 key 的 URL，不输出原始错误消息。
  console.error('Browser verification failed:', err.name, err.stack?.match(/poi-hit\.cjs:\d+:\d+/)?.[0] || '');
  process.exitCode = 1;
});
