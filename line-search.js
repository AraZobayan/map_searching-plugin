/* 高德线路站表、备用数据源和缓存。查询时再读取异步加载的地图 SDK。 */
window.createMetroLineSearch = function (options) {
  'use strict';

  var { routeParser, getAMap, messageOf, onCollect } = options;
  var toArrayLike = routeParser.toArrayLike;
  var lineCache = window.createMetroCache(64);

  function lineCacheKey(city, lineName) {
    return String(city || '') + '|' + lineName;
  }

  // 先试「地铁1号线」，再试「杭州地铁1号线」「1号线」
  function lineNameCandidates(cityName, lineName) {
    var candidates = [lineName];
    var cityBase = String(cityName || '').replace(/市$/, '');
    if (cityBase && lineName.indexOf(cityBase) !== 0) candidates.push(cityBase + lineName);
    var stripped = lineName.replace(/^(地铁|公交|快速公交|BRT)/, '');
    if (stripped && stripped !== lineName) candidates.push(stripped);
    return candidates.filter(function (name, index) {
      return name && candidates.indexOf(name) === index;
    });
  }

  // 线路名归一化：去掉括号注释、城市前缀和「地铁/公交」前缀，用于 POI buslines 比对
  function lineNameKey(name) {
    var text = String(name || '').replace(/[\(（].*$/, '').trim();
    text = text.replace(/^.*?(?:地铁|公交|快速公交|BRT)/, '');
    return text;
  }

  function poiHasLine(poi, lineName) {
    var target = lineNameKey(lineName);
    if (!target) return false;
    var rawList = poi && poi.buslines;
    var buslines = typeof rawList === 'string' ? [rawList] : toArrayLike(rawList);
    for (var i = 0; i < buslines.length; i += 1) {
      var raw = buslines[i];
      var name = typeof raw === 'string' ? raw : (raw && (raw.name || raw.line_name || ''));
      if (name && lineNameKey(name) === target) return true;
    }
    return false;
  }

  // 路线上下文：折线点（用于投影排序）+ 外接矩形（PlaceSearch 范围）
  function buildRouteContext(plans) {
    var ordered = [];
    if (plans && plans[0]) {
      routeParser.planPaths(plans[0]).forEach(function (path) {
        path.forEach(function (point) { ordered.push(point); });
      });
    }
    var all = ordered.slice();
    (plans || []).forEach(function (plan) {
      routeParser.planSegments(plan).forEach(function (segment) {
        if (routeParser.segmentMode(segment) === 'WALK') return;
        var ends = routeParser.segmentStations(segment);
        if (ends.on) all.push([ends.on.lng, ends.on.lat]);
        if (ends.off) all.push([ends.off.lng, ends.off.lat]);
      });
    });
    if (!all.length) return null;
    var minLng = Infinity;
    var minLat = Infinity;
    var maxLng = -Infinity;
    var maxLat = -Infinity;
    all.forEach(function (point) {
      if (point[0] < minLng) minLng = point[0];
      if (point[0] > maxLng) maxLng = point[0];
      if (point[1] < minLat) minLat = point[1];
      if (point[1] > maxLat) maxLat = point[1];
    });
    var pad = 0.02; // 约 2 公里，覆盖线路两侧的地铁站
    var bounds;
    try {
      var AMap = getAMap();
      bounds = new AMap.Bounds([minLng - pad, minLat - pad], [maxLng + pad, maxLat + pad]);
    } catch (err) {
      bounds = [[minLng - pad, minLat - pad], [maxLng + pad, maxLat + pad]];
    }
    return {
      plan: plans.length === 1 ? plans[0] : null,
      routePoints: ordered.length > 1 ? ordered : all,
      bounds: bounds,
    };
  }

  function resultKeys(result) {
    if (!result || typeof result !== 'object') return '';
    return Object.keys(result).join(',');
  }

  function firstItemKeys(items) {
    if (!items || !items.length) return '';
    var first = items[0];
    if (!first || typeof first !== 'object') return typeof first;
    return Object.keys(first).join(',');
  }

  function firstBuslineKeys(items) {
    if (!items || !items.length || !items[0] || !items[0].buslines) return '';
    var buslines = toArrayLike(items[0].buslines);
    if (!buslines.length) return '';
    var first = buslines[0];
    return first && typeof first === 'object' ? Object.keys(first).join(',') : typeof first;
  }

  function extractItems(source, result) {
    if (!result || typeof result !== 'object') return [];
    if (source === 'LineSearch') {
      var stations = [];
      toArrayLike(result.lineInfo).forEach(function (line, index) {
        // 高德 JS API 2.0 的 LineSearch 也会把整线站表放在 via_stops。
        var stops = toArrayLike(line && line.stations);
        if (stops.length < 2) stops = toArrayLike(line && line.via_stops);
        stops.forEach(function (stop) {
          if (!stop || typeof stop !== 'object') return;
          // 带上线路名，防止关键词「1号线」模糊命中「11号线」
          stations.push(Object.assign({}, stop, { __lineName: line.name || '', __lineIndex: index }));
        });
      });
      return stations;
    }
    if (source === 'StationSearch') {
      if (Array.isArray(result.stationInfo)) return result.stationInfo;
      if (Array.isArray(result.stationList)) return result.stationList;
      if (result.poiList && Array.isArray(result.poiList.pois)) return result.poiList.pois;
    }
    if (result.poiList && Array.isArray(result.poiList.pois)) return result.poiList.pois;
    // 兜底：取第一个数组属性
    var keys = Object.keys(result);
    for (var i = 0; i < keys.length; i += 1) {
      if (Array.isArray(result[keys[i]])) return result[keys[i]];
    }
    return [];
  }

  function countRawResults(source, result) {
    if (!result || typeof result !== 'object') return 0;
    if (source === 'LineSearch') return toArrayLike(result.lineInfo).length;
    if (source === 'StationSearch') {
      return toArrayLike(result.stationInfo || result.stationList ||
        (result.poiList && result.poiList.pois)).length;
    }
    return toArrayLike(result.poiList && result.poiList.pois).length;
  }

  // 统一的搜索包装：8 秒超时 + 记录 status/info/结果字段名，便于诊断
  function runSearch(source, keyword, runner) {
    return new Promise(function (resolve) {
      var settled = false;
      function finish(payload) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        var result = payload.result;
        var items = extractItems(source, result);
        var firstKeys = '';
        if (source === 'LineSearch') {
          var firstLine = toArrayLike(result && result.lineInfo)[0];
          firstKeys = firstLine ? Object.keys(firstLine).join(',') : '';
        } else {
          firstKeys = firstItemKeys(items);
        }
        resolve({
          source: source,
          keyword: keyword,
          status: payload.status || 'error',
          info: payload.info !== undefined ? payload.info : ((result && result.info) || ''),
          resultKeys: resultKeys(result),
          firstKeys: firstKeys,
          buslineKeys: firstBuslineKeys(items),
          items: items,
          count: countRawResults(source, result),
          stationCount: items.length,
        });
      }
      var timer = setTimeout(function () {
        finish({ status: 'timeout', info: '8 秒未回调' });
      }, 8000);
      try {
        runner(finish);
      } catch (err) {
        finish({ status: 'error', info: messageOf(err) });
      }
    });
  }

  // 切换到另一方案时，同一城市和关键词的整线请求可以继续共用。
  var pendingLineSearches = new Map();
  function runLineSearch(city, keyword) {
    var key = lineCacheKey(city, keyword);
    if (pendingLineSearches.has(key)) return pendingLineSearches.get(key);
    var request = runSearch('LineSearch', keyword, function (finish) {
      var Ctor = getAMap().LineSearch;
      if (!Ctor) {
        finish({ status: 'unsupported', info: 'AMap.LineSearch 不存在' });
        return;
      }
      var search;
      try {
        search = new Ctor({ city: city, pageSize: 50, extensions: 'all' });
      } catch (err) {
        finish({ status: 'error', info: messageOf(err) });
        return;
      }
      search.search(keyword, function (status, result) {
        finish({ status: status, result: result });
      });
    }).finally(function () { pendingLineSearches.delete(key); });
    pendingLineSearches.set(key, request);
    return request;
  }

  function runStationSearch(city, keyword) {
    return runSearch('StationSearch', keyword, function (finish) {
      var Ctor = getAMap().StationSearch;
      if (!Ctor) {
        finish({ status: 'unsupported', info: 'AMap.StationSearch 不存在' });
        return;
      }
      var search;
      try {
        search = new Ctor({ city: city, pageSize: 50 });
      } catch (err) {
        finish({ status: 'error', info: messageOf(err) });
        return;
      }
      search.search(keyword, function (status, result) {
        finish({ status: status, result: result });
      });
    });
  }

  function runPlaceKeyword(city, keyword) {
    return runSearch('PlaceSearch 关键字', keyword, function (finish) {
      var Ctor = getAMap().PlaceSearch;
      if (!Ctor) {
        finish({ status: 'unsupported', info: 'AMap.PlaceSearch 不存在' });
        return;
      }
      var search;
      try {
        search = new Ctor({ type: '150500', pageSize: 50, extensions: 'all', city: city, citylimit: true });
      } catch (err) {
        finish({ status: 'error', info: messageOf(err) });
        return;
      }
      search.search(keyword, function (status, result) {
        finish({ status: status, result: result });
      });
    });
  }

  function runPlaceBounds(city, keyword, context) {
    return runSearch('PlaceSearch 范围', keyword, function (finish) {
      var Ctor = getAMap().PlaceSearch;
      if (!Ctor) {
        finish({ status: 'unsupported', info: 'AMap.PlaceSearch 不存在' });
        return;
      }
      if (!context || !context.bounds) {
        finish({ status: 'unsupported', info: '没有路线外接矩形' });
        return;
      }
      var search;
      try {
        search = new Ctor({ type: '150500', pageSize: 50, extensions: 'all' });
      } catch (err) {
        finish({ status: 'error', info: messageOf(err) });
        return;
      }
      if (typeof search.searchInBounds !== 'function') {
        finish({ status: 'unsupported', info: 'PlaceSearch 没有 searchInBounds 方法' });
        return;
      }
      search.searchInBounds(keyword, context.bounds, function (status, result) {
        finish({ status: status, result: result });
      });
    });
  }

  function matchedStationsFromItems(items, lineName) {
    var stations = [];
    toArrayLike(items).forEach(function (item) {
      if (!poiHasLine(item, lineName)) return;
      var stop = routeParser.normalizeStop(item);
      if (stop) stations.push(stop);
    });
    return stations;
  }

  // 按 1→2→3→4 依次尝试四种来源；主流程命中即停，测试按钮 runAll=true 全跑一遍
  function collectViaStations(city, cityName, lineName, context, runAll, isCurrent) {
    if (onCollect) onCollect();
    var keywords = lineNameCandidates(cityName, lineName);
    var sources = [
      {
        name: 'LineSearch',
        keywords: keywords,
        lineSpecific: true,
        run: function (keyword) { return runLineSearch(city, keyword); },
      },
      {
        name: 'StationSearch',
        keywords: keywords,
        lineSpecific: false,
        run: function (keyword) { return runStationSearch(city, keyword); },
      },
      {
        name: 'PlaceSearch 关键字',
        keywords: ['地铁站'],
        lineSpecific: false,
        run: function (keyword) { return runPlaceKeyword(city, keyword); },
      },
      {
        name: 'PlaceSearch 范围',
        keywords: ['', '地铁站'],
        lineSpecific: false,
        run: function (keyword) { return runPlaceBounds(city, keyword, context); },
      },
    ];
    var attempts = [];
    var adopted = null;
    var sourceIndex = 0;

    function nextSource() {
      if (sourceIndex >= sources.length) {
        return Promise.resolve({
          stations: adopted ? adopted.stations : [],
          attempts: attempts,
          source: adopted ? adopted.source : '',
          keyword: adopted ? adopted.keyword : '',
          status: adopted ? 'hit' : 'miss',
        });
      }
      var source = sources[sourceIndex];
      var keywordIndex = 0;

      function nextKeyword() {
        if (isCurrent && !isCurrent()) {
          return Promise.resolve({ status: 'cancelled', stations: [], attempts: attempts });
        }
        if (window.navigator && window.navigator.onLine === false) {
          return Promise.resolve({ status: 'offline', stations: [], attempts: attempts });
        }
        if (keywordIndex >= source.keywords.length) {
          sourceIndex += 1;
          return nextSource();
        }
        var keyword = source.keywords[keywordIndex];
        keywordIndex += 1;
        return source.run(keyword).then(function (res) {
          var matched;
          var directions = [];
          if (source.lineSpecific) {
            var groups = new Map();
            res.items.forEach(function (item) {
              // LineSearch 返回的线路名要和目标线路一致，避免「1号线」命中「11号线」
              if (item.__lineName && lineNameKey(item.__lineName) !== lineNameKey(lineName)) return;
              var stop = routeParser.normalizeStop(item);
              if (!stop) return;
              if (!groups.has(item.__lineIndex)) {
                groups.set(item.__lineIndex, { name: item.__lineName, stations: [] });
              }
              groups.get(item.__lineIndex).stations.push(stop);
            });
            directions = Array.from(groups.values()).filter(function (group) { return group.stations.length >= 2; });
            // stations 供诊断展示，行程匹配时按段从 directions 取站序。
            matched = directions.length ? directions[0].stations : [];
          } else {
            matched = matchedStationsFromItems(res.items, lineName);
          }
          attempts.push({
            source: source.name,
            keyword: keyword,
            status: res.status,
            info: res.info || '',
            rawCount: res.count || 0,
            matchedCount: matched.length,
            resultKeys: res.resultKeys || '',
            firstKeys: res.firstKeys || '',
            buslineKeys: res.buslineKeys || '',
          });
          if (res.status === 'complete' && matched.length >= 2) {
            // LineSearch 返回的就是线路有序站序列，不能按路线投影重排；其他来源是无序 POI 才排序
            if (!source.lineSpecific) routeParser.sortStationsByRoute(matched, context && context.routePoints);
            if (!adopted) {
              adopted = { source: source.name, keyword: keyword, stations: matched, directions: directions };
            }
            if (!runAll) {
              return {
                stations: matched,
                directions: directions,
                attempts: attempts,
                source: source.name,
                keyword: keyword,
                status: 'hit',
              };
            }
          }
          return nextKeyword();
        });
      }
      return nextKeyword();
    }
    return nextSource();
  }

  // 备用来源可能只查了方案的外接矩形，站序也依赖当前路径。
  // 按方案保留其请求，方案释放后缓存随之释放。失败和未命中不保留。
  var planLineRequests = new WeakMap();
  function loadLineStations(city, cityName, lineName, context, isCurrent) {
    var cacheKey = lineCacheKey(city, lineName);
    var cached = lineCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    var scope = (context && context.plan) || context || lineCache;
    var requests = planLineRequests.get(scope);
    if (!requests) {
      requests = new Map();
      planLineRequests.set(scope, requests);
    }
    var pending = requests.get(cacheKey);
    if (pending) {
      // A → B → A 时，仍在进行的同方案请求随新的选择继续。
      pending.isCurrent = isCurrent;
      return pending.promise;
    }
    pending = { isCurrent: isCurrent };
    pending.promise = collectViaStations(city, cityName, lineName, context, false, function () {
      return !pending.isCurrent || pending.isCurrent();
    }).then(function (result) {
      var info = Object.assign({ lineName: lineName }, result);
      if (info.status === 'hit' && info.source === 'LineSearch') lineCache.set(cacheKey, info);
      if (info.status !== 'hit' || !context || info.source === 'LineSearch') requests.delete(cacheKey);
      return info;
    }).catch(function (err) {
      requests.delete(cacheKey);
      throw err;
    });
    requests.set(cacheKey, pending);
    return pending.promise;
  }

  async function loadAllLineStations(city, cityName, lineNames, context, isCurrent) {
    var map = {};
    for (var lineName of lineNames || []) {
      if (isCurrent && !isCurrent()) break;
      map[lineName] = await loadLineStations(city, cityName, lineName, context, isCurrent);
    }
    return map;
  }

  return {
    cache: lineCache,
    buildRouteContext, loadLineStations, loadAllLineStations, collectViaStations,
    // 保留调试面板和控制台使用的单项诊断接口。
    lineNameCandidates, lineNameKey, poiHasLine, matchedStationsFromItems,
    runLineSearch, runStationSearch, runPlaceKeyword, runPlaceBounds,
    extractItems, resultKeys, firstItemKeys, firstBuslineKeys,
  };
};
