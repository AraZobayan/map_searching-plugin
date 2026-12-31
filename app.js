/* 沿线找店 —— A→B 公交换乘方案与候选站
 *
 * 数据流：本地选城 → 城市内地址补全（AutoComplete）→ 从补全 tip 取坐标
 *        → AMap.Transfer 规划（policy 最快捷）→ 取回全部方案
 *        → 选定方案 → 加载途经站 → 按需查询周边
 *
 * 约定（见 docs/decisions-metro-poi-map.md）：
 * - 仅在当前页面保留用户选择的出行城市；
 * - 列表不显示价格；店铺详情卡按 D27 显示评分/人均/照片等详情；
 * - 每次新查询先清掉上一次的路线与 marker；
 * - 只做同城规划（D22）。
 */
(function () {
  'use strict';

  var travelTime = window.MetroTravelTime;
  var routeParser = window.createMetroRouteParser(toLngLat, travelTime);
  var walkingPoi = window.createMetroWalkingPoi(routeParser, travelTime);
  var toArrayLike = routeParser.toArrayLike;
  var poiStore = window.createMetroPoiStore(poiStationKey, travelTime.distanceMeters);

  var poiCategories = window.MetroPoiCategories;
  var lineSearch = window.createMetroLineSearch({
    routeParser, getAMap, messageOf,
    onCollect: function () {
      state.debug.viaCollectCalls = (state.debug.viaCollectCalls || 0) + 1;
    },
  });

  var poiSearch = window.createMetroPoiSearch({
    getAMap, toArrayLike, toLngLat, poiCategories, travelTime, walkingPoi,
    poiStationKey, poiStore, messageOf,
    getDebug: function () { return state.debug; },
  });

  var state = {
    AMap: null,
    map: null,
    city: null,
    auto: null,           // 仅调用 search，不绑定高德自带下拉框
    tips: { origin: null, dest: null }, // 用户从下拉列表选中的 tip
    infoWindow: null,
    overlays: [],         // 本次查询画上去的所有覆盖物，便于一次清空
    routeLegs: [],        // 按图例顺序保存选中方案的折线
    focusedLeg: -1,       // -1 显示全程，途经站补齐后重绘时保留选择
    stations: [],         // 当前选中方案经过的站点
    plans: [],            // 高德返回的全部方案
    origin: null,         // 本次查询起点（用于重画）
    dest: null,           // 本次查询终点
    lineStations: {},     // 当前方案的线路名 → 候选站表（备用来源不保证整线站序）
    lineLoading: false,   // 仅等待缺少途经站的乘车段
    extraLineNames: [],   // 查店后可选的段外站，不阻塞周边查询
    extraLineStatus: 'idle',
    planLoadToken: 0,     // 防止快速切换方案时旧请求覆盖新结果
    selectedPlanIndex: -1, // 当前选中的方案下标，-1 表示未选
    busy: false,
    debug: {},            // 调试面板用的统计信息
    routePoints: [],      // 本次画到地图上的所有坐标，用于手动算 bounds
    get rawResult() { return debugPanel.rawResult; },
    get rawJsonText() { return debugPanel.rawJsonText; },
    lineCache: lineSearch.cache,
    lastQuery: null,      // 上次查询的城市/线路/路线上下文，供调试区「测试途经站来源」用
    // ---- 查周边（POI）----
    poiActive: false,     // 是否已进入「查周边」阶段（补充段外站点）
    poiDrawerOpen: false, // 「查周边」抽屉是否展开（入口在结果面板顶部常驻）
    poiView: 'filters',   // filters 初次筛选，results 查看结果，edit 查看已有结果的条件
    poiLoading: false,    // 正在查周边
    poiCategory: poiCategories.items[0].name,
    poiRadius: 800,       // 直线半径（米）
    poiWalking: true,
    get poiWalkLegs() { return poiSearch.walkLegs; },
    poiStations: [],      // 整条线的全部站点（POI 阶段）
    get poiQueried() { return poiSearch.queried; },
    get poiFailures() { return poiSearch.failures; },
    get poiShops() { return poiStore.shops; },
    get poiCache() { return poiSearch.cache; },
    poiKeyStations: [],   // 本次自动查询的关键站
    poiOverlays: [],      // 店铺 marker
    poiLineOverlays: [],  // 查周边时新增的段外站点标记
    get poiQueryToken() { return poiSearch.token; },
    get shopCardShop() { return shopCard.current; },
  };

  var els = {};
  var placePicker;
  var savedTips = null;
  var statusTimer;
  var debugPanel = window.createMetroDebugPanel({
    els, routeParser, lineSearch, messageOf,
    describeMapCenterElement: function () { return describeMapCenterElement(); },
    getContext: function () {
      var { debug, selectedPlanIndex, plans, poiDrawerOpen, AMap, lineLoading, lastQuery } = state;
      return { debug, selectedPlanIndex, plans, poiDrawerOpen, AMap, lineLoading, lastQuery };
    },
  });
  var { updateDebug, describePoint } = debugPanel;

  var shopCard = window.createMetroShopCard({
    els, getAMap, travelTime, formatDistance, destinationName, journeySummary, walkMatchText,
    getDestination: function () { return state.dest; },
    findStation: function (key) {
      return state.stations.find(function (item) { return item.key === key; });
    },
    getCity: function () {
      return (state.lastQuery && (state.lastQuery.cityName || state.lastQuery.city)) || '';
    },
    getShop: function (id) { return state.poiShops[id]; },
    onDetails: function (fields) {
      state.debug.detailFields = fields;
      updateDebug();
    },
  });

  var renderer = window.createMetroMapRenderer({
    state, els, routeParser, poiCategories, poiStationKey, buildStations, shopCard,
    escapeHtml, messageOf, updateDebug, describePoint,
  });
  var { clearOverlays, drawRoutes, endpointMarker, drawStationMarkers, openStationInfo,
    drawExtraStationMarkers, renderPoiMarkers, clearShopMarkers, removeOverlayList,
    fitOverlays, safeZoom, ensureMapInteractive, describeMapCenterElement, focusStation,
    drawEndpointsOnly, resetPlanDrawState, drawSelectedPlan, setupMapControls } = renderer;

  var resultPanel = window.createMetroResultPanel({
    state, els, routeParser, poiCategories, poiSearch, poiStationKey, applyShopTimes,
    destinationName, walkMatchText, shopTimeText, escapeHtml, formatDistance, updateDebug,
    focusStation, focusShop: renderer.focusShop, selectPlan, loadPoiForStationByKey, loadExtraStations,
    resetPoiResults, runPoiForKeys, runPoiQueryForStations,
  });
  var { renderPoiCategories, renderPoiList, renderPoiPlaceholder, renderPoiPanel,
    setPoiView, showPoiNotice, clearPoiNotice, planMetaParts, renderPlanList,
    renderStationList, updateSummary, setResultView, hideResult } = resultPanel;

  // ---------------------------------------------------------------- 小工具

  function getAMap() { return state.AMap; }

  function $(id) { return document.getElementById(id); }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function userError(message) {
    var err = new Error(message);
    err.userFacing = true;
    return err;
  }

  function messageOf(err) {
    return (err && err.message) || String(err);
  }

  function setStatus(text, duration) {
    if (!els.status) return;
    clearTimeout(statusTimer);
    if (!text) {
      els.status.hidden = true;
      els.status.textContent = '';
      return;
    }
    els.status.hidden = false;
    els.status.textContent = text;
    if (duration) statusTimer = setTimeout(function () { setStatus(''); }, duration);
  }

  function showNotice(text) {
    els.notice.hidden = false;
    els.notice.textContent = text;
  }

  function clearNotice() {
    els.notice.hidden = true;
    els.notice.textContent = '';
  }

  function failMap(message) {
    setStatus('');
    els.errorText.textContent = offline() ? '网络已断开，请联网后重新加载。' : String(message);
    els.error.classList.add('show');
  }

  function offline() {
    return window.navigator && window.navigator.onLine === false;
  }

  function formatDistance(meters) {
    var m = Number(meters) || 0;
    if (m >= 1000) return (m / 1000).toFixed(1) + ' 公里';
    return Math.round(m) + ' 米';
  }

  // 高德返回的坐标可能是 LngLat、[lng, lat]、"lng,lat" 字符串或 {lng, lat}
  function toLngLat(loc) {
    var AMap = state.AMap;
    if (!loc || !AMap) return null;
    if (loc instanceof AMap.LngLat) return loc;
    if (typeof loc === 'string') {
      var parts = loc.split(',');
      if (parts.length === 2 && isFinite(Number(parts[0])) && isFinite(Number(parts[1]))) {
        return new AMap.LngLat(Number(parts[0]), Number(parts[1]));
      }
      return null;
    }
    if (Array.isArray(loc) && loc.length >= 2) {
      var lng = Number(loc[0]);
      var lat = Number(loc[1]);
      if (isFinite(lng) && isFinite(lat)) return new AMap.LngLat(lng, lat);
      return null;
    }
    if (typeof loc.getLng === 'function' && typeof loc.getLat === 'function') {
      return new AMap.LngLat(loc.getLng(), loc.getLat());
    }
    if (typeof loc.lng === 'number' && typeof loc.lat === 'number') {
      return new AMap.LngLat(loc.lng, loc.lat);
    }
    return null;
  }

  // ------------------------------------------------------------ 城市信息

  // 从补全结果的 district（如「广东省深圳市南山区」「北京市朝阳区」）里取城市名
  function cityNameFromDistrict(district) {
    var text = String(district || '').trim();
    if (!text) return '';
    // 省 / 自治区 / 特别行政区 之后的那一段才是城市
    var match = text.match(/(?:省|自治区|特别行政区)([^省市州盟]+[市州盟])/);
    if (match) return match[1];
    match = text.match(/^([^省市州盟]+[市州盟])/);
    if (match) return match[1];
    return '';
  }

  // 城市参数候选：城市名优先，adcode 兜底。两者都来自 tip，不写死任何城市。
  function cityFromTip(tip) {
    if (!tip) return null;
    var name = cityNameFromDistrict(tip.district);
    var adcode = tip.adcode ? String(tip.adcode) : '';
    var candidates = [];
    if (name) candidates.push(name);
    if (adcode && candidates.indexOf(adcode) < 0) candidates.push(adcode);
    if (!candidates.length) return null;
    return { candidates: candidates, label: name || adcode, name: name, adcode: adcode };
  }

  // ------------------------------------------------------------ 地址解析

  // 三个主查询接口都可能不回调。只让第一次完成的结果进入后续步骤。
  function requestWithTimeout(label, start) {
    var timer;
    return new Promise(function (resolve, reject) {
      timer = setTimeout(function () {
        reject(userError(label + '超时，请检查网络后重新查询。'));
      }, 10000);
      start(function (status, result) {
        resolve({ status: status, result: result });
      });
    }).finally(function () { clearTimeout(timer); });
  }

  async function searchTips(keyword) {
    if (offline()) throw userError('当前离线，请联网后重试。');
    var response = await requestWithTimeout('地址补全', function (done) {
      state.auto.search(keyword, done);
    });
    var result = response.result;
    if (response.status === 'error') {
      var info = (result && (result.info || result)) || '高德服务没有返回原因';
      throw userError('地址补全失败：' + info);
    }
    if (response.status !== 'complete' || !result || !result.tips) return [];
    return result.tips.filter(function (tip) {
      return tip && tip.name && window.MetroCityPicker.matchesCity(state.city, tip) &&
        (toLngLat(tip.location) || (typeof tip.id === 'string' && tip.id.trim()));
    });
  }

  // 按用户选中的编号补坐标，避免同名车站和出入口被替换。
  async function lookupLocation(tip) {
    var search = new state.AMap.PlaceSearch({ extensions: 'base' });
    var response = await requestWithTimeout('地点坐标查询', function (done) {
      search.getDetails(tip.id, done);
    });
    var result = response.result;
    var pois = response.status === 'complete' && result && result.poiList && result.poiList.pois;
    var poi = pois && pois.find(function (item) { return item.id === tip.id; });
    var location = poi && toLngLat(poi.location);
    if (!location) {
      throw userError('无法取得「' + tip.name + '」的坐标，请重试或重新选择地点。');
    }
    return location;
  }

  async function placeFromTip(tip) {
    var city = state.city;
    var ll = toLngLat(tip.location) || await lookupLocation(tip);
    return {
      name: tip.name, lng: ll.getLng(), lat: ll.getLat(),
      city: { name: city.fullName, candidates: [city.fullName, city.code] },
    };
  }

  // ------------------------------------------------------------ 换乘规划

  function noPlanError() {
    return userError('高德没有返回公交/地铁方案。可能是起终点太近（步行就能到）、其中一端附近没有公交站，或该城市暂不支持公交换乘规划。');
  }

  function runTransfer(origin, dest) {
    var AMap = state.AMap;
    if (!AMap.Transfer) {
      return Promise.reject(userError('公交换乘插件没加载成功，请刷新页面重试。'));
    }
    // Transfer 只接受一个 city，按城市名、行政区划码的顺序尝试。
    var candidates = [];
    origin.city.candidates.concat(dest.city.candidates).forEach(function (city) {
      if (candidates.indexOf(city) < 0) candidates.push(city);
    });
    var policy = AMap.TransferPolicy ? AMap.TransferPolicy.LEAST_TIME : 0; // 最快捷

    var index = 0;
    async function attempt() {
      var city = candidates[index];
      var transfer = new AMap.Transfer({
        city: city,
        policy: policy,
        nightflag: false,
        extensions: 'all',
      });
      var response = await requestWithTimeout('公交换乘规划', function (done) {
        transfer.search(
          new AMap.LngLat(origin.lng, origin.lat),
          new AMap.LngLat(dest.lng, dest.lat),
          done
        );
      });
      var status = response.status;
      var result = response.result;
      var plans = (status === 'complete' && result && result.plans) || [];
      if (plans.length) return { plans: plans, city: city, raw: result };
      if (status === 'no_data' || status === 'complete') throw noPlanError();
      // 城市参数可能不被接受：换下一个候选再试一次
      if (status === 'error' && index < candidates.length - 1) {
        index += 1;
        return attempt();
      }
      var info = (result && (result.info || result)) || '高德服务没有返回原因';
      throw userError('公交换乘规划失败：' + info + '。换个更具体的起终点试试。');
    }
    return attempt();
  }

  function computeStationToB(plan, stations) {
    return travelTime.stationTimes(routeParser.buildSegmentTimeline(plan), stations || []);
  }

  // 同时估算直达步行与经站通勤，让所有店铺按相同口径排序。
  function applyShopTimes() {
    var shops = Object.values(state.poiShops);
    if (!shops.length) {
      state.debug.timeEstimate = null;
      return shops;
    }
    var plan = state.plans[state.selectedPlanIndex];
    var routeStations = state.stations || [];
    var routeKeys = {};
    routeStations.forEach(function (station) {
      routeKeys[station.key || routeParser.stationKeys(station)[0]] = true;
    });
    var estimate = computeStationToB(plan, routeStations);
    var totals = [];
    var externalShopKeys = {};

    shops.forEach(function (shop) {
      var options = shop.stationOptions ? Object.values(shop.stationOptions) : [shop];
      if (shop.walkMatch) options = options.concat(shop.walkMatch.options);
      var directDistance = state.dest && travelTime.distanceMeters(
        [shop.lng, shop.lat], [state.dest.lng, state.dest.lat]);
      Object.assign(shop, travelTime.shopCommute(options, routeKeys, estimate.map, directDistance));
      if (shop.toBMinutes !== null) totals.push(shop.toBMinutes);
      if (!shop.inPlanSegment && shop.stationKey) externalShopKeys[shop.stationKey] = true;
    });

    var outsideStations = 0;
    if (state.poiActive && state.poiStations.length) {
      state.poiStations.forEach(function (station) {
        var key = station.key || routeParser.stationKeys(station)[0];
        // 只统计用户真正加载过的段外站，不把整条线未查的站都算进来
        if (!routeKeys[key] && state.poiQueried[key]) outsideStations += 1;
      });
    }
    outsideStations = Math.max(outsideStations, Object.keys(externalShopKeys).length);

    state.debug.timeEstimate = {
      planMinutes: estimate.totalSeconds === null ? null : Math.round(estimate.totalSeconds / 60),
      estimatedStations: Object.keys(estimate.map).length,
      outsideStations: outsideStations,
      minTotal: totals.length ? Math.min.apply(null, totals) : null,
      maxTotal: totals.length ? Math.max.apply(null, totals) : null,
    };
    return shops;
  }

  function buildStations(plans, lineStations) {
    return routeParser.buildStations(plans, lineStations, state.debug);
  }

  function resetDebug() {
    state.debug = debugPanel.createDebugState();
    state.routePoints = [];
  }

  function clearResult() {
    savedTips = null;
    if (els.tripSummary) {
      els.tripSummary.hidden = true;
      els.tripForm.hidden = false;
      els.cancelEdit.hidden = true;
    }
    clearOverlays();
    state.stations = [];
    state.plans = [];
    state.origin = null;
    state.dest = null;
    state.selectedPlanIndex = -1;
    state.planLoadToken += 1;
    state.lineStations = {};
    state.lineLoading = false;
    debugPanel.setRawResult(null);
    resetDebug();
    resetPoiState();
    hideResult();
  }

  // ------------------------------------------------------------ 站点周边 POI

  function poiStationKey(station) {
    if (!station) return '';
    return station.key || routeParser.stationKeys(station)[0];
  }

  function buildPoiStationUniverse() {
    return routeParser.buildPoiStations(state.plans[state.selectedPlanIndex], state.lineStations, state.stations);
  }

  function selectKeyStations() {
    return poiSearch.selectKeyStations(state.stations);
  }

  function refreshPoiStations() {
    state.poiStations = buildPoiStationUniverse();
    drawExtraStationMarkers();
    renderStationList();
  }

  function ensurePoiStage() {
    if (state.poiActive) return;
    state.poiActive = true;
    state.extraLineNames = routeParser.planLineNames(state.plans[state.selectedPlanIndex])
      .filter(function (name) { return !state.lineStations[name]; });
    refreshPoiStations();
    renderPoiPanel();
  }

  // 只补灰色段外站。加载期间仍可查店，不能重画经过段或改变已选视野。
  async function loadExtraStations() {
    if (!state.poiActive || !state.extraLineNames.length || state.extraLineStatus === 'loading' || offline()) return;
    var token = state.planLoadToken;
    function isCurrent() { return token === state.planLoadToken && state.poiActive; }
    state.extraLineStatus = 'loading';
    renderStationList();
    try {
      var lines = await loadPlanLines(state.plans[state.selectedPlanIndex], state.extraLineNames, isCurrent);
      if (!isCurrent()) return;
      Object.assign(state.lineStations, lines);
      state.debug.lineSearch = Object.values(state.lineStations);
      state.extraLineNames = state.extraLineNames.filter(function (name) {
        return !lines[name] || lines[name].status !== 'hit';
      });
    } catch (err) {
      if (!isCurrent()) return;
      state.debug.drawErrors.push('加载段外站失败：' + messageOf(err));
    }
    state.extraLineStatus = state.extraLineNames.length ? 'failed' : 'idle';
    refreshPoiStations();
    updateDebug();
  }

  function destinationName() {
    return (state.dest && state.dest.name) || '目的地';
  }

  function journeySummary(journey, stationName) {
    if (journey.toBMinutes == null) return '时间估算缺失';
    var mode = journey.mode === 'direct' ? '直接步行' : '经' + stationName;
    return mode + '约 ' + journey.toBMinutes + ' 分钟';
  }

  function shopTimeText(shop) {
    return '到' + destinationName() + ' · ' + journeySummary(shop, shop.commuteStationName);
  }

  function walkMatchText(match) {
    return match.label + ' · 距路线约 ' + formatDistance(match.distance);
  }

  // 筛选条件变了：保留段外站点，清掉旧店铺结果与已查标记，等用户重新查询
  function resetPoiResults() {
    poiSearch.reset();
    setPoiView('filters');
    clearPoiNotice();
    setStatus('');
    shopCard.closeShopCard();
    clearShopMarkers();
    state.poiKeyStations = [];
    state.poiLoading = false;
    renderPoiList();
    renderPoiPanel();
    renderStationList();
    updateDebug();
  }

  function resetPoiState() {
    poiSearch.reset();
    setPoiView('filters');
    clearPoiNotice();
    clearShopMarkers();
    removeOverlayList(state.poiLineOverlays);
    state.poiLineOverlays = [];
    state.poiActive = false;
    state.extraLineNames = [];
    state.extraLineStatus = 'idle';
    state.poiDrawerOpen = false;
    state.poiLoading = false;
    shopCard.closeShopCard();
    state.poiStations = [];
    state.poiKeyStations = [];
    if (state.debug) {
      state.debug.poiFullLineStations = 0;
      state.debug.timeEstimate = null;
    }
    renderPoiList();
    renderPoiPanel();
  }

  // 仅主查询传入步行段。加载单站和重试只处理传入的查询目标。
  async function runPoiQueryForStations(targets, walkLegs, focusTarget) {
    if (state.poiLoading || offline()) return;
    if (poiSearch.paused && poiSearch.paused.targets !== targets) {
      setResultView('poi');
      setPoiView('results');
      return;
    }
    if (state.selectedPlanIndex < 0) return;
    var category = state.poiCategory;
    if (!targets.length && !(walkLegs && walkLegs.length)) {
      showPoiNotice('没有可查询的站点。');
      return;
    }
    if (state.lineLoading) {
      showPoiNotice('线路站点还在加载，稍后再试。');
      return;
    }
    // 从站点列表点“加载此站”也需要切到周边结果。
    if (!state.poiDrawerOpen) setResultView('poi');
    ensurePoiStage();
    var token = poiSearch.begin(walkLegs);
    clearPoiNotice();
    state.poiLoading = true;
    var radius = state.poiRadius;
    var city = (state.lastQuery && state.lastQuery.city) || '';
    renderPoiPanel();
    if (!Object.keys(state.poiShops).length) renderPoiPlaceholder();
    setStatus('正在查询周边…');
    try {
      await poiSearch.query({
        token, targets, walkLegs, stations: state.poiStations, category, radius, city,
        onWalking: function () { setStatus('正在补查步行沿途…'); },
      });
      if (token !== state.poiQueryToken) return;
      state.poiLoading = false;
      renderPoiMarkers();
      setPoiView('results');
      renderPoiList();
      if (els.poiResults) els.poiResults.scrollTop = 0;
      renderPoiPanel();
      renderStationList();
      if (focusTarget && !poiSearch.paused) focusStation(focusTarget, false);
      else fitOverlays('poi-shops');
      var failures = Array.from(state.poiFailures.values());
      if (poiSearch.paused) {
        poiSearch.paused.focusTarget = focusTarget;
        showPoiNotice('查询已暂停，已保留 ' + state.debug.poiShopCount + ' 家店。联网后可继续。');
        setStatus('');
      } else if (failures.length) {
        var names = failures.map(function (failure) { return failure.target.name; });
        var hasWalkFailure = failures.some(function (failure) { return failure.target.walkRadius; });
        var reasons = new Set(failures.map(function (failure) { return failure.reason; }));
        showPoiNotice(names.join('、') + ' 查询失败（' + Array.from(reasons).join('、') + '）。', failures.length, hasWalkFailure);
        setStatus('已取得 ' + state.debug.poiShopCount + ' 家店，' + failures.length + ' 项查询失败。', 3500);
      } else {
        setStatus('周边查询完成：共 ' + state.debug.poiShopCount + ' 家店。', 2200);
      }
    } catch (err) {
      if (token !== state.poiQueryToken) return;
      state.poiLoading = false;
      state.debug.poiErrors.push(messageOf(err));
      renderPoiPanel();
      setStatus('');
      showPoiNotice('周边查询失败：' + messageOf(err));
    }
  }

  function runPoiForKeys() {
    var keyStations = selectKeyStations();
    state.poiKeyStations = keyStations;
    var walkLegs = state.poiWalking ? walkingPoi.buildLegs(state.plans[state.selectedPlanIndex], state.stations) : [];
    return runPoiQueryForStations(keyStations, walkLegs);
  }

  function loadPoiForStationByKey(key) {
    var station = state.poiStations.filter(function (item) {
      return poiStationKey(item) === key;
    })[0];
    if (!station) return;
    var outside = !state.stations.some(function (item) { return poiStationKey(item) === key; });
    return runPoiQueryForStations([station], undefined, outside ? station : null);
  }

  // 方案初选、途经站加载成功和失败时都使用同一套绘制流程。
  function refreshPlan(plan, reason, error) {
    clearOverlays();
    resetPlanDrawState();
    if (error) state.debug.drawErrors.push('加载途经站失败：' + messageOf(error));
    drawSelectedPlan(plan);
    renderPlanList();
    renderStationList();
    updateSummary();
    renderPoiPanel();
    updateDebug();
    fitOverlays(reason);
  }

  function loadPlanLines(plan, names, isCurrent) {
    var query = state.lastQuery || {};
    var context = lineSearch.buildRouteContext([plan]);
    return lineSearch.loadAllLineStations(query.city || '', query.cityName || '', names, context, isCurrent);
  }

  // 方案中已有完整站序时，第一次绘制就能查店。
  function selectPlan(index) {
    if (index < 0 || index >= state.plans.length) return;
    if (state.selectedPlanIndex === index) {
      setResultView('compact');
      return;
    }
    var plan = state.plans[index];
    var lineNames = routeParser.planLineNames(plan, { missingOnly: true });
    var token = ++state.planLoadToken;
    state.focusedLeg = -1;
    state.selectedPlanIndex = index;
    state.debug.selectedPlanIndex = index;
    state.lineLoading = lineNames.length > 0;
    state.lineStations = {};
    state.debug.lineSearch = [];
    resetPoiState(); // 切换方案：清掉上一方案的段外站点与店铺
    // 只在选定方案时自动收起，异步补齐途经站时尊重用户当前的选择。
    var compact = window.matchMedia && window.matchMedia('(max-width: 659px), (max-height: 480px)').matches;
    setResultView(compact ? 'compact' : 'route');

    refreshPlan(plan, 'select-start');
    setStatus(state.lineLoading ? '正在加载途经站…' : '');
    if (!state.lineLoading) return;

    function isCurrent() { return token === state.planLoadToken && state.selectedPlanIndex === index; }
    loadPlanLines(plan, lineNames, isCurrent).then(function (lineStations) {
      if (!isCurrent()) return;
      state.lineStations = lineStations || {};
      state.debug.lineSearch = Object.values(state.lineStations);
      state.lineLoading = false;
      refreshPlan(plan, 'select-line');
      setStatus('');
    }).catch(function (err) {
      if (!isCurrent()) return;
      state.lineLoading = false;
      state.lineStations = {};
      refreshPlan(plan, 'select-line-error', err);
      setStatus('部分途经站加载失败，已保留可用站点。', 3500);
    });
  }

  // ------------------------------------------------------------ 主流程

  function showTripSummary() {
    if (!els.tripSummary || !state.origin || !state.dest) return;
    els.tripOrigin.textContent = state.origin.name;
    els.tripDest.textContent = state.dest.name;
    els.tripSummary.setAttribute('aria-label', '修改路线，从' + state.origin.name + '到' + state.dest.name);
    els.tripForm.hidden = true;
    els.cancelEdit.hidden = true;
    els.tripSummary.hidden = false;
  }

  function editTrip() {
    // 保留原始候选（含编号和坐标）。同名地点不能只靠输入框文字恢复。
    savedTips = { origin: state.tips.origin, dest: state.tips.dest };
    els.tripSummary.hidden = true;
    els.cancelEdit.hidden = false;
    els.tripForm.hidden = false;
    state.map.resize();
    els.cityChange.focus({ preventScroll: true });
  }

  function cancelTripEdit() {
    if (!savedTips) return;
    placePicker.reset(savedTips);
    savedTips = null;
    showTripSummary();
    state.map.resize();
    els.tripSummary.focus({ preventScroll: true });
  }

  function render(data) {
    state.plans = data.plans;
    state.origin = data.origin;
    state.dest = data.dest;
    state.selectedPlanIndex = -1;
    state.debug.selectedPlanIndex = -1;
    state.planLoadToken += 1; // 取消上一次方案还没回来的线路请求
    state.lineStations = {};
    state.lineLoading = false;
    clearOverlays();
    resetPlanDrawState();
    resetPoiState();
    debugPanel.setRawResult(data.raw || null);
    state.debug.planCount = data.plans.length;
    state.debug.lineSearchSupported = state.AMap ? typeof state.AMap.LineSearch : 'no-AMap';
    state.debug.lineSearch = [];

    renderPlanList();
    renderStationList();
    updateSummary();
    updateDebug();
    els.result.hidden = false;
    // 在调整路线视野前先让地图获得顶部表单腾出的空间。
    setStatus('');
    showTripSummary();

    if (data.plans.length === 1) {
      // 单方案：自动选中并画经过段（途经站异步补上）
      selectPlan(0);
    } else {
      // 未选中：只画起终点；每次查询都重新对准视野（第二次查询也要移动地图）
      setResultView('route');
      drawEndpointsOnly();
      updateSummary();
      updateDebug();
      fitOverlays('query');
    }
  }

  function endpointsReady() {
    return state.city && ['origin', 'dest'].every(function (key) {
      var tip = state.tips[key];
      var input = key === 'origin' ? els.originInput : els.destInput;
      return tip && tip.name === input.value && window.MetroCityPicker.matchesCity(state.city, tip);
    });
  }

  function updateSearchButton() {
    els.searchBtn.disabled = state.busy || !endpointsReady();
  }

  function setBusy(busy) {
    state.busy = busy;
    if (els.cityChange) els.cityChange.disabled = busy;
    els.originInput.disabled = els.destInput.disabled = busy;
    updateSearchButton();
    els.searchBtn.textContent = busy ? '查询中…' : '查询换乘方案';
  }

  function doSearch() {
    if (state.busy || offline() || !endpointsReady()) return;
    clearNotice();
    if (placePicker) placePicker.close();
    clearResult(); // 每次新查询先清掉上一次的路线和 marker
    setBusy(true);
    setStatus('正在解析起点和终点…');

    Promise.all([placeFromTip(state.tips.origin), placeFromTip(state.tips.dest)])
      .then(function (places) {
        var origin = places[0];
        var dest = places[1];
        setStatus('正在规划公交换乘方案…');
        return runTransfer(origin, dest).then(function (result) {
          var lineNames = routeParser.collectPlanLineNames(result.plans);
          // 选择方案时再查询途经站，此处只记录诊断上下文
          state.lastQuery = {
            city: result.city,
            cityName: origin.city.name || '',
            lineName: lineNames[0] || '',
            context: lineSearch.buildRouteContext(result.plans),
          };
          return { origin: origin, dest: dest, plans: result.plans, raw: result.raw };
        });
      })
      .then(render)
      .catch(function (err) {
        setStatus('');
        showNotice(messageOf(err));
        if (!err || !err.userFacing) console.error(err);
      })
      .finally(function () {
        setBusy(false);
      });
  }

  // ------------------------------------------------------------ 初始化

  function setupAutoComplete() {
    var AutoComplete = state.AMap.AutoComplete || state.AMap.Autocomplete;
    if (!AutoComplete) {
      showNotice('地址补全插件未加载，请刷新页面重试。');
      return;
    }
    state.auto = new AutoComplete({ city: state.city.code, citylimit: true });
    els.originInput.disabled = els.destInput.disabled = false;
    updateSearchButton();
  }

  function bindEvents() {
    var reloadMap = $('reload-map');
    if (reloadMap) reloadMap.addEventListener('click', function () { window.location.reload(); });
    renderer.bindEvents();
    resultPanel.bindEvents();
    shopCard.bindEvents();
    if (els.tripSummary) {
      els.tripSummary.addEventListener('click', editTrip);
      els.cancelEdit.addEventListener('click', cancelTripEdit);
    }
    els.searchBtn.addEventListener('click', doSearch);
    if ($('place-menu')) {
      placePicker = window.createMetroPlacePicker({
        inputs: { origin: els.originInput, dest: els.destInput },
        tips: state.tips, menu: $('place-menu'), list: $('place-options'),
        message: $('place-message'), retry: $('place-retry'), search: searchTips,
        onChange: function () {
          clearNotice();
          updateSearchButton();
        },
      });
    }
    debugPanel.bindEvents();
  }

  function selectCity(city) {
    state.city = city;
    placePicker.reset();
    if (!state.map) {
      loadMap();
      return;
    }
    state.lastQuery = null;
    clearResult();
    clearNotice();
    setStatus('');
    setupAutoComplete();
    state.map.setZoomAndCenter(11, city.center, true);
  }

  function init() {
    Object.assign(els, {
      tripForm: $('trip-form'),
      tripSummary: $('trip-summary'),
      tripOrigin: $('trip-origin'),
      tripDest: $('trip-dest'),
      cancelEdit: $('cancel-edit'),
      cityChange: $('city-change'),
      originInput: $('origin-input'),
      destInput: $('dest-input'),
      searchBtn: $('search-btn'),
      status: $('status'),
      notice: $('notice'),
      result: $('result'),
      resultTitle: $('result-title'),
      resultMeta: $('result-meta'),
      resultSummary: $('result-summary'),
      routePanel: $('route-panel'),
      stationLegend: $('station-legend'),
      routeLegend: $('route-legend'),
      resultBody: $('result-body'),
      resultSize: $('result-size'),
      outsideLegend: $('legend-outside'),
      resultToggle: $('result-toggle'),
      fitBtn: $('fit-btn'),
      fallbackLegend: $('legend-fallback'),
      planList: $('plan-list'),
      stationList: $('station-list'),
      poiPanel: $('poi-panel'),
      poiOpenBtn: $('poi-open-btn'),
      poiFilterToggle: $('poi-filter-toggle'),
      poiFilterSummary: $('poi-filter-summary'),
      poiFilterAction: $('poi-filter-action'),
      poiFilters: $('poi-filters'),
      poiResults: $('poi-results'),
      poiStats: $('poi-stats'),
      poiCategories: $('poi-categories'),
      poiRadius: $('poi-radius'),
      poiWalking: $('poi-walking'),
      poiQueryBtn: $('poi-query-btn'),
      poiNotice: $('poi-notice'),
      poiNoticeText: $('poi-notice-text'),
      poiRetry: $('poi-retry'),
      poiList: $('poi-list'),
      shopCard: $('shop-card'),
      shopPicker: $('shop-picker'),
      shopCardContent: $('shop-card-content'),
      shopCardName: $('shop-card-name'),
      shopCardSub: $('shop-card-sub'),
      shopCardPhotos: $('shop-card-photos'),
      shopCardRows: $('shop-card-rows'),
      shopCardClose: $('shop-card-close'),
      shopCardBackdrop: $('shop-card-backdrop'),
      shopCardCopy: $('shop-card-copy'),
      shopCardCopyAddress: $('shop-card-copy-address'),
      debugPanel: $('debug-panel'),
      debugText: $('debug-text'),
      debugJson: $('debug-json'),
      debugCopy: $('debug-copy'),
      testViaBtn: $('debug-test-via'),
      testViaCopy: $('debug-test-copy'),
      testViaOutput: $('debug-test-output'),
      error: $('error'),
      errorText: $('error-text'),
    });
    resetDebug();
    renderPoiCategories();
    resetPoiState();
    bindEvents();
    if (els.cityChange) window.MetroCityPicker.bind($('city-picker'), els.cityChange, selectCity);
  }

  function loadScript(url, errorText) {
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = url;
      script.onload = resolve;
      script.onerror = function () { reject(userError(errorText)); };
      document.head.appendChild(script);
    });
  }

  async function loadMap() {
    els.cityChange.disabled = true;
    els.originInput.disabled = els.destInput.disabled = els.searchBtn.disabled = true;
    setStatus('正在加载地图…');
    // 三步共享截止时间。在任一步超时后，迟到的事件都不能启动下一步。
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () {
        reject(userError('地图加载超时，请检查网络后重新加载。'));
      }, 15000);
    });
    try {
      if (!window.MAP_CONFIG) {
        await Promise.race([timeout, loadScript('./config.local.js', '地图配置加载失败，请检查网络和 config.local.js。')]);
      }
      var config = window.MAP_CONFIG;
      if (!config || !config.key) throw userError('未找到地图配置，请检查 config.local.js。');
      if (config.serviceHost) {
        var proxy = new URL(config.serviceHost, location.href);
        if (!['https:', 'http:'].includes(proxy.protocol) || proxy.origin !== location.origin) {
          throw userError('地图代理需要使用当前网站下的地址。');
        }
        window._AMapSecurityConfig = { serviceHost: proxy.href };
      } else {
        window._AMapSecurityConfig = { securityJsCode: config.securityJsCode || '' };
      }
      await Promise.race([timeout, loadScript('https://webapi.amap.com/loader.js', '地图加载器下载失败，请检查网络后重试。')]);
      if (!window.AMapLoader) throw userError('地图加载器不可用，请重新加载。');
      var AMap = await Promise.race([timeout, window.AMapLoader.load({
        key: config.key,
        version: '2.0',
        plugins: [
          'AMap.Transfer', 'AMap.Walking', 'AMap.AutoComplete', 'AMap.PlaceSearch',
          'AMap.LineSearch', 'AMap.StationSearch', 'AMap.ToolBar', 'AMap.Scale',
        ],
      })]);
      state.AMap = AMap;
      state.map = new AMap.Map('map', {
        zoom: 11,
        center: state.city.center,
        viewMode: '2D',
        resizeEnable: true,
      });
      window.__map = state.map;
      setupMapControls(AMap);
      setupAutoComplete();
      els.cityChange.disabled = false;
      setStatus('');
    } catch (err) {
      failMap(messageOf(err));
    } finally {
      clearTimeout(timer);
    }
  }

  // 便于在浏览器控制台排查（也供离线单测解析/画线逻辑）
  window.__metroPoiDebug = {
    state: state,
    buildStations: buildStations,
    locateStationIndex: routeParser.locateStationIndex,
    segmentSliceStations: routeParser.segmentSliceStations,
    segmentArcSliceStations: routeParser.segmentArcSliceStations,
    distanceMeters: travelTime.distanceMeters,
    pathCumulative: travelTime.pathCumulative,
    projectPointOnPath: travelTime.projectPointOnPath,
    stationKind: routeParser.stationKind,
    focusStation: focusStation,
    openStationInfo: openStationInfo,
    searchPoisNearStation: poiSearch.searchPoisNearStation,
    ensurePoiForStation: poiSearch.ensurePoiForTarget,
    selectKeyStations: selectKeyStations,
    buildPoiStationUniverse: buildPoiStationUniverse,
    drawFullLineStage: drawExtraStationMarkers,
    ensurePoiStage: ensurePoiStage,
    loadExtraStations: loadExtraStations,
    runPoiQueryForStations: runPoiQueryForStations,
    runPoiForKeys: runPoiForKeys,
    loadPoiForStationByKey: loadPoiForStationByKey,
    renderPoiMarkers: renderPoiMarkers,
    renderPoiList: renderPoiList,
    renderPoiPanel: renderPoiPanel,
    resetPoiState: resetPoiState,
    resetPoiResults: resetPoiResults,
    classifyPoi: poiCategories.classify,
    poiCacheKey: poiSearch.poiCacheKey,
    poiTypeCodes: poiCategories.typeCodes,
    mergePoiShops: poiStore.merge,
    extractPois: poiSearch.extractPois,
    walkMinutesForDistance: travelTime.walkMinutesForDistance,
    buildSegmentTimeline: routeParser.buildSegmentTimeline,
    computeStationToB: computeStationToB,
    applyShopTimes: applyShopTimes,
    shopTimeText: shopTimeText,
    formatPoiCost: shopCard.formatPoiCost,
    openShopCard: shopCard.openShopCard,
    closeShopCard: shopCard.closeShopCard,
    renderShopRows: shopCard.renderShopRows,
    renderShopPhotos: shopCard.renderShopPhotos,
    updateShopCardActions: shopCard.updateShopCardActions,
    cityNameFromDistrict: cityNameFromDistrict,
    cityFromTip: cityFromTip,
    planSegments: routeParser.planSegments,
    segmentMode: routeParser.segmentMode,
    segmentLineName: routeParser.segmentLineName,
    segmentStations: routeParser.segmentStations,
    segmentPathPoints: routeParser.segmentPathPoints,
    planLineNames: routeParser.planLineNames,
    collectPlanLineNames: routeParser.collectPlanLineNames,
    lineNameCandidates: lineSearch.lineNameCandidates,
    lineNameKey: lineSearch.lineNameKey,
    poiHasLine: lineSearch.poiHasLine,
    sortStationsByRoute: routeParser.sortStationsByRoute,
    buildRouteContext: lineSearch.buildRouteContext,
    defaultRouteContext: debugPanel.defaultRouteContext,
    loadLineStations: lineSearch.loadLineStations,
    loadAllLineStations: lineSearch.loadAllLineStations,
    collectViaStations: lineSearch.collectViaStations,
    runLineSearch: lineSearch.runLineSearch,
    runStationSearch: lineSearch.runStationSearch,
    runPlaceKeyword: lineSearch.runPlaceKeyword,
    runPlaceBounds: lineSearch.runPlaceBounds,
    matchedStationsFromItems: lineSearch.matchedStationsFromItems,
    extractItems: lineSearch.extractItems,
    resultKeys: lineSearch.resultKeys,
    firstItemKeys: lineSearch.firstItemKeys,
    firstBuslineKeys: lineSearch.firstBuslineKeys,
    runViaSourceTest: debugPanel.runViaSourceTest,
    getEls: function () { return els; },
    render: render,
    selectPlan: selectPlan,
    renderPlanList: renderPlanList,
    renderStationList: renderStationList,
    updateSummary: updateSummary,
    planMetaParts: planMetaParts,
    clearOverlays: clearOverlays,
    planPaths: routeParser.planPaths,
    normalizePath: routeParser.normalizePath,
    drawRoutes: drawRoutes,
    endpointMarker: endpointMarker,
    drawStationMarkers: drawStationMarkers,
    fitOverlays: fitOverlays,
    safeZoom: safeZoom,
    ensureMapInteractive: ensureMapInteractive,
    describeMapCenterElement: describeMapCenterElement,
    setupMapControls: setupMapControls,
    debugReport: debugPanel.debugReport,
    safeJson: debugPanel.safeJson,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
