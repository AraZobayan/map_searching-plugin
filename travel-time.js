/* 沿线通勤估算。输入坐标、路段时间和站点归属，距离以米、时长以秒计。 */
(function () {
  'use strict';

  // 米制距离（等距圆柱近似，城市尺度够用）
  function distanceMeters(a, b) {
    var lat = (a[1] + b[1]) / 2 * Math.PI / 180;
    var dx = (b[0] - a[0]) * 111320 * Math.cos(lat);
    var dy = (b[1] - a[1]) * 110540;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function pathCumulative(path) {
    var cumulative = [0];
    for (var i = 1; i < path.length; i += 1) {
      cumulative.push(cumulative[i - 1] + distanceMeters(path[i - 1], path[i]));
    }
    return cumulative;
  }

  // 点投影到折线：返回里程 s（米）、垂直距离、投影点坐标
  function projectPointOnPath(point, path, cumulative) {
    var best = { s: 0, distance: Infinity, lng: point[0], lat: point[1], segmentIndex: -1, t: 0 };
    var lat0 = point[1] * Math.PI / 180;
    var mPerLng = 111320 * Math.cos(lat0);
    var mPerLat = 110540;
    for (var i = 1; i < path.length; i += 1) {
      var a = path[i - 1];
      var b = path[i];
      var ax = (a[0] - point[0]) * mPerLng;
      var ay = (a[1] - point[1]) * mPerLat;
      var bx = (b[0] - point[0]) * mPerLng;
      var by = (b[1] - point[1]) * mPerLat;
      var vx = bx - ax;
      var vy = by - ay;
      var lenSq = vx * vx + vy * vy;
      var t = lenSq ? -(ax * vx + ay * vy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      var px = ax + t * vx;
      var py = ay + t * vy;
      var dist = Math.sqrt(px * px + py * py);
      if (dist < best.distance) {
        best = {
          s: cumulative[i - 1] + t * Math.sqrt(lenSq),
          distance: dist,
          lng: point[0] + px / mPerLng,
          lat: point[1] + py / mPerLat,
          segmentIndex: i - 1,
          t: t,
        };
      }
    }
    return best;
  }

  // 酒店到站的步行时间：直线距离 × 1.3 ÷ 80 米/分钟，向上取整
  function walkMinutesForDistance(distance) {
    var meters = Number(distance);
    if (!isFinite(meters) || meters <= 0) return 0;
    return Math.ceil(meters * 1.3 / 80);
  }

  function makeTimeline(segments, planSeconds) {
    var known = 0;
    var missing = [];
    var metrics = segments.map(function (segment) {
      var path = segment.path;
      var cumulative = pathCumulative(path);
      var length = cumulative[cumulative.length - 1];
      var forward = true;
      if (length && segment.on && segment.off) {
        var on = projectPointOnPath([segment.on.lng, segment.on.lat], path, cumulative);
        var off = projectPointOnPath([segment.off.lng, segment.off.lat], path, cumulative);
        forward = on.s <= off.s;
      }
      var seconds = Number(segment.time);
      var time = isFinite(seconds) && seconds > 0 ? seconds : null;
      var item = { path: path, cumulative: cumulative, length: length, forward: forward, mode: segment.mode,
        weight: length || Number(segment.distance) || 0, time: time };
      if (time === null) missing.push(item);
      else known += time;
      return item;
    });
    var total = Number(planSeconds);
    var hasTotal = isFinite(total) && total > 0;
    if (hasTotal && total > known && missing.length) {
      var measured = missing.filter(function (item) { return item.weight > 0; });
      var sum = measured.reduce(function (n, item) { return n + item.weight; }, 0);
      var fallback = measured.length ? sum / measured.length : 1;
      var weights = sum + fallback * (missing.length - measured.length);
      missing.forEach(function (item) {
        item.time = (total - known) * (item.weight > 0 ? item.weight : fallback) / weights;
      });
    }
    return { metrics: metrics, totalSeconds: hasTotal ? total : (missing.length ? null : known) };
  }

  function stationTimes(timeline, stations) {
    var metrics = timeline.metrics;
    var suffix = new Array(metrics.length + 1);
    var walkingOnly = new Array(metrics.length + 1);
    suffix[metrics.length] = 0;
    walkingOnly[metrics.length] = true;
    for (var i = metrics.length - 1; i >= 0; i -= 1) {
      var time = metrics[i].time;
      walkingOnly[i] = metrics[i].mode === 'WALK' && walkingOnly[i + 1];
      suffix[i] = time === null || suffix[i + 1] === null ? null : time + suffix[i + 1];
    }

    var map = {};
    stations.forEach(function (station) {
      var best = null;
      var walkFromStation = false;
      (station.visits || []).forEach(function (visit) {
        var index = visit.segmentIndex;
        var item = metrics[index];
        if (!item || suffix[index + 1] === null) return;
        var remaining = suffix[index + 1];
        if (visit.role !== 'off') {
          if (item.time === null) return;
          var fraction = 1;
          if (visit.role === 'via') {
            if (!item.length) return;
            var projection = projectPointOnPath([station.lng, station.lat], item.path, item.cumulative);
            var ratio = Math.max(0, Math.min(1, projection.s / item.length));
            fraction = item.forward ? 1 - ratio : ratio;
          }
          remaining += fraction * item.time;
        }
        if (best === null || remaining < best) {
          best = remaining;
          walkFromStation = visit.role === 'off' && walkingOnly[index + 1];
        }
      });
      if (best !== null) map[station.key] = { seconds: best, minutes: Math.round(best / 60), walkFromStation: walkFromStation };
    });
    return { map: map, metrics: metrics, totalSeconds: timeline.totalSeconds };
  }

  function bestJourney(directMinutes, viaMinutes) {
    if (directMinutes !== null && (viaMinutes === null || directMinutes <= viaMinutes)) {
      return { mode: 'direct', toBMinutes: directMinutes };
    }
    return { mode: viaMinutes === null ? null : 'station', toBMinutes: viaMinutes };
  }

  function shopCommute(options, routeKeys, stationMap, directDistance) {
    var result = { inPlanSegment: false, walkMinutes: null, rideMinutes: null,
      directMinutes: Number.isFinite(directDistance) ? walkMinutesForDistance(directDistance) : null,
      viaMinutes: null, walkFromStation: false, commuteStationKey: '', commuteStationName: '' };
    options.forEach(function (option) {
      if (!routeKeys[option.stationKey]) return;
      result.inPlanSegment = true;
      var time = stationMap[option.stationKey];
      if (!time) return;
      var walk = walkMinutesForDistance(option.distance);
      var total = walk + time.minutes;
      if (result.viaMinutes !== null && total >= result.viaMinutes) return;
      result.walkMinutes = walk;
      result.rideMinutes = time.minutes;
      result.viaMinutes = total;
      result.walkFromStation = time.walkFromStation;
      result.commuteStationKey = option.stationKey;
      result.commuteStationName = option.stationName;
    });
    Object.assign(result, bestJourney(result.directMinutes, result.viaMinutes));
    result.timeMissing = result.inPlanSegment && result.toBMinutes === null;
    return result;
  }

  window.MetroTravelTime = {
    distanceMeters: distanceMeters,
    pathCumulative: pathCumulative,
    projectPointOnPath: projectPointOnPath,
    walkMinutesForDistance: walkMinutesForDistance,
    makeTimeline: makeTimeline,
    stationTimes: stationTimes,
    shopCommute: shopCommute,
    bestJourney: bestJourney,
  };
})();
