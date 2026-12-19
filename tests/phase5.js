// 用模拟的高德接口记录请求、地图视野和标记，不依赖网络或浏览器自动化工具。
document.addEventListener('DOMContentLoaded', async () => {
  const byId = id => document.getElementById(id);
  let passed = 0, total = 0;
  function check(title, ok, detail) {
    const item = document.createElement('li');
    const status = document.createElement('b');
    const text = document.createElement('span');
    total++;
    if (ok) passed++;
    else status.className = 'fail';
    status.textContent = ok ? '通过' : '未通过';
    text.textContent = detail;
    item.append(status, title, text);
    byId('checks').append(item);
  }

  try {
    const app = window.__metroPoiDebug;
    const s = app.state;
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    let fitted = [], added = 0;
    s.map = {
      add() {}, remove() {}, resize() {}, getStatus() { return {}; },
      getZoom() { return 12; }, setZoomAndCenter() {},
      getFitZoomAndCenterByOverlays(items) { fitted = items; return [12, [120, 30]]; },
    };
    s.AMap = {
      Pixel: class {},
      LngLat: class {
        constructor(lng, lat) { this.lng = lng; this.lat = lat; }
        getLng() { return this.lng; }
        getLat() { return this.lat; }
      },
      Marker: class {
        constructor(options) { this.title = options.title; added++; }
        on() {}
      },
      Polyline: class { show() { this.hidden = false; } hide() { this.hidden = true; } },
      PlaceSearch: class {
        searchNearBy(keyword, center, radius, done) {
          done('complete', { poiList: { pois: [{ id: 'one', name: '沿线酒店',
            typecode: '100100', location: [120.003, 30] }] } });
        }
      },
    };
    const station = (name, lng) => ({ id: name, name, lng, lat: 30 });
    const a = station('甲站', 120), b = station('乙站', 120.01), far = station('远站', 121);
    const ride = name => ({ transit_mode: 'SUBWAY', instruction: '乘坐' + name + '(上行)',
      transit: { on_station: a, off_station: b, path: [[a.lng, a.lat], [b.lng, b.lat]] } });
    const one = ride('1号线'), two = ride('2号线');
    const plan = { time: 600, segments: [one] };
    s.lineCache.set('|1号线', { stations: [a, b, far], source: 'LineSearch', status: 'hit' });
    app.render({ origin: a, dest: b, plans: [plan, { segments: [two] }] });
    byId('plan-list').firstElementChild.click();
    await frame();
    await app.runPoiForKeys();
    await frame();
    const original = s.poiOverlays[0];
    const searched = Object.keys(s.poiQueried).length;
    check('多站命中同一家店', searched === 2 && /已查询 2 个站/.test(byId('poi-stats').textContent)
      && s.poiOverlays.length === 1, byId('poi-stats').textContent);
    const found = fitted.includes(original);
    const outside = s.poiLineOverlays[0];
    const excluded = outside && !fitted.includes(outside);
    byId('fit-btn').click();
    await frame();
    check('查周边与回到路线', found && excluded && fitted.length > 0 && !fitted.includes(original)
      && !fitted.includes(outside), '查周边包含店铺，回到路线只看行程。两次都应排除远站。');
    byId('plan-list').querySelector('.plan-selected').click();
    check('再次点选当前方案', original && s.poiOverlays[0] === original && byId('result-body').hidden,
      '再次点选后保留了 ' + s.poiOverlays.length + ' 个店铺标记。');

    const before = added;
    app.mergePoiShops([{ id: 'two', name: '新店', lng: 120.005, lat: 30, category: '住宿' }], a);
    app.renderPoiMarkers();
    check('补查复用原有标记', added - before === 1 && s.poiOverlays.includes(original),
      '列表增加 1 家店，实际新建 ' + (added - before) + ' 个标记。');

    const meta = app.planMetaParts({ segments: [one, two, one] });
    check('重复乘车和缺失耗时', meta.lines.length === 3 && meta.parts.includes('换乘 2 次')
      && meta.parts[0] === '耗时未知', meta.lines.join(' → ') + ' · ' + meta.parts.join(' · '));
    app.renderShopRows({ tel: '021-12345678；021-87654321 / 前台转 09' });
    const phones = Array.from(byId('shop-card-rows').querySelectorAll('a'), link => link.getAttribute('href'));
    check('多个电话号码', phones.join(',') === 'tel:02112345678,tel:02187654321',
      '两个独立号码和一条分机说明，共生成 ' + phones.length + ' 个拨号链接。');

    const sent = [];
    let release;
    s.AMap.LineSearch = class {
      search(keyword, done) {
        sent.push(keyword);
        if (sent.length === 1) release = done;
        else done('no_data', {});
      }
    };
    app.render({ origin: a, dest: b, plans: [{ segments: [two, ride('3号线')] }, plan] });
    app.selectPlan(0);
    app.selectPlan(1);
    release('error', {});
    await frame();
    check('切换时停止旧方案查询', sent.join() === '2号线' && s.selectedPlanIndex === 1 && !s.lineLoading,
      '2 号线响应前切到已缓存的方案，旧方案后续发出 ' + (sent.length - 1) + ' 次线路请求。');

    const cache = window.createMetroCache(2);
    cache.set('甲', 1);
    cache.set('乙', 2);
    cache.get('甲');
    cache.set('丙', 3);
    check('缓存达到上限', cache.size === 2 && cache.get('甲') === 1 && cache.get('乙') === undefined,
      '容量为 2 时存入第三项，最近查看的甲应保留，乙应被淘汰。');
  } catch (error) {
    check('自检中断', false, error.message);
  }
  byId('summary').textContent = passed + ' / ' + total + ' 项通过';
  if (passed !== total) byId('summary').className = 'fail';
});
