import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import vm from 'node:vm';
import amap, { config } from '../netlify/edge-functions/amap.js';

const origin = 'https://test.example';
const proxy = '/_AMapService';
const search = proxy + '/v3/place/around?key=mock-web&keywords=%E8%8C%B6%20%E9%A5%AE';
const call = (path, options) => amap(new Request(origin + path, options));

beforeEach(t => {
  globalThis.Netlify = { env: new Map([
    ['AMAP_JS_KEY', 'mock-web'], ['AMAP_SECURITY_JS_CODE', 'mock-secret'],
  ]) };
  t.mock.method(globalThis, 'fetch', () => { throw new Error('未模拟的请求'); });
});

afterEach(() => { delete globalThis.Netlify; });

test('线上脚本只提供 Web Key 和同源代理地址', async () => {
  assert.deepEqual(config.path, ['/config.local.js', proxy + '/*']);
  assert.deepEqual(config.rateLimit, { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] });
  const res = await call('/config.local.js');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const script = await res.text();
  assert.doesNotMatch(script, /mock-secret|securityJsCode/);
  const window = {};
  vm.runInNewContext(script, { window });
  assert.deepEqual(structuredClone(window.MAP_CONFIG), { key: 'mock-web', serviceHost: proxy });
  assert.equal(fetch.mock.callCount(), 0);
});

test('缺失变量时配置和代理均停止服务', async () => {
  Netlify.env.delete('AMAP_SECURITY_JS_CODE');
  assert.equal((await call('/config.local.js')).status, 503);
  assert.equal((await call(search)).status, 503);
  assert.equal(fetch.mock.callCount(), 0);
});

test('代理保留查询串和 JSONP，向固定上游添加安全密钥，不传递 Cookie', async () => {
  fetch.mock.mockImplementation(() => new Response('cb({})', {
    headers: { 'content-type': 'application/javascript', 'set-cookie': 'upstream=1' },
  }));
  const res = await call(search + '&callback=cb', { headers: { cookie: 'client=1', origin } });
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.href, 'https://restapi.amap.com' + search.slice(proxy.length) + '&callback=cb&jscode=mock-secret');
  assert.equal(options.redirect, 'error');
  assert.equal(new Headers(options.headers).has('cookie'), false);
  assert.equal(res.headers.has('set-cookie'), false);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('server-timing'), /^amap;dur=\d+$/);
  assert.equal(await res.text(), 'cb({})');
});

test('边缘代理不改写二进制地图样式', async () => {
  const bytes = Uint8Array.of(0, 255, 200, 123, 34, 17);
  fetch.mock.mockImplementation(() => new Response(bytes, {
    headers: { 'content-type': 'application/octet-stream' },
  }));
  const res = await call(proxy + '/v4/map/styles?key=mock-web');
  assert.equal(res.headers.get('content-type'), 'application/octet-stream');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
});

test('输入提示的 JSONP 即使上游标为 JSON，也能在严格 MIME 检查下执行', async () => {
  const path = proxy + '/v3/assistant/inputtips?key=mock-web&key=mock-web&callback=cb_1';
  const script = 'cb_1({"status":"1","tips":[{"name":"杭州东站"}]})';
  fetch.mock.mockImplementation(() => new Response(script, {
    headers: { 'content-type': 'application/json;charset=UTF-8' },
  }));
  const res = await call(path);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  let first;
  vm.runInNewContext(await res.text(), { cb_1(data) { first = data.tips[0].name; } });
  assert.equal(first, '杭州东站');
});

test('普通 JSON、回调不匹配和附带其他脚本的响应都不会被改成 JavaScript', async () => {
  for (const data of ['{"status":"1"}', 'other({})', 'cb({});other({})']) {
    fetch.mock.mockImplementation(() => new Response(data, {
      headers: { 'content-type': 'application/json' },
    }));
    const res = await call(search + '&callback=cb');
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(await res.text(), data);
  }
});

test('只开放高德 SDK 初始化使用的日志路径', async () => {
  fetch.mock.mockImplementation(() => new Response('cb({"status":"1"});', {
    headers: { 'content-type': 'application/json' },
  }));
  const res = await call(proxy + '/v3/log/init?key=mock-web&callback=cb');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^application\/javascript/);
  const [target] = fetch.mock.calls[0].arguments;
  assert.equal(target.origin + target.pathname, 'https://restapi.amap.com/v3/log/init');
  assert.equal((await call(proxy + '/v3/log/other?key=mock-web')).status, 404);
  assert.equal(fetch.mock.callCount(), 1);
});

test('公交表单与地图样式请求分别路由', async () => {
  fetch.mock.mockImplementation(() => Response.json({ status: '1' }));
  const body = new URLSearchParams({ key: 'mock-web', city: '杭州' });
  const transit = await call(proxy + '/v5/direction/transit/integrated', { method: 'POST', body });
  assert.equal(transit.status, 200);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.href, 'https://restapi.amap.com/v5/direction/transit/integrated?jscode=mock-secret');
  assert.equal(options.body.get('city'), '杭州');
  await call(proxy + '/v4/map/styles?key=mock-web');
  assert.equal(fetch.mock.calls[1].arguments[0].hostname, 'webapi.amap.com');
});

test('拒绝跨站、无关路径和伪造凭据，未向上游发送请求', async () => {
  assert.equal((await call(search, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(search, { method: 'DELETE' })).status, 405);
  assert.equal((await call(proxy + '//example.org/?key=mock-web')).status, 404);
  assert.equal((await call(proxy + '/v3/unrelated?key=mock-web')).status, 404);
  assert.equal((await call(search + '&key=other')).status, 400);
  assert.equal((await call(search + '&%6AscOde=other')).status, 400);
  const body = new URLSearchParams({ jscode: 'other' });
  assert.equal((await call(search, { method: 'POST', body })).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('上游异常、错误正文和凭据回显均不泄露安全密钥', async () => {
  for (const handler of [
    url => { throw new Error(url.href); },
    url => new Response(url.href, { status: 500 }),
    url => new Response(url.href),
  ]) {
    fetch.mock.mockImplementation(handler);
    const res = await call(search);
    assert.equal(res.status, 502);
    assert.doesNotMatch(await res.text(), /mock-secret/);
  }
});
