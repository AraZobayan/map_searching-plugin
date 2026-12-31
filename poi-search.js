// 负责站点和步行沿途的周边查询。切换方案或筛选条件使旧请求失效，保留成功缓存。
window.createMetroPoiSearch = function (options) {
  'use strict';

  var { getAMap, toArrayLike, toLngLat, poiCategories, travelTime, walkingPoi,
    poiStationKey, poiStore, messageOf, getDebug } = options;
  var queryToken = 0;
  var cache = window.createMetroCache(128);
  var walkPoints = new Set();
  var failures = new Map();
  var queried = {};
  var currentLegs = [];
  var paused = null;
  var interrupts = new Set();

  function offline() {
    return window.navigator && window.navigator.onLine === false;
  }

  function interruptAll() {
    interrupts.forEach(function (interrupt) { interrupt(); });
  }

  window.addEventListener('offline', interruptAll);

  function reset() {
    queryToken += 1;
    paused = null;
    interruptAll();
    currentLegs = [];
    walkPoints.clear();
    failures.clear();
    queried = {};
    poiStore.clear();
    var debug = getDebug();
    if (debug) {
      debug.poiShopCount = 0;
      debug.poiCoveredStations = 0;
      debug.poiKeyCount = 0;
      debug.poiKeyTruncated = false;
      debug.poiRequests = 0;
      debug.poiCacheHits = 0;
      debug.poiErrors = [];
    }
  }

  function poiCacheKey(city, station, category, radius) {
    return [city || '', poiStationKey(station), station.lng.toFixed(6), station.lat.toFixed(6), category, radius].join('|');
  }

  function poiBizExt(poi) {
    var biz = poi && poi.biz_ext;
    if (typeof biz === 'string') {
      try {
        biz = JSON.parse(biz);
      } catch (err) {
        biz = null;
      }
    }
    return biz && typeof biz === 'object' ? biz : {};
  }

  function normalizePoiText(value) {
    if (value === undefined || value === null) return '';
    if (Array.isArray(value)) return value.filter(Boolean).join(' / ');
    if (typeof value === 'object') {
      return Object.keys(value).map(function (key) { return value[key]; })
        .filter(Boolean).join(' / ');
    }
    return String(value).trim();
  }

  function normalizePoiPhotos(poi) {
    var raw = poi && (poi.photos || poi.photo);
    if (!raw) return [];
    var items = Array.isArray(raw) ? raw : (typeof raw === 'string' ? [raw] : toArrayLike(raw));
    var urls = [];
    items.forEach(function (item) {
      var url = typeof item === 'string' ? item : (item && (item.url || item.src));
      if (!url) return;
      url = String(url).trim();
      if (url.indexOf('//') === 0) url = 'https:' + url;
      if (!/^https?:\/\//i.test(url)) return;
      if (urls.indexOf(url) < 0) urls.push(url);
    });
    return urls;
  }

  function normalizePoiTel(poi) {
    var raw = poi && (poi.tel || poi.phone);
    if (Array.isArray(raw)) return raw.filter(Boolean).join(' / ');
    return raw ? String(raw) : '';
  }

  function normalizePoiOpenTime(poi) {
    var biz = poiBizExt(poi);
    var raw = biz.open_time || biz.opentime2 || biz.opentime || biz.business_time ||
      (poi && (poi.open_time || poi.business_time));
    return normalizePoiText(raw);
  }

  function extractPois(result, station) {
    var pois = result && result.poiList && result.poiList.pois;
    var list = [];
    toArrayLike(pois).forEach(function (poi) {
      var ll = toLngLat(poi && poi.location);
      if (!ll) return;
      var lng = ll.getLng();
      var lat = ll.getLat();
      var biz = poiBizExt(poi);
      var name = normalizePoiText(poi.name);
      var address = normalizePoiText(poi.address);
      list.push({
        id: normalizePoiText(poi.id) || JSON.stringify([name, address, lng.toFixed(6), lat.toFixed(6)]),
        name: name || '未命名地点',
        type: poi.type || '',
        typecode: poi.typecode || poi.typeCode || '',
        category: poiCategories.classify(poi),
        lng: lng,
        lat: lat,
        distance: travelTime.distanceMeters([station.lng, station.lat], [lng, lat]),
        address: address,
        adcode: normalizePoiText(poi.adcode),
        tel: normalizePoiTel(poi),
        photos: normalizePoiPhotos(poi),
        rating: normalizePoiText(biz.rating || poi.rating),
        cost: normalizePoiText(biz.cost || biz.price || poi.cost),
        openTime: normalizePoiOpenTime(poi),
        cityName: poi.cityname || poi.city || '',
        rawKeys: Object.keys(poi),
        bizKeys: Object.keys(biz),
      });
    });
    return list;
  }

  // 一个品类可能对应多个高德类型码，合并为一次按类型搜索。
  function searchPoisNearStation(station, category, radius, city) {
    return new Promise(function (resolve) {
      var AMap = getAMap();
      var token = queryToken;
      var type = poiCategories.typeCodes(category);
      if (!type || !AMap.PlaceSearch) {
        resolve({ status: 'unsupported', info: type ? 'AMap.PlaceSearch 不存在' : '未知品类', pois: [] });
        return;
      }
      var settled = false;
      function interrupt() { finish({ status: 'offline', pois: [] }); }
      interrupts.add(interrupt);
      function finish(value) {
        if (settled) return;
        settled = true;
        interrupts.delete(interrupt);
        clearTimeout(timer);
        resolve(value);
      }
      var timer = setTimeout(function () {
        finish({ status: 'timeout', info: '周边搜索超时', pois: [] });
      }, 10000);

      try {
        var search = new AMap.PlaceSearch({ city: city || '', type: type, pageSize: 50, extensions: 'all' });
        var center = new AMap.LngLat(station.lng, station.lat);
        getDebug().poiRequests = (getDebug().poiRequests || 0) + 1;
        search.searchNearBy('', center, radius, function (status, result) {
          if (settled) return;
          if (token !== queryToken) {
            finish({ status: 'cancelled', pois: [] });
            return;
          }
          var info = typeof result === 'string' ? result : (result && result.info) || '';
          if (status !== 'complete') {
            finish({ status: status, info: info, pois: [] });
            return;
          }
          if (!result || !result.poiList || !result.poiList.pois) {
            finish({ status: 'error', info: '周边搜索未返回店铺列表', pois: [] });
            return;
          }
          try {
            var pois = extractPois(result, station).filter(function (poi) {
              return poi.category === category;
            });
            finish({ status: status, info: info, pois: pois });
          } catch (err) {
            finish({ status: 'error', info: messageOf(err), pois: [] });
          }
        });
      } catch (err) {
        finish({ status: 'error', info: messageOf(err), pois: [] });
      }
    });
  }

  function succeeded(result) {
    return result.status === 'complete' || result.status === 'no_data';
  }

  async function loadPoiForTarget(target, category, radius, city) {
    var token = queryToken;
    var cacheKey = poiCacheKey(city, target, category, radius);
    var result = cache.get(cacheKey);
    if (result) {
      getDebug().poiCacheHits = (getDebug().poiCacheHits || 0) + 1;
    } else {
      result = await searchPoisNearStation(target, category, radius, city);
      if (token !== queryToken || result.status === 'offline') return result;
      if (!succeeded(result)) {
        if (offline()) return { status: 'offline' };
        getDebug().poiErrors.push(target.name + '：' + (result.info || result.status));
        return result;
      }
      cache.set(cacheKey, result);
    }
    return result;
  }

  function mergeTarget(target, result) {
    if (target.walkRadius) {
      walkPoints.add(poiStationKey(target));
      // 同一个搜索圆可能用于不同方案，缓存命中时也要按本次折线过滤。
      poiStore.merge(result.pois.filter(function (poi) {
        return walkingPoi.match(poi, currentLegs);
      }));
    } else {
      queried[poiStationKey(target)] = true;
      poiStore.merge(result.pois, target);
    }
  }

  async function ensurePoiForTarget(target, category, radius, city) {
    var token = queryToken;
    var result = await loadPoiForTarget(target, category, radius, city);
    if (token === queryToken && succeeded(result)) mergeTarget(target, result);
    return result;
  }

  // 关键站：B 站 + B 前 5 站 + 上下车站/换乘站，去重后最多 8 个（D10 配额控制）
  function selectKeyStations(stations) {
    // 同一站可多次经过，按访问顺序倒推，不能用离目的地最近的站代替下车站。
    var route = [];
    stations.forEach(function (station) {
      (station.visits || []).forEach(function (visit) {
        if (Number.isInteger(visit.order)) route[visit.order] = station;
      });
    });
    if (!route.length) route = stations;
    var keys = [];
    var seen = {};
    function add(station) {
      if (!station) return;
      var key = poiStationKey(station);
      if (!key || seen[key]) return;
      seen[key] = true;
      keys.push(station);
    }
    for (var i = route.length - 1; i >= 0 && keys.length < 6; i--) add(route[i]);
    // 角色优先级：上车站、下车站优先于换乘站，避免 8 个名额被换乘站占满
    route.forEach(function (station) { if (station.board) add(station); });
    route.forEach(function (station) { if (station.alight) add(station); });
    route.forEach(function (station) { if (station.transfer) add(station); });
    getDebug().poiKeyTruncated = keys.length > 8;
    getDebug().poiKeyCount = Math.min(keys.length, 8);
    return keys.slice(0, 8);
  }

  function begin(walkLegs) {
    paused = null;
    if (walkLegs) {
      currentLegs = walkLegs;
      // 车站重查成功后，之前失败的补查点可能已经不需要了。
      failures.forEach(function (failure, key) {
        if (failure.target.walkRadius) failures.delete(key);
      });
    }
    return ++queryToken;
  }

  async function query({ token, targets, walkLegs, stations, category, radius, city, onWalking }) {
    async function queryTargets(list, remainingWalks) {
      // 两个任务共用游标，任一个完成就接下一站，不必等另一站。
      var next = 0;
      var stopped = false;
      var results = [];
      async function worker() {
        while (next < list.length && token === queryToken && !stopped && !offline()) {
          var index = next++;
          var target = list[index];
          try {
            results[index] = await loadPoiForTarget(target, category, target.walkRadius || radius, city);
          } catch (err) {
            results[index] = { status: 'error', info: messageOf(err) };
          }
          if (results[index].status === 'offline') stopped = true;
        }
      }
      await Promise.all([worker(), worker()]);
      if (token !== queryToken) return;

      // 同店取首次命中的坐标，按原站序合并，避免受网络返回顺序影响。
      var remaining = [];
      list.forEach(function (target, index) {
        var result = results[index];
        if (!result || result.status === 'offline') {
          remaining.push(target);
          return;
        }
        var key = poiStationKey(target);
        if (succeeded(result)) {
          mergeTarget(target, result);
          failures.delete(key);
        } else {
          failures.set(key, { target: target, reason: result.info || result.status });
        }
      });
      if (remaining.length) paused = { targets: remaining, walkLegs: remainingWalks };
    }

    await queryTargets(targets, walkLegs);
    if (token !== queryToken) return;
    if (!paused && walkLegs && walkLegs.length) {
      var covered = stations.filter(function (station) {
        return queried[poiStationKey(station)];
      });
      var points = walkingPoi.searchPoints(walkLegs, covered, radius);
      if (points.length) {
        onWalking();
        await queryTargets(points);
      }
    }
    if (token !== queryToken) return;
    Object.values(poiStore.shops).forEach(function (shop) {
      shop.walkMatch = walkingPoi.match(shop, currentLegs);
    });
  }

  function failedTargets() {
    return Array.from(failures.values(), function (failure) { return failure.target; });
  }

  return {
    begin, query, reset, selectKeyStations, failedTargets,
    ensurePoiForTarget, searchPoisNearStation, extractPois, poiCacheKey,
    get walkLegs() { return currentLegs; },
    get paused() { return paused; },
    get walkPointCount() { return walkPoints.size; },
    get token() { return queryToken; },
    get queried() { return queried; },
    cache, failures,
  };
};
