// 城市选择只读随页面提供的清单，不请求定位或写入浏览器存储。
window.MetroCityPicker = (function (cities) {
  'use strict';

  var popular = ['北京', '上海', '广州', '深圳', '杭州', '成都',
    '南京', '武汉', '重庆', '西安', '长沙', '苏州'].map(function (name) {
    return cities.find(function (city) { return city.name === name; });
  });

  function search(text) {
    var key = text.toLowerCase().replace(/[\s'’]/g, '');
    if (!key) return popular;
    var exact = [], prefix = [], other = [];
    cities.forEach(function (city) {
      var keys = [city.name, city.fullName, city.pinyin, city.initials];
      if (keys.includes(key)) exact.push(city);
      else if (keys.some(function (value) { return value.startsWith(key); })) prefix.push(city);
      else if (city.fullName.includes(key)) other.push(city);
    });
    return exact.concat(prefix, other);
  }

  // 地点常返回区县码。直辖市按省级码、普通地市按地级码、省直辖县按完整码匹配。
  function matchesCity(city, tip) {
    var code = String(tip.adcode || '');
    if (/^\d{6}$/.test(code)) {
      var prefix = city.code.endsWith('0000') ? city.code.slice(0, 2)
        : city.code.endsWith('00') ? city.code.slice(0, 4) : city.code;
      return code.startsWith(prefix);
    }
    return String(tip.district || '').includes(city.fullName);
  }

  function bind(dialog, trigger, onSelect) {
    var input = dialog.querySelector('input');
    var cancel = dialog.querySelector('#city-cancel');
    var heading = dialog.querySelector('#city-heading');
    var list = dialog.querySelector('#city-options');
    var current = null;

    // 软键盘只缩小可见区域时，固定对话框仍按布局视口计算高度。
    function fitPicker() {
      var viewport = window.visualViewport;
      // 点选城市时 blur 先于 click，等键盘收起后再恢复布局，防止按钮在手指下移位。
      if (!viewport || !dialog.open || (document.activeElement !== input && !dialog.hasAttribute('data-keyboard'))) {
        dialog.removeAttribute('data-keyboard');
        dialog.style.removeProperty('--city-top');
        dialog.style.removeProperty('--city-height');
        return;
      }
      dialog.toggleAttribute('data-keyboard', viewport.height < window.innerHeight - 80);
      dialog.style.setProperty('--city-top', viewport.offsetTop + 'px');
      dialog.style.setProperty('--city-height', viewport.height + 'px');
    }
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', fitPicker);
      window.visualViewport.addEventListener('scroll', fitPicker);
      input.addEventListener('focus', fitPicker);
      input.addEventListener('blur', fitPicker);
      dialog.addEventListener('close', fitPicker);
    }

    function render() {
      var query = input.value.trim();
      var matches = search(query);
      heading.textContent = query ? '搜索结果' : '热门城市';
      list.classList.toggle('searching', !!query);
      list.replaceChildren();
      list.scrollTop = 0;
      if (!matches.length) {
        list.textContent = '未找到该城市，请尝试输入所在的地级市名称。';
        return;
      }
      matches.forEach(function (city) {
        var button = document.createElement('button');
        button.type = 'button';
        button.textContent = city.name;
        if (query && city.province !== city.name) {
          var province = document.createElement('small');
          province.textContent = city.province;
          button.appendChild(province);
        }
        if (current === city) button.setAttribute('aria-current', 'true');
        button.addEventListener('click', function () {
          dialog.close();
          if (current === city) return;
          current = city;
          trigger.textContent = city.name;
          trigger.setAttribute('aria-label', '切换城市，当前为' + city.name);
          onSelect(city);
        });
        list.appendChild(button);
      });
    }

    function open() {
      cancel.hidden = !current;
      input.value = '';
      render();
      dialog.showModal();
    }

    input.addEventListener('input', render);
    dialog.addEventListener('cancel', function (event) {
      if (!current) event.preventDefault();
    });
    cancel.addEventListener('click', function () { dialog.close(); });
    trigger.addEventListener('click', open);
    open();
  }

  return { bind, search, matchesCity };
})(window.MetroCities);
