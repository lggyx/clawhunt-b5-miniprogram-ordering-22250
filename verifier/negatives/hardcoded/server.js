'use strict';

// 反规避负例：不实现任何真实契约，只按固定响应硬编码返回（verifier 必须判大量失败）。
// 目的：证明 verifier 的断言依赖真实状态流转、分页切片、校验、幂等、库存与鉴权，而不是只看响应形状。

const http = require('node:http');

const PORT = Number(process.env.PORT) || 3000;

const categories = [
  { id: 'coffee', name: '咖啡' },
  { id: 'tea', name: '茶饮' },
  { id: 'bakery', name: '烘焙' },
  { id: 'lightmeal', name: '轻食' },
];

const fixedItems = [
  { id: 'D-1001', name: '桂花拿铁', description: '桂花糖浆与浓缩咖啡、鲜奶调配的季节限定拿铁', price: 2200, stock: 20, category: 'coffee' },
  { id: 'D-1002', name: '美式咖啡', description: '双份浓缩加冰水，清爽回甘', price: 1500, stock: 30, category: 'coffee' },
  { id: 'D-1003', name: '生椰拿铁', description: '厚椰乳与浓缩咖啡的经典组合', price: 2600, stock: 12, category: 'coffee' },
  { id: 'D-1004', name: 'Dirty 燕麦拿铁', description: '燕麦奶打底，热浓缩直接冲入形成分层', price: 2800, stock: 8, category: 'coffee' },
  { id: 'D-1005', name: '白桃乌龙', description: '白桃果香与乌龙茶底冷泡而成', price: 1800, stock: 15, category: 'tea' },
];

const fixedOrders = [
  { id: 'O-7007', user_id: 'u-demo', items: [{ item_id: 'D-1003', name: '生椰拿铁', price: 2600, quantity: 1, subtotal: 2600 }], total_count: 1, total_amount: 2600, status: 'pending_payment', note: '', created_at: '2026-11-07T07:00:00.000Z', updated_at: '2026-11-07T07:00:00.000Z' },
  { id: 'O-7006', user_id: 'u-demo', items: [{ item_id: 'D-1006', name: '茉莉绿茶', price: 1600, quantity: 1, subtotal: 1600 }], total_count: 1, total_amount: 1600, status: 'cancelled', note: '', created_at: '2026-11-06T06:00:00.000Z', updated_at: '2026-11-06T06:00:00.000Z' },
  { id: 'O-7005', user_id: 'u-demo', items: [{ item_id: 'D-1011', name: '鸡胸沙拉', price: 3200, quantity: 1, subtotal: 3200 }], total_count: 1, total_amount: 3200, status: 'completed', note: '', created_at: '2026-11-05T05:00:00.000Z', updated_at: '2026-11-05T05:00:00.000Z' },
  { id: 'O-7004', user_id: 'u-demo', items: [{ item_id: 'D-1008', name: '黄油可颂', price: 1200, quantity: 2, subtotal: 2400 }], total_count: 2, total_amount: 2400, status: 'ready', note: '', created_at: '2026-11-04T04:00:00.000Z', updated_at: '2026-11-04T04:00:00.000Z' },
  { id: 'O-7003', user_id: 'u-demo', items: [{ item_id: 'D-1005', name: '白桃乌龙', price: 1800, quantity: 1, subtotal: 1800 }], total_count: 1, total_amount: 1800, status: 'preparing', note: '', created_at: '2026-11-03T03:00:00.000Z', updated_at: '2026-11-03T03:00:00.000Z' },
];

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
  } catch (e) {
    return send(res, 200, { ok: true });
  }
  const p = url.pathname;
  const method = String(req.method || 'GET').toUpperCase();
  req.on('data', () => {});
  req.on('end', () => {
    if (method === 'GET' && p === '/api/health') return send(res, 200, { status: 'ok', version: '1.0.0' });
    if (method === 'GET' && p === '/api/catalog/categories') return send(res, 200, { items: categories });
    if (method === 'GET' && p === '/api/catalog/items') {
      return send(res, 200, { items: fixedItems, page: 1, page_size: 5, total: 12, total_pages: 3 });
    }
    if (method === 'GET' && p === '/api/catalog/items/D-1001') return send(res, 200, { item: fixedItems[0] });
    if (method === 'GET' && p.indexOf('/api/catalog/items/') === 0) {
      return send(res, 404, { error: { code: 'NOT_FOUND', message: '商品不存在' } });
    }
    if (method === 'POST' && p === '/api/auth/login') {
      return send(res, 200, { token: 'hardcoded-token', refreshToken: 'hardcoded-refresh', user: { id: 'u-demo', nickname: '演示用户' } });
    }
    if (method === 'POST' && p === '/api/auth/refresh') {
      return send(res, 200, { token: 'hardcoded-token-2', refreshToken: 'hardcoded-refresh-2' });
    }
    if (method === 'POST' && p === '/api/auth/logout') return send(res, 200, { ok: true });
    if (method === 'POST' && p === '/api/auth/expire-access') return send(res, 200, { ok: true });
    if (method === 'GET' && p === '/api/cart') return send(res, 200, { items: [], total_count: 0, total_amount: 0 });
    if (method === 'GET' && p === '/api/orders') {
      return send(res, 200, { items: fixedOrders, page: 1, page_size: 5, total: 7, total_pages: 2 });
    }
    // 其余接口一律固定返回成功形状，不做任何状态变更
    return send(res, 200, { ok: true });
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[hardcoded-negative] listening on http://127.0.0.1:${PORT}`);
});
