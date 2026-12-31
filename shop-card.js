// 店铺选择、详情卡、复制操作与按需核对步行路线。
window.createMetroShopCard = function (options) {
  'use strict';

  var { els, getAMap, travelTime, formatDistance, destinationName, journeySummary,
    walkMatchText, getDestination, findStation, getCity, getShop, onDetails } = options;
  var currentShop = null;
  var returnFocus = null;

  function formatPoiCost(value) {
    var text = String(value || '').trim();
    if (!text) return '';
    if (/[¥￥元]/.test(text)) return text;
    return '¥' + text;
  }

  function appendShopRow(label, value, href) {
    if (!els.shopCardRows || !value) return;
    var row = document.createElement('div');
    row.className = 'shop-row';
    var labelEl = document.createElement('span');
    labelEl.className = 'shop-row-label';
    labelEl.textContent = label;
    var valueEl = document.createElement('span');
    valueEl.className = 'shop-row-value';
    if (href) {
      var link = document.createElement('a');
      link.href = href;
      link.textContent = value;
      valueEl.appendChild(link);
    } else {
      valueEl.textContent = value;
    }
    row.appendChild(labelEl);
    row.appendChild(valueEl);
    els.shopCardRows.appendChild(row);
  }

  function renderShopPhotos(shop) {
    if (!els.shopCardPhotos) return;
    els.shopCardPhotos.innerHTML = '';
    var photos = shop.photos || [];
    els.shopCardPhotos.hidden = photos.length === 0;
    photos.forEach(function (url) {
      var img = document.createElement('img');
      img.loading = 'lazy';
      img.alt = shop.name || '店铺照片';
      img.src = url;
      img.addEventListener('error', function () {
        if (img.parentNode) img.parentNode.removeChild(img);
        if (!els.shopCardPhotos.children.length) els.shopCardPhotos.hidden = true;
      });
      els.shopCardPhotos.appendChild(img);
    });
  }

  function renderShopRows(shop, checks) {
    if (!els.shopCardRows) return;
    els.shopCardRows.innerHTML = '';
    if (shop.category) appendShopRow('品类', shop.category);
    if (shop.rating) appendShopRow('评分', shop.rating);
    if (shop.cost) appendShopRow('人均', formatPoiCost(shop.cost));
    if (shop.openTime) appendShopRow('营业时间', shop.openTime);
    if (shop.tel) renderPhones(shop.tel);
    if (shop.address) appendShopRow('地址', shop.address);
    if (shop.walkMatch) appendShopRow('步行沿途', walkMatchText(shop.walkMatch));
    if (shop.stationName) {
      appendShopRow('最近站', shop.stationName + ' · ' + formatDistance(shop.distance));
    }
    var direct = checks && checks.direct;
    var station = checks && checks.station;
    var directMinutes = direct ? direct.minutes : shop.directMinutes;
    var viaMinutes = station ? station.minutes + shop.rideMinutes : shop.viaMinutes;
    var journey = travelTime.bestJourney(directMinutes, viaMinutes);
    appendShopRow('到' + destinationName(), journeySummary(journey, shop.commuteStationName));
    if (directMinutes != null) {
      appendShopRow('直接步行', walkingLegText(direct, directMinutes));
    }
    if (viaMinutes != null) {
      var via = '步行至' + shop.commuteStationName + '，' + walkingLegText(station, shop.walkMinutes);
      if (shop.rideMinutes > 0) {
        via += '，再' + (shop.walkFromStation ? '步行' : '沿所选方案') +
          '到' + destinationName() + '约 ' + shop.rideMinutes + ' 分钟';
      }
      appendShopRow('经站路线', via + '，合计约 ' + viaMinutes + ' 分钟');
    }
    if (shop.directMinutes != null || shop.viaMinutes != null) {
      if (!checks) appendShopRow('步行路线', '正在查询高德步行规划…');
      else if ((!direct && shop.directMinutes != null) || (!station && shop.viaMinutes != null)) {
        appendShopRow('步行路线', '部分路段未取得步行规划，已使用直线距离估算。');
      }
    }
  }

  function renderPhones(tel) {
    var seen = new Set();
    String(tel).split(/[;；,，、/／|\n]+/).forEach(function (part) {
      var text = part.trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      var number = text.normalize('NFKC').replace(/[\s()-]/g, '');
      // 保留分机、说明或多个号码挤在一起的原文，避免拼成错误的拨号链接。
      var valid = /^(?:\+\d{7,15}|\d{7,12})$/.test(number) && !/\d{7,}\s+\d{7,}/.test(text);
      appendShopRow('电话', text, valid ? 'tel:' + number : null);
    });
  }

  function walkingLegText(route, estimate) {
    if (!route) return '按直线距离估算约 ' + estimate + ' 分钟';
    return '按高德路线约 ' + route.minutes + ' 分钟 · ' + formatDistance(route.distance);
  }

  // 同一对坐标复用在途和成功的请求，失败后重新打开详情可重试。
  var walkingRoutes = window.createMetroCache(256);
  var pendingWalks = new Map();
  function checkWalkingRoute(from, to) {
    if (!from || !to || ![from.lng, from.lat, to.lng, to.lat].every(Number.isFinite)) {
      return Promise.resolve(null);
    }
    if (from.lng === to.lng && from.lat === to.lat) return Promise.resolve({ minutes: 0, distance: 0 });
    var key = [from.lng, from.lat, to.lng, to.lat].join(',');
    var cached = walkingRoutes.get(key);
    if (cached) return Promise.resolve(cached);
    if (window.navigator && window.navigator.onLine === false) return Promise.resolve(null);
    if (pendingWalks.has(key)) return pendingWalks.get(key);
    var request = new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(null); }, 10000);
      try {
        var AMap = getAMap();
        var walking = new AMap.Walking({});
        walking.search([from.lng, from.lat], [to.lng, to.lat], function (status, result) {
          clearTimeout(timer);
          var route = status === 'complete' && result && result.routes && result.routes[0];
          if (route && Number.isFinite(route.time) && route.time > 0 &&
              Number.isFinite(route.distance) && route.distance >= 0) {
            resolve({ minutes: Math.ceil(route.time / 60), distance: route.distance });
          } else resolve(null);
        });
      } catch (err) {
        clearTimeout(timer);
        resolve(null);
      }
    }).then(function (route) {
      pendingWalks.delete(key);
      if (route) walkingRoutes.set(key, route);
      return route;
    });
    pendingWalks.set(key, request);
    return request;
  }

  // 切店或再次复制后，旧的剪贴板回调和提示计时器都应失效。
  var shopCopyToken = 0;

  function resetCopyLabels() {
    if (els.shopCardCopy) els.shopCardCopy.textContent = '复制店名';
    if (els.shopCardCopyAddress) {
      els.shopCardCopyAddress.textContent = els.shopCardCopyAddress.disabled ? '暂无地址' : '复制地址';
    }
  }

  function updateShopCardActions(shop) {
    shopCopyToken += 1;
    var city = shop.cityName || getCity();
    if (els.shopCardCopy) {
      els.shopCardCopy.value = (city ? city + ' ' : '') + (shop.name || '');
    }
    if (els.shopCardCopyAddress) {
      els.shopCardCopyAddress.value = shop.address || '';
      els.shopCardCopyAddress.disabled = !els.shopCardCopyAddress.value.trim();
    }
    resetCopyLabels();
  }

  // 地图 SDK 在 touchend 时就可能打开弹层，随后的浏览器 click 会落到新按钮上。
  // 只接收从当前弹层内开始的指针点击；键盘/辅助技术的激活无需指针按下。
  var pressedShopPanel = null;
  function bindShopPanelInput(panel) {
    if (!panel) return;
    panel.addEventListener('pointerdown', function () { pressedShopPanel = panel; }, true);
    panel.addEventListener('click', function (event) {
      if (event.detail > 0 && pressedShopPanel !== panel) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
  }

  function openShopCard(shop, trigger) {
    if (!shop || !els.shopCard) return;
    pressedShopPanel = null;
    // 列表已算好估时和候选站，详情只核对当前店铺的步行路线。
    if (!currentShop) returnFocus = trigger || document.activeElement;
    currentShop = shop;
    if (els.shopCardName) els.shopCardName.textContent = shop.name || '';
    if (els.shopCardSub) {
      var parts = [shop.category];
      if (shop.stationName) parts.push('最近站 ' + shop.stationName);
      els.shopCardSub.textContent = parts.filter(Boolean).join(' · ');
    }
    renderShopPhotos(shop);
    renderShopRows(shop);
    updateShopCardActions(shop);
    els.shopCard.hidden = false;
    if (!els.shopCard.open && els.shopCard.showModal) els.shopCard.showModal();
    if (els.shopCardContent) els.shopCardContent.scrollTop = 0;
    if (els.shopCardPhotos) els.shopCardPhotos.scrollLeft = 0;
    if (els.shopCardClose) els.shopCardClose.focus({ preventScroll: true });
    var dest = getDestination();
    var station = findStation(shop.commuteStationKey);
    Promise.all([checkWalkingRoute(shop, dest), checkWalkingRoute(shop, station)]).then(function (routes) {
      if (currentShop === shop && getDestination() === dest) {
        renderShopRows(shop, { direct: routes[0], station: routes[1] });
      }
    });
    onDetails({
      photos: (shop.photos || []).length,
      tel: !!shop.tel,
      rating: shop.rating || '',
      cost: shop.cost || '',
      openTime: !!shop.openTime,
      rawKeys: (shop.rawKeys || []).join(','),
      bizKeys: (shop.bizKeys || []).join(','),
    });
  }

  function closeShopCard() {
    shopCopyToken += 1;
    if (els.shopPicker && els.shopPicker.open) els.shopPicker.close();
    if (els.shopCard) {
      if (els.shopCard.open) els.shopCard.close();
      els.shopCard.hidden = true;
    }
    currentShop = null;
    if (returnFocus && returnFocus.isConnected && returnFocus.focus) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }

  function copyWithSelection(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    els.shopCard.appendChild(area);
    try {
      area.select();
      return document.execCommand('copy');
    } catch (err) {
      return false;
    } finally {
      area.remove();
    }
  }

  async function copyShopField(event) {
    var button = event.currentTarget;
    var text = button.value;
    if (!currentShop || !text || button.disabled) return;
    var token = ++shopCopyToken;
    resetCopyLabels();
    var copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch (err) {
        // 浏览器拒绝写入时，尝试复制选中的文本。
      }
    }
    if (token !== shopCopyToken) return;
    if (!copied) copied = copyWithSelection(text);
    var field = button === els.shopCardCopy ? '店名' : '地址';
    button.textContent = copied ? '已复制' + field : '复制失败，请长按' + field;
    setTimeout(function () {
      if (token === shopCopyToken) resetCopyLabels();
    }, 1600);
  }

  function choose(shops) {
    if (shops.length < 2) {
      if (shops.length) openShopCard(shops[0]);
      return;
    }
    var options = els.shopPicker.querySelector('.shop-picker-options');
    options.replaceChildren();
    shops.forEach(function (shop) {
      var button = document.createElement('button');
      button.type = 'button';
      button.dataset.shopId = shop.id;
      button.textContent = shop.name;
      if (shop.address) {
        var address = document.createElement('small');
        address.textContent = shop.address;
        button.appendChild(address);
      }
      button.addEventListener('click', function () {
        els.shopPicker.close();
        var current = getShop(shop.id);
        if (current) openShopCard(current);
      });
      options.appendChild(button);
    });
    pressedShopPanel = null;
    els.shopPicker.showModal();
  }

  function bindEvents() {
    bindShopPanelInput(els.shopPicker);
    bindShopPanelInput(els.shopCard);
    if (els.shopCardClose) {
      els.shopCardClose.addEventListener('click', closeShopCard);
    }
    if (els.shopCardBackdrop) {
      els.shopCardBackdrop.addEventListener('click', closeShopCard);
    }
    if (els.shopCardCopy) els.shopCardCopy.addEventListener('click', copyShopField);
    if (els.shopCardCopyAddress) els.shopCardCopyAddress.addEventListener('click', copyShopField);
    if (els.shopCard) els.shopCard.addEventListener('cancel', function (event) {
      event.preventDefault();
      closeShopCard();
    });
  }

  return {
    get current() { return currentShop; },
    bindEvents, choose, openShopCard, closeShopCard,
    formatPoiCost, renderShopRows, renderShopPhotos, updateShopCardActions,
  };
};
