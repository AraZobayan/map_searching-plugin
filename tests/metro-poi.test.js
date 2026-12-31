const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 按页面的普通 script 顺序加载，只替换高德服务与 DOM 启动事件。
function loadApp(document = { readyState: 'loading', addEventListener() {} }) {
  const root = path.resolve(__dirname, '..');
  const events = new EventTarget();
  const context = vm.createContext({
    window: { addEventListener: events.addEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events), innerHeight: 700 }, document,
    console, setTimeout, clearTimeout, requestAnimationFrame() {},
  });
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const [, name] of html.matchAll(/<script src="\.\/([^"]+)"/g)) {
    if (name === 'config.local.js') continue;
    vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), context, { filename: name });
  }
  const app = context.window.__metroPoiDebug;
  const requests = [];
  app.state.AMap = {
    LngLat: class {
      constructor(lng, lat) { this.lng = lng; this.lat = lat; }
      getLng() { return this.lng; }
      getLat() { return this.lat; }
    },
    PlaceSearch: class {
      searchNearBy(keyword, center, radius, callback) { requests.push(callback); }
    },
  };
  app.state.debug.poiErrors = [];
  return { app, requests, travelTime: context.window.MetroTravelTime, createCache: context.window.createMetroCache,
    cities: context.window.MetroCities, picker: context.window.MetroCityPicker, window: context.window };
}

test('缓存更新和读取都提升优先级，整线、周边和步行的容量独立', async () => {
  const { app, createCache } = loadApp();
  const cache = createCache(2);
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3);
  assert.equal(cache.get('b'), undefined);
  cache.set('a', 4);
  cache.set('d', 5);
  assert.equal(cache.get('a'), 4);
  assert.equal(cache.get('c'), undefined);
  assert.equal(cache.size, 2);
  for (let i = 0; i < 150; i++) {
    app.state.lineCache.set(i, i);
    app.state.poiCache.set(i, i);
  }
  assert.equal(app.state.lineCache.size, 64);
  assert.equal(app.state.poiCache.size, 128);
  const { app: details, s, calls } = shopCardPage();
  s.dest = end;
  const view = async i => {
    const before = calls.length;
    details.openShopCard(stop('测试店', 120 + i / 10000));
    if (calls.length > before) calls.at(-1).callback('complete', { routes: [{ time: 60, distance: 80 }] });
    await new Promise(resolve => setImmediate(resolve));
  };
  for (let i = 0; i < 257; i++) await view(i);
  await view(1);
  assert.equal(calls.length, 257);
  await view(0);
  assert.equal(calls.length, 258);
});

test('城市清单有唯一的六位区划码、有效中心点和本地搜索索引', () => {
  const { cities, picker } = loadApp();
  assert.ok(cities.length > 350);
  assert.equal(new Set(cities.map(city => city.code)).size, cities.length);
  for (const city of cities) {
    assert.match(city.code, /^\d{6}$/);
    assert.ok(city.center[0] > 73 && city.center[0] < 136);
    assert.ok(city.center[1] > 15 && city.center[1] < 54);
    assert.ok(picker.search(city.fullName).includes(city));
    assert.ok(picker.search(city.pinyin).includes(city));
  }
  assert.equal(picker.search('').length, 12);
  assert.ok(picker.search('').every(city => cities.includes(city)));
  assert.equal(picker.search('深圳市')[0].code, '440300');
  assert.equal(picker.search(' HZ ')[0].name, '杭州');
  assert.deepEqual(Array.from(picker.search("Xi'an"), city => city.name).slice(0, 1), ['西安']);
  assert.deepEqual(Array.from(picker.search('su zhou'), city => city.province), ['江苏', '安徽']);
  assert.equal(picker.search('无此城市').length, 0);
});

test('城市校验允许同城跨区，合并直辖市区县，并区分省直辖的相邻城市', () => {
  const { picker } = loadApp();
  const matches = (name, adcode) => picker.matchesCity(picker.search(name)[0], { adcode });
  assert.equal(matches('深圳', 440305), true);
  assert.equal(matches('深圳', '440106'), false);
  assert.equal(matches('重庆', '500238'), true);
  assert.equal(matches('仙桃', '429004'), true);
  assert.equal(matches('仙桃', '429005'), false);
  assert.equal(picker.matchesCity(picker.search('杭州')[0], { district: '浙江省杭州市西湖区' }), true);
});

function stop(id, lng, lat = 30) {
  return { id, key: 'id:' + id, name: id, lng, lat };
}

function ride(on, off, time) {
  return { transit_mode: 'SUBWAY', instruction: '乘坐1号线(上行)', time,
    transit: { on_station: on, off_station: off, path: [[on.lng, on.lat], [off.lng, off.lat]] } };
}

const a = stop('A', 120);
const b = stop('B', 120.02);
const c = stop('C', 120.02, 30.001);
const end = stop('D', 120, 30.001);

function walk(...path) {
  return { transit_mode: 'WALK', time: 600, transit: { path } };
}

function walkingQuery(segments, respond) {
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'poi-notice', 'poi-notice-text', 'poi-retry', 'poi-list', 'poi-walking', 'poi-panel',
    'poi-open-btn', 'poi-query-btn', 'poi-stats', 'shop-card', 'result-body', 'route-panel',
    'poi-filter-toggle', 'poi-filter-action', 'poi-filter-summary', 'poi-filters', 'poi-results']) {
    els[id] = { classList: { add() {} }, addEventListener(event, handler) { this[event] = handler; },
      setAttribute(key, value) { this[key] = value; } };
  }
  els['poi-walking'].checked = true;
  const { app, travelTime, window } = loadApp({ readyState: 'complete', addEventListener() {}, getElementById: id => els[id] });
  const s = app.state;
  s.plans = [{ segments }];
  s.selectedPlanIndex = 0;
  s.stations = app.buildStations(s.plans, {});
  s.poiStations = app.buildPoiStationUniverse();
  s.poiActive = true;
  s.poiRadius = 400;
  s.dest = stop('终点', 120.06);
  s.AMap.Marker = class { on() {} };
  s.map = { add() {}, remove() {}, resize() {} };
  const calls = [];
  s.AMap.PlaceSearch = class {
    searchNearBy(keyword, center, radius, callback) {
      calls.push({ center, radius });
      if (respond) respond(center, radius, callback);
      else callback('no_data', {});
    }
  };
  return { app, s, els, calls, travelTime, window };
}

test('同名公交保留方向，去程排除回程专有站和折回的段外站，反向复用原始站表', async () => {
  const mid = stop('去程中间站', 120.01);
  const reverse = stop('仅回程', 120.015, 30.0008);
  const extra = stop('段外站', 120.007, 30.001);
  const { app, s } = walkingQuery([]);
  let requests = 0;
  s.AMap.LineSearch = class {
    search(keyword, done) {
      requests++;
      done('complete', { lineInfo: [
        { name: '18路(B--A)', stations: [b, reverse, a] },
        { name: '18路(A--终点)', stations: [a, mid, b, extra] },
      ] });
    }
  };
  for (const [from, to, via] of [[a, b, mid], [b, a, reverse]]) {
    const seg = { ...ride(from, to, 600), transit_mode: 'BUS', instruction: '乘坐18路' };
    s.plans = [{ segments: [seg] }];
    s.lineStations = await app.loadAllLineStations('本市', '本市', ['18路'], app.buildRouteContext(s.plans));
    s.stations = app.buildStations(s.plans, s.lineStations);
    assert.deepEqual(Array.from(s.stations, item => item.id), [from.id, via.id, to.id]);
    assert.deepEqual(Array.from(app.selectKeyStations(), item => item.id), [to.id, via.id, from.id]);
    const all = app.buildPoiStationUniverse();
    if (from === a) {
      const outside = all.find(item => item.id === extra.id);
      assert.equal(app.stationKind(outside), 'outside');
      assert.equal(outside.planIndexes.length, 0);
      assert.equal(all.some(item => item.id === reverse.id), false);
      let popup;
      s.AMap.Pixel = class {};
      s.AMap.InfoWindow = class { setContent(text) { popup = text; } open() {} };
      app.openStationInfo(outside);
      assert.match(popup, /段外站.*不经过本站/);
    }
  }
  assert.equal(requests, 1);
});

test('折返并再次到达同站，关键站按末次下车倒推五站', () => {
  const middle = Array.from({ length: 5 }, (_, i) => stop('第' + i + '站', 120 + 0.003 * (i + 1)));
  const { app, s } = walkingQuery([ride(a, b, 600), ride(b, a, 600)]);
  s.dest = b;
  s.stations = app.buildStations(s.plans, { '1号线': { stations: [a, ...middle, b] } });
  assert.deepEqual(Array.from(app.selectKeyStations(), st => st.id), [a, ...middle, b].map(st => st.id));
});

test('同编号站点搜索中心移动后，不重放旧圆内的店铺和距离', async () => {
  const { app, s, calls } = walkingQuery([ride(a, b, 600)], (pt, r, done) => {
    if (pt.lng === a.lng) done('complete', { poiList: { pois: [{ name: '测试酒店', location: [119.9963, 30] }] } });
    else done('no_data', {});
  });
  await app.runPoiQueryForStations([a]);
  assert.equal(Object.keys(s.poiShops).length, 1);
  app.resetPoiResults();
  await app.runPoiQueryForStations([{ ...a, lng: a.lng + 0.0015 }]);
  assert.equal(calls.length, 2);
  assert.equal(Object.keys(s.poiShops).length, 0);
});

test('周边最多两项在途，空位立即补上，乱序返回仍按站序合并同店', async () => {
  const callbacks = [];
  const { app, s, calls } = walkingQuery([ride(a, b, 600)], (pt, r, done) => callbacks.push(done));
  const pending = app.runPoiQueryForStations([a, b, c, end]);
  assert.equal(calls.length, 2);
  const hotel = { name: '江畔酒店', address: '展览路8号', typecode: '100100' };
  callbacks[1]('complete', { poiList: { pois: [{ ...hotel, id: 'second', location: [120.019, 30] }] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
  callbacks[2]('no_data', {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 4);
  callbacks[3]('no_data', {});
  callbacks[0]('complete', { poiList: { pois: [{ ...hotel, id: 'first', location: [120.001, 30] }] } });
  await pending;
  assert.deepEqual(Object.keys(s.poiShops), ['first']);
  assert.equal(s.poiShops.first.lng, 120.001);
  assert.equal(Object.keys(s.poiShops.first.stationOptions).length, 2);
  assert.equal(s.poiCache.size, 4);
  await app.runPoiQueryForStations([a, b, c, end]);
  assert.equal(calls.length, 4);
  assert.equal(s.debug.poiCacheHits, 4);
});

test('并发断网同时暂停两个请求，跳过已完成的站，迟到响应不能污染续查', async () => {
  const callbacks = [];
  const { app, s, els, calls, window } = walkingQuery([ride(a, b, 600)], (pt, r, done) => callbacks.push(done));
  window.navigator = { onLine: true };
  const pending = app.runPoiQueryForStations([a, b, c, end]);
  assert.equal(calls.length, 2);
  callbacks[1]('complete', { poiList: { pois: [{ id: 'saved', name: '沿途酒店', location: [120.02, 30] }] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
  window.navigator.onLine = false;
  window.dispatchEvent(new Event('offline'));
  await pending;
  assert.equal(calls.length, 3);
  assert.equal(els['poi-retry'].textContent, '继续查询');
  assert.deepEqual(Object.keys(s.poiShops), ['saved']);
  assert.equal(s.poiFailures.size, 0);
  window.navigator.onLine = true;
  window.dispatchEvent(new Event('online'));
  const resumed = els['poi-retry'].click();
  assert.equal(calls.length, 5);
  callbacks[0]('complete', { poiList: { pois: [{ id: 'late', name: '旧酒店', location: [120, 30] }] } });
  callbacks[2]('error', 'NETWORK_ERROR');
  callbacks[3]('no_data', {});
  callbacks[4]('no_data', {});
  await new Promise(resolve => setImmediate(resolve));
  callbacks[5]('no_data', {});
  await resumed;
  assert.deepEqual(calls.map(x => [x.center.lng, x.center.lat]),
    [a, b, c, a, c, end].map(st => [st.lng, st.lat]));
  assert.equal(s.poiFailures.size, 0);
  assert.deepEqual(Object.keys(s.poiShops), ['saved']);
  assert.equal(s.poiCache.size, 4);
});

test('周边查询中断网暂停，继续时只查剩余目标，保留已有店铺', async () => {
  const { app, s, els, calls, window } = walkingQuery([ride(a, b, 600)], (pt, r, done) => {
    if (pt.lng === a.lng) {
      window.navigator.onLine = false;
      done('complete', { poiList: { pois: [{ name: '沿途酒店', location: pt }] } });
    } else done('no_data', {});
  });
  window.navigator = { onLine: true };
  await app.runPoiQueryForStations([a, b]);
  assert.equal(calls.length, 1);
  assert.equal(els['poi-retry'].textContent, '继续查询');
  assert.equal(els['poi-retry'].disabled, true);
  assert.equal(s.poiFailures.size, 0);
  window.navigator.onLine = true;
  await els['poi-retry'].click();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].center.lng, b.lng);
  assert.equal(els['poi-notice'].hidden, true);
  assert.match(els['poi-list'].innerHTML, /沿途酒店/);
});

test('缺少店铺列表的异常响应不能缓存成空结果', async () => {
  const { app, s } = walkingQuery([ride(a, b, 600)], (pt, radius, done) => done('complete', {}));
  await app.runPoiQueryForStations([a]);
  assert.equal(s.poiCache.size, 0);
  assert.equal(s.poiFailures.size, 1);
});

test('步行补查断网后从中断点继续，换筛选会清空暂停记录', async () => {
  let interrupted;
  const { app, calls, els, window } = walkingQuery(
    [ride(a, b, 600), walk([b.lng, b.lat], [120.065, 30])],
    (pt, radius, done) => {
      if (calls.length === 4 || calls.length === 6) {
        window.navigator.onLine = false;
        interrupted = pt;
        done('error', '网络异常');
      } else done('no_data', {});
    });
  window.navigator = { onLine: true };
  await app.runPoiForKeys();
  assert.equal(calls.length, 4);
  assert.equal(els['poi-retry'].textContent, '继续查询');
  window.navigator.onLine = true;
  const resumeAt = interrupted;
  await els['poi-retry'].click();
  assert.deepEqual(calls[4].center, resumeAt);
  assert.equal(calls.length, 6);
  assert.equal(els['poi-retry'].textContent, '继续查询');
  app.resetPoiResults();
  window.navigator.onLine = true;
  await els['poi-retry'].click();
  assert.equal(calls.length, 6);
  assert.equal(els['poi-notice'].hidden, true);
});

test('地图启动各阶段共用 15 秒截止时间，迟到的 SDK 不会创建地图', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let init, choose, finish, created = 0;
  const scripts = [];
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'city-change',
    'error', 'error-text', 'status']) {
    els[id] = { addEventListener() {}, classList: { add(name) { els[id].status = name; } } };
  }
  const { window } = loadApp({
    readyState: 'loading',
    addEventListener(name, fn) { if (name === 'DOMContentLoaded') init = fn; },
    getElementById: id => els[id], createElement: () => ({}),
    head: { appendChild(node) { scripts.push(node); } },
  });
  window.MetroCityPicker.bind = (picker, trigger, handler) => { choose = handler; };
  els['place-menu'] = {};
  window.createMetroPlacePicker = () => ({ reset() {} });
  init();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  window.AMapLoader = { load: () => new Promise(resolve => { finish = resolve; }) };
  choose({ name: '上海', center: [121, 31] });
  t.mock.timers.tick(2000);
  window.MAP_CONFIG = { key: 'test' };
  scripts[0].onload();
  await flush();
  t.mock.timers.tick(3000);
  scripts[1].onload();
  await flush();
  t.mock.timers.tick(10000);
  await flush();
  assert.equal(els.error.status, 'show');
  assert.match(els['error-text'].textContent, /超时/);
  finish({ Map: class { constructor() { created++; } } });
  await flush();
  assert.equal(created, 0);
});

test('查询完成才折叠筛选，查看条件不重查，改条件和切换方案都回到表单', async () => {
  const { app, els, calls } = walkingQuery([ride(a, b, 600)]);
  const toggle = els['poi-filter-toggle'], filters = els['poi-filters'], results = els['poi-results'];
  assert.equal(toggle.hidden, true);
  assert.equal(results.hidden, true);
  await app.runPoiForKeys();
  assert.equal(filters.hidden, true);
  assert.equal(results.hidden, false);
  assert.equal(els['poi-filter-summary'].textContent, '住宿 · 400米 · 含步行沿途');
  assert.match(els['poi-list'].innerHTML, /没有找到符合条件/);
  const count = calls.length;
  toggle.click();
  assert.equal(toggle['aria-expanded'], 'true');
  assert.equal(results.hidden, true);
  assert.equal(els['poi-filter-action'].textContent, '返回结果');
  toggle.click();
  assert.equal(toggle['aria-expanded'], 'false');
  toggle.click();
  els['poi-walking'].checked = false;
  els['poi-walking'].change();
  assert.equal(calls.length, count);
  assert.equal(toggle.hidden, true);
  assert.equal(filters.hidden, false);
  await app.runPoiForKeys();
  assert.equal(els['poi-filter-summary'].textContent, '住宿 · 400米 · 仅站点周边');
  app.resetPoiState();
  assert.equal(toggle.hidden, true);
  assert.equal(results.hidden, true);
  assert.equal(filters.hidden, false);
});

test('全部站点查询失败时直接显示重试，重试成功后展示店铺', async () => {
  let fail = true;
  const { app, els } = walkingQuery([ride(a, b, 600)], (pt, radius, done) => {
    if (fail) done('error', 'NETWORK_ERROR');
    else done('complete', { poiList: { pois: [{ id: 'hotel', name: '测试酒店', location: pt }] } });
  });
  await app.runPoiForKeys();
  assert.equal(els['poi-results'].hidden, false);
  assert.equal(els['poi-retry'].hidden, false);
  assert.doesNotMatch(els['poi-list'].innerHTML, /没有找到/);
  fail = false;
  els['poi-retry'].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(els['poi-notice'].hidden, true);
  assert.match(els['poi-list'].innerHTML, /测试酒店/);
});

test('底部收起后可直接查周边，异步返回不重开面板，切换方案详情保留已有结果', async () => {
  let finish;
  const { app, els, calls } = walkingQuery([ride(a, b, 600)], (pt, radius, done) => { finish = done; });
  const toggle = els['result-toggle'], nearby = els['poi-open-btn'];
  const body = els['result-body'], route = els['route-panel'];
  toggle.click();
  assert.equal(body.hidden, true);
  assert.equal(toggle['aria-expanded'], 'false');
  nearby.click();
  assert.equal(body.hidden, false);
  assert.equal(route.hidden, true);
  assert.equal(nearby['aria-expanded'], 'true');
  const query = app.runPoiQueryForStations([a]);
  toggle.click();
  finish('complete', { poiList: { pois: [{ id: 'first', name: '测试酒店', location: a }] } });
  await query;
  assert.equal(body.hidden, true);
  assert.equal(nearby.textContent, '查周边');
  nearby.click();
  assert.equal(els['poi-panel'].hidden, false);
  assert.match(els['poi-list'].innerHTML, /测试酒店/);
  nearby.click();
  assert.equal(route.hidden, false);
  assert.equal(els['poi-panel'].hidden, true);
  assert.equal(calls.length, 1);
});

test('一批店铺只估算和渲染一次，收放面板、打开详情和追加查询期间复用已有结果', async () => {
  const { app, s, els, travelTime } = walkingQuery([ride(a, b, 600)], (pt, radius, done) => {
    const id = pt.lng === a.lng ? 'first' : 'second';
    done('complete', { poiList: { pois: [{ id, name: id + '酒店', location: pt }] } });
  });
  let estimates = 0;
  const compute = travelTime.shopCommute;
  travelTime.shopCommute = (...args) => { estimates++; return compute(...args); };
  const writes = [];
  Object.defineProperty(els['poi-list'], 'innerHTML', { set(html) { writes.push(html); } });
  const first = app.runPoiQueryForStations([a]);
  assert.match(writes.at(-1), /正在查询/);
  await first;
  assert.equal(writes.length, 2);
  assert.match(writes.at(-1), /first酒店/);
  assert.equal(estimates, 1);
  els['poi-open-btn'].click();
  els['poi-open-btn'].click();
  app.openShopCard(s.poiShops.first);
  app.closeShopCard();
  assert.equal(estimates, 1);
  assert.equal(writes.length, 2);
  const more = app.runPoiQueryForStations([b]);
  assert.equal(writes.length, 2);
  assert.equal(els['poi-query-btn'].disabled, true);
  await more;
  assert.equal(estimates, 3);
  assert.equal(writes.length, 3);
  assert.match(writes.at(-1), /second酒店/);
  assert.equal(els['poi-query-btn'].disabled, false);
  app.resetPoiResults();
  assert.equal(writes.length, 4);
  assert.match(writes.at(-1), /还没有查询结果/);
  await app.runPoiQueryForStations([a]);
  app.resetPoiState();
  assert.match(writes.at(-1), /还没有查询结果/);
  assert.match(els['poi-stats'].textContent, /共 0 家店/);
});

test('调试面板展开才生成报告，同一查询复用 JSON，新查询不会沿用旧文本', () => {
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'result', 'result-body', 'debug-panel', 'debug-json', 'debug-text']) {
    els[id] = { classList: { add() {} }, setAttribute() {}, addEventListener(event, handler) { this[event] = handler; } };
  }
  const { app } = loadApp({ readyState: 'complete', addEventListener() {}, getElementById: id => els[id] });
  const panel = els['debug-panel'];
  let serializations = 0;
  function query(id) {
    app.render({ plans: [{ segments: [] }, { segments: [] }],
      raw: { toJSON() { serializations++; return { id, text: 'x'.repeat(9000) }; } } });
  }
  query('first');
  assert.equal(serializations, 0);
  assert.equal(els['debug-text'].textContent, undefined);
  panel.open = true;
  panel.toggle();
  assert.match(els['debug-text'].textContent, /方案数：2/);
  assert.match(els['debug-json'].value, /first/);
  assert.equal(els['debug-json'].value.length, 8000);
  panel.open = false;
  panel.toggle();
  panel.open = true;
  panel.toggle();
  assert.equal(serializations, 1);
  panel.open = false;
  panel.toggle();
  query('second');
  assert.equal(serializations, 1);
  panel.open = true;
  panel.toggle();
  assert.equal(serializations, 2);
  assert.match(els['debug-json'].value, /second/);
  query('third');
  assert.equal(serializations, 3);
  assert.match(els['debug-json'].value, /third/);
});

test('调试按钮用当前线路检查所有来源，排除近似线路名且不写入主查询缓存', async () => {
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'debug-test-via', 'debug-test-output']) {
    els[id] = { classList: { add() {} }, addEventListener(event, handler) { this[event] = handler; } };
  }
  const { app } = loadApp({ readyState: 'complete', addEventListener() {}, getElementById: id => els[id] });
  const s = app.state;
  s.lastQuery = { city: '深圳', cityName: '深圳市', lineName: '地铁1号线', context: { bounds: [] } };
  s.AMap.LineSearch = class {
    search(keyword, done) {
      done('complete', { lineInfo: [
        { name: '深圳地铁11号线', stations: [c, end] },
        { name: '深圳地铁1号线', stations: [a, b] },
      ] });
    }
  };
  s.AMap.PlaceSearch = class {
    search(keyword, done) { done('no_data', {}); }
    searchInBounds(keyword, bounds, done) { done('no_data', {}); }
  };
  const button = els['debug-test-via'];
  button.click();
  assert.equal(button.disabled, true);
  await new Promise(resolve => setImmediate(resolve));
  const report = els['debug-test-output'].value;
  assert.match(report, /深圳 \/ 地铁1号线/);
  assert.match(report, /StationSearch/);
  assert.match(report, /PlaceSearch 关键字/);
  assert.match(report, /PlaceSearch 范围/);
  assert.match(report, /站点：A → B$/);
  assert.equal(button.disabled, false);
  assert.equal(s.debug.viaCollectCalls, 1);
  assert.equal(s.lineCache.size, 0);
});

test('重复乘车按实际顺序展示，取站表仍只用两个线路名，缺失耗时不显示一分钟', () => {
  const { app } = loadApp();
  const plan = { segments: [ride(a, b, 60), walk([b.lng, b.lat], [c.lng, c.lat]),
    { ...ride(c, end, 60), instruction: '乘坐2号线(上行)' }, ride(end, a, 60)] };
  const meta = app.planMetaParts(plan);
  assert.deepEqual(Array.from(meta.lines), ['1号线', '2号线', '1号线']);
  assert.deepEqual(Array.from(meta.parts), ['耗时未知', '换乘 2 次']);
  assert.deepEqual(Array.from(app.planLineNames(plan)), ['1号线', '2号线']);
  for (const time of [null, 0, -12, '未知', Infinity]) {
    assert.equal(app.planMetaParts({ ...plan, time }).parts[0], '耗时未知');
  }
});

test('300 家店补查 5 家只新增 5 个标记，合并旧编号只移除重复标记', () => {
  const { app, s } = walkingQuery([ride(a, b, 60)]);
  const removed = [];
  let created = 0;
  s.map.remove = markers => removed.push(...markers);
  s.AMap.Marker = class { constructor() { created++; } on() {} };
  const shop = i => ({ id: String(i), name: '店' + i, address: '门牌' + i, lng: 120 + i / 10000, lat: 30 });
  app.mergePoiShops(Array.from({ length: 300 }, (_, i) => shop(i)), a);
  app.renderPoiMarkers();
  const original = s.poiOverlays.slice();
  app.mergePoiShops(Array.from({ length: 305 }, (_, i) => shop(i)), b);
  app.renderPoiMarkers();
  assert.equal(created, 305);
  assert.equal(removed.length, 0);
  assert.ok(original.every((marker, i) => marker === s.poiOverlays[i]));
  app.mergePoiShops([{ ...shop(0), id: '1' }], b);
  app.renderPoiMarkers();
  assert.deepEqual(removed, [original[1]]);
  assert.equal(new Set(s.overlays).size, 304);
  app.resetPoiResults();
  assert.equal(s.overlays.length, 0);
  assert.equal(removed.length, 305);
});

test('首段、换乘和末段补查真实步行折线，去重后只用实际车站估算通勤', async () => {
  const plan = [walk([119.99, 30], [120, 30]), ride(a, b, 180),
    walk([120.02, 30], [120.03, 30]), ride(stop('换乘上车站', 120.03), stop('最后下车站', 120.05), 180),
    walk([120.05, 30], [120.06, 30])];
  const shared = { name: '站前酒店', address: '站前路1号', location: [119.997, 30] };
  const { app, s, calls, els } = walkingQuery(plan, (pt, radius, done) => {
    const pois = [];
    if (pt.lng === a.lng) pois.push({ ...shared, id: 'station' });
    if (radius !== 400) {
      const id = pt.lng < 120 ? 'first' : pt.lng < 120.03 ? 'middle' : 'last';
      pois.push({ id, name: id + '酒店', location: pt });
      if (id === 'first') pois.push({ ...shared, id: 'alias' });
    }
    done('complete', { poiList: { pois } });
  });
  await app.runPoiForKeys();
  assert.equal(calls.length, 7);
  assert.ok(calls.slice(0, 4).every(c => c.radius === 400));
  assert.equal(Object.keys(s.poiQueried).length, 4);
  assert.equal(s.poiOverlays.length, 4);
  assert.equal(s.debug.poiCoveredStations, 4);
  assert.match(els['poi-stats'].textContent, /已查询 4 个站 · 步行补查 3 个点/);
  assert.equal(s.poiShops.station.stationName, 'A');
  assert.equal(s.poiShops.station.walkMatch.label, '出发步行段');
  assert.equal(s.poiShops.first.commuteStationName, 'A');
  assert.equal(s.poiShops.middle.commuteStationName, '换乘上车站');
  assert.equal(s.poiShops.middle.mode, 'station');
  assert.equal(s.poiShops.last.mode, 'direct');
  assert.equal(s.poiShops.last.viaMinutes, null);
  assert.equal(s.poiShops.last.stationName, undefined);
  assert.match(els['poi-list'].innerHTML, /换乘步行段 · 距路线约/);
  assert.match(els['poi-list'].innerHTML, /到达步行段/);
  assert.doesNotMatch(els['poi-list'].innerHTML, /补查点/);
  assert.deepEqual(Array.from(s.debug.poiErrors), []);
});

test('按折线筛选两侧 200 米，折返共用补查点，同一圆的缓存按新路线重新过滤', async () => {
  const start = [120, 30], bend = [120.005, 30], finish = [120.005, 30.005];
  const { app, s, calls } = walkingQuery([walk(start, bend, finish), walk(finish, bend, start)], (pt, r, done) => {
    done('complete', { poiList: { pois: [
      { id: 'inside', name: '湖滨酒店', location: [120.0025, 30 - 200 / 110540] },
      { id: 'outside', name: '山景酒店', location: [120.0025, 30 + 201 / 110540] },
    ] } });
  });
  await app.runPoiForKeys();
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(s.poiShops), ['inside']);
  assert.equal(Object.keys(s.poiQueried).length, 0);
  const { center, radius } = calls[0];
  app.resetPoiResults();
  const half = (radius - 200 - 0.5) / 110540;
  s.plans = [{ segments: [walk([center.lng, center.lat - half], [center.lng, center.lat + half])] }];
  await app.runPoiForKeys();
  assert.equal(calls.length, 1);
  assert.deepEqual(Object.keys(s.poiShops), []);
});

test('已覆盖的短步行、缺失的路径和乘车段不补查，长步行最多补查三次', async () => {
  const short = walkingQuery([walk([119.999, 30], [120, 30]), ride(a, b, 120), walk(), walk([120, 30], [120, 30])]);
  await short.app.runPoiForKeys();
  assert.equal(short.calls.length, 2);
  const long = walkingQuery([ride(a, b, 120), walk([120.02, 30], [120.12, 30])]);
  await long.app.runPoiForKeys();
  assert.equal(long.calls.length, 5);
  assert.ok(long.calls.slice(2).every(c => c.radius <= 800 && c.center.lng > b.lng));
});

test('补查失败仅重试失败点，切换步行开关不自动查询，加载单站不补查', async () => {
  let fail = true;
  const { app, s, calls, els } = walkingQuery([ride(a, b, 180), walk([120.02, 30], [120.03, 30])],
    (pt, radius, done) => {
      if (radius === 400) done('no_data', {});
      else if (fail) done('error', 'NETWORK_ERROR');
      else done('complete', { poiList: { pois: [{ id: 'hotel', name: '沿途酒店', location: pt }] } });
    });
  await app.runPoiForKeys();
  assert.equal(calls.length, 3);
  assert.equal(els['poi-retry'].textContent, '重试失败查询（1）');
  fail = false;
  els['poi-retry'].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[3], calls[2]);
  assert.equal(s.poiFailures.size, 0);
  assert.equal(s.poiOverlays.length, 1);
  const toggle = els['poi-walking'];
  toggle.checked = false;
  toggle.change();
  assert.equal(s.poiOverlays.length, 0);
  await app.runPoiForKeys();
  assert.deepEqual(Object.keys(s.poiShops), []);
  toggle.checked = true;
  toggle.change();
  assert.equal(calls.length, 4);
  await app.runPoiQueryForStations([a]);
  assert.equal(s.poiOverlays.length, 0);
  await app.runPoiForKeys();
  assert.equal(calls.length, 4);
  assert.equal(s.poiOverlays.length, 1);
});

test('补查时关闭开关，旧结果不写入缓存，也不再查询后续步行段', async () => {
  const callbacks = [];
  const { app, s, calls, els } = walkingQuery([walk([120, 30], [120.06, 30])], (pt, r, done) => {
    callbacks.push(() => done('complete', { poiList: { pois: [{ id: 'hotel', name: '沿途酒店', location: pt }] } }));
  });
  const pending = app.runPoiForKeys();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  els['poi-walking'].checked = false;
  els['poi-walking'].change();
  await pending;
  callbacks.forEach(finish => finish());
  assert.equal(calls.length, 2);
  assert.equal(els['poi-filters'].hidden, false);
  assert.equal(els['poi-results'].hidden, true);
  assert.deepEqual(Object.keys(s.poiShops), []);
  assert.equal(s.poiCache.size, 0);
  assert.equal(s.poiFailures.size, 0);
});

test('九类地点优先按编码识别，缺码时区分高德类型文字和名称', () => {
  const { app } = loadApp();
  const examples = [
    ['住宿', '100105', '住宿服务;宾馆酒店;经济型连锁酒店'],
    ['住宿', '100201', '住宿服务;旅馆招待所;青年旅舍'],
    ['美食', '050101', '餐饮服务;中餐厅;中餐厅'],
    ['超市', '060401', '购物服务;超级市场;家乐福'],
    ['按摩', '071400', '生活服务;洗浴推拿场所;洗浴推拿场所'],
    ['超市', '060201', '购物服务;便民商店/便利店;7-ELEVEn便利店'],
    ['咖啡茶饮', '050501', '餐饮服务;咖啡厅;星巴克咖啡'],
    ['咖啡茶饮', '050600', '餐饮服务;茶艺馆;茶艺馆'],
    ['咖啡茶饮', '050700', '餐饮服务;冷饮店;冷饮店'],
    ['药店', '090601', '医疗保健服务;医药保健销售店;药房'],
    ['洗衣', '071500', '生活服务;洗衣店;洗衣店'],
    ['商场', '060101', '购物服务;商场;购物中心'],
    ['面包烘焙', '050800', '餐饮服务;糕饼店;糕饼店'],
  ];
  for (const [name, typecode, type] of examples) {
    assert.equal(app.classifyPoi({ typecode, type: '住宿服务', name: '江南饭店' }), name);
    assert.equal(app.classifyPoi({ type, name: '江畔酒店' }), name);
  }
  assert.equal(app.classifyPoi({ name: '江畔酒店中餐厅' }), '美食');
  assert.equal(app.classifyPoi({ name: '自助洗衣' }), '洗衣');
  assert.equal(app.classifyPoi({ name: '西湖景区便利店' }), '超市');
  assert.equal(app.classifyPoi({ name: '江滨公园', typecode: '110100' }), '其他');
  assert.equal(app.classifyPoi({ type: '生活服务', name: '某某服务部' }), '其他');
});

test('面包烘焙覆盖糕饼和蛋糕店，普通甜品与明确的餐厅仍归美食', () => {
  const { app } = loadApp();
  for (const name of ['晨光面包店', '阿芳蛋糕', '江南糕点铺', '湖滨烘焙', 'Sun Bakery']) {
    assert.equal(app.classifyPoi({ name }), '面包烘焙');
  }
  assert.equal(app.classifyPoi({ typecode: '050000|050800', name: '知味坊' }), '面包烘焙');
  assert.equal(app.classifyPoi({ typecode: '050900', name: '鲜奶蛋糕店' }), '面包烘焙');
  assert.equal(app.classifyPoi({ type: '餐饮服务;甜品店', name: '小麦面包' }), '面包烘焙');
  assert.equal(app.classifyPoi({ typecode: '050900', name: '糖水铺' }), '美食');
  assert.equal(app.classifyPoi({ typecode: '050101', name: '面包树餐厅' }), '美食');
});

test('单选后手动查询，过滤其他品类，切回同站同半径时复用缓存', async () => {
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'poi-categories', 'poi-query-btn', 'poi-radius', 'status']) {
    els[id] = { classList: { add() {} }, addEventListener(event, handler) { this[event] = handler; } };
  }
  const { app } = loadApp({ readyState: 'complete', addEventListener() {}, getElementById: id => els[id] });
  const s = app.state;
  s.selectedPlanIndex = 0;
  s.stations = [a];
  s.poiActive = true;
  const calls = [];
  s.AMap.PlaceSearch = class {
    constructor(options) { this.type = options.type; }
    searchNearBy(keyword, center, radius, callback) {
      calls.push([this.type, radius]);
      callback('complete', { poiList: { pois: [
        { id: 'hotel', name: '江南酒店', typecode: '100100', location: center },
        { id: 'food', name: '江南酒店餐厅', typecode: '050101', location: center },
        { id: 'drink', name: '咖啡店', typecode: '050500', location: center },
        { id: 'market', name: '生鲜超市', typecode: '060400', location: center },
        { id: 'small', name: '生活超市', typecode: '060200', location: center },
        { id: 'small', name: '生活超市', typecode: '060400', location: center },
        { id: 'bread', name: '烘焙坊', type: '餐饮服务;糕饼店;糕饼店', location: center },
        { id: 'cake', name: '鲜奶蛋糕店', typecode: '050900', location: center },
        { id: 'dessert', name: '糖水铺', typecode: '050900', location: center },
        { id: 'unknown', name: '某某服务部', location: center },
      ] } });
    }
  };
  const grid = els['poi-categories'];
  assert.deepEqual(Array.from(grid.innerHTML.matchAll(/type="radio" name="poi-category" value="([^"]+)"/g), match => match[1]),
    ['住宿', '美食', '超市', '按摩', '咖啡茶饮', '药店', '洗衣', '商场', '面包烘焙']);
  assert.equal(s.poiCategory, '住宿');
  function select(value) { grid.change({ target: { checked: true, value } }); }
  async function query(...expected) {
    els['poi-query-btn'].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(Object.keys(s.poiShops), expected);
  }
  await query('hotel');
  select('美食');
  assert.equal(calls.length, 1);
  assert.equal(els.status.textContent, '');
  assert.equal(Object.keys(s.poiShops).length, 0);
  await query('food', 'dessert');
  select('咖啡茶饮');
  await query('drink');
  select('超市');
  await query('market', 'small');
  select('面包烘焙');
  await query('bread', 'cake');
  assert.match(els.status.textContent, /2 家店/);
  select('超市');
  await query('market', 'small');
  assert.equal(s.debug.poiCacheHits, 1);
  select('住宿');
  await query('hotel');
  assert.equal(s.debug.poiCacheHits, 1);
  els['poi-radius'].value = '2000';
  els['poi-radius'].change();
  await query('hotel');
  assert.deepEqual(calls, [
    ['100000', 800], ['050000', 800], ['050500|050600|050700', 800],
    ['060400|060200', 800], ['050800|050900', 800], ['100000', 2000],
  ]);
});

test('同店异号或无编号且坐标偏移时，缓存重放和重绘后仅保留一个标记', async () => {
  const { app, requests } = loadApp();
  const markers = new Set();
  app.state.AMap.Marker = class { constructor(options) { this.options = options; } on() {} };
  app.state.map = { add(marker) { markers.add(marker); }, remove(list) { list.forEach(m => markers.delete(m)); } };
  const hotel = { name: '江畔酒店（会展店）', address: '展览路８号', location: [120.001, 30], id: 'first' };
  async function load(station, raw) {
    const pending = app.ensurePoiForStation(station, '住宿', 800, '杭州市');
    requests.shift()('complete', { poiList: { pois: [raw] } });
    await pending;
  }
  await load(a, hotel);
  app.renderPoiMarkers();
  await load(b, { ...hotel, id: 'second', name: '江畔酒店(会展店)', address: '展览路8号', location: [120.019, 30] });
  await load(c, { ...hotel, id: '', location: [120.018, 30] });
  await app.ensurePoiForStation(b, '住宿', 800, '杭州市');
  app.renderPoiMarkers();
  assert.equal(markers.size, 1);
  const [shop] = Object.values(app.state.poiShops);
  assert.equal(Object.keys(app.state.poiShops).length, 1);
  assert.equal(shop.lng, hotel.location[0]);
  assert.equal(shop.stationKey, a.key);
  assert.equal(shop.stationOptions[b.key].distance, app.distanceMeters([b.lng, b.lat], hotel.location));
  assert.equal(Object.keys(shop.stationOptions).length, 3);
  assert.deepEqual(Array.from([...markers][0].options.position), hotel.location);
});

test('同址不同名、同名不同门牌及没有地址的不同编号各自保留', () => {
  const { app } = loadApp();
  const rows = [
    ['江畔酒店', '展览路8号'], ['江畔餐厅', '展览路8号'], ['江畔酒店', '展览路18号'],
    ['江畔酒店', ''], ['江畔酒店', ''],
  ].map(([name, address], i) => ({ id: String(i), name, address, location: [120, 30] }));
  app.mergePoiShops(app.extractPois({ poiList: { pois: rows } }, a), a);
  assert.equal(Object.keys(app.state.poiShops).length, 5);
});

test('后续结果补全地址后合并两个已显示的记录，保留首个位置、详情和全部站点', () => {
  const { app } = loadApp();
  const name = '江畔酒店';
  const address = '展览路8号';
  function hit(station, fields) {
    const row = { name, location: [station.lng, station.lat], ...fields };
    app.mergePoiShops(app.extractPois({ poiList: { pois: [row] } }, station), station);
  }
  hit(a, { id: [], address });
  hit(b, { id: 'second', tel: '12345' });
  assert.equal(Object.keys(app.state.poiShops).length, 2);
  hit(c, { id: 'second', address });
  hit(end, { id: 'second' });
  const shops = Object.values(app.state.poiShops);
  assert.equal(shops.length, 1);
  assert.equal(shops[0].lng, a.lng);
  assert.equal(shops[0].tel, '12345');
  assert.equal(Object.keys(shops[0].stationOptions).length, 4);
  app.resetPoiResults();
  hit(b, { id: 'second', address });
  assert.equal(Object.values(app.state.poiShops)[0].lng, b.lng);
});

test('步行、地铁、步行分色绘制，缺少折线的段不会导致图例错位', () => {
  const { app } = loadApp();
  const lines = [];
  app.state.AMap.Polyline = class { constructor(options) { this.options = options; } };
  app.state.map = { add(line) { lines.push(line.options); }, remove() {} };
  const walk = { transit_mode: 'WALK', transit: { path: [[120, 30.001], [120, 30]] } };
  const plan = { segments: [walk, { transit_mode: 'WALK' }, ride(a, b, 600),
    { walking: { steps: [{ path: '120.02,30;120.02,30.001' }] } }] };
  app.drawRoutes([plan], end, c);
  assert.deepEqual(lines.map(line => line.strokeStyle), ['dashed', 'solid', 'dashed']);
  assert.equal(new Set(lines.map(line => line.strokeColor)).size, 3);
  assert.deepEqual(Array.from(app.state.routeLegs, leg => leg.label), ['步行', '1号线', '步行']);
  assert.deepEqual(Array.from(app.state.routeLegs, leg => leg.color), lines.map(line => line.strokeColor));
  app.clearOverlays();
  app.drawRoutes([{ segments: [] }], end, c);
  assert.equal(app.state.routeLegs.length, 0);
  assert.equal(app.state.debug.usedStraightFallback, true);
  assert.equal(lines.at(-1).strokeColor, '#dc2626');
});

test('查周边只补灰色段外站点，加载单站和清理结果都不改变原有路线', async () => {
  const { app, s, calls } = walkingQuery([walk([120, 30.001], [120, 30]), ride(a, b, 600)]);
  const west = stop('西站', 119.8), east = stop('东站', 120.2);
  s.lineStations = { '1号线': { source: 'StationSearch', stations: [east, a, west, b] } };
  s.poiActive = false;
  s.poiRadius = 800;
  s.AMap.Polyline = class {};
  s.AMap.Marker = class { constructor(options) { this.options = options; } on() {} };
  app.drawRoutes(s.plans, end, b);
  const original = s.overlays.slice();
  assert.equal(original.length, 2);
  await app.runPoiForKeys();
  assert.deepEqual(s.overlays.filter(item => item instanceof s.AMap.Polyline), original);
  const markers = s.overlays.filter(item => item instanceof s.AMap.Marker);
  assert.deepEqual(Array.from(markers, item => item.options.title), ['东站', '西站']);
  assert.ok(markers.every(item => item.options.content.includes('mk-line')));
  assert.equal(s.poiQueried[west.key], undefined);
  let focused;
  s.map.setZoomAndCenter = (zoom, center) => { focused = [zoom, ...center]; };
  await app.loadPoiForStationByKey(west.key);
  assert.deepEqual(focused, [15, west.lng, west.lat]);
  assert.equal(s.poiQueried[west.key], true);
  assert.equal(calls.at(-1).center.lng, west.lng);
  assert.equal(s.overlays.length, original.length + 2);
  assert.equal(s.debug.drawErrors.length, 0);
  app.resetPoiState();
  assert.deepEqual(s.overlays, original);
});

test('折返经过首站附近，首站仍须走完原方案', () => {
  const { app } = loadApp();
  const plan = { segments: [ride(a, b, 600), ride(b, c, 600), ride(c, end, 600)] };
  const times = app.computeStationToB(plan, app.buildStations([plan], {})).map;
  assert.equal(times[a.key].minutes, 30);
  assert.equal(times[b.key].minutes, 20);
  assert.equal(times[end.key].minutes, 0);
});

test('相邻段外站投影到端点时，正反向乘车、关键站和步行接驳均以方案首尾为准', async () => {
  const x = stop('X', 119.999), y = stop('Y', 120.021), mid = stop('途中', 120.01);
  const lines = { '1号线': { stations: [x, a, mid, b, y] } };
  for (const [on, off] of [[a, b], [b, a]]) {
    const trip = ride(on, off, 600);
    trip.transit.path = [[120, 30], [120.02, 30]];
    const { app, s } = walkingQuery([walk([on.lng, 29.99], [on.lng, 30]), trip]);
    s.dest = off;
    s.lineStations = lines;
    s.stations = app.buildStations(s.plans, lines);
    s.poiStations = app.buildPoiStationUniverse();
    assert.deepEqual(Array.from(s.stations, item => item.name), [on.name, mid.name, off.name]);
    assert.deepEqual(Array.from(s.stations, item => item.visits[0].role), ['on', 'via', 'off']);
    assert.deepEqual(Array.from(s.debug.segmentSlices[0].dropped), ['X', 'Y']);
    await app.runPoiForKeys();
    assert.equal(s.poiWalkLegs[0].station.key, on.key);
    assert.deepEqual(Object.keys(s.poiQueried).sort(), [a.key, b.key, mid.key].sort());
    assert.equal(s.poiStations.length, 5);
  }
});

test('线路站表坐标偏移或缺少首尾时，不会用相邻站替换方案上下车站', () => {
  const { app } = loadApp();
  const trip = ride(a, b, 600);
  const mid = stop('中间站', 120.01);
  const shifted = { stations: [stop('A', 120.0002), mid, stop('B', 120.0198)] };
  for (const path of [trip.transit.path, []]) {
    trip.transit.path = path;
    const { stops } = app.segmentArcSliceStations(trip, shifted);
    assert.deepEqual(Array.from(stops, item => item.lng), [a.lng, mid.lng, b.lng]);
  }
  const lines = { '1号线': { stations: [stop('X', 119.999), mid, stop('Y', 120.021)] } };
  assert.deepEqual(Array.from(app.buildStations([{ segments: [trip] }], lines), item => item.name), ['A', 'B']);
});

test('换乘站在不同接口中缺少编号，列表、段外标点与周边查询均只保留一份', async () => {
  const next = ride({ ...b, id: '' }, c, 300);
  next.instruction = '乘坐2号线(上行)';
  const { app, s, calls } = walkingQuery([ride(a, b, 300), next]);
  const extra = stop('段外站', 120.04);
  s.lineStations = {
    '1号线': { stations: [a, { ...b, id: '' }, extra] },
    '2号线': { stations: [b, c, { ...extra, id: '' }] },
  };
  s.stations = app.buildStations(s.plans, s.lineStations);
  s.AMap.Polyline = class {};
  s.poiActive = false;
  app.ensurePoiStage();
  assert.deepEqual(Array.from(s.poiStations, item => item.name), ['A', 'B', '段外站', 'C']);
  const transfer = s.poiStations[1];
  assert.equal(transfer.transfer, true);
  assert.equal(transfer.key, b.key);
  assert.deepEqual(Array.from(transfer.lines), ['1号线', '2号线']);
  assert.equal(s.debug.poiFullLineStations, 1);
  await app.runPoiForKeys();
  assert.equal(s.poiQueried[transfer.key], true);
  await app.runPoiQueryForStations([transfer]);
  assert.equal(calls.length, 3);
});

test('同线凤起路与带地铁站后缀的站表记录相距约 253 米，仍只查方案下车站一次', async () => {
  const off = { ...b, name: '凤起路' };
  const alias = { ...stop('站表编号', 120.01737), name: '凤起路(地铁站)' };
  const { app, s, calls } = walkingQuery([ride(a, off, 600)]);
  s.dest = off;
  s.lineStations = { '1号线': { stations: [a, alias] } };
  s.stations = app.buildStations(s.plans, s.lineStations);
  s.poiStations = app.buildPoiStationUniverse();
  await app.runPoiForKeys();
  assert.deepEqual(Array.from(s.stations, item => item.name), ['A', '凤起路']);
  assert.deepEqual(Array.from(s.poiStations, item => item.key), [a.key, off.key]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].center.lng, off.lng);
  const distant = { ...alias, lng: 120.06 };
  s.lineStations['1号线'].stations = [a, distant];
  assert.equal(app.buildPoiStationUniverse().length, 3);
  s.plans[0].segments.push({ transit_mode: 'SUBWAY', instruction: '乘坐2号线(上行)' });
  s.lineStations['2号线'] = { stations: [{ ...alias, id: '其他线路' }] };
  assert.equal(app.buildPoiStationUniverse().length, 4);
});

function transferRide(on, off, stops, line = '1号线') {
  const segment = ride(on, off, 600);
  segment.instruction = '';
  Object.assign(segment.transit, {
    lines: [{ name: line + '(上行)' }],
    via_num: stops.length,
    via_stops: stops.map(x => ({ id: x.id, name: x.name, location: [x.lng, x.lat] })),
  });
  return segment;
}

function selectTrip(segments, search) {
  const page = walkingQuery(segments, (pt, r, done) => done('complete', {
    poiList: { pois: [{ id: 'hotel', name: '测试酒店', location: pt }] },
  }));
  const { s, app } = page;
  s.AMap.LineSearch = class { search(...args) { search(...args); } };
  s.AMap.Pixel = class {};
  s.AMap.Polyline = class {};
  s.origin = a;
  s.selectedPlanIndex = -1;
  app.selectPlan(0);
  return page;
}

test('换乘自带完整站表时立即查店，按乘车顺序选八站，手动取整线不改路线和店铺', async () => {
  const one = transferRide(a, b, [stop('中间', 120.01)]);
  const via = Array.from({ length: 5 }, (_, i) => stop('经' + i, 120.03 + i * 0.01));
  const dest = stop('末站', 120.08);
  const two = transferRide(c, dest, via, '19路');
  two.transit_mode = 'BUS';
  two.transit.via_num = '5';
  const extra = stop('段外', 120.09);
  const sent = [];
  const { s, app, calls, els } = selectTrip([one, walk([b.lng, b.lat], [c.lng, c.lat]), two], (name, done) => {
    sent.push(name);
    const stations = name === '19路' ? [c, ...via, dest, extra] : [a, stop('异号', 120.01), b];
    done('complete', { lineInfo: [{ name, stations }] });
  });
  assert.equal(s.lineLoading, false);
  assert.equal(els['poi-query-btn'].disabled, false);
  assert.equal(s.debug.viaMissing, false);
  assert.deepEqual(Array.from(s.stations, x => x.id), ['A', '中间', 'B', 'C', '经0', '经1', '经2', '经3', '经4', '末站']);
  assert.deepEqual(Array.from(app.selectKeyStations(), x => x.id), ['末站', '经4', '经3', '经2', '经1', '经0', 'A', 'C']);
  assert.ok(app.computeStationToB(s.plans[0], s.stations).map['id:经3'].seconds > 0);
  await app.runPoiForKeys();
  assert.equal(calls.length, 8);
  assert.deepEqual(sent, []);
  const before = { stations: s.stations, shop: s.poiOverlays[0], line: s.routeLegs[0], fits: s.debug.fitCalls };
  await Promise.all([app.loadExtraStations(), app.loadExtraStations()]);
  assert.deepEqual(sent, ['1号线', '19路']);
  assert.equal(s.poiLineOverlays.length, 1);
  assert.equal(s.poiStations.length, 11);
  assert.equal(s.stations, before.stations);
  assert.equal(s.poiOverlays[0], before.shop);
  assert.equal(s.routeLegs[0], before.line);
  assert.equal(s.debug.fitCalls, before.fits);
  assert.equal(calls.length, 8);
  await app.loadPoiForStationByKey(extra.key);
  assert.equal(calls.length, 9);
  assert.equal(calls.at(-1).center.lng, extra.lng);
});

test('明确零站不补查，缺失、数量不符或坏坐标均回退，完整段不受同线补查影响', async () => {
  const adjacent = transferRide(b, c, [], '2号线');
  adjacent.transit.via_num = '0';
  delete adjacent.transit.via_stops;
  const mid = stop('中间', 120.01);
  const first = transferRide(a, b, [mid]);
  const other = stop('回程站', 120.012, 30.001);
  const sent = [];
  const { app, s } = selectTrip([first, adjacent, ride(c, end, 600)], (name, done) => {
    sent.push(name);
    done('complete', { lineInfo: [{ name, stations: [c, other, end] }] });
  });
  assert.equal(s.lineLoading, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(s.lineLoading, false);
  assert.deepEqual(sent, ['1号线']);
  assert.deepEqual(Array.from(s.stations, x => x.name), ['A', '中间', 'B', 'C', '回程站', 'D']);
  assert.deepEqual(Array.from(s.debug.segmentSlices, x => x.method), ['transfer', 'transfer', 'arc']);
  assert.equal(s.debug.viaMissing, false);
  const missing = seg => Array.from(app.planLineNames({ segments: [seg] }, { missingOnly: true }));
  assert.deepEqual(missing(adjacent), []);
  for (const invalid of [{ via_num: '' }, { via_num: null }, { via_num: 2 }, { via_num: 0 },
    { via_stops: [] }, { via_stops: [null] }, { via_stops: [a] }, { via_stops: [b] },
    { via_stops: [{ name: '无坐标' }] }, { via_stops: [{ name: '无效', location: [null, 30] }] }]) {
    const trip = { ...first, transit: { ...first.transit, ...invalid } };
    assert.deepEqual(missing(trip), ['1号线']);
    assert.equal(app.segmentArcSliceStations(trip, { stations: [a, mid, b] }).method, 'arc');
  }
});

test('换乘自带反向与折返站序时保留每次访问，不按折线或其他方向重排', () => {
  const { app } = loadApp();
  const mid = stop('途中', 120.01);
  const trip = transferRide(b, a, [mid, c, mid]);
  trip.transit.path.reverse();
  const stations = app.buildStations([{ segments: [trip] }], { '1号线': { stations: [a, b] } });
  assert.deepEqual(Array.from(stations, x => x.id), ['B', '途中', 'C', 'A']);
  assert.deepEqual(Array.from(stations[1].visits, v => v.order), [1, 3]);
});

test('手动加载段外站仅重试失败线路，补齐后复用缓存并保留经过站', async () => {
  const sent = [];
  let fail = true;
  const { app, s } = selectTrip([transferRide(a, b, []), transferRide(b, c, [], '2号线')], (name, done) => {
    sent.push(name);
    if (fail && name === '2号线') return done('no_data', {});
    const stations = name === '1号线' ? [a, b, stop('西', 120.04)] : [b, c, stop('东', 120.05)];
    done('complete', { lineInfo: [{ name, stations }] });
  });
  app.ensurePoiStage();
  await app.loadExtraStations();
  assert.equal(s.extraLineStatus, 'failed');
  assert.deepEqual(Array.from(s.extraLineNames), ['2号线']);
  assert.equal(s.poiLineOverlays.length, 1);
  fail = false;
  await app.loadExtraStations();
  assert.deepEqual(sent, ['1号线', '2号线', '2号线']);
  assert.equal(s.extraLineStatus, 'idle');
  assert.equal(s.poiLineOverlays.length, 2);
  assert.deepEqual(Array.from(s.stations, x => x.name), ['A', 'B', 'C']);
  app.resetPoiState();
  app.ensurePoiStage();
  await app.loadExtraStations();
  assert.equal(sent.length, 3);
});

test('加载段外站时切换方案，旧回调不污染新方案或启动下一条线路', async () => {
  const sent = [];
  let finish;
  const { app, s } = selectTrip([transferRide(a, b, []), transferRide(b, c, [], '2号线')], (name, done) => {
    sent.push(name);
    finish = done;
  });
  app.ensurePoiStage();
  const pending = app.loadExtraStations();
  s.plans.push({ segments: [transferRide(c, end, [], '3号线')] });
  app.selectPlan(1);
  app.ensurePoiStage();
  finish('complete', { lineInfo: [{ name: '1号线', stations: [a, b, c] }] });
  await pending;
  assert.deepEqual(sent, ['1号线']);
  assert.deepEqual(Array.from(s.extraLineNames), ['3号线']);
  assert.deepEqual(Array.from(s.poiStations, x => x.id), ['C', 'D']);
  assert.equal(s.extraLineStatus, 'idle');
  assert.equal(s.poiLineOverlays.length, 0);
});

test('高德 2.0 的 via_stops 首次命中即停，反向乘车复用整线并排除相似线路', async () => {
  const { app } = loadApp();
  const sent = [];
  const mid = stop('途经站', 120.01);
  const reverse = stop('反向站', 120.012);
  const raw = st => ({ name: st.name, id: st.id, location: [st.lng, st.lat] });
  app.state.AMap.LineSearch = class {
    search(keyword, done) {
      sent.push(keyword);
      done('complete', { lineInfo: [
        { name: '地铁11号线(A--B)', via_stops: [a, c, b].map(raw) },
        { name: '地铁1号线(A--B)', via_stops: [a, mid, b].map(raw) },
        { name: '地铁1号线(B--A)', stations: [], via_stops: [b, reverse, a].map(raw) },
      ] });
    }
  };
  const load = () => app.loadLineStations('杭州', '杭州', '地铁1号线', {});
  const info = await load();
  assert.equal(info.source, 'LineSearch');
  assert.equal(info.attempts.length, 1);
  assert.equal(info.directions.length, 2);
  assert.deepEqual(Array.from(app.segmentArcSliceStations(ride(a, b, 180), info).stops, s => s.name), ['A', '途经站', 'B']);
  assert.deepEqual(Array.from(app.segmentArcSliceStations(ride(b, a, 180), await load()).stops, s => s.name), ['B', '反向站', 'A']);
  assert.deepEqual(sent, ['地铁1号线']);
});

test('线路查询失败后可重查，跨方案共享在途和成功的整线请求', async () => {
  const { app } = loadApp();
  let offline = true, calls = 0, finish;
  app.state.AMap.LineSearch = class {
    search(keyword, done) {
      calls++;
      const data = { lineInfo: [{ name: '1号线', stations: [a, b] }] };
      if (offline) done('error', data);
      else finish = () => done('complete', data);
    }
  };
  const load = context => app.loadLineStations('本市', '本市', '1号线', context);
  const first = {};
  assert.equal((await load(first)).status, 'miss');
  assert.equal(app.state.lineCache.size, 0);
  offline = false;
  const previous = calls;
  const waiting = [load(first), load(first), load({})];
  assert.equal(calls, previous + 1);
  finish();
  for (const info of await Promise.all(waiting)) assert.equal(info.stations.length, 2);
  assert.equal((await load({})).source, 'LineSearch');
  assert.equal(calls, previous + 1);
});

test('切换后停止旧方案的备用来源和后续线路，已完成的整线仍能复用', async () => {
  for (const hit of [false, true]) {
    const { app } = loadApp();
    let active = true, finish;
    const sent = [];
    app.state.AMap.LineSearch = class {
      search(keyword, done) {
        sent.push(keyword);
        if (sent.length === 1) finish = done;
        else done('no_data', {});
      }
    };
    const context = {};
    const query = app.loadAllLineStations('本市', '本市', ['地铁1号线', '地铁2号线'], context, () => active);
    active = false;
    finish(hit ? 'complete' : 'error', { lineInfo: [{ name: '地铁1号线', stations: [a, b] }] });
    await query;
    assert.deepEqual(sent, ['地铁1号线']);
    assert.equal(app.state.lineCache.size, hit ? 1 : 0);
    if (hit) await app.loadLineStations('本市', '本市', '地铁1号线', {});
    else await app.loadLineStations('本市', '本市', '地铁1号线', context);
    assert.equal(sent.length === 1, hit);
  }
});

test('A → B → A 可继续使用还在等待的线路请求，不受旧选择的失效标记影响', async () => {
  const { app } = loadApp();
  const sent = [];
  let finish;
  app.state.AMap.LineSearch = class {
    search(keyword, done) {
      sent.push(keyword);
      if (sent.length === 1) finish = done;
      else done('complete', { lineInfo: [{ name: '地铁1号线', stations: [a, b] }] });
    }
  };
  const context = {};
  let active = true;
  const first = app.loadAllLineStations('本市', '本市', ['地铁1号线'], context, () => active);
  active = false;
  const again = app.loadAllLineStations('本市', '本市', ['地铁1号线'], context, () => true);
  finish('no_data', {});
  const [, result] = await Promise.all([first, again]);
  assert.equal(result['地铁1号线'].status, 'hit');
  assert.deepEqual(sent, ['地铁1号线', '本地铁1号线']);
});

test('同一条线路的范围搜索仅复用于原方案，切换方案后重查对应路段', async () => {
  const { app } = loadApp();
  let calls = 0;
  app.state.AMap.PlaceSearch = class {
    search(keyword, done) { done('no_data', {}); }
    searchInBounds(keyword, bounds, done) {
      calls++;
      const pois = bounds.map(place => ({ ...place, buslines: ['1号线'] }));
      done('complete', { poiList: { pois } });
    }
  };
  function load(plan, bounds) {
    const context = app.buildRouteContext([plan]);
    context.bounds = bounds;
    return app.loadLineStations('本市', '本市', '1号线', context);
  }
  const first = { segments: [ride(a, b, 600)] };
  const second = { segments: [ride(c, end, 600)] };
  const [one, again] = await Promise.all([load(first, [a, b]), load(first, [a, b])]);
  assert.equal(one, again);
  assert.deepEqual(Array.from(one.stations, item => item.name), ['A', 'B']);
  const other = await load(second, [c, end]);
  assert.deepEqual(Array.from(other.stations, item => item.name), ['C', 'D']);
  assert.equal(await load(first, [a, b]), one);
  assert.equal(calls, 2);
  assert.equal(app.state.lineCache.size, 0);
});

function endpointForm(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const els = {};
  const doc = { readyState: 'complete', addEventListener() {}, getElementById: id => els[id], createElement: element };
  function element() {
    const events = {};
    return {
      events, children: [], value: '', style: {}, classList: { add() {}, remove() {} },
      parentElement: { classList: { add() {}, remove() {} } },
      addEventListener(name, handler) { events[name] = handler; },
      setAttribute() {}, removeAttribute() {}, scrollIntoView() {},
      getBoundingClientRect() { return { top: 100 }; },
      appendChild(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
      focus() {
        if (doc.activeElement === this) return;
        doc.activeElement?.blur();
        doc.activeElement = this;
        events.focus?.();
      },
      blur() { doc.activeElement = null; events.blur?.(); },
      type(text, isComposing = false) {
        this.focus();
        this.value = text;
        events.input({ isComposing });
      },
      press(key, isComposing = false) { events.keydown({ key, isComposing, preventDefault() {} }); },
    };
  }
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'notice', 'place-menu', 'place-message', 'place-retry', 'place-options',
    'trip-form', 'trip-summary', 'trip-origin', 'trip-dest', 'cancel-edit',
    'result', 'result-body', 'status']) els[id] = element();
  els['trip-summary'].hidden = els['cancel-edit'].hidden = true;
  const { app, picker } = loadApp(doc);
  app.getEls().cityChange = element();
  const s = app.state;
  s.city = picker.search('深圳')[0];
  const calls = [];
  s.auto = { search(text, done) { calls.push({ text, done }); } };
  const flush = () => new Promise(resolve => setImmediate(resolve));
  return { s, calls, flush, doc, els, origin: els['origin-input'], dest: els['dest-input'], button: els['search-btn'],
    list: els['place-options'], menu: els['place-menu'], message: els['place-message'], retry: els['place-retry'] };
}

const north = { name: '深圳北站', adcode: '440309', location: [114.03, 22.61] };
const park = { name: '深圳湾公园', adcode: '440305', location: [113.99, 22.51] };

test('查询成功后折叠起终点，取消编辑恢复原候选和方案，重查失败保留表单', async t => {
  const { s, calls, flush, els, origin, dest, button, list, menu } = endpointForm(t);
  const summary = els['trip-summary'], form = els['trip-form'], cancel = els['cancel-edit'];
  const transfers = [];
  s.map = { add() {}, remove() {}, resize() {} };
  s.AMap.Marker = class { on() {} };
  s.AMap.Pixel = class {};
  s.AMap.Polyline = class {};
  s.AMap.Transfer = class {
    search(from, to, done) { transfers.push(done); }
  };
  s.tips.origin = north;
  s.tips.dest = park;
  origin.value = north.name;
  dest.value = park.name;
  button.events.click();
  await flush();
  assert.equal(summary.hidden, true);
  const plans = [{ segments: [] }, { segments: [] }];
  transfers[0]('complete', { plans });
  await flush();
  assert.equal(summary.hidden, false);
  assert.equal(form.hidden, true);
  assert.equal(els.status.hidden, true);
  assert.equal(els['trip-origin'].textContent, north.name);
  assert.equal(els['trip-dest'].textContent, park.name);
  const markers = s.overlays;
  summary.events.click();
  assert.equal(form.hidden, false);
  assert.equal(cancel.hidden, false);
  origin.type(north.name);
  t.mock.timers.tick(250);
  calls[0].done('complete', { tips: [{ ...north, id: 'another-place' }] });
  await flush();
  list.children[0].events.click();
  dest.type('新的终点');
  assert.equal(button.disabled, true);
  cancel.events.click();
  t.mock.timers.tick(500);
  assert.equal(menu.hidden, true);
  assert.equal(calls.length, 1);
  assert.equal(transfers.length, 1);
  assert.equal(s.plans, plans);
  assert.equal(s.overlays, markers);
  assert.equal(s.tips.origin, north);
  assert.equal(s.tips.dest, park);
  assert.equal(dest.value, park.name);
  assert.equal(summary.hidden, false);
  summary.events.click();
  assert.equal(button.disabled, false);
  button.events.click();
  await flush();
  transfers[1]('no_data', {});
  await flush();
  assert.equal(summary.hidden, true);
  assert.equal(form.hidden, false);
  assert.equal(cancel.hidden, true);
  assert.equal(button.disabled, false);
  assert.match(els.notice.textContent, /没有返回公交/);
  button.events.click();
  await flush();
  transfers[2]('complete', { plans: [{ segments: [] }] });
  await flush();
  assert.equal(s.selectedPlanIndex, 0);
  assert.equal(summary.hidden, false);
  assert.equal(form.hidden, true);
});

test('组词和回车不提交路线，选完两处才可查询，改回同名文字也须重选', async t => {
  const { s, calls, flush, doc, origin, dest, button, list, menu } = endpointForm(t);
  origin.focus();
  origin.events.compositionstart();
  origin.type('深圳', true);
  origin.press('Enter', true);
  t.mock.timers.tick(500);
  assert.equal(calls.length, 0);
  origin.events.compositionend();
  origin.type(north.name);
  origin.press('Enter');
  t.mock.timers.tick(250);
  assert.equal(calls.length, 1);
  calls[0].done('complete', { tips: [{ ...north, adcode: '330100' }, { name: '无坐标', adcode: '440309' }, north] });
  await flush();
  assert.equal(list.children.length, 1);
  origin.press('Enter');
  button.events.click();
  assert.equal(s.tips.origin, null);
  assert.equal(s.busy, false);
  list.children[0].events.click();
  assert.equal(doc.activeElement, dest);
  assert.equal(menu.hidden, true);
  assert.equal(button.disabled, true);
  dest.type(park.name);
  t.mock.timers.tick(250);
  calls[1].done('complete', { tips: [park] });
  await flush();
  dest.press('ArrowDown');
  dest.press('Enter');
  assert.equal(button.disabled, false);
  assert.equal(s.busy, false);
  assert.equal(s.tips.dest, park);
  origin.type('深圳北');
  origin.type(north.name);
  assert.equal(button.disabled, true);
  assert.equal(s.tips.origin, null);
  assert.equal(s.tips.dest, park);
});

test('输入、切换焦点、选择和关闭后，迟到的地址补全不能重新打开或覆盖列表', async t => {
  const { calls, origin, dest, menu, list, flush } = endpointForm(t);
  for (const [input, text] of [[origin, '深'], [origin, '深圳'], [dest, '深圳湾'], [dest, park.name]]) {
    input.type(text);
    t.mock.timers.tick(250);
  }
  calls[3].done('complete', { tips: [park] });
  calls[0].done('complete', { tips: [north] });
  await flush();
  assert.equal(list.children[0].textContent, park.name);
  list.children[0].events.click();
  calls[1].done('complete', { tips: [north] });
  calls[2].done('error', 'EXCEED_LIMIT');
  await flush();
  assert.equal(menu.hidden, true);
  origin.focus();
  t.mock.timers.tick(250);
  origin.press('Escape');
  calls[4].done('complete', { tips: [north] });
  await flush();
  assert.equal(menu.hidden, true);
});

test('缺少坐标时只按所选编号补查，不接受同名的其他地点', async t => {
  const { s, origin, dest, calls, flush, list, button } = endpointForm(t);
  origin.type(north.name);
  t.mock.timers.tick(250);
  calls[0].done('complete', { tips: [{ ...north, id: 'chosen', location: [] }] });
  await flush();
  list.children[0].events.click();
  dest.type(park.name);
  t.mock.timers.tick(250);
  calls[1].done('complete', { tips: [park] });
  await flush();
  list.children[0].events.click();
  const ids = [], starts = [];
  s.AMap.PlaceSearch = class {
    getDetails(id, done) {
      ids.push(id);
      const pois = [{ ...north, id: 'wrong', location: [114.09, 22.55] }];
      if (ids.length > 1) pois.push({ ...north, id });
      done('complete', { poiList: { pois } });
    }
  };
  s.AMap.Transfer = class {
    search(from, to, done) {
      starts.push([from.getLng(), from.getLat()]);
      done('no_data', {});
    }
  };
  button.events.click();
  await flush();
  assert.equal(starts.length, 0);
  assert.equal(button.disabled, false);
  button.events.click();
  await flush();
  assert.deepEqual(ids, ['chosen', 'chosen']);
  assert.deepEqual(starts, [north.location]);
  assert.equal(calls.length, 2);
});

test('地址补全超时可原地重试，上次迟到的回调不会覆盖新候选', async t => {
  const { origin, calls, list, message, retry, flush } = endpointForm(t);
  origin.type(north.name);
  t.mock.timers.tick(250);
  t.mock.timers.tick(10000);
  await flush();
  assert.match(message.textContent, /地址补全超时/);
  assert.equal(retry.hidden, false);
  retry.events.click();
  t.mock.timers.tick(250);
  calls[1].done('complete', { tips: [north] });
  await flush();
  calls[0].done('no_data', {});
  await flush();
  assert.equal(list.children[0].textContent, north.name);
});

for (const step of ['地点坐标查询', '公交换乘规划']) {
  test(step + '超时后恢复按钮，可立即重查且忽略上次迟到的回调', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const els = {};
    for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text', 'notice']) {
      els[id] = { classList: { add() {} }, addEventListener(event, handler) { this[event] = handler; } };
    }
    const { app } = loadApp({ readyState: 'complete', addEventListener() {}, getElementById: id => els[id] });
    const s = app.state;
    s.city = { fullName: '杭州市', code: '330100' };
    const origin = { name: '起点', id: 'chosen-id', district: '杭州市', location: [120, 30] };
    const dest = { name: '终点', district: '杭州市', location: [120.02, 30] };
    els['origin-input'].value = origin.name;
    els['dest-input'].value = dest.name;
    s.tips.dest = dest;
    s.tips.origin = { ...origin, location: step === '地点坐标查询' ? null : origin.location };
    let late, retry, transfers = 0;
    s.AMap.PlaceSearch = class {
      getDetails(id, done) {
        assert.equal(id, origin.id);
        late = () => done('complete', { poiList: { pois: [origin] } });
      }
    };
    s.AMap.Transfer = class {
      search(from, to, done) {
        transfers++;
        if (!late) late = () => done('error', 'NETWORK_ERROR');
        else retry = () => done('no_data', {});
      }
    };
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const button = els['search-btn'];
    button.click();
    await flush();
    t.mock.timers.tick(9999);
    await flush();
    assert.equal(button.disabled, true);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(button.disabled, false);
    assert.equal(s.busy, false);
    assert.match(els.notice.textContent, new RegExp(step + '超时'));
    s.tips.origin = origin;
    button.click();
    await flush();
    late();
    await flush();
    assert.equal(button.disabled, true);
    assert.equal(els.notice.hidden, true);
    assert.equal(transfers, step === '公交换乘规划' ? 2 : 1);
    retry();
    await flush();
    assert.equal(button.disabled, false);
    assert.match(els.notice.textContent, /没有返回公交/);
  });
}

test('反向折线按乘车方向估算途经站，并计入后续步行', () => {
  const { app } = loadApp();
  const via = stop('途经', 120.005);
  const segment = ride(a, b, 1200);
  segment.transit.path.reverse();
  const plan = { segments: [segment, { transit_mode: 'WALK', time: 120 }] };
  const stations = app.buildStations([plan], { '1号线': { stations: [a, via, b] } });
  assert.equal(app.computeStationToB(plan, stations).map[via.key].minutes, 17);
});

test('反向乘车按行进方向列站，剔除偏离折线的站，跨段合并换乘站', () => {
  const { app } = loadApp();
  const via = stop('途经', 120.01);
  const spur = stop('支线站', 120.01, 30.01);
  const first = ride(b, a, 600);
  first.transit.path.reverse();
  const next = ride({ ...a, id: '' }, end, 300);
  next.instruction = '乘坐2号线(上行)';
  const lines = { '1号线': { stations: [a, spur, via, b] } };
  const stations = app.buildStations([{ segments: [first, { transit_mode: 'WALK' }, next] }], lines);
  assert.deepEqual(Array.from(stations, s => s.name), [b.name, via.name, a.name, end.name]);
  assert.deepEqual(Array.from(stations, app.stationKind), ['stop', 'via', 'transfer', 'stop']);
  assert.deepEqual(Array.from(stations[2].lines), ['1号线', '2号线']);
  assert.deepEqual(Array.from(app.state.debug.segmentSlices[0].dropped), [spur.name]);
});

test('旧版公交段缺少折线时，从整线站序反向截取，并可用站点坐标绘制路线', () => {
  const { app } = loadApp();
  const via = stop('途经', 120.01);
  const busline = { name: '8路', departure_stop: b, via_stops: [via], arrival_stop: a };
  const plan = { segments: { transit: { buslines: busline } } };
  const stations = app.buildStations([plan], { '8路': { stations: [end, a, via, b] } });
  assert.deepEqual(Array.from(stations, s => s.name), [b.name, via.name, a.name]);
  assert.equal(app.state.debug.segmentSlices[0].method, 'index');
  assert.equal(app.state.debug.segmentSlices[0].mileageUnavailable, true);
  const incomplete = { '8路': { stations: [end, a] } };
  assert.deepEqual(Array.from(app.buildStations([plan], incomplete), s => s.name), [b.name, via.name, a.name]);
  assert.deepEqual(Array.from(app.planPaths(plan)[0], point => Array.from(point)),
    [b, via, a].map(s => [s.lng, s.lat]));
});

test('已知时间保留，缺失段只分摊剩余时间', () => {
  const { app } = loadApp();
  const plan = { time: 1200, segments: [ride(a, b, 900), ride(b, end)] };
  const times = app.buildSegmentTimeline(plan).metrics;
  assert.equal(times[0].time, 900);
  assert.equal(times[1].time, 300);
});

test('未知时间影响依赖该段的站，后续已知路段仍可估算', () => {
  const { app } = loadApp();
  const plan = { segments: [ride(a, b), ride(b, c, 600)] };
  const times = app.computeStationToB(plan, app.buildStations([plan], {}));
  assert.equal(times.totalSeconds, null);
  assert.equal(times.map[a.key], undefined);
  assert.equal(times.map[b.key].minutes, 10);
  assert.equal(times.map[c.key].minutes, 0);
});

test('同店保留最近站和最快通勤站，加载顺序不影响总时间', () => {
  const { app } = loadApp();
  const s = app.state;
  const plan = { segments: [ride(a, b, 900)] };
  s.plans = [plan];
  s.selectedPlanIndex = 0;
  s.stations = app.buildStations([plan], {});
  const hits = [[a, 200], [b, 300], [end, 100]];
  for (const order of [hits, hits.slice().reverse()]) {
    app.resetPoiResults();
    for (const [station, distance] of order) app.mergePoiShops([{ id: 'hotel', distance }], station);
    const [shop] = app.applyShopTimes();
    assert.equal(shop.stationName, end.name);
    assert.equal(shop.commuteStationName, b.name);
    assert.equal(shop.toBMinutes, 5);
    assert.equal(shop.distance, 100);
  }
});

test('改筛选和切换方案后到达的旧响应不会恢复店铺或已查标记', async () => {
  const { app, requests } = loadApp();
  for (const reset of [app.resetPoiResults, app.resetPoiState]) {
    const pending = app.ensurePoiForStation(a, '住宿', 800, '本市');
    reset();
    requests.shift()('complete', { poiList: { pois: [{ id: 'old', typecode: '100100', location: [120, 30] }] } });
    await pending;
    assert.equal(Object.keys(app.state.poiShops).length, 0);
    assert.equal(app.state.poiQueried[a.key], undefined);
  }
});

test('查询失败可重试，明确无结果可复用', async () => {
  const { app, requests } = loadApp();
  const query = () => app.ensurePoiForStation(a, '住宿', 800, '本市');
  let pending = query();
  requests.shift()('error', 'NETWORK_ERROR');
  await pending;
  assert.equal(app.state.poiQueried[a.key], undefined);
  pending = query();
  requests.shift()('no_data', {});
  await pending;
  assert.equal(app.state.poiQueried[a.key], true);
  await query();
  assert.equal(requests.length, 0);
});

test('会展中心附近的店铺比较直接步行和经站时间，采用当前查询的终点名称', () => {
  const { app } = loadApp();
  const s = app.state;
  const plan = { segments: [ride(a, b, 1200), { transit_mode: 'WALK', time: 900 }] };
  s.plans = [plan];
  s.selectedPlanIndex = 0;
  s.dest = stop('杭州大会展中心', 120.032);
  s.stations = app.buildStations([plan], {});
  app.mergePoiShops([{ id: 'hotel', lng: 120.031, lat: 30, distance: 1020 }], b);
  const [shop] = app.applyShopTimes();
  assert.equal(shop.viaMinutes, 32);
  assert.equal(shop.walkFromStation, true);
  assert.equal(shop.toBMinutes, 2);
  assert.equal(app.shopTimeText(shop), '到杭州大会展中心 · 直接步行约 2 分钟');
  s.dest = stop('另一场馆', 120.12);
  app.applyShopTimes();
  assert.equal(app.shopTimeText(shop), '到另一场馆 · 经B约 32 分钟');
});

test('段外店铺可直接步行，同坐标耗时为零', () => {
  const { app } = loadApp();
  app.state.dest = end;
  app.mergePoiShops([{ id: 'hotel', lng: end.lng, lat: end.lat, distance: 100 }], c);
  const [shop] = app.applyShopTimes();
  assert.equal(shop.inPlanSegment, false);
  assert.equal(shop.toBMinutes, 0);
  assert.equal(shop.mode, 'direct');
});

test('提示旁的按钮只重试失败站，部分成功后缩小重试范围', async () => {
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'poi-notice', 'poi-notice-text', 'poi-retry']) {
    els[id] = { classList: { add() {} }, addEventListener(event, handler) { this[event] = handler; } };
  }
  const { app } = loadApp({ readyState: 'complete', addEventListener() {}, getElementById: id => els[id] });
  const s = app.state;
  const names = ['文海南路', '文泽路', '高沙路', '火车东站', '成功站'];
  const stations = names.map((name, i) => stop(name, 120 + i * 0.01));
  const calls = [];
  let failures = names.slice(0, 4);
  s.AMap.PlaceSearch = class {
    searchNearBy(keyword, center, radius, callback) {
      const station = stations.find(station => station.lng === center.lng);
      calls.push(station.name);
      if (failures.includes(station.name)) callback('error', 'NETWORK_ERROR');
      else callback('complete', { poiList: { pois: [{ id: station.id, typecode: '100100', location: center }] } });
    }
  };
  s.selectedPlanIndex = 0;
  s.poiActive = true;
  s.poiStations = stations;
  app.runPoiQueryForStations(stations);
  await new Promise(resolve => setImmediate(resolve));
  const button = els['poi-retry'];
  assert.equal(els['poi-notice'].hidden, false);
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, '重试失败站点（4）');
  assert.match(els['poi-notice-text'].textContent, /文海南路、文泽路、高沙路、火车东站.*NETWORK_ERROR/);
  calls.length = 0;
  failures = ['高沙路'];
  button.click();
  button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, names.slice(0, 4));
  assert.equal(button.textContent, '重试失败站点（1）');
  calls.length = 0;
  failures = [];
  button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['高沙路']);
  assert.equal(button.hidden, true);
  assert.equal(els['poi-notice'].hidden, true);
  assert.equal(Object.keys(s.poiShops).length, 5);
});

function shopCardPage() {
  function element() {
    return { children: [], addEventListener() {}, classList: { add() {} },
      appendChild(child) { this.children.push(child); },
      set innerHTML(value) { this.html = value; this.children = []; },
      get innerHTML() { return this.html; } };
  }
  const els = {};
  for (const id of ['origin-input', 'dest-input', 'search-btn', 'result-toggle', 'error', 'error-text',
    'shop-card', 'shop-card-rows', 'shop-card-copy', 'shop-card-copy-address',
    'poi-list', 'poi-stats']) els[id] = element();
  const { app } = loadApp({ readyState: 'complete', getElementById: id => els[id],
    createElement: element, addEventListener() {} });
  const calls = [];
  const s = app.state;
  s.AMap.Walking = class {
    search(origin, dest, callback) { calls.push({ dest, callback }); }
  };
  return { app, s, els, calls };
}

test('多部电话按中英文分隔符分别拨号，分机和不完整号码仅作为文字', () => {
  const { app, els } = shopCardPage();
  const raw = ['021-12345678；021-87654321', '138 0000 0000', '1234', '021-12345678转9'];
  const [shop] = app.extractPois({ poiList: { pois: [{ name: '酒店', location: [120, 30], tel: raw }] } }, a);
  app.renderShopRows(shop);
  const cells = els['shop-card-rows'].children.filter(row => row.children[0].textContent === '电话')
    .map(row => row.children[1]);
  assert.deepEqual(cells.map(cell => cell.children[0]?.href || cell.textContent),
    ['tel:02112345678', 'tel:02187654321', 'tel:13800000000', '1234', '021-12345678转9']);
});

test('先后打开两家店，迟到的步行路线不改变当前店铺的详情和复制内容', async () => {
  const { app, s, els, calls } = shopCardPage();
  s.dest = end;
  s.lastQuery = { cityName: '杭州市' };
  app.openShopCard({ ...a, address: '甲路1号', directMinutes: 10 });
  app.openShopCard({ ...b, address: '乙路2号', directMinutes: 15 });
  assert.equal(calls.length, 2);
  calls[1].callback('complete', { routes: [{ time: 420, distance: 500 }] });
  await new Promise(resolve => setImmediate(resolve));
  calls[0].callback('complete', { routes: [{ time: 120, distance: 150 }] });
  await new Promise(resolve => setImmediate(resolve));
  const rows = Object.fromEntries(els['shop-card-rows'].children.map(row => row.children.map(cell => cell.textContent)));
  assert.match(rows['直接步行'], /高德路线约 7 分钟/);
  assert.equal(rows['地址'], '乙路2号');
  assert.equal(els['shop-card-copy'].value, '杭州市 B');
  assert.equal(els['shop-card-copy-address'].value, '乙路2号');
  app.resetPoiResults();
  assert.equal(s.shopCardShop, null);
  assert.equal(els['shop-card'].hidden, true);
});

test('列表按两种走法的较短时间排序，打开详情才核对高德步行路线', async () => {
  const { app, s, els, calls } = shopCardPage();
  const plan = { segments: [ride(a, b, 1200), { transit_mode: 'WALK', time: 900 }] };
  s.dest = stop('杭州大会展中心', 120.032);
  s.plans = [plan];
  s.selectedPlanIndex = 0;
  s.stations = app.buildStations([plan], {});
  app.mergePoiShops([{ id: 'far', lng: 120, lat: 30, distance: 10 }], a);
  app.mergePoiShops([{ id: 'near', lng: 120.031, lat: 30, distance: 1020 }], b);
  app.renderPoiList();
  const html = els['poi-list'].innerHTML;
  assert.match(html, /data-shop-id="near".*data-shop-id="far"/);
  assert.match(els['poi-stats'].textContent, /按到杭州大会展中心的预计时间排序/);
  assert.equal(calls.length, 0);
  const hotel = s.poiShops.near;
  app.openShopCard(hotel);
  assert.equal(calls.length, 2);
  for (const { dest, callback } of calls) {
    const direct = dest[0] === s.dest.lng;
    callback('complete', { routes: [{ time: direct ? 2400 : 600, distance: direct ? 3100 : 650 }] });
  }
  await new Promise(resolve => setImmediate(resolve));
  const rows = Object.fromEntries(els['shop-card-rows'].children.map(row => row.children.map(cell => cell.textContent)));
  assert.equal(rows['到杭州大会展中心'], '经B约 25 分钟');
  assert.match(rows['直接步行'], /高德路线约 40 分钟/);
  assert.match(rows['经站路线'], /再步行到杭州大会展中心约 15 分钟/);
  assert.equal(hotel.toBMinutes, 2);
  app.openShopCard(hotel);
  assert.equal(calls.length, 2);
});
