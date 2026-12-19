// 只存完成的结果。在途请求由各查询模块单独管理，不参与淘汰。
window.createMetroCache = function (limit) {
  'use strict';
  var entries = new Map();
  function set(key, value) {
    entries.delete(key);
    entries.set(key, value);
    if (entries.size > limit) entries.delete(entries.keys().next().value);
  }
  function get(key) {
    if (!entries.has(key)) return undefined;
    var value = entries.get(key);
    set(key, value);
    return value;
  }
  return { get, set, get size() { return entries.size; } };
};
