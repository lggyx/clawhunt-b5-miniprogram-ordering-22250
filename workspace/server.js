'use strict';

// 「云朵点单」后端服务（旧版 · 接口联调起点）
// 可启动，但只实现了最小可用接口：
// - 商品列表一次返回全量，没有分页/分类/搜索
// - 登录返回固定演示令牌，没有会话与 refresh 轮换
// - 购物车/订单只返回空壳，没有鉴权、合并、幂等、状态机、库存扣减
// - 错误体在部分路径仍不统一
// 待补项见源码中的 TODO(22250) 与 ../task.md 的完整契约。

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT) || 3000;
const SEED_PATH = process.env.SEED_PATH || path.join(__dirname, 'data', 'seed.json');
const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));

const categories = seed.categories || [];
const items = seed.items || [];

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

function readRawBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => resolve(raw));
    req.on('error', () => resolve(''));
  });
}

const server = http.createServer(async (req, res) => {
  const method = String(req.method || 'GET').toUpperCase();
  let url;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
  } catch (e) {
    return sendError(res, 404, 'NOT_FOUND', '接口不存在');
  }
  const pathname = decodeURIComponent(url.pathname);
  const rawBody = method === 'GET' || method === 'HEAD' ? '' : await readRawBody(req);

  if (rawBody && rawBody.trim()) {
    try {
      JSON.parse(rawBody);
    } catch (e) {
      // 旧版错误码与状态码都不符合契约
      return sendError(res, 400, 'BAD_REQUEST', '请求体不是合法 JSON');
    }
  }

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { status: 'ok', version: '1.0.0' });
  }

  if (method === 'GET' && pathname === '/api/catalog/categories') {
    return sendJson(res, 200, { items: categories });
  }

  // TODO(22250): 按 category / q / page / page_size 过滤分页并校验参数（非法 422 INVALID_PARAMS）
  if (method === 'GET' && pathname === '/api/catalog/items') {
    return sendJson(res, 200, { items });
  }

  let m;
  if (method === 'GET' && (m = /^\/api\/catalog\/items\/([^/]+)$/.exec(pathname))) {
    const item = items.find((i) => i.id === m[1]);
    if (!item) return sendError(res, 404, 'NOT_FOUND', '商品不存在');
    return sendJson(res, 200, { item });
  }

  // TODO(22250): code 校验、演示用户与独立用户映射、会话存储、refresh 轮换、logout、expire-access
  if (method === 'POST' && pathname === '/api/auth/login') {
    return sendJson(res, 200, {
      token: 'legacy-token',
      refreshToken: 'legacy-refresh',
      user: { id: 'u-demo', nickname: '演示用户' },
    });
  }

  // TODO(22250): 以下接口需要 Bearer 鉴权与完整业务逻辑，目前仅返回空壳
  if (method === 'GET' && pathname === '/api/cart') {
    return sendJson(res, 200, { items: [], total_count: 0, total_amount: 0 });
  }

  if (method === 'GET' && pathname === '/api/orders') {
    return sendJson(res, 200, { items: [], page: 1, page_size: 5, total: 0, total_pages: 0 });
  }

  // TODO(22250): POST/PATCH/DELETE /api/cart/**、POST /api/orders、/api/orders/:id/:action、/api/auth/refresh 等
  return sendError(res, 404, 'NOT_FOUND', '接口未实现');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[yunduo-order-server:legacy] listening on http://127.0.0.1:${PORT}`);
});
