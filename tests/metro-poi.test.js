const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// 按页面的普通 script 顺序加载，只替换高德服务与 DOM 启动事件。
function loadApp() {
  const root = path.resolve(__dirname, '..');
  const context = vm.createContext({
    window: {}, document: { readyState: 'loading', addEventListener() {} },
    console, setTimeout, clearTimeout,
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
      setType() {}
      searchNearBy(keyword, center, radius, callback) { requests.push(callback); }
    },
  };
  app.state.debug.poiErrors = [];
  return { app, requests };
}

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

test('折返经过首站附近，首站仍须走完原方案', () => {
  const { app } = loadApp();
  const plan = { segments: [ride(a, b, 600), ride(b, c, 600), ride(c, end, 600)] };
  const times = app.computeStationToB(plan, app.buildStations([plan], {})).map;
  assert.equal(times[a.key].minutes, 30);
  assert.equal(times[b.key].minutes, 20);
  assert.equal(times[end.key].minutes, 0);
});

test('反向折线按乘车方向估算途经站，并计入后续步行', () => {
  const { app } = loadApp();
  const via = stop('途经', 120.005);
  const segment = ride(a, b, 1200);
  segment.transit.path.reverse();
  const plan = { segments: [segment, { transit_mode: 'WALK', time: 120 }] };
  const stations = app.buildStations([plan], { '1号线': { stations: [a, via, b] } });
  assert.equal(app.computeStationToB(plan, stations).map[via.key].minutes, 17);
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
    s.poiShops = {};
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
    const pending = app.ensurePoiForStation(a, ['酒店'], 800, '本市');
    reset();
    requests.shift()('complete', { poiList: { pois: [{ id: 'old', location: [120, 30] }] } });
    await pending;
    assert.equal(Object.keys(app.state.poiShops).length, 0);
    assert.equal(app.state.poiQueried[a.key], undefined);
  }
});

test('查询失败可重试，明确无结果可复用', async () => {
  const { app, requests } = loadApp();
  const query = () => app.ensurePoiForStation(a, ['酒店'], 800, '本市');
  let pending = query();
  requests.shift()('error', 'NETWORK_ERROR');
  await pending;
  assert.equal(app.state.poiQueried[a.key], undefined);
  pending = query();
  requests.shift()('no_data', {});
  requests.shift()('no_data', {});
  await pending;
  assert.equal(app.state.poiQueried[a.key], true);
  await query();
  assert.equal(requests.length, 0);
});
