/* 查周边的显示顺序、搜索范围和店铺归类规则。 */
(function () {
  'use strict';

  var categories = [
    { name: '住宿', marker: 'hotel', prefixes: ['10'], text: /住宿|酒店|宾馆|旅馆|招待所|旅舍|民宿|客栈|青旅/ },
    { name: '美食', marker: 'food', prefixes: ['05'], text: /餐饮|美食|餐厅|饭店|饭馆|小吃|快餐|火锅|烧烤|面馆|甜品/ },
    { name: '超市', marker: 'market', prefixes: ['0604', '0602'], text: /超市|超级市场|生鲜市场|便利店|便利商店|便民商店/ },
    { name: '按摩', marker: 'massage', prefixes: ['0714'], text: /按摩|足疗|足浴|推拿|足道|SPA/i },
    { name: '咖啡茶饮', marker: 'drink', prefixes: ['0505', '0506', '0507'], text: /咖啡|茶艺|茶馆|奶茶|茶饮|饮品店|冷饮|coffee/i },
    { name: '药店', marker: 'pharmacy', prefixes: ['090601'], text: /药房|药店|药铺|药堂/ },
    { name: '洗衣', marker: 'laundry', prefixes: ['0715'], text: /洗衣|干洗|洗护店/ },
    { name: '商场', marker: 'mall', prefixes: ['0601'], text: /购物中心|商场|商业综合体|购物广场/ },
    { name: '面包烘焙', marker: 'bakery', prefixes: ['0508'], extraTypes: ['050900'],
      text: /面包|烘焙|蛋糕|糕点|糕饼|西饼|西点|饼屋|吐司|贝果|可颂|bakery/i },
  ];
  var byName = new Map(categories.map(function (item) { return [item.name, item]; }));
  var byCode = new Map();
  categories.forEach(function (item) {
    item.prefixes.forEach(function (prefix) { byCode.set(prefix, item.name); });
  });

  function typeCodes(name) {
    var item = byName.get(name);
    if (!item) return '';
    var codes = item.prefixes.map(function (prefix) { return prefix.padEnd(6, '0'); });
    return codes.concat(item.extraTypes || []).join('|');
  }

  // 先识别具体业态，再看餐饮、住宿等大类，避免把酒店中餐厅当作住宿。
  var textOrder = ['面包烘焙', '咖啡茶饮', '药店', '洗衣', '按摩', '超市', '美食', '住宿', '商场'];
  function classifyText(text) {
    return textOrder.find(function (name) { return byName.get(name).text.test(text); });
  }

  function classifyCodes(codes) {
    // 先看具体类型，再看大类，避免 05 餐饮覆盖同一地点的糕饼、咖啡等细分类。
    for (var length = 6; length >= 2; length -= 2) {
      for (var i = 0; i < codes.length; i += 1) {
        var category = byCode.get(codes[i].slice(0, length));
        if (category) return category;
      }
    }
  }

  function classify(poi) {
    var codes = String(poi.typecode || poi.typeCode || '').match(/\d{6}/g) || [];
    var type = classifyCodes(codes) || classifyText(poi.type || '');
    // 有些蛋糕店只标为甜品店或泛餐饮，按店名细分，保留明确的餐厅类型。
    if (type === '美食' && byName.get('面包烘焙').text.test(poi.name)) {
      var canRefine = codes.length
        ? codes.includes('050000') || codes.includes('050900')
        : !/餐厅|快餐|小吃|餐馆/.test(poi.type);
      if (canRefine) return '面包烘焙';
    }
    return type || classifyText(poi.name || '') || '其他';
  }

  window.MetroPoiCategories = {
    items: categories,
    typeCodes: typeCodes,
    classify: classify,
    markerClass: function (name) {
      var item = byName.get(name);
      return item ? item.marker : 'other';
    },
  };
})();
