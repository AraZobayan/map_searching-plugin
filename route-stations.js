/* 高德换乘方案的路段、折线、站序和换乘关系。 */
window.createMetroRouteParser = function (toLngLat, travelTime) {
  'use strict';

  // ------------------------------------------------------- 站点合并与去重

  function normalizeStop(stop) {
    if (!stop) return null;
    // 兼容两种形态：带 location 的原始站，和已归一化的 {lng,lat} 站
    var ll = toLngLat(stop.location) || toLngLat(stop);
    if (!ll) return null;
    return {
      name: stop.name || '未命名站点',
      id: stop.id ? String(stop.id) : '',
      lng: ll.getLng(),
      lat: ll.getLat(),
    };
  }

  // 同一个站可能一次带 id、一次只有坐标，所以两种键都要认
  function stationKeys(stop) {
    var keys = [];
    if (stop.id) keys.push('id:' + stop.id);
    keys.push('ll:' + stop.lng.toFixed(6) + ',' + stop.lat.toFixed(6));
    return keys;
  }

  function sameStation(a, b) {
    if (!a || !b) return false;
    if (a.id && b.id && a.id === b.id) return true;
    return Math.abs(a.lng - b.lng) < 1e-6 && Math.abs(a.lat - b.lat) < 1e-6;
  }

  // -------------------------------------------------- 解析 Transfer 段（2.0 真实结构优先）

  // 旧结构兼容用：判断一个对象像不像「公交线路」
  function isBuslineLike(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    var hasStops = !!(value.departure_stop || value.arrival_stop || value.via_stops);
    if (!hasStops) return false;
    return !!(value.name || value.type || value.id ||
      value.path !== undefined || value.polyline !== undefined || value.distance !== undefined);
  }

  // 数组、类数组对象、单个对象都转成数组
  function toArrayLike(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value;
    if (typeof value === 'object') {
      if (isBuslineLike(value)) return [value];
      return Object.keys(value).map(function (key) { return value[key]; });
    }
    return [];
  }

  function readBuslines(value) {
    return toArrayLike(value).filter(isBuslineLike);
  }

  function planSegments(plan) {
    if (!plan || typeof plan !== 'object') return [];
    var segments = plan.segments;
    if (!segments) return [];
    if (Array.isArray(segments)) return segments;
    if (segments.walking || segments.transit || segments.transit_mode) return [segments];
    return toArrayLike(segments);
  }

  // 段类型：2.0 真实结构在 segment.transit_mode（WALK / SUBWAY / BUS）
  function segmentMode(segment) {
    if (!segment || typeof segment !== 'object') return '';
    var mode = String(segment.transit_mode || '').toUpperCase();
    if (mode) return mode;
    if (segment.walking) return 'WALK';
    if (segment.transit && (segment.transit.on_station || segment.transit.off_station)) return 'TRANSIT';
    if (segment.transit && (segment.transit.buslines || segment.buslines)) return 'BUS';
    return '';
  }

  function segmentTransit(segment) {
    return (segment && segment.transit) || {};
  }

  function transferLineName(segment) {
    var lines = segmentTransit(segment).lines;
    if (!Array.isArray(lines) || lines.length !== 1 || typeof lines[0]?.name !== 'string') return '';
    return lines[0].name;
  }

  // 多条备选线路时仍按乘车说明识别本段实际使用的线路。
  function segmentLineName(segment) {
    var name = transferLineName(segment).replace(/[(（].*$/, '').trim();
    if (name) return name;
    var instruction = String((segment && segment.instruction) || '').trim();
    if (instruction) {
      var match = instruction.match(/乘坐(.+?)[\(（]/);
      if (match && match[1]) return match[1].trim();
      match = instruction.match(/乘坐([^，,。;；\s]+?号线)/);
      if (match && match[1]) return match[1].trim();
      match = instruction.match(/乘坐([^，,。;；\s]+?路)/);
      if (match && match[1]) return match[1].trim();
      // 抽不到就用整段说明当名字
      return instruction;
    }
    // 旧结构兼容：busline.name
    var legacy = readBuslines(segmentTransit(segment).buslines)[0];
    return (legacy && (legacy.name || legacy.type)) || '';
  }

  // 段的折线：真实结构在 transit.path；旧结构兼容 walking.steps / buslines[].path
  function segmentPathPoints(segment) {
    var transit = segmentTransit(segment);
    var path = normalizePath(transit.path);
    if (path.length > 1) return path;

    // 旧版步行段：segment.walking.steps[].path
    var walking = (segment && segment.walking) || transit.walking;
    if (walking && walking.steps) {
      var walkPoints = [];
      toArrayLike(walking.steps).forEach(function (step) {
        normalizePath(step && step.path).forEach(function (point) { walkPoints.push(point); });
      });
      if (walkPoints.length > 1) return walkPoints;
    }

    // 真实结构里步行段的 steps 也可能挂在 transit.steps 下
    if (transit.steps) {
      var stepPoints = [];
      toArrayLike(transit.steps).forEach(function (step) {
        normalizePath(step && step.path).forEach(function (point) { stepPoints.push(point); });
      });
      if (stepPoints.length > 1) return stepPoints;
    }

    // 旧结构兼容：buslines[0].path / polyline / 站点坐标
    var legacy = readBuslines(transit.buslines)[0];
    if (legacy) {
      var legacyPath = normalizePath(legacy.path);
      if (legacyPath.length < 2) legacyPath = normalizePath(legacy.polyline);
      if (legacyPath.length < 2) legacyPath = buslineStopPoints(legacy);
      if (legacyPath.length > 1) return legacyPath;
    }
    return [];
  }

  // 段的上/下车站：真实结构 transit.on_station / off_station；旧结构兼容 buslines
  function segmentStations(segment) {
    var transit = segmentTransit(segment);
    var on = normalizeStop(transit.on_station) || normalizeStop(transit.departure_stop);
    var off = normalizeStop(transit.off_station) || normalizeStop(transit.arrival_stop);
    var legacy = readBuslines(transit.buslines)[0];
    if (legacy) {
      if (!on) on = normalizeStop(legacy.departure_stop);
      if (!off) off = normalizeStop(legacy.arrival_stop);
    }
    return { on: on, off: off, legacy: legacy };
  }

  function validTransferStop(stop) {
    // 空坐标分量转成数字后可能为 0，国内城市的经纬度均不在零度线上。
    return stop && Number.isFinite(stop.lng) && Number.isFinite(stop.lat) &&
      stop.lng !== 0 && stop.lat !== 0 && Math.abs(stop.lng) <= 180 && Math.abs(stop.lat) <= 90;
  }

  // Transfer 给出的是这一段实际乘坐的站序，不按整线或折线重新排序。
  // 返回 null 表示需要补站。只有明确的 0 才能把空站表当成相邻两站。
  function transferStops(segment, ends) {
    var transit = segmentTransit(segment);
    var count = transit.via_num;
    if (typeof count === 'string' && /^\d+$/.test(count.trim())) count = Number(count);
    if (!Number.isInteger(count) || count < 0) return null;
    var raw = transit.via_stops;
    if (count === 0 && raw == null) raw = [];
    if (!Array.isArray(raw) || raw.length !== count) return null;

    ends = ends || segmentStations(segment);
    if (!validTransferStop(ends.on) || !validTransferStop(ends.off)) return null;
    var stops = [ends.on];
    for (var item of raw) {
      var stop;
      try {
        stop = normalizeStop(item);
      } catch (err) {
        // SDK 可能拒绝构造无效坐标，此时仍可从线路站表恢复。
        return null;
      }
      if (!validTransferStop(stop) || !String(item.name || '').trim() ||
          sameStation(stops[stops.length - 1], stop)) return null;
      stops.push(stop);
    }
    if (sameStation(stops[stops.length - 1], ends.off)) return null;
    stops.push(ends.off);
    return stops;
  }

  // 同名线路可能乘坐多次，先逐段判断是否需要补站，再按出现顺序去重。
  function planLineNames(plan, options) {
    var names = [];
    planSegments(plan).forEach(function (segment) {
      if (segmentMode(segment) === 'WALK') return;
      if (options && options.missingOnly && transferStops(segment)) return;
      var name = segmentLineName(segment);
      if (name && names.indexOf(name) < 0) names.push(name);
    });
    return names;
  }

  function collectPlanLineNames(plans) {
    var names = [];
    (plans || []).forEach(function (plan) {
      planLineNames(plan).forEach(function (name) {
        if (names.indexOf(name) < 0) names.push(name);
      });
    });
    return names;
  }

  // 高德返回的 path / polyline 可能是 LngLat 数组、[lng,lat] 数组、"lng,lat;lng,lat" 字符串，
  // 统一转成 [[lng, lat], ...]，保证 Polyline 一定拿到合法坐标
  function normalizePath(raw) {
    var points = [];
    if (!raw) return points;
    if (typeof raw === 'string') {
      raw.split(';').forEach(function (pair) {
        var ll = toLngLat(pair);
        if (ll) points.push([ll.getLng(), ll.getLat()]);
      });
      return points;
    }
    if (Array.isArray(raw)) {
      // 单个点：[lng, lat]
      if (raw.length >= 2 && typeof raw[0] === 'number' && typeof raw[1] === 'number') {
        var single = toLngLat(raw);
        if (single) points.push([single.getLng(), single.getLat()]);
        return points;
      }
      raw.forEach(function (item) {
        var ll = toLngLat(item);
        if (ll) points.push([ll.getLng(), ll.getLat()]);
      });
      return points;
    }
    var one = toLngLat(raw);
    if (one) points.push([one.getLng(), one.getLat()]);
    return points;
  }

  // 一条公交线路上按顺序的站点坐标：上车站 → 途经站 → 下车站
  function buslineStopPoints(busline) {
    var points = [];
    function add(stop) {
      var normalized = normalizeStop(stop);
      if (normalized) points.push([normalized.lng, normalized.lat]);
    }
    add(busline.departure_stop);
    toArrayLike(busline.via_stops).forEach(add);
    add(busline.arrival_stop);
    return points;
  }

  // 整个方案按顺序的站点坐标（跨换乘段串联），作为拿不到 path 时的兜底折线
  function planStopsPath(plan) {
    var points = [];
    function push(point) {
      var last = points[points.length - 1];
      if (!last || last[0] !== point[0] || last[1] !== point[1]) points.push(point);
    }
    planSegments(plan).forEach(function (segment) {
      var mode = segmentMode(segment);
      if (!mode || mode === 'WALK') return;
      var ends = segmentStations(segment);
      var stops = transferStops(segment, ends);
      if (stops) {
        stops.forEach(function (stop) { push([stop.lng, stop.lat]); });
        return;
      }
      if (ends.on) push([ends.on.lng, ends.on.lat]);
      // 旧结构兼容：busline 的 via_stops
      if (ends.legacy) {
        toArrayLike(ends.legacy.via_stops).forEach(function (rawStop) {
          var stop = normalizeStop(rawStop);
          if (stop) push([stop.lng, stop.lat]);
        });
      }
      if (ends.off) push([ends.off.lng, ends.off.lat]);
    });
    return points;
  }

  // 保留折线对应的原始路段，缺少路径的段不会让后续图例错位。
  function planLegs(plan) {
    var legs = [];
    planSegments(plan).forEach(function (segment) {
      var path = segmentPathPoints(segment);
      if (path.length > 1) legs.push({ segment: segment, points: path });
    });
    return legs;
  }

  function planPaths(plan) {
    return planLegs(plan).map(function (leg) { return leg.points; });
  }

  // 按站点在路线折线上的投影位置排序（沿线找店需要按顺序看站）
  function sortStationsByRoute(stations, routePoints) {
    if (!routePoints || routePoints.length < 2 || !stations.length) return stations;
    var cumulative = [0];
    for (var i = 1; i < routePoints.length; i += 1) {
      var dx = routePoints[i][0] - routePoints[i - 1][0];
      var dy = routePoints[i][1] - routePoints[i - 1][1];
      cumulative.push(cumulative[i - 1] + Math.sqrt(dx * dx + dy * dy));
    }
    stations.forEach(function (station) {
      var best = Infinity;
      var bestPos = 0;
      for (var j = 1; j < routePoints.length; j += 1) {
        var a = routePoints[j - 1];
        var b = routePoints[j];
        var vx = b[0] - a[0];
        var vy = b[1] - a[1];
        var lengthSq = vx * vx + vy * vy;
        var t = lengthSq ? ((station.lng - a[0]) * vx + (station.lat - a[1]) * vy) / lengthSq : 0;
        t = Math.max(0, Math.min(1, t));
        var px = a[0] + t * vx;
        var py = a[1] + t * vy;
        var dist = (station.lng - px) * (station.lng - px) + (station.lat - py) * (station.lat - py);
        if (dist < best) {
          best = dist;
          bestPos = cumulative[j - 1] + t * Math.sqrt(lengthSq);
        }
      }
      station.routePos = bestPos;
      station.routeDistance = Math.sqrt(best);
    });
    return stations.sort(function (a, b) { return a.routePos - b.routePos; });
  }

  // 仅在比对同一条线路的方案站和站表时使用。不同接口的站点编号可能完全不同。
  function metroAlias(a, b) {
    if (!a.name || !b.name || a.name === b.name) return false;
    var suffix = /[(（]地铁站[)）]$/;
    if (a.name.replace(suffix, '').trim() !== b.name.replace(suffix, '').trim()) return false;
    if (!suffix.test(a.name) && !suffix.test(b.name)) return false;
    return travelTime.distanceMeters([a.lng, a.lat], [b.lng, b.lat]) <= 300;
  }

  // 无折线时只用能确认的站点截取，不能把最近的相邻站当作上下车站。
  function locateStationIndex(sequence, target) {
    if (!sequence || !sequence.length || !target) return -1;
    var i;
    if (target.id) {
      for (i = 0; i < sequence.length; i += 1) {
        if (sequence[i].id && String(sequence[i].id) === String(target.id)) return i;
      }
    }
    for (i = 0; i < sequence.length; i += 1) {
      if (sameStation(sequence[i], target)) return i;
    }
    if (target.name && target.name !== '未命名站点') {
      for (i = 0; i < sequence.length; i += 1) {
        if (sequence[i].name === target.name || metroAlias(sequence[i], target)) return i;
      }
    }
    return -1;
  }

  // 缓存与方向无关。同一方案也可能在不同路段乘坐同名线路的不同方向。
  function directionForSegment(segment, info) {
    if (!info || !info.directions || !info.directions.length) return info;
    var ends = segmentStations(segment);
    var instruction = (transferLineName(segment) + ' ' + (segment.instruction || ''))
      .replace(/（/g, '(').replace(/）/g, ')');
    var candidates = [];
    info.directions.forEach(function (group) {
      var on = locateStationIndex(group.stations, ends.on);
      var off = locateStationIndex(group.stations, ends.off);
      var direction = group.name.match(/[（(]([^()（）]+)[）)]/);
      var named = !!direction && instruction.includes('(' + direction[1] + ')');
      if (on < 0 || off < 0) {
        if (named || info.directions.length === 1) candidates.push({ group: group, score: named ? 2 : 0 });
        return;
      }
      if (on === off || (on > off && (info.directions.length > 1 || segmentMode(segment) === 'BUS'))) return;
      // 首尾齐全优先，再看明确方向，最后按编号或坐标精确命中的端点数区分。
      var score = 4 + (named ? 3 : 0) + Number(sameStation(group.stations[on], ends.on)) +
        Number(sameStation(group.stations[off], ends.off));
      candidates.push({ group: group, score: score });
    });
    candidates.sort(function (a, b) { return b.score - a.score; });
    if (!candidates.length || (candidates.length > 1 && candidates[0].score === candidates[1].score)) return null;
    return candidates[0].group;
  }

  // 截取一段 transit 在整条线站序列中的区间（含上下车站）
  function segmentSliceStations(segment, lineInfo) {
    var ends = segmentStations(segment);
    var sequence = lineInfo && lineInfo.stations ? lineInfo.stations : [];
    if (!sequence.length || (!ends.on && !ends.off)) {
      return { stops: [], onIndex: -1, offIndex: -1, missing: true, ends: ends };
    }
    var onIndex = locateStationIndex(sequence, ends.on);
    var offIndex = locateStationIndex(sequence, ends.off);
    if (onIndex < 0 || offIndex < 0 || onIndex === offIndex) {
      return { stops: [], onIndex: onIndex, offIndex: offIndex, missing: true, ends: ends };
    }
    var start = Math.min(onIndex, offIndex);
    var end = Math.max(onIndex, offIndex);
    var stops = sequence.slice(start, end + 1);
    // 反向乘车：按行驶方向反转，保证段首是上车站、段尾是下车站
    if (offIndex < onIndex) stops = stops.slice().reverse();
    stops[0] = ends.on;
    stops[stops.length - 1] = ends.off;
    return {
      stops: stops,
      onIndex: onIndex,
      offIndex: offIndex,
      missing: false,
      reversed: offIndex < onIndex,
      ends: ends,
    };
  }

  function matchesEndpoint(stop, endpoint) {
    return sameStation(stop, endpoint) || metroAlias(stop, endpoint) ||
      (stop.name && stop.name !== '未命名站点' && stop.name === endpoint.name);
  }

  // 投影会把段外相邻站压到端点。只按里程筛选严格位于两端之间的途经站。
  function segmentArcSliceStations(segment, lineInfo) {
    var ends = segmentStations(segment);
    var stops = transferStops(segment, ends);
    if (stops) {
      return { method: 'transfer', stops: stops, ends: ends, missing: false,
        candidateCount: stops.length, keptCount: stops.length, dropped: [], droppedTotal: 0 };
    }
    var directional = lineInfo && lineInfo.directions && lineInfo.directions.length;
    lineInfo = directionForSegment(segment, lineInfo);
    var sequence = lineInfo && lineInfo.stations ? lineInfo.stations : [];
    var path = normalizePath(segmentTransit(segment).path);
    if (path.length < 2) {
      // 折线点数不够：退回旧下标法，并在调试区标注「里程法不可用」
      var indexFallback = segmentSliceStations(segment, lineInfo);
      return Object.assign({}, indexFallback, {
        method: 'index',
        mileageUnavailable: true,
        candidateCount: sequence.length,
        keptCount: indexFallback.stops.length,
        dropped: [],
        droppedTotal: 0,
        sOn: null,
        sOff: null,
      });
    }
    if (!sequence.length || !ends.on || !ends.off) {
      var fallback = segmentSliceStations(segment, lineInfo);
      return Object.assign({}, fallback, {
        method: 'index',
        candidateCount: sequence.length,
        keptCount: fallback.stops.length,
        dropped: [],
        droppedTotal: 0,
        sOn: null,
        sOff: null,
      });
    }

    if (directional) {
      var section = segmentSliceStations(segment, lineInfo);
      if (!section.missing) sequence = section.stops;
    }
    var cumulative = travelTime.pathCumulative(path);
    var onProjection = travelTime.projectPointOnPath([ends.on.lng, ends.on.lat], path, cumulative);
    var offProjection = travelTime.projectPointOnPath([ends.off.lng, ends.off.lat], path, cumulative);
    if (!isFinite(onProjection.s) || !isFinite(offProjection.s)) {
      var fallback2 = segmentSliceStations(segment, lineInfo);
      return Object.assign({}, fallback2, {
        method: 'index',
        candidateCount: sequence.length,
        keptCount: fallback2.stops.length,
        dropped: [],
        droppedTotal: 0,
        sOn: null,
        sOff: null,
      });
    }

    var low = Math.min(onProjection.s, offProjection.s);
    var high = Math.max(onProjection.s, offProjection.s);
    var kept = [];
    var dropped = [];
    sequence.forEach(function (stop) {
      if (matchesEndpoint(stop, ends.on) || matchesEndpoint(stop, ends.off)) return;
      var projection = travelTime.projectPointOnPath([stop.lng, stop.lat], path, cumulative);
      if (projection.distance > 300 || projection.s <= low || projection.s >= high) {
        dropped.push(stop.name);
        return;
      }
      kept.push({ stop: stop, s: projection.s });
    });

    kept.sort(function (a, b) {
      return onProjection.s <= offProjection.s ? a.s - b.s : b.s - a.s;
    });

    stops = [ends.on];
    kept.forEach(function (item) {
      var last = stops[stops.length - 1];
      if (last && (sameStation(last, item.stop) || (last.name && last.name === item.stop.name))) return;
      stops.push(item.stop);
    });
    stops.push(ends.off);

    return {
      method: 'arc',
      sOn: onProjection.s,
      sOff: offProjection.s,
      candidateCount: sequence.length,
      keptCount: stops.length,
      dropped: dropped.slice(0, 10),
      droppedTotal: dropped.length,
      mileageUnavailable: false,
      missing: false,
      stops: stops,
      ends: ends,
    };
  }

  // 每次建表使用独立索引。编号和坐标都指向首次见到的站点记录。
  function createStationIndex() {
    var byKey = {};
    return function (stop, alias) {
      var keys = stationKeys(stop);
      var station = null;
      keys.forEach(function (key) {
        if (!station && byKey[key]) station = byKey[key];
      });
      if (!station) station = alias;
      if (!station) {
        station = {
          key: keys[0],
          name: stop.name,
          id: stop.id,
          lng: stop.lng,
          lat: stop.lat,
          transfer: false,
          board: false,
          alight: false,
          via: false,
          visits: [],
          planIndexes: [],
          lines: [],
        };
      }
      keys.forEach(function (key) { byKey[key] = station; });
      return station;
    };
  }

  function addLine(station, lineName) {
    if (lineName && station.lines.indexOf(lineName) < 0) station.lines.push(lineName);
  }

  // 优先沿用经过段的站点标识，显示顺序仍按各线路的整线站序。
  function buildPoiStations(plan, lineStations, routeStations) {
    var index = createStationIndex();
    var ordered = new Set();
    var passed = routeStations.map(function (stop) {
      var station = index(stop);
      station.board = !!stop.board;
      station.alight = !!stop.alight;
      station.transfer = !!stop.transfer;
      station.via = !!stop.via;
      station.planIndexes = stop.planIndexes ? stop.planIndexes.slice() : [0];
      (stop.lines || []).forEach(function (line) { addLine(station, line); });
      return station;
    });
    var included = new Set();
    planSegments(plan).forEach(function (segment) {
      if (segmentMode(segment) === 'WALK') return;
      var lineName = segmentLineName(segment);
      var info = directionForSegment(segment, lineStations[lineName]);
      if (!info || included.has(info)) return;
      included.add(info);
      toArrayLike(info && info.stations).forEach(function (raw) {
        var stop = normalizeStop(raw);
        if (!stop) return;
        var alias = passed.find(function (item) {
          return item.lines.includes(lineName) && metroAlias(item, stop);
        });
        var station = index(stop, alias);
        addLine(station, lineName);
        station.outside = !station.planIndexes.length;
        ordered.add(station);
      });
    });
    passed.forEach(function (station) { ordered.add(station); });
    return Array.from(ordered);
  }

  // 合并方案中的地铁/公交站点，并标注每次乘车的角色。
  function buildStations(plans, lineStations, debug) {
    if (debug) {
      debug.lastBuildPlanCount = (plans || []).length;
      debug.segmentSlices = [];
      debug.viaMissing = false;
    }
    var index = createStationIndex();
    var list = [];
    var visitOrder = 0;

    function touch(stop, planIndex, segmentIndex, role) {
      if (!stop) return null;
      var station = index(stop);
      if (!station.planIndexes.length) list.push(station);
      if (role) station.visits.push({ segmentIndex: segmentIndex, role: role, order: visitOrder++ });
      if (station.planIndexes.indexOf(planIndex) < 0) station.planIndexes.push(planIndex);
      return station;
    }

    plans.forEach(function (plan, planIndex) {
      try {
        var previousOff = null;
        planSegments(plan).forEach(function (segment, segmentIndex) {
          var mode = segmentMode(segment);
          if (!mode || mode === 'WALK') return; // 步行段没有站点角色

          var lineName = segmentLineName(segment);
          var ends = segmentStations(segment);
          var lineInfo = lineName && lineStations ? lineStations[lineName] : null;
          // 优先使用换乘自带的站序，缺失时再截取整线。
          var slice = segmentArcSliceStations(segment, lineInfo);

          if (slice.stops.length) {
            // 只画这一段内的站：段首上车站、段尾下车站、中间途经站
            slice.stops.forEach(function (stop, stopIndex) {
              var role = stopIndex === 0 ? 'on' : (stopIndex === slice.stops.length - 1 ? 'off' : 'via');
              var station = touch(stop, planIndex, segmentIndex, role);
              if (!station) return;
              addLine(station, lineName);
              if (stopIndex === 0) station.board = true;
              if (stopIndex === slice.stops.length - 1) station.alight = true;
              if (stopIndex > 0 && stopIndex < slice.stops.length - 1) station.via = true;
            });
            // 换乘站：上一段下车站 == 本段第一个站
            if (previousOff && slice.stops[0] && sameStation(previousOff, slice.stops[0])) {
              var transferStation = touch(slice.stops[0], planIndex);
              if (transferStation) transferStation.transfer = true;
            }
            previousOff = slice.stops[slice.stops.length - 1];
          } else {
            // 站序列拿不到：退回只画上下车站（结果面板会明确提示）
            if (ends.on) {
              var boardStation = touch(ends.on, planIndex, segmentIndex, 'on');
              if (boardStation) {
                boardStation.board = true;
                addLine(boardStation, lineName);
              }
            }
            if (previousOff && ends.on && sameStation(previousOff, ends.on)) {
              var transferStation2 = touch(ends.on, planIndex);
              if (transferStation2) transferStation2.transfer = true;
            }
            // 旧结构兼容：busline 自带的 via_stops
            var addedLegacyVia = false;
            if (ends.legacy) {
              toArrayLike(ends.legacy.via_stops).forEach(function (rawStop) {
                var stop = normalizeStop(rawStop);
                if (!stop) return;
                var viaStation = touch(stop, planIndex, segmentIndex, 'via');
                if (viaStation) {
                  viaStation.via = true;
                  addLine(viaStation, lineName);
                  addedLegacyVia = true;
                }
              });
            }
            if (ends.off) {
              var alightStation = touch(ends.off, planIndex, segmentIndex, 'off');
              alightStation.alight = true;
              addLine(alightStation, lineName);
            }
            previousOff = ends.off;
            if (debug && !addedLegacyVia) debug.viaMissing = true;
          }

          if (debug && debug.segmentSlices) {
            debug.segmentSlices.push({
              lineName: lineName,
              method: slice.method || 'index',
              sOn: slice.sOn,
              sOff: slice.sOff,
              candidateCount: slice.candidateCount || 0,
              keptCount: slice.keptCount || 0,
              dropped: slice.dropped || [],
              droppedTotal: slice.droppedTotal || 0,
              mileageUnavailable: !!slice.mileageUnavailable,
              count: slice.stops.length,
              missing: slice.missing,
            });
          }
        });
      } catch (err) {
        if (debug && debug.drawErrors) {
          debug.drawErrors.push('方案 ' + (planIndex + 1) + ' 解析站点失败：' + ((err && err.message) || String(err)));
        }
      }
    });

    return list;
  }

  function stationKind(station) {
    if (station.outside) return 'outside';
    if (station.transfer) return 'transfer';
    if (station.board || station.alight) return 'stop';
    return 'via';
  }

  // 在入口适配高德方案，时间计算使用统一的路段、坐标和站点角色。
  function buildSegmentTimeline(plan) {
    var segments = planSegments(plan).map(function (segment) {
      var ends = segmentStations(segment);
      return { mode: segmentMode(segment), time: segment.time, distance: segment.distance, path: segmentPathPoints(segment),
        on: ends.on, off: ends.off };
    });
    return travelTime.makeTimeline(segments, plan && plan.time);
  }

  return {
    normalizeStop: normalizeStop,
    stationKeys: stationKeys,
    sameStation: sameStation,
    toArrayLike: toArrayLike,
    planSegments: planSegments,
    segmentMode: segmentMode,
    segmentTransit: segmentTransit,
    segmentLineName: segmentLineName,
    segmentStations: segmentStations,
    segmentPathPoints: segmentPathPoints,
    planLineNames: planLineNames,
    collectPlanLineNames: collectPlanLineNames,
    normalizePath: normalizePath,
    planStopsPath: planStopsPath,
    planLegs: planLegs,
    planPaths: planPaths,
    sortStationsByRoute: sortStationsByRoute,
    locateStationIndex: locateStationIndex,
    segmentSliceStations: segmentSliceStations,
    segmentArcSliceStations: segmentArcSliceStations,
    buildStations: buildStations,
    buildPoiStations: buildPoiStations,
    stationKind: stationKind,
    buildSegmentTimeline: buildSegmentTimeline,
  };
};
