// 地图覆盖物、分段图例、标点命中和视野。用同一份应用状态关联当前方案。
window.createMetroMapRenderer = function (options) {
  'use strict';
  var { state, els, routeParser, poiCategories, poiStationKey, buildStations, shopCard,
    escapeHtml, messageOf, updateDebug, describePoint } = options;

  // 按行程顺序配色，同一方案内的两段步行也要能区分。
  var ROUTE_COLORS = ['#2563eb', '#ea580c', '#059669', '#7c3aed', '#be185d', '#0891b2',
    '#a16207', '#4338ca', '#4d7c0f', '#b91c1c', '#0f766e', '#9333ea'];
  // 上、右、下、左。起终点上移 30px，还需留出圆点和手指点击空间。
  var FIT_PADDING = [56, 60, 40, 40];

  // ------------------------------------------------------------ 地图绘制

  var shopMarkers = new Map();
  var fitRevision = 0;

  function clearOverlays() {
    fitRevision++;
    if (state.map && state.overlays.length) state.map.remove(state.overlays);
    state.overlays = [];
    shopMarkers.clear();
    state.poiOverlays = [];
    state.poiLineOverlays = [];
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
    if (!roles.length) roles.push(station.outside ? '段外站' : '途经站');

    openInfo(
      '<div class="iw"><strong>' + escapeHtml(station.name) + '</strong>' +
      '<p>' + roles.join(' · ') + '</p>' +
      (station.lines.length ? '<p>线路：' + escapeHtml(station.lines.join(' / ')) + '</p>' : '') +
      '<p>' + (station.outside ? '当前行程不经过本站' : '当前行程经过本站') + '</p></div>',
      [station.lng, station.lat]
    );
  }

  function removeOverlayList(list) {
    if (!list || !list.length) return;
    if (state.map) state.map.remove(list);
    var removed = new Set(list);
    state.overlays = state.overlays.filter(function (overlay) {
      return !removed.has(overlay);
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

  function clearShopMarkers() {
    shopMarkers.clear();
    removeOverlayList(state.poiOverlays);
  }

  function renderPoiMarkers() {
    // 同店跨站合并时可能移除旧编号。命中逻辑始终用编号读取最新店铺。
    var obsolete = [];
    shopMarkers.forEach(function (entry, id) {
      var shop = state.poiShops[id];
      if (shop && entry.lng === shop.lng && entry.lat === shop.lat &&
          entry.name === shop.name && entry.category === shop.category) return;
      obsolete.push(entry.marker);
      shopMarkers.delete(id);
    });
    removeOverlayList(obsolete);
    Object.keys(state.poiShops).forEach(function (id) {
      if (shopMarkers.has(id)) return;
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
        shopMarkers.set(id, { marker, lng: shop.lng, lat: shop.lat, name: shop.name, category: shop.category });
      } catch (err) {
        state.debug.drawErrors.push('画店铺 marker 失败：' + messageOf(err));
      }
    });
    state.poiOverlays = Array.from(shopMarkers.values(), function (entry) { return entry.marker; });
  }

  // 本次路线坐标范围（setFitView 失效时手动兜底用）
  function routeBounds(includeShops) {
    var points = state.routePoints;
    if (includeShops) {
      points = points.concat(Array.from(shopMarkers.values(), function (shop) { return [shop.lng, shop.lat]; }));
    }
    if (!points.length) return null;
    var minLng = Infinity;
    var minLat = Infinity;
    var maxLng = -Infinity;
    var maxLat = -Infinity;
    points.forEach(function (point) {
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

  function manualFit(beforeZoom, box) {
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
    var revision = ++fitRevision;
    var includeShops = reason === 'poi-shops';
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
      if (revision !== fitRevision || state.map !== map) return;
      var excluded = new Set(state.poiLineOverlays);
      if (!includeShops) state.poiOverlays.forEach(function (marker) { excluded.add(marker); });
      var visible = state.overlays.filter(function (overlay) { return !excluded.has(overlay); });
      if (!visible.length) return;
      try {
        map.resize();
      } catch (err) {
        state.debug.drawErrors.push('resize 失败：' + messageOf(err));
      }
      var beforeZoom2 = safeZoom(map);
      if (beforeZoom2 !== null) beforeZoom = beforeZoom2;
      var beforeCenter2 = safeCenter(map);
      if (beforeCenter2) beforeCenter = beforeCenter2;
      var box = routeBounds(includeShops);
      var center = box
        ? [(box.southWest[0] + box.northEast[0]) / 2, (box.southWest[1] + box.northEast[1]) / 2]
        : null;
      var fitted = false;
      var targetZoom = null;
      var targetCenter = null;

      // 首选：自己算 zoom/center 后立即设置，避免 setFitView 的动画状态卡住手势
      try {
        if (typeof map.getFitZoomAndCenterByOverlays === 'function') {
          var fit = map.getFitZoomAndCenterByOverlays(visible, FIT_PADDING, 16);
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
          map.setFitView(visible, true, FIT_PADDING, 16);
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
        state.debug.manualFit = manualFit(beforeZoom, box);
      } else if (box && !atTarget && beforeZoom !== null && Math.abs(afterZoom - beforeZoom) < 0.01) {
        // setFitView 没报错但视野没动：手动兜底
        state.debug.manualFit = manualFit(beforeZoom, box);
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
        overlays: visible.length,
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

  function focusStation(station, showInfo) {
    if (!state.map || !station) return;
    fitRevision++;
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
    if (showInfo !== false) openStationInfo(station);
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

  function focusShop(shop, trigger) {
    fitRevision++;
    state.map.setZoomAndCenter(15, [shop.lng, shop.lat], true);
    shopCard.openShopCard(shop, trigger);
  }

  function bindEvents() {
    if (els.routeLegend) {
      els.routeLegend.addEventListener('click', function (event) {
        var button = event.target.closest('button[data-leg]');
        if (button) focusRouteLeg(Number(button.dataset.leg));
      });
    }

    if (els.fitBtn) {
      els.fitBtn.addEventListener('click', function () {
        focusRouteLeg(-1);
        if (els.routeLegend) els.routeLegend.scrollLeft = 0;
        fitOverlays('return-route');
      });
    }
  }

  return {
    bindEvents, focusShop, clearOverlays, drawRoutes, endpointMarker, drawStationMarkers, openStationInfo,
    drawExtraStationMarkers, renderPoiMarkers, clearShopMarkers, removeOverlayList,
    fitOverlays, safeZoom, ensureMapInteractive, describeMapCenterElement, focusStation,
    drawEndpointsOnly, resetPlanDrawState, drawSelectedPlan, setupMapControls,
  };
};
