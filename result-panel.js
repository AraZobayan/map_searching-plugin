// 底部面板。显示和收放不触发查询，查询与方案切换交给主流程。
window.createMetroResultPanel = function (options) {
  'use strict';
  var { state, els, routeParser, poiCategories, poiSearch, poiStationKey, applyShopTimes,
    destinationName, walkMatchText, shopTimeText, escapeHtml, formatDistance, updateDebug,
    focusStation, focusShop, selectPlan, loadPoiForStationByKey, loadExtraStations, resetPoiResults,
    runPoiForKeys, runPoiQueryForStations } = options;
  var ROLE_LABEL = { transfer: '换乘站', stop: '上下车站', via: '途经站', outside: '段外站' };
  var portrait = window.matchMedia && window.matchMedia('(max-width: 659px) and (orientation: portrait)');
  var lastView = 'route';
  var sheet = 'half';

  function renderPoiCategories() {
    if (!els.poiCategories) return;
    els.poiCategories.innerHTML = poiCategories.items.map(function (item) {
      var name = escapeHtml(item.name);
      var checked = item.name === state.poiCategory ? ' checked' : '';
      return '<label><input type="radio" name="poi-category" value="' + name + '"' + checked +
        '><span>' + name + '</span></label>';
    }).join('');
  }

  function planMetaParts(plan) {
    var seconds = Number(plan.time);
    var parts = [Number.isFinite(seconds) && seconds > 0
      ? '约 ' + Math.max(1, Math.round(seconds / 60)) + ' 分钟' : '耗时未知'];
    if (plan.distance) parts.push(formatDistance(plan.distance));
    if (plan.walking_distance) parts.push('步行 ' + formatDistance(plan.walking_distance));
    // 行程保留重复乘坐的线路。只有加载整线站表时才按名称去重。
    var lines = routeParser.planSegments(plan).filter(function (segment) {
      var mode = routeParser.segmentMode(segment);
      return mode && mode !== 'WALK';
    }).map(function (segment) { return routeParser.segmentLineName(segment) || '乘车'; });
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
    if (els.outsideLegend) {
      els.outsideLegend.hidden = !state.poiActive || !state.poiStations.some(function (station) { return station.outside; });
    }
    if (state.lineLoading) {
      els.stationList.innerHTML = '<li class="empty">正在加载途经站…</li>';
      return;
    }
    if (state.selectedPlanIndex < 0) {
      els.stationList.innerHTML = '<li class="empty">先在上方选择一个方案，再显示该方案的站点。</li>';
      return;
    }
    var list = state.poiActive && state.poiStations.length ? state.poiStations : state.stations;
    var extraButton = '';
    if (state.poiActive && state.extraLineNames.length) {
      var loading = state.extraLineStatus === 'loading';
      var label = loading ? '正在加载段外站…' : state.extraLineStatus === 'failed' ? '重试加载段外站' : '加载段外站';
      extraButton = '<li><button class="station-load" type="button" id="extra-stations"' +
        (loading || window.navigator?.onLine === false ? ' disabled' : '') + '>' + label + '</button></li>';
    }
    els.stationList.innerHTML = extraButton + list.map(function (station) {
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
    var selected = state.selectedPlanIndex;
    var meta = selected >= 0 ? planMetaParts(plans[selected]) : null;
    var fallback = selected >= 0 && state.debug.usedStraightFallback;
    els.resultTitle.textContent = meta
      ? '方案 ' + (selected + 1) + '/' + plans.length
      : '共 ' + plans.length + ' 个方案';
    els.resultMeta.textContent = fallback ? '非真实路线' : meta ? meta.parts[0] : '请选择方案';
    els.resultMeta.classList.toggle('warning', fallback);
    els.stationLegend.hidden = selected < 0;
    els.fallbackLegend.hidden = !fallback;

    var summary = [];
    if (meta) {
      // 多方案各有详情卡，单方案在这里补充距离和换乘信息。
      if (plans.length === 1) summary.push(meta.parts.slice(1).join(' · '));
      if (state.lineLoading) {
        summary.push('正在加载途经站…');
      } else {
        var via = state.stations.filter(function (station) { return routeParser.stationKind(station) === 'via'; });
        summary.push('上下车站 ' + (state.stations.length - via.length) + ' · 途经站 ' + via.length);
        if (state.debug.viaMissing) summary.push('部分路段的途经站缺失，仅显示已确认的站点。');
        if (!state.stations.length) summary.push('没有解析到站点，请点开下方「调试信息」把 JSON 复制给开发者。');
        if (state.debug.usedStraightFallback) {
          summary.push('路线解析失败：地图上的红色虚线只是起终点示意，不是真实路线。');
        }
      }
    }
    els.resultSummary.textContent = summary.join(' ');
    syncSheet();
  }

  function syncSheet() {
    if (!els.resultSize) return;
    var enabled = !!(portrait && portrait.matches);
    els.resultSize.disabled = !enabled;
    els.result.dataset.sheet = sheet;
    var label = sheet === 'full' ? '恢复半屏' : sheet === 'compact' ? '展开面板' : '放大面板';
    els.resultSize.title = enabled ? label : '';
    if (enabled) els.resultSize.setAttribute('aria-label', els.resultTitle.textContent + '，' + els.resultMeta.textContent + '，' + label);
    else els.resultSize.removeAttribute('aria-label');
  }

  function setResultView(view, size) {
    var expanded = view !== 'compact';
    lastView = expanded ? view : (state.poiDrawerOpen ? 'poi' : 'route');
    sheet = expanded ? size || 'half' : 'compact';
    state.poiDrawerOpen = view === 'poi';
    if (!state.poiDrawerOpen && state.poiView === 'edit') setPoiView('results');
    if (els.resultBody) {
      els.resultBody.hidden = !expanded;
      els.resultToggle.textContent = expanded ? '收起' : '展开';
      els.resultToggle.setAttribute('aria-expanded', String(expanded));
    }
    renderPoiPanel();
    syncSheet();
    if (view === 'route' && els.routePanel) {
      els.routePanel.scrollTop = 0;
      if (els.routeLegend && state.focusedLeg < 0) els.routeLegend.scrollLeft = 0;
    }
    if (view === 'poi' && !state.poiActive && els.poiFilters) els.poiFilters.scrollTop = 0;
    if (state.map) state.map.resize();
  }

  // 只有栏头控制抽屉，列表的竖滑、分段的横滑和地图手势仍交给各自的容器。
  function bindSheet() {
    if (!els.resultSize || !portrait) return;
    var head = els.resultSize.parentElement;
    var drag = null;
    var suppressClick = false;
    function snap(size) {
      if (size === 'compact') return setResultView('compact');
      if (sheet === 'compact') return setResultView(lastView, size);
      sheet = size;
      syncSheet();
      if (state.map) state.map.resize();
    }
    function finish(event) {
      if (!drag || (event && event.pointerId !== drag.id)) return;
      // 触摸会先隐式捕获子元素。转交给栏头时，子元素的丢失事件也会冒泡。
      if (event && event.type === 'lostpointercapture' && event.target !== head) return;
      var start = drag;
      drag = null;
      if (!start.moving) return;
      els.result.style.removeProperty('--drag-height');
      var next = start.sheet;
      if (event && event.type === 'pointerup') {
        var dy = start.y - event.clientY;
        if (Math.abs(dy) > 30) {
          var jump = Math.abs(dy) > window.innerHeight * 0.48;
          if (dy > 0) next = start.sheet === 'compact' && !jump ? 'half' : 'full';
          else next = start.sheet === 'full' && !jump ? 'half' : 'compact';
        }
      }
      snap(next);
    }
    head.addEventListener('pointerdown', function (event) {
      if (!portrait.matches || !event.isPrimary || event.button !== 0) return;
      suppressClick = false;
      if (event.target.closest('button:not(#result-size)')) return;
      drag = { id: event.pointerId, y: event.clientY, height: els.result.offsetHeight, sheet: sheet };
    });
    head.addEventListener('pointermove', function (event) {
      if (!drag || event.pointerId !== drag.id) return;
      var dy = drag.y - event.clientY;
      if (!drag.moving) {
        if (Math.abs(dy) < 7) return;
        head.setPointerCapture(event.pointerId);
        drag.moving = suppressClick = true;
        if (sheet === 'compact') setResultView(lastView);
      }
      els.result.style.setProperty('--drag-height', drag.height + dy + 'px');
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (type) {
      head.addEventListener(type, finish);
    });
    els.resultSize.addEventListener('click', function (event) {
      if (suppressClick && event.detail) return;
      snap(sheet === 'half' ? 'full' : 'half');
    });
    // 全屏列表之上的地图只有窄条，定位前先腾出足够的绘图空间。
    function revealMap() {
      if (portrait.matches && sheet === 'full') snap('half');
    }
    els.fitBtn.addEventListener('click', revealMap, true);
    els.stationList.addEventListener('click', revealMap, true);
    els.routeLegend.addEventListener('click', revealMap, true);
    portrait.addEventListener('change', function () {
      finish();
      syncSheet();
    });
    syncSheet();
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        if (state.map && !drag) state.map.resize();
      }).observe(document.getElementById('map-wrap'));
    }
  }

  function hideResult() {
    if (!els.result) return;
    els.result.hidden = true;
    // 结果面板收起后地图区域变大，让高德重算一次尺寸
    if (state.map) state.map.resize();
  }

  function renderPoiPlaceholder() {
    if (!els.poiList) return;
    var text = '还没有查询结果';
    if (state.poiLoading) text = '正在查询…';
    else if (state.poiView === 'results') {
      text = state.poiFailures.size || poiSearch.paused ? '' : '没有找到符合条件的店铺，可调整筛选条件再试。';
    }
    els.poiList.innerHTML = text ? '<li class="empty">' + text + '</li>' : '';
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
    var stationCount = Object.keys(state.poiQueried).length;
    var walkCount = poiSearch.walkPointCount;
    state.debug.poiShopCount = shops.length;
    state.debug.poiCoveredStations = stationCount;
    state.debug.poiWalkPointCount = walkCount;
    if (els.poiStats) {
      els.poiStats.hidden = !shops.length && !stationCount && !walkCount;
      els.poiStats.textContent = '共 ' + shops.length + ' 家店 · 已查询 ' + stationCount + ' 个站' +
        (walkCount ? ' · 步行补查 ' + walkCount + ' 个点' : '') +
        (shops.length ? ' · 按到' + destinationName() + '的预计时间排序' : '');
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

  // 只切换筛选和结果的可见性，保留店铺节点和列表滚动位置。
  function setPoiView(view) {
    state.poiView = view;
    if (!els.poiFilterToggle) return;
    var results = view === 'results';
    var openingFilters = !results && els.poiFilters.hidden;
    els.poiFilters.hidden = results;
    els.poiResults.hidden = !results;
    els.poiFilterToggle.hidden = view === 'filters';
    els.poiFilterToggle.setAttribute('aria-expanded', String(!results));
    els.poiFilterSummary.textContent = state.poiCategory + ' · ' + state.poiRadius + '米 · ' +
      (state.poiWalking ? '含步行沿途' : '仅站点周边');
    els.poiFilterAction.textContent = results ? '筛选' : '返回结果';
    if (openingFilters) els.poiFilters.scrollTop = 0;
  }

  function renderPoiPanel() {
    if (!els.poiPanel) return;
    var show = state.selectedPlanIndex >= 0;
    if (els.poiOpenBtn) {
      els.poiOpenBtn.hidden = !show;
      els.poiOpenBtn.textContent = state.poiDrawerOpen ? '看方案' : '查周边';
      els.poiOpenBtn.setAttribute('aria-expanded', String(state.poiDrawerOpen));
    }
    els.poiPanel.hidden = !(show && state.poiDrawerOpen);
    if (els.routePanel) els.routePanel.hidden = state.poiDrawerOpen;
    if (!show) return;
    if (els.poiQueryBtn) {
      els.poiQueryBtn.disabled = state.poiLoading || state.lineLoading || !!(window.navigator && window.navigator.onLine === false);
      els.poiQueryBtn.textContent = state.poiLoading ? '查询中…' : '查询周边';
    }
  }

  function showPoiNotice(text, retryCount, hasWalkFailure) {
    if (!els.poiNotice) return;
    if (state.poiView !== 'results') setPoiView('results');
    if (!retryCount && els.poiList && !Object.keys(state.poiShops).length) els.poiList.innerHTML = '';
    els.poiNoticeText.textContent = text;
    els.poiRetry.hidden = !retryCount && !poiSearch.paused;
    if (poiSearch.paused) els.poiRetry.textContent = '继续查询';
    els.poiRetry.disabled = !!(window.navigator && window.navigator.onLine === false);
    if (retryCount) els.poiRetry.textContent = (hasWalkFailure ? '重试失败查询' : '重试失败站点') + '（' + retryCount + '）';
    els.poiNotice.hidden = false;
  }

  function clearPoiNotice() {
    if (!els.poiNotice) return;
    els.poiNotice.hidden = true;
    els.poiNoticeText.textContent = '';
    els.poiRetry.hidden = true;
  }

  function bindEvents() {
    bindSheet();
    if (els.stationList) {
      els.stationList.addEventListener('click', function (event) {
        var loadButton = event.target.closest ? event.target.closest('.station-load') : null;
        if (loadButton) {
          if (loadButton.id === 'extra-stations') return loadExtraStations();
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
    if (els.poiFilterToggle) {
      els.poiFilterToggle.addEventListener('click', function () {
        setPoiView(state.poiView === 'results' ? 'edit' : 'results');
        if (state.map) state.map.resize();
      });
    }
    function onPoiFilterChange() {
      if (state.poiActive) resetPoiResults();
      else {
        clearPoiNotice();
        if (state.poiView !== 'filters') setPoiView('filters');
      }
    }
    if (els.poiCategories) {
      els.poiCategories.addEventListener('change', function (event) {
        var input = event.target;
        if (!input.checked || input.value === state.poiCategory) return;
        state.poiCategory = input.value;
        onPoiFilterChange();
      });
    }
    if (els.poiWalking) {
      state.poiWalking = els.poiWalking.checked;
      els.poiWalking.addEventListener('change', function () {
        state.poiWalking = els.poiWalking.checked;
        onPoiFilterChange();
      });
    }
    if (els.poiRadius) {
      els.poiRadius.addEventListener('change', function () {
        state.poiRadius = Number(els.poiRadius.value) || 800;
        onPoiFilterChange();
      });
    }
    if (els.poiQueryBtn) {
      els.poiQueryBtn.addEventListener('click', runPoiForKeys);
    }
    if (els.poiRetry) {
      function updateNetwork() {
        els.poiRetry.disabled = !window.navigator.onLine;
        if (state.extraLineNames.length) renderStationList();
        renderPoiPanel();
      }
      window.addEventListener('online', updateNetwork);
      window.addEventListener('offline', updateNetwork);
      els.poiRetry.addEventListener('click', function () {
        var resume = poiSearch.paused;
        if (resume) return runPoiQueryForStations(resume.targets, resume.walkLegs, resume.focusTarget);
        var targets = poiSearch.failedTargets();
        if (targets.length) runPoiQueryForStations(targets);
      });
    }
    if (els.poiOpenBtn) {
      els.poiOpenBtn.addEventListener('click', function () {
        setResultView(state.poiDrawerOpen ? 'route' : 'poi');
        updateDebug();
      });
    }
    if (els.poiList) {
      els.poiList.addEventListener('click', function (event) {
        var button = event.target.closest ? event.target.closest('.poi-item') : null;
        if (!button) return;
        var shop = state.poiShops[button.getAttribute('data-shop-id')];
        if (!shop) return;
        focusShop(shop, button);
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
      setResultView(els.resultBody.hidden ? lastView : 'compact');
    });
  }

  return {
    bindEvents, renderPoiCategories, renderPoiList, renderPoiPlaceholder, renderPoiPanel,
    setPoiView, showPoiNotice, clearPoiNotice, planMetaParts, renderPlanList,
    renderStationList, updateSummary, setResultView, hideResult,
  };
};
