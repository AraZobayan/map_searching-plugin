// 运行 node tests/browser/result-panel.cjs，安装 WebKit 后可加 --webkit 检查 Safari 图例布局。
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, webkit } = require('playwright');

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
      PlaceSearch: class {
        searchNearBy(keyword, center, radius, done) {
          const pois = Array.from({ length: 20 }, (_, i) => ({
            id: 'hotel-' + i, name: '沿线酒店' + i, typecode: '100100', location: center,
          }));
          done('complete', { poiList: { pois } });
        }
      },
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
      s.lineCache.set('|' + line, { stations: [on, off], status: 'hit', source: 'LineSearch' });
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
  if (mobile) {
    assert.ok((await legend.boundingBox()).height <= 48);
    const checkLegend = async () => {
      const overflow = await legend.evaluate(row => {
        const issues = [];
        for (const button of row.querySelectorAll('button[data-leg]')) {
          const box = button.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(button.querySelector('span') || button);
          const label = text.getBoundingClientRect();
          const sample = button.querySelector('i')?.getBoundingClientRect();
          if (label.right > box.right - 7 || label.left < box.left + 7 ||
              (sample && (sample.left < box.left + 7 || sample.right > label.left - 5))) {
            issues.push(button.textContent);
          }
        }
        return issues;
      });
      assert.deepEqual(overflow, [], '线路色条和文字须完整留在按钮内，且彼此留有间距');
    };
    await checkLegend();
    await legend.evaluate(row => { row.scrollLeft = row.scrollWidth; });
    await checkLegend();
  }
  await el('[data-leg="4"]').tap();
  assert.equal(await el('[data-leg="4"]').getAttribute('aria-pressed'), 'true');
  await el('#fit-btn').tap();
  assert.equal(await el('[data-leg="-1"]').getAttribute('aria-pressed'), 'true');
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
  await el('#poi-query-btn').tap();
  const toggle = el('#poi-filter-toggle'), list = el('#poi-results');
  await toggle.waitFor({ state: 'visible', timeout: 4000 });
  assert.ok(await el('#poi-filters').isHidden());
  assert.equal(await el('#poi-filter-summary').textContent(), '住宿 · 800米 · 含步行沿途');
  assert.equal(await el('.poi-item').count(), 20);
  const first = await el('.poi-item').first().boundingBox();
  assert.ok(first.y >= (await list.boundingBox()).y && first.y < height);
  await list.evaluate(node => { node.scrollTop = 190; });
  await toggle.tap();
  assert.ok(await list.isHidden());
  assert.equal(await el('#poi-filter-action').textContent(), '返回结果');
  await toggle.tap();
  assert.equal(await list.evaluate(node => node.scrollTop), 190);
  await el('#result-toggle').tap();
  await checkBar();
  await el('#poi-open-btn').tap();
  assert.ok(await list.isVisible());
  await el('#poi-open-btn').tap();
  await el('.plan-selected').tap();
  await checkBar();
  await el('#poi-open-btn').tap();
  assert.equal(await el('.poi-item').count(), 20);
  assert.equal(await list.evaluate(node => node.scrollTop), 190);
  await toggle.tap();
  await el('#poi-radius').selectOption('2000');
  assert.ok(await toggle.isHidden());
  assert.equal(await el('.poi-item').count(), 0);
  await el('#poi-categories input[value="面包烘焙"]').tap();
  await el('#poi-walking').uncheck();
  await el('#poi-query-btn').tap();
  await list.waitFor({ state: 'visible', timeout: 4000 });
  assert.equal(await el('#poi-filter-summary').textContent(), '面包烘焙 · 2000米 · 仅站点周边');
  assert.ok((await toggle.boundingBox()).height <= 46);
  assert.match(await list.innerText(), /没有找到符合条件/);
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
  const browser = process.argv.includes('--webkit')
    ? await webkit.launch()
    : await chromium.launch({ executablePath: process.env.CHROME_BIN });
  try {
    for (const viewport of [[393, 695, true], [320, 568, true], [844, 390, true], [1080, 760, false]]) {
      await check(browser, ...viewport);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
