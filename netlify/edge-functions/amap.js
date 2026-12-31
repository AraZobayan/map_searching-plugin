// Netlify 会静态读取路由和限流设置。两个入口均不需要生成本地配置文件。
export const config = {
  path: ['/config.local.js', '/_AMapService/*'],
  rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};

function respond(body, status, type = 'text/plain; charset=utf-8') {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}

function serviceURL(pathname) {
  if (!pathname.startsWith('/_AMapService/')) return;
  const path = pathname.slice('/_AMapService'.length);
  // JS API 2.0 的样式和 Web 服务使用不同的上游。仅支持本项目使用的接口。
  if (path === '/v4/map/styles') return new URL(path, 'https://webapi.amap.com');
  if (path === '/v3/log/init' || /^\/v[345]\/(?:assistant|place|bus|direction|geocode|config)\/[\w/-]+$/.test(path)) {
    return new URL(path, 'https://restapi.amap.com');
  }
}

// 高德有时把 JSONP 标为 application/json，Netlify 的 nosniff 会阻止 SDK 执行回调。
// 仅在函数名匹配且参数是单个合法 JSON 值时才改为脚本类型。
function responseType(type, callback, text) {
  if (!callback || !/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(callback)) return type;
  const script = text.trim().replace(/;$/, '');
  if (!script.startsWith(callback + '(') || !script.endsWith(')')) return type;
  try {
    JSON.parse(script.slice(callback.length + 1, -1));
    return 'application/javascript; charset=utf-8';
  } catch {
    return type;
  }
}

function validParams(params, key) {
  for (const [name, value] of params) {
    if (name.toLowerCase() === 'jscode') return false;
    if (name.toLowerCase() === 'key' && value !== key) return false;
  }
  return true;
}

export default async function amap(request) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if ((origin && origin !== url.origin) || (site && site !== 'same-origin' && site !== 'none')) {
    return respond('禁止跨站调用', 403);
  }

  const key = Netlify.env.get('AMAP_JS_KEY')?.trim();
  const secret = Netlify.env.get('AMAP_SECURITY_JS_CODE')?.trim();
  if (!key || !secret || key === secret) return respond('请检查 Netlify 的高德环境变量', 503);

  if (url.pathname === '/config.local.js') {
    if (request.method !== 'GET') return respond('仅支持 GET', 405);
    const data = JSON.stringify({ key, serviceHost: '/_AMapService' });
    return respond('window.MAP_CONFIG = ' + data + ';', 200, 'application/javascript; charset=utf-8');
  }

  const target = serviceURL(url.pathname);
  if (!target) return respond('未知地图服务', 404);
  const { method } = request;
  if (method !== 'GET' && method !== 'POST') return respond('不支持的请求方式', 405);
  let body;
  if (method === 'POST') {
    if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('content-type') || '')) {
      return respond('仅支持表单', 415);
    }
    body = new URLSearchParams(await request.text());
  }
  if (!validParams(url.searchParams, key) || (body && !validParams(body, key))) {
    return respond('地图参数无效', 400);
  }
  if (!url.searchParams.has('key') && !body?.has('key')) return respond('缺少地图 Key', 400);

  // 保留 SDK 原始查询串。不要把浏览器的 Cookie、鉴权头或上游重定向带到另一端。
  target.search = (url.search ? url.search + '&' : '?') + 'jscode=' + encodeURIComponent(secret);
  try {
    const start = performance.now();
    const upstream = await fetch(target, {
      method, body, redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: { Referer: url.origin + '/' },
    });
    if (!upstream.ok) return respond('高德服务请求失败', upstream.status === 429 ? 429 : 502);
    const data = await upstream.arrayBuffer();
    const duration = Math.round(performance.now() - start);
    // 保留上游原始字节，文本仅用于密钥检查和识别 JSONP。
    const text = new TextDecoder().decode(data);
    if (text.includes(secret)) return respond('高德服务响应异常', 502);
    const type = upstream.headers.get('content-type') || 'application/octet-stream';
    const response = respond(data, 200, responseType(type, url.searchParams.get('callback'), text));
    response.headers.set('Server-Timing', 'amap;dur=' + duration);
    return response;
  } catch {
    // fetch 异常可能包含带安全密钥的完整 URL。
    return respond('高德服务暂时不可用', 502);
  }
}
