// 调试面板展开时才生成报告。同一次换乘查询复用原始 JSON 文本。
window.createMetroDebugPanel = function (options) {
  'use strict';

  var { els, routeParser, lineSearch, messageOf, getContext, describeMapCenterElement } = options;
  var rawResult = null;
  var rawJsonText = null;

  function setRawResult(result) {
    rawResult = result;
    rawJsonText = null;
  }

  function createDebugState() {
    return {
      planCount: 0,
      polylineCount: 0,
      markerCount: 0,
      stationMarkerCount: 0,
      planPathCounts: [],
      selectedPlanIndex: -1,
      lastBuildPlanCount: 0,
      usedStopsFallback: false,
      usedStraightFallback: false,
      failureReason: '',
      manualFit: false,
      fitError: '',
      fitCalls: 0,
      fitLog: [],
      viaCollectCalls: 0,
      viaMissing: false,
      segmentSlices: [],
      poiRequests: 0,
      poiCacheHits: 0,
      poiErrors: [],
      poiKeyCount: 0,
      poiKeyTruncated: false,
      poiShopCount: 0,
      poiCoveredStations: 0,
      poiFullLineStations: 0,
      detailFields: null,
      timeEstimate: null,
      drawErrors: [],
      lineSearch: [],
      lineSearchSupported: '',
      mapStatus: '',
      interactionFixed: false,
      zoomBroken: false,
      zoom: '',
      center: '',
    };
  }

  function defaultRouteContext() {
    try {
      var AMap = getContext().AMap;
      return {
        routePoints: [[120.2126, 30.2908], [120.24, 30.28], [120.28, 30.26], [120.32, 30.25]],
        bounds: new AMap.Bounds([120.15, 30.22], [120.38, 30.34]),
      };
    } catch (err) {
      return null;
    }
  }

  function describePoint(point) {
    if (point === undefined || point === null) return '空';
    if (Array.isArray(point)) return '[' + point.join(', ') + ']（数组）';
    if (typeof point.getLng === 'function' && typeof point.getLat === 'function') {
      return point.getLng() + ',' + point.getLat() + '（LngLat 对象）';
    }
    if (typeof point.lng === 'number' && typeof point.lat === 'number') {
      return point.lng + ',' + point.lat + '（{lng,lat} 对象）';
    }
    if (typeof point === 'string') return point + '（字符串）';
    return String(point).slice(0, 40);
  }

  function describePath(raw) {
    if (raw === undefined) return '不存在';
    if (raw === null) return 'null';
    if (typeof raw === 'string') {
      return '字符串，长度 ' + raw.length + '，开头：' + raw.slice(0, 40);
    }
    if (Array.isArray(raw)) {
      return '数组，长度 ' + raw.length + '，首元素：' + describePoint(raw[0]);
    }
    return '类型 ' + typeof raw + '，值：' + String(raw).slice(0, 40);
  }

  function safeJson(value) {
    if (!value) return '';
    try {
      var text = JSON.stringify(value, null, 2);
      if (!text) return '';
      return text.slice(0, 8000); // 只要前 8000 字符，够看清结构
    } catch (err) {
      return 'JSON 序列化失败：' + messageOf(err);
    }
  }

  function debugJsonText() {
    if (rawJsonText === null) rawJsonText = safeJson(rawResult);
    return rawJsonText;
  }

  function debugReport() {
    var state = getContext();
    var d = state.debug || {};
    var lines = [];
    lines.push('方案数：' + (d.planCount || 0) + '；折线：' + (d.polylineCount || 0) +
      ' 条；站点 marker：' + (d.stationMarkerCount || 0) + ' 个');
    lines.push('方案选择：' + (state.selectedPlanIndex >= 0
      ? ('第 ' + (state.selectedPlanIndex + 1) + ' / ' + state.plans.length + ' 个')
      : ('未选（共 ' + state.plans.length + ' 个）')));
    var zoomText;
    if (d.zoom === null || d.zoom === undefined || d.zoom === '') {
      zoomText = d.zoomBroken ? '无效（已尝试恢复）' : '未调整';
    } else {
      zoomText = d.zoom;
    }
    lines.push('视野：zoom ' + zoomText +
      (d.fitError ? '；setFitView 报错：' + d.fitError : '') +
      (d.manualFit ? '；已手动兜底' : '') +
      (d.zoomBroken ? '；已尝试恢复 zoom' : ''));
    lines.push('fit 调用次数：' + (d.fitCalls || 0));
    var lastFit = d.fitLog && d.fitLog.length ? d.fitLog[d.fitLog.length - 1] : null;
    if (lastFit) {
      if (lastFit.skipped) {
        lines.push('最近一次 fit（' + (lastFit.reason || '') + '）：跳过（' + lastFit.skipped +
          '），overlays=' + lastFit.overlays + '，beforeZoom=' + lastFit.beforeZoom);
      } else {
        lines.push('最近一次 fit（' + (lastFit.reason || '') + '）：zoom ' + lastFit.beforeZoom +
          ' → ' + lastFit.afterZoom + '；中心 ' + lastFit.beforeCenter + ' → ' + lastFit.afterCenter +
          '；overlays=' + lastFit.overlays + (lastFit.manualFit ? '；手动兜底' : ''));
      }
    }
    if (d.interactionFixed) lines.push('地图交互：检测到被禁用，已自动恢复');
    if (d.mapStatus) lines.push('地图状态：' + d.mapStatus);
    var hitElement = describeMapCenterElement();
    if (hitElement) lines.push('中心点元素：' + hitElement);
    lines.push('周边：本次消耗 ' + (d.poiRequests || 0) + ' 次周边搜索，缓存命中 ' +
      (d.poiCacheHits || 0) + ' 次；关键站 ' + (d.poiKeyCount || 0) +
      (d.poiKeyTruncated ? '（超过 8 已截断）' : '') +
      '；店铺 ' + (d.poiShopCount || 0) + ' 家，已查询 ' + (d.poiCoveredStations || 0) +
      ' 站，步行补查 ' + (d.poiWalkPointCount || 0) + ' 个点；补充段外站点 ' + (d.poiFullLineStations || 0));
    var entryRendered = !!(els.poiOpenBtn && !els.poiOpenBtn.hidden && state.selectedPlanIndex >= 0);
    lines.push('查周边入口：' + (entryRendered ? '已渲染' : '未渲染') +
      (entryRendered ? (state.poiDrawerOpen ? '（抽屉展开）' : '（抽屉收起）') : ''));
    var detailFields = d.detailFields;
    if (detailFields) {
      lines.push('详情字段：photos=' + detailFields.photos +
        ' tel=' + (detailFields.tel ? '有' : '无') +
        ' rating=' + (detailFields.rating || '无') +
        ' cost=' + (detailFields.cost || '无') +
        ' open_time=' + (detailFields.openTime ? '有' : '无') +
        '；POI keys=' + (detailFields.rawKeys || '无') +
        '；biz_ext keys=' + (detailFields.bizKeys || '无'));
    } else {
      lines.push('详情字段：尚未打开店铺');
    }
    var timeEstimate = d.timeEstimate;
    if (timeEstimate) {
      lines.push('时间估算：方案总 ' + (timeEstimate.planMinutes === null ? '未知' : timeEstimate.planMinutes) + ' 分；估算站 ' +
        timeEstimate.estimatedStations + ' 个；段外站 ' + timeEstimate.outsideStations +
        ' 个；最长/最短总时间 ' +
        (timeEstimate.maxTotal === null ? '-' : timeEstimate.maxTotal) + '/' +
        (timeEstimate.minTotal === null ? '-' : timeEstimate.minTotal) + ' 分');
    } else {
      lines.push('时间估算：尚未计算');
    }
    if (d.poiErrors && d.poiErrors.length) {
      lines.push('周边错误：' + d.poiErrors.slice(0, 5).join('；'));
    }

    var plan = state.plans[0];
    if (plan) {
      var segments = routeParser.planSegments(plan);
      var modes = segments.map(function (segment) { return routeParser.segmentMode(segment) || '未知'; });
      lines.push('第一方案段：' + (modes.length ? modes.join(' → ') : '没有 segments'));
      var lineNames = routeParser.planLineNames(plan);
      if (!lineNames.length) lines.push('  线路名：未解析到（instruction 可能为空）');
      lineNames.forEach(function (lineName) {
        lines.push('  线路 ' + lineName);
        segments.forEach(function (segment) {
          if (routeParser.segmentMode(segment) === 'WALK') return;
          if (routeParser.segmentLineName(segment) !== lineName) return;
          var ends = routeParser.segmentStations(segment);
          lines.push('    ' + (ends.on ? ends.on.name : '?') + ' → ' + (ends.off ? ends.off.name : '?') +
            '；transit.path：' + describePath(routeParser.segmentTransit(segment).path));
        });
      });
    } else {
      lines.push('没有方案数据');
    }

    if (d.segmentSlices && d.segmentSlices.length) {
      lines.push('段截取：');
      d.segmentSlices.forEach(function (sliceInfo) {
        var methodLabel = sliceInfo.method === 'transfer' ? 'Transfer 自带站序'
          : sliceInfo.method === 'arc' ? '里程法' : '下标法';
        var sText = sliceInfo.method === 'arc'
          ? ('s_on=' + Math.round(sliceInfo.sOn) + 'm，s_off=' + Math.round(sliceInfo.sOff) + 'm')
          : (sliceInfo.mileageUnavailable ? '里程法不可用' : '');
        var droppedText = sliceInfo.droppedTotal
          ? ('，丢弃 ' + sliceInfo.droppedTotal + '：' + (sliceInfo.dropped || []).join(',') +
            (sliceInfo.droppedTotal > (sliceInfo.dropped || []).length ? '…' : ''))
          : '，丢弃 0';
        lines.push('  ' + sliceInfo.lineName + '（' + methodLabel + '）：' + sText +
          '，候选 ' + sliceInfo.candidateCount + '，保留 ' + sliceInfo.keptCount +
          '，段内 ' + sliceInfo.count + droppedText +
          (sliceInfo.missing ? '（站序列缺失，只画上下车站）' : ''));
      });
    }
    if (d.viaMissing) lines.push('途经站：部分路段仅有上下车站');

    if (state.AMap) {
      lines.push('插件：LineSearch=' + typeof state.AMap.LineSearch +
        '，StationSearch=' + typeof state.AMap.StationSearch +
        '，PlaceSearch=' + typeof state.AMap.PlaceSearch);
    }
    var direct = (d.segmentSlices || []).filter(function (slice) { return slice.method === 'transfer'; }).length;
    if (direct) lines.push('途经站来源：Transfer 自带站序，共 ' + direct + ' 段');
    if (d.lineSearch && d.lineSearch.length) {
      d.lineSearch.forEach(function (info) {
        if (info.status === 'hit') {
          lines.push('线路站表：' + info.source + ' / ' + info.keyword + '，' +
            info.stations.length + ' 个站');
        } else {
          lines.push('线路站表：' + info.lineName + ' 未取得');
        }
        (info.attempts || []).forEach(function (attempt) {
          lines.push('  [' + attempt.source + ']「' + attempt.keyword + '」status=' + attempt.status +
            '，info=' + (attempt.info || '') +
            '，原始 ' + attempt.rawCount + '，匹配 ' + attempt.matchedCount +
            '，首条 keys=' + (attempt.firstKeys || '无'));
        });
      });
    } else if (state.plans.length && (!direct || state.lineLoading)) {
      lines.push('途经站来源：' + (state.lineLoading ? '加载中…' : '尚未加载/未命中'));
    }
    if (d.usedStopsFallback) lines.push('兜底：用站点坐标连线（没有 transit.path）');
    if (d.usedStraightFallback) lines.push('兜底：红色虚线是起终点直线，非真实路线（解析失败）');
    if (d.failureReason) lines.push('失败原因：' + d.failureReason);
    if (d.drawErrors && d.drawErrors.length) {
      lines.push('错误：');
      d.drawErrors.forEach(function (msg) { lines.push('  - ' + msg); });
    }
    var jsonLength = debugJsonText().length;
    lines.push('原始 JSON：' + (jsonLength >= 8000
      ? '前 8000 字符（已截断）'
      : jsonLength + ' 字符') + '，见下方文本框');
    return lines.join('\n');
  }

  function updateDebug() {
    if (!els.debugPanel || !els.debugPanel.open) return;
    if (els.debugText) els.debugText.textContent = debugReport();
    if (els.debugJson && els.debugJson.value !== debugJsonText()) els.debugJson.value = debugJsonText();
  }

  // 调试区按钮：四种来源全部跑一遍，原始 status/info/字段名写进文本框
  function runViaSourceTest() {
    if (!els.testViaOutput) return;
    var query = getContext().lastQuery || {};
    var city = query.city || '杭州';
    var cityName = query.cityName || '杭州市';
    var lineName = query.lineName || '地铁1号线';
    var context = query.context || defaultRouteContext();
    var lines = ['=== 测试途经站来源（' + city + ' / ' + lineName + '）==='];
    lines.push('说明：这是诊断输出，不代表接口真的收录了该线路；本测试最多发起 9 次请求。');
    if (els.testViaBtn) {
      els.testViaBtn.disabled = true;
      els.testViaBtn.textContent = '测试中…';
    }
    els.testViaOutput.value = lines.join('\n');
    lineSearch.collectViaStations(city, cityName, lineName, context, true).then(function (result) {
      result.attempts.forEach(function (attempt, index) {
        lines.push('[' + (index + 1) + '] ' + attempt.source + '  keyword=' + JSON.stringify(attempt.keyword));
        lines.push('    status=' + attempt.status + '  info=' + (attempt.info || '') +
          '  原始条数=' + attempt.rawCount + '  匹配线路=' + attempt.matchedCount);
        lines.push('    result keys=' + (attempt.resultKeys || '无') +
          '  首条 keys=' + (attempt.firstKeys || '无') +
          '  buslines keys=' + (attempt.buslineKeys || '无'));
      });
      lines.push('');
      if (result.stations.length) {
        lines.push('结论：命中「' + result.source + ' / ' + result.keyword + '」，匹配 ' +
          result.stations.length + ' 个站。');
        lines.push('站点：' + result.stations.map(function (station) { return station.name; }).join(' → '));
      } else {
        lines.push('结论：四种来源均未拿到 ≥2 个站，主流程会显示「途经站缺失」。');
      }
      els.testViaOutput.value = lines.join('\n');
    }).catch(function (err) {
      lines.push('测试失败：' + messageOf(err));
      els.testViaOutput.value = lines.join('\n');
    }).then(function () {
      if (els.testViaBtn) {
        els.testViaBtn.disabled = false;
        els.testViaBtn.textContent = '测试途经站来源';
      }
    });
  }

  function bindCopy(button, output, readText, emptyLabel) {
    if (!button) return;
    var label = button.textContent;
    button.addEventListener('click', function () {
      function showFeedback(text) {
        button.textContent = text;
        setTimeout(function () { button.textContent = label; }, 1600);
      }
      function fallback() {
        if (!output) return;
        output.focus();
        output.select();
        showFeedback('已选中，请按 Ctrl/⌘ + C');
      }
      var text = readText();
      if (!text) {
        showFeedback(emptyLabel);
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () {
          showFeedback('已复制');
        }, fallback);
      } else {
        fallback();
      }
    });
  }

  function bindEvents() {
    if (els.debugPanel) els.debugPanel.addEventListener('toggle', updateDebug);
    if (els.testViaBtn) {
      els.testViaBtn.addEventListener('click', runViaSourceTest);
    }
    bindCopy(els.testViaCopy, els.testViaOutput, function () {
      return els.testViaOutput && els.testViaOutput.value;
    }, '还没有结果');
    bindCopy(els.debugCopy, els.debugJson, debugJsonText, '还没有 JSON');
  }

  return {
    bindEvents, createDebugState, setRawResult, updateDebug, debugReport,
    describePoint, safeJson, defaultRouteContext, runViaSourceTest,
    get rawResult() { return rawResult; },
    get rawJsonText() { return rawJsonText; },
  };
};
