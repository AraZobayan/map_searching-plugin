/* 沿线找店 —— A→B 公交换乘方案与候选站
 *
 * 数据流：本地选城 → 城市内地址补全（AutoComplete）→ 从补全 tip 取坐标
 *        → AMap.Transfer 规划（policy 最快捷）→ 取回全部方案
 *        → 合并所有方案的地铁/公交站点并去重 → 画路线 + 站点 marker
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

  // 按行程顺序配色，同一方案内的两段步行也要能区分。
  var ROUTE_COLORS = ['#2563eb', '#ea580c', '#059669', '#7c3aed', '#be185d', '#0891b2',
    '#a16207', '#4338ca', '#4d7c0f', '#b91c1c', '#0f766e', '#9333ea'];
  // setFitView 的留白：上、右、下、左
  var FIT_PADDING = [40, 60, 40, 40];
  var ROLE_LABEL = { transfer: '换乘站', stop: '上下车站', via: '途经站' };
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
    autos: {},            // 每个输入框一个 AutoComplete 实例（用于程序化补全）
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
    lineLoading: false,   // 选中方案后正在加载线路站序列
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
  var debugPanel = window.createMetroDebugPanel({
    els, routeParser, lineSearch, messageOf, describeMapCenterElement,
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

  function setStatus(text) {
    if (!els.status) return;
    if (!text) {
      els.status.hidden = true;
      els.status.textContent = '';
      return;
    }
    els.status.hidden = false;
    els.status.textContent = text;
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
    els.errorText.textContent = String(message);
    els.error.classList.add('show');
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

  function sameCity(a, b) {
    if (a.city.name && b.city.name) return a.city.name === b.city.name;
    if (a.city.adcode && b.city.adcode) return a.city.adcode.slice(0, 4) === b.city.adcode.slice(0, 4);
    return true; // 城市信息不足时不拦，交给 Transfer 自己判断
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

  async function searchTips(key, keyword) {
    var auto = state.autos[key];
    if (!auto) throw userError('地址补全插件没加载成功，请刷新页面重试。');
    var response = await requestWithTimeout('地址补全', function (done) {
      auto.search(keyword, done);
    });
    var result = response.result;
    if (response.status === 'complete' && result && result.tips && result.tips.length) return result.tips;
    if (response.status === 'error') {
      var info = (result && (result.info || result)) || '高德服务没有返回原因';
      throw userError('地址补全失败：' + info + '。检查网络后重试。');
    }
    return [];
  }

  async function lookupPoi(keyword, city) {
    var AMap = state.AMap;
    if (!AMap.PlaceSearch) throw userError('地点搜索插件没加载成功，请刷新页面重试。');
    var placeSearch = new AMap.PlaceSearch({
      city: state.city ? state.city.code : city.candidates[0],
      citylimit: true,
      pageSize: 1,
      extensions: 'base',
    });
    var response = await requestWithTimeout('地点坐标查询', function (done) {
      placeSearch.search(keyword, done);
    });
    var result = response.result;
    var pois = response.status === 'complete' && result && result.poiList && result.poiList.pois;
    var poi = pois && pois[0];
    var ll = poi && toLngLat(poi.location);
    if (!ll) {
      throw userError('无法解析「' + keyword + '」的坐标，请从补全下拉列表里重新选一个具体地点。');
    }
    return { name: poi.name || keyword, lng: ll.getLng(), lat: ll.getLat() };
  }

  // tip → 起终点（名称、坐标、城市参数）
  function placeFromTip(tip) {
    var city = cityFromTip(tip);
    if (state.city) {
      if (!window.MetroCityPicker.matchesCity(state.city, tip)) {
        return Promise.reject(userError('请选择' + state.city.name + '内的地点，或先切换城市。'));
      }
      city = {
        name: state.city.fullName, label: state.city.name, adcode: state.city.code,
        candidates: [state.city.fullName, state.city.code],
      };
    }
    if (!city) {
      return Promise.reject(userError('补全结果里没有城市信息（adcode / district 都为空），请从下拉列表里重新选一个具体地点。'));
    }
    var ll = toLngLat(tip.location);
    if (ll) {
      return Promise.resolve({ name: tip.name, lng: ll.getLng(), lat: ll.getLat(), city: city });
    }
    // 有些 tip 不带坐标，用 PlaceSearch 补一次
    return lookupPoi(tip.name, city).then(function (poi) {
      return { name: poi.name || tip.name, lng: poi.lng, lat: poi.lat, city: city };
    });
  }

  function resolvePlace(key) {
    var input = key === 'origin' ? els.originInput : els.destInput;
    var label = key === 'origin' ? '起点' : '终点';
    var text = (input.value || '').trim();
    if (!text) return Promise.reject(userError('请先填写' + label + '。'));

    var tip = state.tips[key];
    if (tip && tip.name !== text) {
      // 用户改了输入框内容，之前选中的 tip 作废
      tip = state.tips[key] = null;
    }
    if (tip) return placeFromTip(tip);

    // 用户没从下拉列表里选、直接点了查询：自己跑一次补全，取第一条
    return searchTips(key, text).then(function (tips) {
      if (!tips.length) {
        throw userError('地址补全没有结果：找不到「' + text + '」。换一个更具体的名称试试，比如加上城市名或「地铁站」。');
      }
      var usable = tips.find(function (item) {
        return state.city ? window.MetroCityPicker.matchesCity(state.city, item) : cityFromTip(item);
      }) || tips[0];
      return placeFromTip(usable);
    });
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

  // ------------------------------------------------------------ 地图绘制

  function clearOverlays() {
    if (state.map && state.overlays.length) state.map.remove(state.overlays);
    state.overlays = [];
    state.routeLegs = [];
    if (els.routeLegend) {
      els.routeLegend.hidden = true;
      els.routeLegend.innerHTML = '';
    }
    if (state.infoWindow) {
      try {
        state.infoWindow.close();
      } catch (err) {
        // 没打开过时部分版本会报错，忽略即可
      }
    }
  }

  function resetDebug() {
    state.debug = debugPanel.createDebugState();
    state.routePoints = [];
  }

  function clearResult() {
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

  function focusRouteLeg(index) {
    state.focusedLeg = index;
    state.routeLegs.forEach(function (leg, i) {
      if (index < 0 || i === index) leg.polyline.show();
      else leg.polyline.hide();
    });
    if (!els.routeLegend) return;
    els.routeLegend.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-pressed', String(Number(button.dataset.leg) === index));
    });
  }

  function renderRouteLegend() {
    if (!els.routeLegend || !state.routeLegs.length) return;
    var all = state.routeLegs.length > 1
      ? '<button type="button" data-leg="-1" aria-pressed="true">全程</button>' : '';
    els.routeLegend.innerHTML = all + state.routeLegs.map(function (leg, index) {
      var label = escapeHtml(leg.label);
      var sample = '<i aria-hidden="true" style="border-color:' + leg.color +
        ';border-top-style:' + (leg.walking ? 'dashed' : 'solid') + '"></i>';
      var content = sample + '<span>' + label + '</span>';
      if (!all) return '<span class="route-only">' + content + '</span>';
      return '<button type="button" data-leg="' + index + '" aria-pressed="false" ' +
        'aria-label="第' + (index + 1) + '段，' + label + '">' + content + '</button>';
    }).join('<span aria-hidden="true">→</span>');
    els.routeLegend.hidden = false;
    if (state.focusedLeg >= 0) focusRouteLeg(state.routeLegs[state.focusedLeg] ? state.focusedLeg : -1);
  }

  function drawRoutes(plans, origin, dest) {
    var AMap = state.AMap;
    state.debug.planPathCounts = [];
    plans.forEach(function (plan, planIndex) {
      var isFirst = planIndex === 0;
      var items = [];
      try {
        items = routeParser.planLegs(plan);
      } catch (err) {
        state.debug.drawErrors.push('方案 ' + (planIndex + 1) + ' 取折线失败：' + messageOf(err));
      }

      if (!items.length) {
        // 整条方案一段 path 都没有：用跨段串联的站点坐标兜底
        var stopsPath = routeParser.planStopsPath(plan);
        if (stopsPath.length > 1) {
          items.push({ points: stopsPath });
          state.debug.usedStopsFallback = true;
        }
      }
      if (!items.length && isFirst && origin && dest) {
        // 最后兜底：起终点直线，必须画成虚线并标注「非真实路线」
        items.push({
          points: [[origin.lng, origin.lat], [dest.lng, dest.lat]],
          straightFallback: true,
        });
        state.debug.usedStraightFallback = true;
        state.debug.failureReason = '方案 ' + (planIndex + 1) +
          ' 没有任何 transit.path 或可用站点坐标，只能画起终点直线';
      }
      state.debug.planPathCounts.push(items.length);

      items.forEach(function (item, index) {
        try {
          var fallback = item.straightFallback;
          var walking = routeParser.segmentMode(item.segment) === 'WALK';
          var color = ROUTE_COLORS[index % ROUTE_COLORS.length];
          var polyline = new AMap.Polyline({
            path: item.points,
            strokeColor: fallback ? '#dc2626' : color,
            strokeWeight: fallback ? 4 : (walking ? 5 : 7),
            strokeOpacity: isFirst ? 0.95 : 0.55,
            strokeStyle: fallback || walking ? 'dashed' : 'solid',
            strokeDasharray: fallback || walking ? [10, 8] : undefined,
            isOutline: !fallback && !walking && isFirst,
            outlineColor: '#ffffff',
            borderWeight: 2,
            lineJoin: 'round',
            lineCap: 'round',
            zIndex: fallback || walking ? 80 : (isFirst ? 70 : 60),
          });
          state.map.add(polyline);
          state.overlays.push(polyline);
          if (isFirst && item.segment) {
            var label = walking ? '步行' : routeParser.segmentLineName(item.segment) || '乘车';
            state.routeLegs.push({ polyline: polyline, label: label, walking: walking, color: color });
          }
          state.debug.polylineCount += 1;
          item.points.forEach(function (point) { state.routePoints.push(point); });
        } catch (err) {
          state.debug.drawErrors.push('方案 ' + (planIndex + 1) + ' 画线失败：' + messageOf(err));
        }
      });
    });
    renderRouteLegend();
  }

  function endpointMarker(place, kind, text) {
    var AMap = state.AMap;
    var marker = new AMap.Marker({
      position: [place.lng, place.lat],
      content: '<div class="mk mk-endpoint mk-' + kind + '"><span class="mk-dot">' + text + '</span></div>',
      anchor: 'center',
      // 起终点和站点经常几乎重合：端点标记上移，站点圆点保持在坐标上，两者都能看到
      offset: new AMap.Pixel(0, -30),
      zIndex: 180,
      title: place.name,
    });
    marker.on('click', function () {
      openInfo(
        '<div class="iw"><strong>' + escapeHtml(place.name) + '</strong>' +
        '<p>' + (kind === 'origin' ? '起点' : '终点') + '</p></div>',
        [place.lng, place.lat]
      );
    });
    state.map.add(marker);
    state.overlays.push(marker);
    state.debug.markerCount += 1;
    state.routePoints.push([place.lng, place.lat]);
  }

  function drawStationMarkers(stations) {
    var AMap = state.AMap;
    stations.forEach(function (station) {
      var kind = routeParser.stationKind(station);
      var marker = new AMap.Marker({
        position: [station.lng, station.lat],
        content: '<div class="mk mk-' + kind + '"><span class="mk-dot"></span></div>',
        anchor: 'center',
        // 站点圆点必须压在起终点标记之上，否则重合时看不到站点
        zIndex: kind === 'transfer' ? 230 : kind === 'stop' ? 220 : 210,
        title: station.name,
      });
      marker.on('click', function () {
        focusStation(station);
      });
      state.map.add(marker);
      state.overlays.push(marker);
      state.debug.markerCount += 1;
      state.debug.stationMarkerCount += 1;
      state.routePoints.push([station.lng, station.lat]);
    });
  }

  function openInfo(html, position) {
    if (!state.infoWindow) {
      state.infoWindow = new state.AMap.InfoWindow({
        offset: new state.AMap.Pixel(0, -20),
        // 关键：关掉 InfoWindow 自动挪地图，避免和 setZoomAndCenter 抢方向
        autoMove: false,
      });
    }
    state.infoWindow.setContent(html);
    state.infoWindow.open(state.map, position);
  }

  // 点站点显示站名与线路
  function openStationInfo(station) {
    var roles = [];
    if (station.transfer) roles.push('换乘站');
    if (station.board) roles.push('上车站');
    if (station.alight) roles.push('下车站');
    if (!roles.length) roles.push('途经站');

    openInfo(
      '<div class="iw"><strong>' + escapeHtml(station.name) + '</strong>' +
      '<p>' + roles.join(' · ') + '</p>' +
      (station.lines.length ? '<p>线路：' + escapeHtml(station.lines.join(' / ')) + '</p>' : '') +
      '<p>出现在 ' + station.planIndexes.length + ' 个方案中</p></div>',
      [station.lng, station.lat]
    );
  }

  // ------------------------------------------------------------ 站点周边 POI

  function poiStationKey(station) {
    if (!station) return '';
    return station.key || routeParser.stationKeys(station)[0];
  }

  function renderPoiCategories() {
    if (!els.poiCategories) return;
    els.poiCategories.innerHTML = poiCategories.items.map(function (item) {
      var name = escapeHtml(item.name);
      var checked = item.name === state.poiCategory ? ' checked' : '';
      return '<label><input type="radio" name="poi-category" value="' + name + '"' + checked +
        '><span>' + name + '</span></label>';
    }).join('');
  }

  function buildPoiStationUniverse() {
    return routeParser.buildPoiStations(state.plans[state.selectedPlanIndex], state.lineStations, state.stations);
  }

  function selectKeyStations() {
    return poiSearch.selectKeyStations(state.stations, state.dest);
  }

  function removeOverlayList(list) {
    if (!list || !list.length) return;
    if (state.map) state.map.remove(list);
    state.overlays = state.overlays.filter(function (overlay) {
      return list.indexOf(overlay) < 0;
    });
    list.length = 0;
  }

  // 站表顺序不能证明两站相邻。只补段外站点，路线由 drawRoutes 绘制。
  function drawExtraStationMarkers() {
    removeOverlayList(state.poiLineOverlays);
    var passedKeys = new Set(state.stations.map(poiStationKey));
    state.poiStations.forEach(function (station) {
      if (passedKeys.has(station.key)) return;
      try {
        var marker = new state.AMap.Marker({
          position: [station.lng, station.lat],
          content: '<div class="mk mk-line"><span class="mk-dot"></span></div>',
          anchor: 'center',
          zIndex: 200,
          title: station.name,
        });
        marker.on('click', function () { focusStation(station); });
        state.map.add(marker);
        state.overlays.push(marker);
        state.poiLineOverlays.push(marker);
      } catch (err) {
        state.debug.drawErrors.push('画段外站点失败：' + messageOf(err));
      }
    });
    state.debug.poiFullLineStations = state.poiLineOverlays.length;
  }

  function ensurePoiStage() {
    if (state.poiActive) return;
    state.poiActive = true;
    state.poiStations = buildPoiStationUniverse();
    drawExtraStationMarkers();
    renderStationList();
    renderPoiPanel();
  }

  function destinationName() {
    return (state.dest && state.dest.name) || '目的地';
  }

  // 高德会把重叠热区的点击派给上层 Marker。按屏幕上的方块中心选店，
  // 让点在旁边方块上的用户打开对应店铺，同时保留单个方块周围的触摸空间。
  function shopsAtMarkerClick(event, markerShopId) {
    var shop = state.poiShops[markerShopId];
    if (!shop) return [];
    if (!event) return [shop];
    var container = state.map.getContainer();
    var nativeEvent = event.originEvent || event.originalEvent || event;
    var pointer = (nativeEvent.changedTouches && nativeEvent.changedTouches[0]) || nativeEvent;
    var x = pointer.clientX;
    var y = pointer.clientY;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      if (!event.pixel) return [shop];
      var bounds = container.getBoundingClientRect();
      x = bounds.left + (event.pixel.getX ? event.pixel.getX() : event.pixel.x);
      y = bounds.top + (event.pixel.getY ? event.pixel.getY() : event.pixel.y);
    }
    var nearest = Infinity;
    var visibleHits = new Set();
    container.querySelectorAll('.shop-mk[data-shop-id]').forEach(function (node) {
      var rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return;
      var candidate = state.poiShops[node.dataset.shopId];
      if (!candidate) return;
      var dot = node.querySelector('.shop-dot').getBoundingClientRect();
      if (x >= dot.left && x <= dot.right && y >= dot.top && y <= dot.bottom) visibleHits.add(candidate);
      var distance = Math.hypot(x - (dot.left + dot.width / 2), y - (dot.top + dot.height / 2));
      if (distance < nearest || (distance === nearest && candidate.id === markerShopId)) {
        nearest = distance;
        shop = candidate;
      }
    });
    return visibleHits.size ? Array.from(visibleHits) : [shop];
  }

  function selectShopAtMarker(event, id) {
    shopCard.choose(shopsAtMarkerClick(event, id));
  }

  function renderPoiMarkers() {
    removeOverlayList(state.poiOverlays);
    state.poiOverlays = [];
    Object.keys(state.poiShops).forEach(function (id) {
      var shop = state.poiShops[id];
      var categoryClass = poiCategories.markerClass(shop.category);
      try {
        var marker = new state.AMap.Marker({
          position: [shop.lng, shop.lat],
          content: '<div class="shop-mk shop-' + categoryClass + '" data-shop-id="' +
            escapeHtml(id) + '"><span class="shop-dot"></span></div>',
          anchor: 'center',
          zIndex: 240,
          title: shop.name,
        });
        marker.on('click', function (event) {
          selectShopAtMarker(event, id);
        });
        state.map.add(marker);
        state.overlays.push(marker);
        state.poiOverlays.push(marker);
      } catch (err) {
        state.debug.drawErrors.push('画店铺 marker 失败：' + messageOf(err));
      }
    });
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

  function renderPoiPlaceholder() {
    if (!els.poiList) return;
    els.poiList.innerHTML = '<li class="empty">' +
      (state.poiLoading ? '正在查询…' : '还没有查询结果') + '</li>';
  }

  // 仅在结果更新或清空时刷新列表，面板开关和按钮状态独立处理。
  function renderPoiList() {
    var shops = applyShopTimes();
    shops.sort(function (a, b) {
      var aTime = (typeof a.toBMinutes === 'number' && isFinite(a.toBMinutes)) ? a.toBMinutes : Infinity;
      var bTime = (typeof b.toBMinutes === 'number' && isFinite(b.toBMinutes)) ? b.toBMinutes : Infinity;
      if (aTime !== bTime) return aTime - bTime;
      var aDistance = a.walkMatch ? a.walkMatch.distance : a.distance;
      var bDistance = b.walkMatch ? b.walkMatch.distance : b.distance;
      return aDistance - bDistance;
    });
    var covered = {};
    shops.forEach(function (shop) {
      if (shop.stationKey) covered[shop.stationKey] = true;
    });
    state.debug.poiShopCount = shops.length;
    state.debug.poiCoveredStations = Object.keys(covered).length;
    if (els.poiStats) {
      els.poiStats.textContent = '共 ' + shops.length + ' 家店，覆盖 ' +
        Object.keys(covered).length + ' 个站 · 按到' + destinationName() + '的预计时间排序';
    }
    if (!els.poiList) return;
    if (!shops.length) return renderPoiPlaceholder();
    els.poiList.innerHTML = shops.map(function (shop) {
      var hasTime = typeof shop.toBMinutes === 'number' && isFinite(shop.toBMinutes);
      var meta = [];
      if (shop.walkMatch) meta.push(walkMatchText(shop.walkMatch));
      if (shop.stationName) meta.push('最近站 ' + shop.stationName + ' · 直线 ' + formatDistance(shop.distance));
      return '<li><button type="button" class="poi-item" data-shop-id="' + escapeHtml(shop.id) + '">' +
        '<span class="poi-name">' + escapeHtml(shop.name) + '</span>' +
        '<span class="poi-cat">' + escapeHtml(shop.category) + '</span>' +
        '<span class="poi-time' + (hasTime ? '' : ' poi-time-muted') + '">' +
        escapeHtml(shopTimeText(shop)) + '</span>' +
        '<span class="poi-meta">' + escapeHtml(meta.join(' · ')) + '</span>' +
        '</button></li>';
    }).join('');
  }

  function renderPoiPanel() {
    if (!els.poiPanel) return;
    var show = state.selectedPlanIndex >= 0;
    if (els.poiOpenBtn) {
      els.poiOpenBtn.hidden = !show;
      els.poiOpenBtn.textContent = state.poiDrawerOpen ? '收起查周边' : '查周边';
    }
    els.poiPanel.hidden = !(show && state.poiDrawerOpen);
    if (!show) return;
    if (els.poiQueryBtn) {
      els.poiQueryBtn.disabled = state.poiLoading || state.lineLoading;
      els.poiQueryBtn.textContent = state.poiLoading ? '查询中…' : '查询周边';
    }
  }

  function showPoiNotice(text, retryCount, hasWalkFailure) {
    if (!els.poiNotice) return;
    els.poiNoticeText.textContent = text;
    els.poiRetry.hidden = !retryCount;
    if (retryCount) els.poiRetry.textContent = (hasWalkFailure ? '重试失败查询' : '重试失败站点') + '（' + retryCount + '）';
    els.poiNotice.hidden = false;
  }

  function clearPoiNotice() {
    if (!els.poiNotice) return;
    els.poiNotice.hidden = true;
    els.poiNoticeText.textContent = '';
    els.poiRetry.hidden = true;
  }

  // 筛选条件变了：保留段外站点，清掉旧店铺结果与已查标记，等用户重新查询
  function resetPoiResults() {
    poiSearch.reset();
    clearPoiNotice();
    setStatus('');
    shopCard.closeShopCard();
    removeOverlayList(state.poiOverlays);
    state.poiOverlays = [];
    state.poiKeyStations = [];
    state.poiLoading = false;
    renderPoiList();
    renderPoiPanel();
    renderStationList();
    updateDebug();
  }

  function resetPoiState() {
    poiSearch.reset();
    clearPoiNotice();
    removeOverlayList(state.poiOverlays);
    state.poiOverlays = [];
    removeOverlayList(state.poiLineOverlays);
    state.poiLineOverlays = [];
    state.poiActive = false;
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
  async function runPoiQueryForStations(targets, walkLegs) {
    if (state.poiLoading) return;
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
    state.poiDrawerOpen = true;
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
      renderPoiList();
      renderPoiPanel();
      renderStationList();
      fitOverlays('poi-shops');
      var failures = Array.from(state.poiFailures.values());
      if (failures.length) {
        var names = failures.map(function (failure) { return failure.target.name; });
        var hasWalkFailure = failures.some(function (failure) { return failure.target.walkRadius; });
        var reasons = new Set(failures.map(function (failure) { return failure.reason; }));
        showPoiNotice(names.join('、') + ' 查询失败（' + Array.from(reasons).join('、') + '）。', failures.length, hasWalkFailure);
        setStatus('已取得 ' + state.debug.poiShopCount + ' 家店，' + failures.length + ' 项查询失败。');
      } else {
        setStatus('周边查询完成：共 ' + state.debug.poiShopCount + ' 家店。');
      }
    } catch (err) {
      if (token !== state.poiQueryToken) return;
      state.poiLoading = false;
      state.debug.poiErrors.push(messageOf(err));
      if (!Object.keys(state.poiShops).length) renderPoiPlaceholder();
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
    runPoiQueryForStations([station]);
  }


  // 本次路线坐标范围（setFitView 失效时手动兜底用）
  function routeBounds() {
    if (!state.routePoints.length) return null;
    var minLng = Infinity;
    var minLat = Infinity;
    var maxLng = -Infinity;
    var maxLat = -Infinity;
    state.routePoints.forEach(function (point) {
      if (point[0] < minLng) minLng = point[0];
      if (point[0] > maxLng) maxLng = point[0];
      if (point[1] < minLat) minLat = point[1];
      if (point[1] > maxLat) maxLat = point[1];
    });
    if (!isFinite(minLng) || !isFinite(minLat)) return null;
    return { southWest: [minLng, minLat], northEast: [maxLng, maxLat] };
  }

  function safeZoom(map) {
    if (!map) return null;
    try {
      var zoom = map.getZoom();
      return (typeof zoom === 'number' && isFinite(zoom)) ? zoom : null;
    } catch (err) {
      return null;
    }
  }

  // 查询后如果发现地图交互被禁用，自动恢复（并写进调试区）
  function ensureMapInteractive() {
    if (!state.map) return;
    var status = null;
    try {
      status = state.map.getStatus();
    } catch (err) {
      state.debug.drawErrors.push('getStatus 失败：' + messageOf(err));
      return;
    }
    if (!status) return;
    var keys = ['dragEnable', 'zoomEnable', 'rotateEnable', 'doubleClickZoom', 'scrollWheel', 'touchZoom', 'keyboardEnable'];
    var fix = {};
    keys.forEach(function (key) {
      if (status[key] === false) fix[key] = true;
    });
    if (Object.keys(fix).length) {
      try {
        state.map.setStatus(fix);
        state.debug.interactionFixed = true;
      } catch (err) {
        state.debug.drawErrors.push('恢复地图交互失败：' + messageOf(err));
      }
    }
    state.debug.mapStatus = keys.map(function (key) {
      return key + '=' + status[key];
    }).join(', ');
  }

  // 诊断：地图中心点命中的 DOM 元素，能看出是否有透明层盖住地图
  function describeMapCenterElement() {
    if (typeof document === 'undefined' || !document.elementFromPoint || !state.map || !state.map.getContainer) {
      return '';
    }
    try {
      var container = state.map.getContainer();
      var rect = container.getBoundingClientRect();
      if (!rect || !rect.width || !rect.height) return '地图容器尺寸为 0';
      var element = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (!element) return '无元素';
      var name = String(element.tagName || '').toLowerCase();
      if (element.id) name += '#' + element.id;
      var className = typeof element.className === 'string' ? element.className : '';
      if (className) name += '.' + className.split(/\s+/).join('.');
      return name + (container.contains(element) ? '（地图容器内）' : '（⚠ 地图容器外，可能吞掉手势）');
    } catch (err) {
      return '';
    }
  }

  function manualFit(beforeZoom) {
    var box = routeBounds();
    if (!box) return false;
    var zoomBefore = beforeZoom === null ? safeZoom(state.map) : beforeZoom;
    try {
      // immediately=true：不走动画，避免动画状态卡住拖动/缩放
      state.map.setBounds(new state.AMap.Bounds(box.southWest, box.northEast), true, FIT_PADDING);
      var zoomAfter = safeZoom(state.map);
      if (zoomAfter !== null && (zoomBefore === null || Math.abs(zoomAfter - zoomBefore) > 0.01)) return true;
    } catch (err) {
      state.debug.drawErrors.push('setBounds 失败：' + messageOf(err));
    }
    try {
      var center = [
        (box.southWest[0] + box.northEast[0]) / 2,
        (box.southWest[1] + box.northEast[1]) / 2,
      ];
      state.map.setZoomAndCenter(13, center, true);
      return true;
    } catch (err2) {
      state.debug.drawErrors.push('setZoomAndCenter 失败：' + messageOf(err2));
    }
    return false;
  }

  function safeCenter(map) {
    if (!map) return null;
    try {
      return map.getCenter();
    } catch (err) {
      return null;
    }
  }

  function sameCenter(a, b) {
    if (!a || !b) return false;
    try {
      return Math.abs(a.getLng() - b.getLng()) < 1e-4 && Math.abs(a.getLat() - b.getLat()) < 1e-4;
    } catch (err) {
      return false;
    }
  }

  function trimFitLog() {
    if (state.debug.fitLog && state.debug.fitLog.length > 6) {
      state.debug.fitLog.splice(0, state.debug.fitLog.length - 6);
    }
  }

  function fitOverlays(reason) {
    if (!state.map) return;
    state.debug.fitCalls = (state.debug.fitCalls || 0) + 1;
    if (!state.overlays.length) {
      // 记录「调用了但没东西可对准」，排查第二次查询不移动时能一眼看出
      state.debug.fitLog.push({
        reason: reason || '',
        skipped: '没有覆盖物',
        beforeZoom: safeZoom(state.map),
        overlays: 0,
      });
      trimFitLog();
      updateDebug();
      return;
    }
    var map = state.map;
    var beforeZoom = safeZoom(map);
    var beforeCenter = safeCenter(map);
    try {
      map.resize(); // 结果面板出现后容器尺寸变了，先重算
    } catch (err) {
      state.debug.drawErrors.push('resize 失败：' + messageOf(err));
    }
    // 放到下一帧，确保 resize 真正生效后再算视野；只跑一次，不递归
    requestAnimationFrame(function () {
      if (!state.map) return;
      try {
        map.resize();
      } catch (err) {
        state.debug.drawErrors.push('resize 失败：' + messageOf(err));
      }
      var beforeZoom2 = safeZoom(map);
      if (beforeZoom2 !== null) beforeZoom = beforeZoom2;
      var beforeCenter2 = safeCenter(map);
      if (beforeCenter2) beforeCenter = beforeCenter2;
      var box = routeBounds();
      var center = box
        ? [(box.southWest[0] + box.northEast[0]) / 2, (box.southWest[1] + box.northEast[1]) / 2]
        : null;
      var fitted = false;
      var targetZoom = null;
      var targetCenter = null;

      // 首选：自己算 zoom/center 后立即设置，避免 setFitView 的动画状态卡住手势
      try {
        if (typeof map.getFitZoomAndCenterByOverlays === 'function') {
          var fit = map.getFitZoomAndCenterByOverlays(state.overlays, FIT_PADDING, 16);
          if (fit && typeof fit[0] === 'number' && isFinite(fit[0]) && fit[1]) {
            targetZoom = fit[0];
            targetCenter = fit[1];
            map.setZoomAndCenter(fit[0], fit[1], true);
            fitted = true;
          }
        }
      } catch (err) {
        state.debug.fitError = messageOf(err);
      }
      if (!fitted) {
        try {
          // immediately=true：不走动画，避免动画状态卡住拖动/缩放
          map.setFitView(state.overlays, true, FIT_PADDING, 16);
          fitted = true;
        } catch (err2) {
          state.debug.fitError = messageOf(err2);
        }
      }

      var afterZoom = safeZoom(map);
      var atTarget = false;
      if (targetZoom !== null && afterZoom !== null && Math.abs(afterZoom - targetZoom) < 0.05) {
        atTarget = sameCenter(targetCenter, safeCenter(map));
      }
      if (afterZoom === null) {
        // 地图 zoom 已损坏（NaN/undefined）：先恢复一个可用级别，再回到路线中心
        state.debug.zoomBroken = true;
        try { map.setZoom(12, true); } catch (e1) {}
        if (center) {
          try { map.setCenter(center, true); } catch (e2) {}
        }
      } else if (box && !fitted) {
        state.debug.manualFit = manualFit(beforeZoom);
      } else if (box && !atTarget && beforeZoom !== null && Math.abs(afterZoom - beforeZoom) < 0.01) {
        // setFitView 没报错但视野没动：手动兜底
        state.debug.manualFit = manualFit(beforeZoom);
      }

      ensureMapInteractive();
      var finalZoom = safeZoom(map);
      var finalCenter = safeCenter(map);
      state.debug.fitLog.push({
        reason: reason || '',
        beforeZoom: beforeZoom,
        afterZoom: finalZoom,
        beforeCenter: describePoint(beforeCenter),
        afterCenter: finalCenter ? describePoint(finalCenter) : '',
        overlays: state.overlays.length,
        manualFit: !!state.debug.manualFit,
      });
      trimFitLog();
      state.debug.zoom = finalZoom;
      var centerNow = null;
      try { centerNow = map.getCenter(); } catch (err3) { centerNow = null; }
      state.debug.center = centerNow ? describePoint(centerNow) : '';
      updateDebug();
    });
  }

  // ------------------------------------------------------------ 结果面板

  function planMetaParts(plan) {
    var minutes = Math.max(1, Math.round((Number(plan.time) || 0) / 60));
    var parts = ['约 ' + minutes + ' 分钟'];
    if (plan.distance) parts.push(formatDistance(plan.distance));
    if (plan.walking_distance) parts.push('步行 ' + formatDistance(plan.walking_distance));
    var lines = routeParser.planLineNames(plan);
    if (lines.length > 1) parts.push('换乘 ' + (lines.length - 1) + ' 次');
    return { parts: parts, lines: lines };
  }

  // 多方案时列出全部方案；单方案时隐藏选择器
  function renderPlanList() {
    if (!els.planList) return;
    if (state.plans.length <= 1) {
      els.planList.innerHTML = '';
      els.planList.hidden = true;
      return;
    }
    els.planList.hidden = false;
    els.planList.innerHTML = state.plans.map(function (plan, index) {
      var selected = index === state.selectedPlanIndex;
      var meta = planMetaParts(plan);
      return '<button type="button" class="plan-item' + (selected ? ' plan-selected' : '') +
        '" data-plan-index="' + index + '" aria-pressed="' + selected + '">' +
        '<span class="plan-title">' +
        '方案 ' + (index + 1) + (index === 0 ? '（最快捷）' : '') +
        (selected ? ' · 已选中' : '') + '</span>' +
        '<span class="plan-meta">' + escapeHtml(meta.parts.join(' · ')) +
        (meta.lines.length ? ' · ' + escapeHtml(meta.lines.join(' → ')) : '') + '</span>' +
        '</button>';
    }).join('');
  }

  function renderStationList() {
    if (!els.stationList) return;
    if (state.lineLoading) {
      els.stationList.innerHTML = '<li class="empty">正在加载途经站…</li>';
      return;
    }
    if (state.selectedPlanIndex < 0) {
      els.stationList.innerHTML = '<li class="empty">先在上方选择一个方案，再显示该方案的站点。</li>';
      return;
    }
    var list = state.poiActive && state.poiStations.length ? state.poiStations : state.stations;
    els.stationList.innerHTML = list.map(function (station) {
      var kind = routeParser.stationKind(station);
      var key = poiStationKey(station);
      var extra = [];
      if (station.lines.length) extra.push(station.lines.join(' / '));
      var loadButton = state.poiActive && !state.poiQueried[key]
        ? '<button type="button" class="station-load" data-station-key="' + escapeHtml(key) + '">加载此站</button>'
        : '';
      return '<li class="station-row">' +
        '<button type="button" class="station-item" data-station-key="' + escapeHtml(key) + '">' +
        '<span class="station-name">' + escapeHtml(station.name) + '</span>' +
        '<span class="badge badge-' + kind + '">' + ROLE_LABEL[kind] + '</span>' +
        (extra.length ? '<span class="station-lines">' + escapeHtml(extra.join(' · ')) + '</span>' : '') +
        '</button>' + loadButton + '</li>';
    }).join('');
  }

  function updateSummary() {
    if (!els.resultSummary) return;
    var plans = state.plans;
    var summary = [];
    if (!plans.length) {
      els.resultSummary.textContent = '没有方案。';
      return;
    }
    var selected = state.selectedPlanIndex;
    if (plans.length === 1) {
      summary.push('高德本次只返回 1 个方案，已自动选中。');
    } else if (selected < 0) {
      summary.push('高德返回 ' + plans.length + ' 个方案，请先选择一个方案查看路线；当前地图只显示起终点。');
    } else {
      var meta = planMetaParts(plans[selected]);
      summary.push('当前方案 ' + (selected + 1) + '/' + plans.length + '：' +
        meta.parts.join(' · ') + (meta.lines.length ? ' · ' + meta.lines.join(' → ') : ''));
    }
    if (selected >= 0) {
      if (state.lineLoading) {
        summary.push('正在加载途经站…');
      } else {
        var counts = { transfer: 0, stop: 0, via: 0 };
        state.stations.forEach(function (station) { counts[routeParser.stationKind(station)] += 1; });
        summary.push('换乘站 ' + counts.transfer + ' · 上下车站 ' + counts.stop + ' · 途经站 ' + counts.via);
        if (state.debug.viaMissing) summary.push('途经站缺失，只显示上下车站。');
        if (!state.stations.length) summary.push('没有解析到站点，请点开下方「调试信息」把 JSON 复制给开发者。');
        if (state.debug.usedStraightFallback) {
          summary.push('路线解析失败：地图上的红色虚线只是起终点示意，不是真实路线。');
        }
      }
    }
    els.resultSummary.textContent = summary.join(' ');
    if (els.fallbackLegend) {
      els.fallbackLegend.hidden = !(selected >= 0 && state.debug.usedStraightFallback);
    }
  }

  // 未选中方案时只画起终点（D26）
  function drawEndpointsOnly() {
    if (!state.origin || !state.dest) return;
    endpointMarker(state.origin, 'origin', '起');
    endpointMarker(state.dest, 'dest', '终');
  }

  function resetPlanDrawState() {
    state.routePoints = [];
    state.stations = [];
    state.debug.polylineCount = 0;
    state.debug.markerCount = 0;
    state.debug.stationMarkerCount = 0;
    state.debug.planPathCounts = [];
    state.debug.usedStopsFallback = false;
    state.debug.usedStraightFallback = false;
    state.debug.failureReason = '';
    state.debug.drawErrors = [];
    state.debug.manualFit = false;
    state.debug.fitError = '';
    state.debug.zoomBroken = false;
    state.debug.viaMissing = false;
    state.debug.segmentSlices = [];
  }

  // 按当前 state.lineStations 画选中方案：经过段路径 + 段内截取的站点
  function drawSelectedPlan(plan) {
    state.stations = buildStations([plan], state.lineStations);
    try {
      drawRoutes([plan], state.origin, state.dest);
    } catch (err) {
      state.debug.drawErrors.push('画路线失败：' + messageOf(err));
    }
    try {
      drawEndpointsOnly();
      drawStationMarkers(state.stations);
    } catch (err) {
      state.debug.drawErrors.push('画 marker 失败：' + messageOf(err));
    }
  }

  // 选中某个方案：先画经过段/上下车站，再加载线路站序列并截取段内途经站
  function selectPlan(index) {
    if (index < 0 || index >= state.plans.length) return;
    var plan = state.plans[index];
    var token = ++state.planLoadToken;
    state.focusedLeg = -1;
    if (els.result) els.result.scrollTop = 0;
    state.selectedPlanIndex = index;
    state.debug.selectedPlanIndex = index;
    state.lineLoading = false;
    state.lineStations = {};
    state.debug.lineSearch = [];
    resetPoiState(); // 切换方案：清掉上一方案的段外站点与店铺

    // 只清路线/站点覆盖物和信息窗，不动 ToolBar / Scale 控件
    clearOverlays();
    resetPlanDrawState();
    // 先给即时反馈：经过段 + 上下车站
    drawSelectedPlan(plan);
    renderPlanList();
    renderStationList();
    updateSummary();
    updateDebug();
    renderPoiPanel();
    fitOverlays('select-start');

    var lineNames = routeParser.planLineNames(plan);
    if (!lineNames.length) {
      updateSummary();
      updateDebug();
      renderPoiPanel();
      setStatus('已选中方案 ' + (index + 1) + '/' + state.plans.length + '。');
      return;
    }

    state.lineLoading = true;
    renderStationList();
    updateSummary();
    updateDebug();
    renderPoiPanel();
    setStatus('已选中方案 ' + (index + 1) + '/' + state.plans.length + '，正在加载途经站…');

    var query = state.lastQuery || {};
    var context = lineSearch.buildRouteContext([plan]);
    lineSearch.loadAllLineStations(query.city || '', query.cityName || '', lineNames, context).then(function (lineStations) {
      if (token !== state.planLoadToken || state.selectedPlanIndex !== index) return;
      state.lineStations = lineStations || {};
      state.debug.lineSearch = Object.keys(state.lineStations).map(function (name) {
        return state.lineStations[name];
      });
      state.lineLoading = false;
      clearOverlays();
      resetPlanDrawState();
      drawSelectedPlan(plan);
      renderPlanList();
      renderStationList();
      updateSummary();
      updateDebug();
      renderPoiPanel();
      fitOverlays('select-line');
      setStatus('已选中方案 ' + (index + 1) + '/' + state.plans.length + '，已画出经过段站点。');
    }).catch(function (err) {
      if (token !== state.planLoadToken || state.selectedPlanIndex !== index) return;
      state.lineLoading = false;
      state.debug.drawErrors.push('加载途经站失败：' + messageOf(err));
      clearOverlays();
      resetPlanDrawState();
      state.lineStations = {};
      drawSelectedPlan(plan);
      renderPlanList();
      renderStationList();
      updateSummary();
      updateDebug();
      renderPoiPanel();
      fitOverlays('select-line-error');
      setStatus('已选中方案，但途经站加载失败，只显示上下车站。');
    });
  }

  function showResult() {
    els.result.hidden = false;
    els.resultBody.hidden = false;
    els.resultToggle.textContent = '收起';
    els.resultToggle.setAttribute('aria-expanded', 'true');
    // 视野由 selectPlan 负责；多方案未选中时不动地图
  }

  function hideResult() {
    if (!els.result) return;
    els.result.hidden = true;
    // 结果面板收起后地图区域变大，让高德重算一次尺寸
    if (state.map) state.map.resize();
  }

  function focusStation(station) {
    if (!state.map || !station) return;
    var zoom = safeZoom(state.map);
    try {
      if (zoom !== null && zoom >= 15) {
        // 已经是近距离，只居中，不强行改缩放
        state.map.setCenter([station.lng, station.lat], true);
      } else {
        state.map.setZoomAndCenter(15, [station.lng, station.lat], true);
      }
    } catch (err) {
      state.debug.drawErrors.push('站点居中失败：' + messageOf(err));
    }
    // 先居中，再弹窗；InfoWindow 已设 autoMove:false
    openStationInfo(station);
  }

  // ------------------------------------------------------------ 主流程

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
    showResult();

    if (data.plans.length === 1) {
      // 单方案：自动选中并画经过段（途经站异步补上）
      selectPlan(0);
    } else {
      // 未选中：只画起终点；每次查询都重新对准视野（第二次查询也要移动地图）
      drawEndpointsOnly();
      updateSummary();
      updateDebug();
      fitOverlays('query');
    }
  }

  function setBusy(busy) {
    state.busy = busy;
    if (els.cityChange) els.cityChange.disabled = busy;
    els.searchBtn.disabled = busy;
    els.searchBtn.textContent = busy ? '查询中…' : '查询换乘方案';
  }

  function doSearch() {
    if (state.busy) return;
    clearNotice();
    // 收起输入法/补全下拉，避免透明浮层盖住地图吞掉手势
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    Object.keys(state.autos).forEach(function (key) {
      var auto = state.autos[key];
      if (auto && typeof auto.hide === 'function') {
        try { auto.hide(); } catch (err) { /* 部分版本没有 hide，忽略 */ }
      }
    });
    clearResult(); // 每次新查询先清掉上一次的路线和 marker
    setBusy(true);
    setStatus('正在解析起点和终点…');

    Promise.all([resolvePlace('origin'), resolvePlace('dest')])
      .then(function (places) {
        var origin = places[0];
        var dest = places[1];
        if (!sameCity(origin, dest)) {
          throw userError('起点在「' + origin.city.label + '」，终点在「' + dest.city.label +
            '」，不在同一城市。高德公交换乘规划只支持同城，跨城暂不支持。');
        }
        setStatus('正在规划公交换乘方案…');
        return runTransfer(origin, dest).then(function (result) {
          var lineNames = routeParser.collectPlanLineNames(result.plans);
          // 本阶段不收集途经站（t6 数据源留给下一步「选线查 POI」）；只记录上下文供诊断
          state.lastQuery = {
            city: result.city,
            cityName: origin.city.name || '',
            lineName: lineNames[0] || '',
            context: lineSearch.buildRouteContext(result.plans),
          };
          return { origin: origin, dest: dest, plans: result.plans, raw: result.raw };
        });
      })
      .then(function (data) {
        render(data);
        if (data.plans.length > 1) {
          setStatus('已取回 ' + data.plans.length + ' 个方案，请选择一个方案查看路线。');
        } else {
          setStatus('已自动选中唯一方案。');
        }
      })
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
    var AMap = state.AMap;
    // 2.0 里叫 AMap.AutoComplete，1.4 里叫 AMap.Autocomplete，两个名字都认
    var AutoCompleteCtor = AMap.AutoComplete || AMap.Autocomplete;
    if (!AutoCompleteCtor) {
      showNotice('地址补全插件没加载成功，只能手动输入地址后查询。');
      return;
    }
    ['origin', 'dest'].forEach(function (key) {
      var input = key === 'origin' ? els.originInput : els.destInput;
      var auto = new AutoCompleteCtor({ input: input.id, city: state.city.code, citylimit: true });
      auto.on('select', function (event) {
        var tip = event && (event.poi || event.tip || (event.name ? event : null));
        if (!tip || !window.MetroCityPicker.matchesCity(state.city, tip)) return;
        state.tips[key] = tip;
        if (tip.name) input.value = tip.name;
        clearNotice();
      });
      input.addEventListener('input', function () {
        // 手动改过文字，之前选中的 tip 不再可信
        state.tips[key] = null;
      });
      state.autos[key] = auto;
    });
  }

  function bindEvents() {
    if (els.routeLegend) {
      els.routeLegend.addEventListener('click', function (event) {
        var button = event.target.closest('button[data-leg]');
        if (button) focusRouteLeg(Number(button.dataset.leg));
      });
    }
    shopCard.bindEvents();
    els.searchBtn.addEventListener('click', doSearch);
    [els.originInput, els.destInput].forEach(function (input) {
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          doSearch();
        }
      });
    });
    if (els.stationList) {
      els.stationList.addEventListener('click', function (event) {
        var loadButton = event.target.closest ? event.target.closest('.station-load') : null;
        if (loadButton) {
          loadPoiForStationByKey(loadButton.getAttribute('data-station-key'));
          return;
        }
        var button = event.target.closest ? event.target.closest('.station-item') : null;
        if (!button) return;
        var key = button.getAttribute('data-station-key');
        var list = state.poiActive && state.poiStations.length ? state.poiStations : state.stations;
        var station = list.filter(function (item) { return poiStationKey(item) === key; })[0];
        if (station) focusStation(station);
      });
    }
    if (els.poiCategories) {
      els.poiCategories.addEventListener('change', function (event) {
        var input = event.target;
        if (!input.checked || input.value === state.poiCategory) return;
        state.poiCategory = input.value;
        if (state.poiActive) resetPoiResults();
        else clearPoiNotice();
      });
    }
    if (els.poiWalking) {
      state.poiWalking = els.poiWalking.checked;
      els.poiWalking.addEventListener('change', function () {
        state.poiWalking = els.poiWalking.checked;
        if (state.poiActive) resetPoiResults();
        else clearPoiNotice();
      });
    }
    if (els.poiRadius) {
      els.poiRadius.addEventListener('change', function () {
        state.poiRadius = Number(els.poiRadius.value) || 800;
        if (state.poiActive) resetPoiResults();
      });
    }
    if (els.poiQueryBtn) {
      els.poiQueryBtn.addEventListener('click', runPoiForKeys);
    }
    if (els.poiRetry) {
      els.poiRetry.addEventListener('click', function () {
        var targets = poiSearch.failedTargets();
        if (targets.length) runPoiQueryForStations(targets);
      });
    }
    if (els.poiOpenBtn) {
      els.poiOpenBtn.addEventListener('click', function () {
        state.poiDrawerOpen = !state.poiDrawerOpen;
        // 结果面板被「收起」时，先展开，否则抽屉藏在隐藏的 body 里
        if (state.poiDrawerOpen && els.resultBody && els.resultBody.hidden) {
          els.resultBody.hidden = false;
          els.resultToggle.textContent = '收起';
          els.resultToggle.setAttribute('aria-expanded', 'true');
          if (state.map) state.map.resize();
        }
        renderPoiPanel();
        updateDebug();
        // 展开时让筛选区紧贴固定的方案摘要，收起时回到路线图例。
        if (els.result) {
          els.result.scrollTop = 0;
          if (state.poiDrawerOpen && els.poiPanel && els.resultSummary) {
            var header = els.resultSummary.parentElement;
            els.result.scrollTop = els.poiPanel.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
          }
        }
      });
    }
    if (els.poiList) {
      els.poiList.addEventListener('click', function (event) {
        var button = event.target.closest ? event.target.closest('.poi-item') : null;
        if (!button) return;
        var shop = state.poiShops[button.getAttribute('data-shop-id')];
        if (!shop) return;
        state.map.setZoomAndCenter(15, [shop.lng, shop.lat], true);
        shopCard.openShopCard(shop);
      });
    }
    if (els.planList) {
      els.planList.addEventListener('click', function (event) {
        var button = event.target.closest ? event.target.closest('.plan-item') : null;
        if (!button) return;
        var index = Number(button.getAttribute('data-plan-index'));
        if (!isNaN(index)) selectPlan(index);
      });
    }
    els.resultToggle.addEventListener('click', function () {
      var wasHidden = els.resultBody.hidden;
      els.resultBody.hidden = !wasHidden;
      els.resultToggle.textContent = wasHidden ? '收起' : '展开';
      els.resultToggle.setAttribute('aria-expanded', String(wasHidden));
      state.map.resize();
      if (wasHidden) fitOverlays();
    });
    if (els.fitBtn) {
      els.fitBtn.addEventListener('click', function () {
        fitOverlays();
      });
    }
    debugPanel.bindEvents();
  }

  function setupMapControls(AMap) {
    // 缩放控件：用户必须能手动缩放；position 不被支持时退回默认位置
    if (AMap.ToolBar) {
      try {
        state.map.addControl(new AMap.ToolBar({ position: 'RB' }));
      } catch (err) {
        try {
          state.map.addControl(new AMap.ToolBar());
        } catch (err2) {
          console.warn('ToolBar 加载失败', err2);
        }
      }
    }
    if (AMap.Scale) {
      try {
        state.map.addControl(new AMap.Scale());
      } catch (err) {
        console.warn('Scale 加载失败', err);
      }
    }
  }

  function selectCity(city) {
    state.city = city;
    els.originInput.value = '';
    els.destInput.value = '';
    state.tips = { origin: null, dest: null };
    if (!state.map) {
      loadMap();
      return;
    }
    state.lastQuery = null;
    clearResult();
    clearNotice();
    setStatus('');
    Object.values(state.autos).forEach(function (auto) {
      if (auto.hide) auto.hide();
      auto.setCity(city.code);
    });
    state.map.setZoomAndCenter(11, city.center, true);
  }

  function init() {
    Object.assign(els, {
      cityChange: $('city-change'),
      originInput: $('origin-input'),
      destInput: $('dest-input'),
      searchBtn: $('search-btn'),
      status: $('status'),
      notice: $('notice'),
      result: $('result'),
      resultSummary: $('result-summary'),
      routeLegend: $('route-legend'),
      resultBody: $('result-body'),
      resultToggle: $('result-toggle'),
      fitBtn: $('fit-btn'),
      fallbackLegend: $('legend-fallback'),
      planList: $('plan-list'),
      stationList: $('station-list'),
      poiPanel: $('poi-panel'),
      poiOpenBtn: $('poi-open-btn'),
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
      shopCardSheet: $('shop-card-sheet'),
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

  function loadMap() {
    els.cityChange.disabled = true;
    els.originInput.disabled = els.destInput.disabled = els.searchBtn.disabled = true;
    // 顺序要紧：安全密钥必须在 AMapLoader.load 之前设置
    window._AMapSecurityConfig = {
      securityJsCode: (window.MAP_CONFIG && window.MAP_CONFIG.securityJsCode) || '',
    };

    if (!window.MAP_CONFIG || !window.MAP_CONFIG.key) {
      failMap('config.local.js 没加载到，或者里面没有 key。\n把 config.example.js 复制成 config.local.js 并填入真实值。');
      return;
    }
    setStatus('正在加载地图…');
    var script = document.createElement('script');
    script.src = 'https://webapi.amap.com/loader.js';
    script.onerror = function () { failMap('地图加载器下载失败，请检查网络后刷新重试。'); };
    script.onload = startMap;
    document.head.appendChild(script);
  }

  function startMap() {
    if (!window.AMapLoader) {
      failMap('地图加载器不可用，请检查网络后刷新重试。');
      return;
    }
    window.AMapLoader.load({
      key: window.MAP_CONFIG.key,
      version: '2.0',
      plugins: [
        'AMap.Transfer',
        'AMap.Walking',
        'AMap.AutoComplete',
        'AMap.PlaceSearch',
        'AMap.LineSearch',
        'AMap.StationSearch',
        'AMap.ToolBar',
        'AMap.Scale',
      ],
    })
      .then(function (AMap) {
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
        els.originInput.disabled = els.destInput.disabled = els.searchBtn.disabled = false;
        setStatus('');
      })
      .catch(function (err) {
        failMap((err && err.message) || err);
      });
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
