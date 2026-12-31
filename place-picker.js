// 起终点共用一份候选列表。输入只发起补全，只有显式选择才写入 tips。
window.createMetroPlacePicker = function (options) {
  'use strict';

  var { inputs, tips, menu, list, message, retry, search, onChange } = options;
  var active = null;
  var timer, revision = 0;
  var choices = [];
  var highlighted = -1;

  function close() {
    revision += 1;
    clearTimeout(timer);
    if (active) {
      inputs[active].setAttribute('aria-expanded', 'false');
      inputs[active].removeAttribute('aria-activedescendant');
    }
    active = null;
    highlighted = -1;
    choices = [];
    menu.hidden = true;
    list.replaceChildren();
    message.textContent = '';
    retry.hidden = true;
  }

  // iOS 弹出软键盘时，可见区域会小于布局视口。
  function fitMenu() {
    if (menu.hidden) return;
    var viewport = window.visualViewport;
    var bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
    var space = bottom - menu.getBoundingClientRect().top - 10;
    menu.style.maxHeight = Math.max(64, Math.min(360, space)) + 'px';
  }

  function show(text) {
    message.textContent = text;
    menu.hidden = false;
    inputs[active].setAttribute('aria-expanded', 'true');
    fitMenu();
  }

  function setTip(key, tip) {
    var input = inputs[key];
    tips[key] = tip;
    input.value = tip ? tip.name : '';
    if (tip) input.parentElement.classList.add('confirmed');
    else input.parentElement.classList.remove('confirmed');
  }

  function choose(index) {
    var tip = choices[index];
    if (!tip) return;
    var key = active;
    var input = inputs[key];
    close();
    setTip(key, tip);
    onChange();
    if (key === 'origin' && !tips.dest) inputs.dest.focus();
    else input.blur();
  }

  function render(tips) {
    choices = tips;
    if (!choices.length) {
      show('本市未找到匹配地点，请换个关键词。');
      return;
    }
    choices.forEach(function (tip, index) {
      var item = document.createElement('div');
      item.id = 'place-option-' + index;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', 'false');
      item.textContent = tip.name;
      var detail = document.createElement('small');
      detail.textContent = [tip.district, tip.address].filter(function (value) {
        return typeof value === 'string' && value.trim();
      }).join(' · ');
      if (detail.textContent) item.appendChild(detail);
      item.addEventListener('click', function () { choose(index); });
      list.appendChild(item);
    });
    show('');
    menu.scrollTop = 0;
  }

  function suggest(key) {
    close();
    var keyword = inputs[key].value.trim();
    if (!keyword || tips[key]) return;
    active = key;
    var ticket = revision;
    timer = setTimeout(async function () {
      show('正在查找地点…');
      try {
        var results = await search(keyword);
        if (ticket === revision) render(results);
      } catch (err) {
        if (ticket !== revision) return;
        retry.hidden = false;
        show(err.message || '地址补全失败，请重试。');
      }
    }, 250);
  }

  function navigate(event, key) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted >= 0) choose(highlighted);
      else if (!active || !retry.hidden) suggest(key);
    } else if (choices.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      if (highlighted >= 0) list.children[highlighted].setAttribute('aria-selected', 'false');
      var down = event.key === 'ArrowDown';
      if (highlighted < 0) highlighted = down ? 0 : choices.length - 1;
      else highlighted = (highlighted + (down ? 1 : -1) + choices.length) % choices.length;
      var item = list.children[highlighted];
      item.setAttribute('aria-selected', 'true');
      inputs[key].setAttribute('aria-activedescendant', item.id);
      item.scrollIntoView({ block: 'nearest' });
    }
  }

  Object.keys(inputs).forEach(function (key) {
    var input = inputs[key];
    var composing = false;
    input.addEventListener('focus', function () { suggest(key); });
    input.addEventListener('blur', function () {
      composing = false;
      close();
    });
    input.addEventListener('compositionstart', function () {
      composing = true;
      close();
    });
    input.addEventListener('compositionend', function () {
      composing = false;
      if (document.activeElement === input) suggest(key);
    });
    input.addEventListener('input', function (event) {
      tips[key] = null;
      input.parentElement.classList.remove('confirmed');
      onChange();
      if (!composing && !event.isComposing && document.activeElement === input) suggest(key);
      else close();
    });
    input.addEventListener('keydown', function (event) {
      if (!composing && !event.isComposing && event.keyCode !== 229) navigate(event, key);
    });
  });

  // 保持输入框焦点直至 click，避免先触发 blur 导致点选失效。
  menu.addEventListener('mousedown', function (event) { event.preventDefault(); });
  retry.addEventListener('click', function () { if (active) suggest(active); });
  (window.visualViewport || window).addEventListener('resize', fitMenu);
  if (window.visualViewport) window.visualViewport.addEventListener('scroll', fitMenu);

  function reset(savedTips) {
    close();
    Object.keys(inputs).forEach(function (key) {
      setTip(key, savedTips ? savedTips[key] : null);
    });
    onChange();
  }

  return { close, reset };
};
