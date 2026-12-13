/* 步行沿途查店。搜索圆用于取得候选店铺，最终按店铺到步行折线的距离筛选。 */
window.createMetroWalkingPoi = function (routeParser, travelTime) {
  'use strict';

  var corridor = 200;
  var maxPoints = 3;
  var sampleStep = 40;
  var maxSpan = 1200;

  function buildLegs(plan, stations) {
    var segments = routeParser.planSegments(plan);
    var boarding = new Map();
    stations.forEach(function (station) {
      (station.visits || []).forEach(function (visit) {
        if (visit.role === 'on') boarding.set(visit.segmentIndex, station);
      });
    });
    var legs = [];
    var hasRidden = false;
    segments.forEach(function (segment, index) {
      var mode = routeParser.segmentMode(segment);
      if (mode !== 'WALK') {
        if (mode) hasRidden = true;
        return;
      }
      var path = routeParser.segmentPathPoints(segment);
      var cumulative = travelTime.pathCumulative(path);
      var length = cumulative[cumulative.length - 1];
      if (!length) return;
      var next = index + 1;
      while (next < segments.length && routeParser.segmentMode(segments[next]) === 'WALK') next += 1;
      var label = hasRidden ? '到达步行段' : '步行沿途';
      if (next < segments.length) label = hasRidden ? '换乘步行段' : '出发步行段';
      legs.push({ path: path, cumulative: cumulative, length: length, label: label, station: boarding.get(next) });
    });
    return legs;
  }

  // 按折线里程插值，长直路即使只有首尾坐标也能在中间补查。
  function pointAt(leg, meters) {
    var i = 1;
    var end = leg.path.length - 1;
    while (i < end) {
      var mid = Math.floor((i + end) / 2);
      if (leg.cumulative[mid] < meters) i = mid + 1;
      else end = mid;
    }
    var a = leg.path[i - 1];
    var b = leg.path[i];
    var span = leg.cumulative[i] - leg.cumulative[i - 1];
    var t = span ? (meters - leg.cumulative[i - 1]) / span : 0;
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  }

  function searchPoints(legs, stations, radius) {
    var coverage = stations.map(function (station) {
      return { center: [station.lng, station.lat], radius: radius };
    });
    var samples = legs.map(function (leg) {
      var count = Math.ceil(leg.length / sampleStep);
      var step = leg.length / count;
      return Array.from({ length: count }, function (_, i) {
        return { point: pointAt(leg, (i + 0.5) * step), start: i * step, end: (i + 1) * step };
      });
    });

    // 每加一个搜索圆就重算未覆盖区间，折返和重合路段可以共用同一个圆。
    var points = [];
    while (points.length < maxPoints) {
      var longest = null;
      samples.forEach(function (row, index) {
        var start = null;
        row.forEach(function (sample) {
          var covered = coverage.some(function (area) {
            var distance = travelTime.distanceMeters(area.center, sample.point);
            return distance + corridor + (sample.end - sample.start) / 2 <= area.radius + 0.01;
          });
          if (covered) {
            start = null;
            return;
          }
          if (start === null) start = sample.start;
          var length = sample.end - start;
          if (!longest || length > longest.length) longest = { leg: legs[index], start: start, length: length };
        });
      });
      if (!longest) break;
      var span = Math.min(longest.length, maxSpan);
      var center = pointAt(longest.leg, longest.start + span / 2);
      var searchRadius = Math.ceil(span / 2 + corridor);
      coverage.push({ center: center, radius: searchRadius });
      points.push({
        key: 'walk:' + center[0].toFixed(6) + ',' + center[1].toFixed(6),
        name: longest.leg.label + '补查点 ' + (points.length + 1),
        lng: center[0], lat: center[1], walkRadius: searchRadius,
      });
    }
    return points;
  }

  function match(shop, legs) {
    var point = [shop.lng, shop.lat];
    var nearest = null;
    var options = [];
    legs.forEach(function (leg) {
      var distance = travelTime.projectPointOnPath(point, leg.path, leg.cumulative).distance;
      if (distance > corridor + 1e-6) return; // 容忍米制投影在 200 米边界处的浮点误差
      if (!nearest || distance < nearest.distance) {
        nearest = { label: leg.label, distance: distance, options: options };
      }
      var station = leg.station;
      if (station) {
        options.push({
          stationKey: station.key, stationName: station.name,
          distance: travelTime.distanceMeters(point, [station.lng, station.lat]),
        });
      }
    });
    return nearest;
  }

  return { buildLegs: buildLegs, searchPoints: searchPoints, match: match };
};
