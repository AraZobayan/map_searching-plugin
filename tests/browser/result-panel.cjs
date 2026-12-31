// 运行 node tests/browser/result-panel.cjs，安装 WebKit 后可加 --webkit 检查 Safari 图例布局。
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, webkit } = require('playwright');

async function check(browser, width, height, mobile) {
  console.log(browser.browserType().name(), width + '×' + height);
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, isMobile: mobile });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/config.local.js', route => route.fulfill({ body: '' }));
  const entry = process.argv.includes('--dist') ? '../../dist/index.html' : '../../index.html';
  await page.goto(pathToFileURL(path.resolve(__dirname, entry)).href);
  if (mobile && height > width) {
    await page.locator('#city-picker input').fill('s');
    const lastCityBottom = await page.evaluate(() => {
      const view = window.visualViewport;
      Object.defineProperty(view, 'height', { configurable: true, value: 270 });
      view.dispatchEvent(new Event('resize'));
      const list = document.getElementById('city-options');
      list.scrollTop = list.scrollHeight;
      const bottom = list.lastElementChild.getBoundingClientRect().bottom;
      delete view.height;
      view.dispatchEvent(new Event('resize'));
      return bottom;
    });
    assert.ok(lastCityBottom > 0 && lastCityBottom <= 270, '键盘上方可以滚动到最后一个城市');
  }
  await page.evaluate(() => {
    document.querySelector('#city-picker').close();
    const app = window.__metroPoiDebug;
    const s = app.state;
    s.map = { add() {}, remove() {}, resize() {}, getZoom() { return 12; }, setFitView() {}, setZoomAndCenter() {} };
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
      const stations = [on, off];
      if (i === 1) {
        Object.assign(transit, { via_num: 0, via_stops: [] });
        stations.push({ name: '段外测试站', lng: 121.7, lat: 31.28 });
      }
      s.lineCache.set('|' + line, { stations, status: 'hit', source: 'LineSearch' });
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
  if (mobile && width > height) {
    const map = await el('#map').boundingBox();
    const side = await el('#result').boundingBox();
    assert.ok(map.x + map.width <= side.x + 1 && map.height > height * 0.75);
    assert.ok(first.y + first.height <= height, '横屏能看到整条记录');
  }
  if (mobile && height > width) {
    const bar = el('#result-size');
    const initial = (await el('#result').boundingBox()).height;
    const drag = async dy => {
      const box = await bar.boundingBox();
      const x = box.x + 16, y = box.y + 16;
      if (browser.browserType() === chromium) {
        const cdp = await page.context().newCDPSession(page);
        const send = (type, delta) => cdp.send('Input.dispatchTouchEvent', {
          type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + delta }],
        });
        await send('touchStart', 0);
        await send('touchMove', dy / 3);
        await send('touchMove', dy);
        await send('touchEnd', dy);
        await cdp.detach();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + dy, { steps: 5 });
        await page.mouse.up();
      }
    };
    await drag(-120);
    assert.ok((await el('#result').boundingBox()).height > height * 0.8, '上拖到大屏');
    await drag(90);
    assert.equal((await el('#result').boundingBox()).height, initial);
    await drag(90);
    await checkBar();
    await drag(-100);
    assert.ok(await list.isVisible(), '重新上拖回到店铺列表');
    // 连续四次合成快速滑动后，给 Chromium 留出结束甩动手势的时间再测点按。
    if (browser.browserType() === chromium) await page.waitForTimeout(300);
    const waitSheet = size => el('#result[data-sheet="' + size + '"]').waitFor({ timeout: 2500 });
    await bar.tap();
    await waitSheet('full');
    assert.ok((await el('#result').boundingBox()).height > height * 0.8);
    await bar.tap();
    await waitSheet('half');
    assert.equal((await el('#result').boundingBox()).height, initial);
    await bar.tap();
    await waitSheet('full');
    await el('#fit-btn').tap();
    await waitSheet('half');
    assert.equal((await el('#result').boundingBox()).height, initial, '大屏点回到路线应露出地图');
  }
  await page.evaluate(() => {
    const shop = Object.values(window.__metroPoiDebug.state.poiShops)[0];
    Object.assign(shop, { photos: ['./assets/shop.svg'], address: '深圳市南山区酒店大厦东侧'.repeat(12),
      cost: '399', rating: '4.9', tel: '0755-12345678;0755-22223333', openTime: '全天' });
  });
  await el('.poi-item').first().tap();
  await el('#shop-card[open]').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'shop-card-close');
  const card = await el('#shop-card-content').evaluate(mid => {
    const top = id => document.getElementById(id).getBoundingClientRect().top;
    const header = top('shop-card-close'), copy = top('shop-card-copy');
    mid.scrollTop = mid.scrollHeight;
    return { fixed: header === top('shop-card-close') && copy === top('shop-card-copy'),
      scroll: mid.scrollTop, visible: header >= 0 && copy + 44 <= innerHeight };
  });
  assert.ok(card.fixed && card.visible && card.scroll > 0, JSON.stringify(card));
  await el('#shop-card-close').tap();
  assert.ok(await el('.poi-item').first().evaluate(item => document.activeElement === item));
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
  assert.equal(await el('.badge-outside').count(), 0);
  await el('#extra-stations').tap();
  await el('.badge-outside').waitFor({ state: 'visible' });
  assert.equal(await el('#extra-stations').count(), 0);
  assert.equal(await el('.badge-outside').count(), 1);
  await el('.plan-selected').tap();
  await checkBar();
  await el('#poi-open-btn').tap();
  assert.equal(await el('.poi-item').count(), 20);
  assert.equal(await list.evaluate(node => node.scrollTop), 190);
  if (width === 393) {
    await page.evaluate(() => {
      const app = window.__metroPoiDebug;
      window.pendingSearch = null;
      window.savedPlaceSearch = app.state.AMap.PlaceSearch;
      app.state.AMap.PlaceSearch = class {
        searchNearBy(keyword, center, radius, done) { window.pendingSearch = done; }
      };
      app.runPoiQueryForStations([{ key: 'extra', name: '新站', lng: 121.6, lat: 31.3 }]);
    });
    await page.waitForFunction(() => !!window.pendingSearch);
    await page.context().setOffline(true);
    await el('#poi-retry').waitFor({ state: 'visible', timeout: 3000 });
    assert.ok(await el('#poi-retry').isDisabled());
    assert.equal(await el('#poi-retry').innerText(), '继续查询');
    await page.evaluate(() => {
      window.pendingSearch('complete', { poiList: { pois: [{ name: '迟到酒店', location: [121.6, 31.3] }] } });
      window.pendingSearch = null;
    });
    await page.context().setOffline(false);
    await el('#poi-retry').tap();
    await page.waitForFunction(() => !!window.pendingSearch);
    await page.evaluate(() => {
      window.__metroPoiDebug.state.AMap.PlaceSearch = window.savedPlaceSearch;
      window.pendingSearch('no_data', {});
    });
    await page.waitForFunction(() => !window.__metroPoiDebug.state.poiLoading);
    assert.equal(await el('.poi-item').count(), 20);
    assert.ok(await el('#poi-retry').isHidden());
    assert.ok(await page.evaluate(() => window.__metroPoiDebug.state.poiQueried.extra));
  }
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
