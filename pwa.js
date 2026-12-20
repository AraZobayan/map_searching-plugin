// 在普通网页和本地文件中也提供断网提示。只有安全的网页环境启用安装缓存。
window.addEventListener('DOMContentLoaded', function () {
  'use strict';
  const notice = document.getElementById('app-notice');
  const message = document.getElementById('app-message');
  const apply = document.getElementById('update-apply');
  const later = document.getElementById('update-later');
  const picker = document.getElementById('city-picker');
  const options = document.getElementById('city-options');
  const header = document.getElementById('search-panel');
  let pending = null;
  let applying = false;

  function render() {
    const offline = !navigator.onLine;
    const update = !!pending && !offline;
    options.inert = offline;
    notice.hidden = !offline && !update;
    if (notice.hidden) return;
    // 选城是模态对话框，打开后页面其他区域不可操作。
    if (picker.open) document.getElementById('city-title').after(notice);
    else header.appendChild(notice);
    notice.classList.toggle('offline', offline);
    message.textContent = offline
      ? (picker.open ? '当前离线，联网后可选择城市。' : '当前离线，地图和新查询需要联网。')
      : '发现新版本，更新后需重新选城。';
    apply.hidden = later.hidden = !update;
  }

  window.addEventListener('offline', render);
  window.addEventListener('online', render);
  window.addEventListener('pageshow', render);
  new MutationObserver(render).observe(picker, { attributes: true, attributeFilter: ['open'] });
  render();

  if (!window.isSecureContext || location.protocol === 'file:' || !('serviceWorker' in navigator)) return;
  const service = navigator.serviceWorker;
  later.addEventListener('click', function () {
    pending = null;
    render();
  });
  apply.addEventListener('click', function () {
    if (!pending || applying || !navigator.onLine) return;
    applying = true;
    pending.postMessage('activate-update');
  });
  service.addEventListener('controllerchange', function () {
    // 另一个标签页更新时不打断本页正在查看的行程。
    pending = null;
    if (applying) location.reload();
    else render();
  });

  function watch(registration) {
    function offer(worker) {
      if (worker && service.controller && worker.state === 'installed') {
        pending = worker;
        render();
      }
    }
    function watchInstall() {
      const worker = registration.installing;
      if (worker) worker.addEventListener('statechange', () => offer(worker));
    }
    registration.addEventListener('updatefound', watchInstall);
    watchInstall();
    offer(registration.waiting);

    // 从后台回到应用时偶尔检查更新，不在每次切换窗口时请求。
    let lastCheck = Date.now();
    function check() {
      if (document.hidden || !navigator.onLine || Date.now() - lastCheck < 15 * 60 * 1000) return;
      lastCheck = Date.now();
      registration.update().catch(() => {});
    }
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
  }

  service.register('./sw.js', { updateViaCache: 'none' }).then(watch)
    .catch(error => console.warn('无法启用离线缓存，仍可在线使用。', error));
});
