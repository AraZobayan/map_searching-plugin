// 安装 Playwright 后运行 node tests/browser/result-panel.cjs。使用本地样例，不请求高德。
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

async function check(browser, width, height, mobile) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: mobile });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/config.local.js', route => route.fulfill({ body: '' }));
  await page.goto(pathToFileURL(path.resolve(__dirname, '../../index.html')).href);
  await page.evaluate(() => {
    document.querySelector('#city-picker').close();
    const app = window.__metroPoiDebug;
    const s = app.state;
    s.map = { add() {}, remove() {}, resize() {}, getZoom() { return 12; }, setFitView() {} };
    s.AMap = {
      Pixel: class {}, Marker: class { on() {} }, Polyline: class { hide() {} show() {} },
      LngLat: class {
        constructor(lng, lat) { this.lng = lng; this.lat = lat; }
        getLng() { return this.lng; }
        getLat() { return this.lat; }
      },
    };
    const stops = ['同济大学(四平路校区)', '同济大学', '交通大学', '交通大学', '上海汽车城', '同济大学(嘉定校区)']
      .map((name, i) => ({ name, lng: 121.5 - i * 0.06, lat: 31.28 }));
    const segments = stops.slice(1).map((off, i) => {
      const on = stops[i];
      const line = i === 1 ? '地铁10号线' : '地铁11号线';
      const transit = { path: [[on.lng, on.lat], [off.lng, off.lat]] };
      if (i % 2 === 0) return { transit_mode: 'WALK', transit };
      s.lineCache['|' + line] = { stations: [on, off], status: 'hit', source: 'LineSearch' };
      return { transit_mode: 'SUBWAY', instruction: '乘坐' + line + '(上行)',
        transit: { ...transit, on_station: on, off_station: off } };
    });
    const plan = { time: 8400, distance: 50600, walking_distance: 3400, segments };
    window.showPlans = plans => app.render({ plans, origin: stops[0], dest: stops[5] });
    window.showPlans([plan, plan, plan, plan]);
  });
  const el = selector => page.locator(selector);
  const body = el('#result-body');
  assert.ok(await body.isVisible());
  assert.ok(await el('#poi-open-btn').isHidden());
  await el('.plan-item').first().tap();
  await page.waitForFunction(() => !window.__metroPoiDebug.state.lineLoading);
  assert.equal(await body.isHidden(), mobile);
  assert.equal(await el('#result-meta').textContent(), '约 140 分钟');
  if (!mobile) await el('#result-toggle').tap();
  const checkBar = async () => {
    assert.ok(await body.isHidden());
    assert.ok((await el('#result').boundingBox()).height <= 64);
    assert.ok((await el('#map').boundingBox()).height >= height - 125);
    assert.ok(await el('.result-head').evaluate(node => [node, ...node.querySelectorAll('button,strong,span')]
      .every(item => item.scrollWidth <= item.clientWidth && (!item.matches('button') || item.offsetHeight >= 44))));
  };
  await checkBar();
  await el('#result-toggle').tap();
  const legend = el('#route-legend');
  assert.ok(await legend.isVisible());
  if (mobile) assert.ok((await legend.boundingBox()).height <= 48);
  await el('[data-leg="4"]').tap();
  assert.equal(await el('[data-leg="4"]').getAttribute('aria-pressed'), 'true');
  await el('[data-leg="-1"]').tap();
  await el('#result-toggle').tap();
  await checkBar();
  await el('#poi-open-btn').tap();
  assert.ok(await el('#poi-panel').isVisible());
  assert.ok(await legend.isHidden());
  assert.ok(await el('#poi-stats').isHidden());
  if (height < 480) await el('#poi-query-btn').scrollIntoViewIfNeeded();
  const query = await el('#poi-query-btn').boundingBox();
  const panel = await el('#poi-panel').boundingBox();
  assert.ok(query.y >= panel.y && query.y + query.height <= panel.y + panel.height);
  await el('#poi-open-btn').tap();
  await el('.plan-item').last().tap();
  assert.equal(await el('#result-title').textContent(), '方案 4/4');
  await page.evaluate(() => window.showPlans(window.__metroPoiDebug.state.plans.slice(0, 1)));
  assert.equal(await body.isHidden(), mobile);
  await page.evaluate(() => window.showPlans([{ segments: [] }]));
  assert.equal(await el('#result-meta').textContent(), '非真实路线');
  assert.deepEqual(errors, []);
  await page.close();
  console.log(width + '×' + height + ' 通过');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  try {
    for (const viewport of [[393, 695, true], [320, 568, true], [844, 390, true], [1080, 760, false]]) {
      await check(browser, ...viewport);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
