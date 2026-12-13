/* 当前查询中地图、列表和详情共用的店铺记录。 */
window.createMetroPoiStore = function (poiStationKey, distanceMeters) {
  'use strict';

  var shops = Object.create(null);
  var aliases = new Map(); // 原始编号、同名同址索引 → 展示用 id

  function poiAddressKey(poi) {
    function normalized(text) {
      return (text || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    }
    var name = normalized(poi.name);
    var address = normalized(poi.address);
    if (!name || name === '未命名地点' || !address) return '';
    return JSON.stringify([poi.adcode || '', name, address]);
  }

  function addShopStation(shop, option, source) {
    var distance = option.distance;
    if (source.lng !== shop.lng || source.lat !== shop.lat) {
      distance = distanceMeters([option.lng, option.lat], [shop.lng, shop.lat]);
    }
    shop.stationOptions[option.stationKey] = Object.assign({}, option, { distance: distance });
    var nearest = Object.values(shop.stationOptions).reduce(function (a, b) {
      return a.distance <= b.distance ? a : b;
    });
    shop.distance = nearest.distance;
    shop.stationName = nearest.stationName;
    shop.stationKey = nearest.stationKey;
  }

  function fillShopDetails(shop, source) {
    ['address', 'tel', 'photos', 'rating', 'cost', 'openTime', 'cityName'].forEach(function (field) {
      if ((!shop[field] || shop[field].length === 0) && source[field]) shop[field] = source[field];
    });
  }

  function mergePoiShops(pois, station) {
    (pois || []).forEach(function (poi) {
      var idKey = 'id:' + poi.id;
      var addressKey = poiAddressKey(poi);
      var byId = shops[aliases.get(idKey)];
      var byAddress = addressKey && shops[aliases.get(addressKey)];
      var shop = byId || byAddress;
      if (!shop) {
        shop = Object.assign({}, poi, { stationOptions: {}, firstSeen: aliases.size });
        // 沿途补查点没有乘车含义，不能用搜索中心的距离冒充到站距离。
        if (!station) delete shop.distance;
        shops[shop.id] = shop;
      }
      // 先收到两条信息不全的记录，后续一条结果可能同时匹配两者。
      if (byId && byAddress && byId !== byAddress) {
        shop = byId.firstSeen < byAddress.firstSeen ? byId : byAddress;
        var duplicate = shop === byId ? byAddress : byId;
        Object.values(duplicate.stationOptions).forEach(function (option) {
          addShopStation(shop, option, duplicate);
        });
        fillShopDetails(shop, duplicate);
        aliases.forEach(function (id, key) {
          if (id === duplicate.id) aliases.set(key, shop.id);
        });
        delete shops[duplicate.id];
      }
      aliases.set(idKey, shop.id);
      if (addressKey) aliases.set(addressKey, shop.id);
      fillShopDetails(shop, poi);
      if (station) {
        addShopStation(shop, { stationKey: poiStationKey(station), stationName: station.name,
          lng: station.lng, lat: station.lat, distance: poi.distance }, poi);
      }
    });
  }

  function clear() {
    shops = Object.create(null);
    aliases.clear();
  }

  return {
    get shops() { return shops; },
    merge: mergePoiShops,
    clear: clear,
  };
};
