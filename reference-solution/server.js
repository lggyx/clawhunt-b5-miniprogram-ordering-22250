'use strict';

// 「云朵点单」后端契约服务（参考解 · 零依赖 Node 原生 http）
// - PORT 环境变量指定端口，默认 3000
// - 启动时加载 data/seed.json，每次重启数据重置
// - 所有响应 application/json；错误统一为 { error: { code, message } }

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const SEED_PATH = process.env.SEED_PATH || path.join(__dirname, 'data', 'seed.json');

const seed = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));

const ORDER_STATUSES = ['pending_payment', 'paid', 'preparing', 'ready', 'completed', 'cancelled'];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function maxOrderSeq(orders) {
  let max = 7000;
  for (const o of orders) {
    const m = /^O-(\d+)$/.exec(o.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max;
}

const state = {
  categories: clone(seed.categories || []),
  items: clone(seed.items || []),
  users: new Map((seed.users || []).map((u) => [u.id, clone(u)])),
  orders: clone(seed.orders || []),
  nextOrderSeq: maxOrderSeq(seed.orders || []) + 1,
  sessions: new Map(), // accessToken -> { userId, refreshToken, accessExpired, refreshValid }
  refreshIndex: new Map(), // refreshToken -> accessToken
  carts: new Map(), // userId -> Map(itemId -> quantity)
  idempotency: new Map(), // userId|key -> { note, orderId }
};

// ---------- 通用工具 ----------

function sendJson(res, status, body) {
  if (res.writableEnded) return;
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

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > 1024 * 1024) {
        settled = true;
        resolve({ invalid: true });
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (!raw.trim()) {
        resolve({ empty: true, value: undefined });
        return;
      }
      try {
        resolve({ empty: false, value: JSON.parse(raw) });
      } catch (e) {
        resolve({ invalid: true });
      }
    });
    req.on('error', () => {
      if (settled) return;
      settled = true;
      resolve({ invalid: true });
    });
  });
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function parseIntInRange(raw, def, min, max) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: def };
  const s = String(raw);
  if (!/^-?\d+$/.test(s)) return { ok: false };
  const n = Number(s);
  if (!Number.isInteger(n) || n < min || n > max) return { ok: false };
  return { ok: true, value: n };
}

// ---------- 鉴权 ----------

function createSession(userId) {
  const token = 'at-' + crypto.randomBytes(12).toString('hex');
  const refreshToken = 'rt-' + crypto.randomBytes(12).toString('hex');
  state.sessions.set(token, { userId, refreshToken, accessExpired: false, refreshValid: true });
  state.refreshIndex.set(refreshToken, token);
  return { token, refreshToken };
}

function authenticate(req) {
  const header = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(String(header));
  if (!m) return { error: { status: 401, code: 'UNAUTHORIZED', message: '未登录或缺少访问令牌' } };
  const token = m[1].trim();
  const session = state.sessions.get(token);
  if (!session) return { error: { status: 401, code: 'UNAUTHORIZED', message: '访问令牌无效' } };
  if (session.accessExpired) return { error: { status: 401, code: 'TOKEN_EXPIRED', message: '访问令牌已过期' } };
  return { token, session, userId: session.userId };
}

function userForCode(code) {
  if (code === 'mock-code-demo') {
    if (!state.users.has('u-demo')) state.users.set('u-demo', { id: 'u-demo', nickname: '演示用户' });
    return state.users.get('u-demo');
  }
  const hash = crypto.createHash('sha1').update(code).digest('hex').slice(0, 8);
  const id = 'u-' + hash;
  if (!state.users.has(id)) state.users.set(id, { id, nickname: '用户' + hash.slice(0, 4) });
  return state.users.get(id);
}

function refreshSession(refreshToken) {
  if (typeof refreshToken !== 'string' || !refreshToken) return null;
  const oldToken = state.refreshIndex.get(refreshToken);
  if (!oldToken) return null;
  const oldSession = state.sessions.get(oldToken);
  if (!oldSession || !oldSession.refreshValid) return null;
  oldSession.refreshValid = false;
  oldSession.accessExpired = true;
  state.refreshIndex.delete(refreshToken);
  return createSession(oldSession.userId);
}

function revokeByRefresh(refreshToken) {
  if (typeof refreshToken !== 'string' || !refreshToken) return;
  const token = state.refreshIndex.get(refreshToken);
  if (!token) return;
  const session = state.sessions.get(token);
  if (session) {
    session.refreshValid = false;
    session.accessExpired = true;
  }
  state.refreshIndex.delete(refreshToken);
}

// ---------- 商品目录 ----------

function categoryIds() {
  return state.categories.map((c) => c.id);
}

function handleCatalogList(query, res) {
  const rawCategory = query.get('category');
  const category = rawCategory === null || rawCategory === '' ? 'all' : rawCategory;
  if (category !== 'all' && !categoryIds().includes(category)) {
    return sendError(res, 422, 'INVALID_PARAMS', 'category 参数不合法');
  }
  const pageParsed = parseIntInRange(query.get('page'), 1, 1, 1000000);
  const sizeParsed = parseIntInRange(query.get('page_size'), 5, 1, 50);
  if (!pageParsed.ok || !sizeParsed.ok) {
    return sendError(res, 422, 'INVALID_PARAMS', 'page 或 page_size 参数不合法');
  }
  const page = pageParsed.value;
  const pageSize = sizeParsed.value;
  const q = (query.get('q') || '').trim().toLowerCase();
  const filtered = state.items
    .filter((it) => (category === 'all' ? true : it.category === category))
    .filter((it) => (q ? String(it.name).toLowerCase().includes(q) : true))
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const total = filtered.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize).map(clone);
  return sendJson(res, 200, { items, page, page_size: pageSize, total, total_pages: totalPages });
}

// ---------- 购物车 ----------

function getCartMap(userId) {
  if (!state.carts.has(userId)) state.carts.set(userId, new Map());
  return state.carts.get(userId);
}

function cartView(userId) {
  const map = getCartMap(userId);
  const items = [];
  for (const itemId of Array.from(map.keys()).sort()) {
    const product = state.items.find((i) => i.id === itemId);
    const quantity = map.get(itemId);
    if (!product || !Number.isInteger(quantity) || quantity <= 0) {
      map.delete(itemId);
      continue;
    }
    items.push({
      item_id: product.id,
      name: product.name,
      price: product.price,
      quantity,
      stock: product.stock,
      subtotal: product.price * quantity,
    });
  }
  return {
    items,
    total_count: items.reduce((sum, it) => sum + it.quantity, 0),
    total_amount: items.reduce((sum, it) => sum + it.subtotal, 0),
  };
}

function handleCartAdd(userId, body, res) {
  if (!isPlainObject(body)) return sendError(res, 422, 'VALIDATION_ERROR', '请求体必须为 JSON 对象');
  const itemId = typeof body.item_id === 'string' ? body.item_id.trim() : '';
  if (!itemId) return sendError(res, 422, 'VALIDATION_ERROR', 'item_id 必填');
  let quantity = 1;
  if (body.quantity !== undefined) {
    if (!Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 99) {
      return sendError(res, 422, 'VALIDATION_ERROR', 'quantity 必须为 1-99 的整数');
    }
    quantity = body.quantity;
  }
  const product = state.items.find((i) => i.id === itemId);
  if (!product) return sendError(res, 404, 'NOT_FOUND', '商品不存在');
  const map = getCartMap(userId);
  const current = map.get(itemId) || 0;
  const next = current + quantity;
  if (next > 99) return sendError(res, 422, 'VALIDATION_ERROR', '单个商品数量不能超过 99');
  if (next > product.stock) return sendError(res, 409, 'OUT_OF_STOCK', '库存不足');
  map.set(itemId, next);
  return sendJson(res, 200, cartView(userId));
}

function handleCartPatch(userId, itemId, body, res) {
  if (!isPlainObject(body)) return sendError(res, 422, 'VALIDATION_ERROR', '请求体必须为 JSON 对象');
  if (!Number.isInteger(body.quantity) || body.quantity < 1 || body.quantity > 99) {
    return sendError(res, 422, 'VALIDATION_ERROR', 'quantity 必须为 1-99 的整数');
  }
  const map = getCartMap(userId);
  if (!map.has(itemId)) return sendError(res, 404, 'NOT_FOUND', '购物车中不存在该商品');
  const product = state.items.find((i) => i.id === itemId);
  if (!product) return sendError(res, 404, 'NOT_FOUND', '商品不存在');
  if (body.quantity > product.stock) return sendError(res, 409, 'OUT_OF_STOCK', '库存不足');
  map.set(itemId, body.quantity);
  return sendJson(res, 200, cartView(userId));
}

function handleCartRemove(userId, itemId, res) {
  const map = getCartMap(userId);
  if (!map.has(itemId)) return sendError(res, 404, 'NOT_FOUND', '购物车中不存在该商品');
  map.delete(itemId);
  return sendJson(res, 200, cartView(userId));
}

function handleCartMerge(userId, body, res) {
  if (!isPlainObject(body) || !Array.isArray(body.items)) {
    return sendError(res, 422, 'VALIDATION_ERROR', 'items 必须为数组');
  }
  const map = getCartMap(userId);
  const merged = [];
  for (const entry of body.items) {
    if (!isPlainObject(entry)) continue;
    const itemId = typeof entry.item_id === 'string' ? entry.item_id.trim() : '';
    const localQty = entry.quantity;
    if (!itemId || !Number.isInteger(localQty) || localQty <= 0) continue;
    const product = state.items.find((i) => i.id === itemId);
    if (!product) continue;
    const before = map.get(itemId) || 0;
    const raw = before + localQty;
    const cappedTarget = Math.min(raw, product.stock, 99);
    const after = Math.max(before, cappedTarget);
    if (after > before) map.set(itemId, after);
    merged.push({
      item_id: itemId,
      before,
      local: localQty,
      after,
      capped: after < raw,
    });
  }
  merged.sort((a, b) => (a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0));
  return sendJson(res, 200, Object.assign(cartView(userId), { merged }));
}

// ---------- 订单 ----------

function ordersForUser(userId) {
  return state.orders
    .filter((o) => o.user_id === userId)
    .slice()
    .sort((a, b) => {
      if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
}

function handleOrderCreate(userId, key, body, res) {
  if (typeof key !== 'string' || !key.trim() || key.length > 64) {
    return sendError(res, 422, 'VALIDATION_ERROR', '缺少合法的 Idempotency-Key 请求头');
  }
  const idemKey = userId + '|' + key.trim();
  let note = '';
  if (body !== undefined && body !== null) {
    if (!isPlainObject(body)) return sendError(res, 422, 'VALIDATION_ERROR', '请求体必须为 JSON 对象');
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== 'string' || body.note.length > 100) {
        return sendError(res, 422, 'VALIDATION_ERROR', 'note 必须为不超过 100 字符的字符串');
      }
      note = body.note;
    }
  }
  const existing = state.idempotency.get(idemKey);
  if (existing) {
    if (existing.note !== note) {
      return sendError(res, 409, 'IDEMPOTENCY_CONFLICT', '同一 Idempotency-Key 的请求内容不一致');
    }
    const existingOrder = state.orders.find((o) => o.id === existing.orderId);
    return sendJson(res, 200, { order: clone(existingOrder), idempotent: true });
  }
  const map = getCartMap(userId);
  if (map.size === 0) return sendError(res, 422, 'CART_EMPTY', '购物车为空，无法下单');
  const entries = Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [itemId, quantity] of entries) {
    const product = state.items.find((i) => i.id === itemId);
    if (!product || product.stock < quantity) {
      return sendError(res, 409, 'OUT_OF_STOCK', (product ? product.name : itemId) + ' 库存不足');
    }
  }
  const now = new Date().toISOString();
  const items = entries.map(([itemId, quantity]) => {
    const product = state.items.find((i) => i.id === itemId);
    return {
      item_id: product.id,
      name: product.name,
      price: product.price,
      quantity,
      subtotal: product.price * quantity,
    };
  });
  const order = {
    id: 'O-' + state.nextOrderSeq++,
    user_id: userId,
    items,
    total_count: items.reduce((sum, it) => sum + it.quantity, 0),
    total_amount: items.reduce((sum, it) => sum + it.subtotal, 0),
    status: 'pending_payment',
    note,
    created_at: now,
    updated_at: now,
  };
  for (const it of items) {
    const product = state.items.find((i) => i.id === it.item_id);
    product.stock -= it.quantity;
  }
  map.clear();
  state.orders.push(order);
  state.idempotency.set(idemKey, { note, orderId: order.id });
  return sendJson(res, 201, { order: clone(order), idempotent: false });
}

const ORDER_ACTIONS = {
  pay: { from: 'pending_payment', to: 'paid' },
  prepare: { from: 'paid', to: 'preparing' },
  ready: { from: 'preparing', to: 'ready' },
  complete: { from: 'ready', to: 'completed' },
  cancel: { from: 'pending_payment', to: 'cancelled', restoreStock: true },
};

function handleOrderAction(userId, orderId, action, res) {
  const order = state.orders.find((o) => o.id === orderId && o.user_id === userId);
  if (!order) return sendError(res, 404, 'NOT_FOUND', '订单不存在');
  const rule = ORDER_ACTIONS[action];
  if (!rule) return sendError(res, 404, 'NOT_FOUND', '接口不存在');
  if (order.status !== rule.from) {
    return sendError(res, 422, 'INVALID_TRANSITION', `订单状态 ${order.status} 不能执行 ${action}`);
  }
  if (rule.restoreStock) {
    for (const it of order.items) {
      const product = state.items.find((i) => i.id === it.item_id);
      if (product) product.stock += it.quantity;
    }
  }
  order.status = rule.to;
  order.updated_at = new Date().toISOString();
  return sendJson(res, 200, { item: clone(order) });
}

function handleOrdersList(userId, query, res) {
  const rawStatus = query.get('status');
  const status = rawStatus === null || rawStatus === '' ? 'all' : rawStatus;
  if (status !== 'all' && !ORDER_STATUSES.includes(status)) {
    return sendError(res, 422, 'INVALID_PARAMS', 'status 参数不合法');
  }
  const pageParsed = parseIntInRange(query.get('page'), 1, 1, 1000000);
  const sizeParsed = parseIntInRange(query.get('page_size'), 5, 1, 50);
  if (!pageParsed.ok || !sizeParsed.ok) {
    return sendError(res, 422, 'INVALID_PARAMS', 'page 或 page_size 参数不合法');
  }
  const page = pageParsed.value;
  const pageSize = sizeParsed.value;
  const all = ordersForUser(userId).filter((o) => (status === 'all' ? true : o.status === status));
  const total = all.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;
  const items = all.slice(start, start + pageSize).map(clone);
  return sendJson(res, 200, { items, page, page_size: pageSize, total, total_pages: totalPages });
}

// ---------- HTTP 路由 ----------

async function handleRequest(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  let url;
  let pathname;
  try {
    url = new URL(req.url, 'http://127.0.0.1');
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    return sendError(res, 404, 'NOT_FOUND', '接口不存在');
  }
  const query = url.searchParams;
  const bodyInfo = method === 'GET' || method === 'HEAD' ? { empty: true } : await readBody(req);
  if (bodyInfo.invalid) return sendError(res, 422, 'VALIDATION_ERROR', '请求体不是合法 JSON');
  const body = bodyInfo.value;

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { status: 'ok', version: '1.0.0' });
  }

  // ----- 鉴权 -----
  if (method === 'POST' && pathname === '/api/auth/login') {
    if (!isPlainObject(body)) return sendError(res, 422, 'VALIDATION_ERROR', '请求体必须为 JSON 对象');
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!code || code.length > 64) return sendError(res, 422, 'VALIDATION_ERROR', 'code 必须为 1-64 字符的字符串');
    const user = userForCode(code);
    const session = createSession(user.id);
    return sendJson(res, 200, {
      token: session.token,
      refreshToken: session.refreshToken,
      user: { id: user.id, nickname: user.nickname },
    });
  }

  if (method === 'POST' && pathname === '/api/auth/refresh') {
    if (bodyInfo.invalid) return sendError(res, 422, 'VALIDATION_ERROR', '请求体不是合法 JSON');
    const refreshToken = isPlainObject(body) ? body.refreshToken : undefined;
    const session = refreshSession(refreshToken);
    if (!session) return sendError(res, 401, 'REFRESH_INVALID', '刷新令牌无效或已失效');
    return sendJson(res, 200, { token: session.token, refreshToken: session.refreshToken });
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const refreshToken = isPlainObject(body) ? body.refreshToken : undefined;
    revokeByRefresh(refreshToken);
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && pathname === '/api/auth/expire-access') {
    const auth = authenticate(req);
    if (auth.error) return sendError(res, auth.error.status, auth.error.code, auth.error.message);
    auth.session.accessExpired = true;
    return sendJson(res, 200, { ok: true });
  }

  // ----- 商品目录（公开） -----
  if (method === 'GET' && pathname === '/api/catalog/categories') {
    return sendJson(res, 200, { items: clone(state.categories) });
  }

  if (method === 'GET' && pathname === '/api/catalog/items') {
    return handleCatalogList(query, res);
  }

  let m;
  if (method === 'GET' && (m = /^\/api\/catalog\/items\/([^/]+)$/.exec(pathname))) {
    const item = state.items.find((i) => i.id === m[1]);
    if (!item) return sendError(res, 404, 'NOT_FOUND', '商品不存在');
    return sendJson(res, 200, { item: clone(item) });
  }

  // ----- 以下均需登录 -----
  const isProtected =
    pathname === '/api/cart' ||
    pathname.startsWith('/api/cart/') ||
    pathname === '/api/orders' ||
    pathname.startsWith('/api/orders/');
  if (!isProtected) return sendError(res, 404, 'NOT_FOUND', '接口不存在');

  const auth = authenticate(req);
  if (auth.error) return sendError(res, auth.error.status, auth.error.code, auth.error.message);
  const userId = auth.userId;

  // ----- 购物车 -----
  if (method === 'GET' && pathname === '/api/cart') {
    return sendJson(res, 200, cartView(userId));
  }
  if (method === 'DELETE' && pathname === '/api/cart') {
    getCartMap(userId).clear();
    return sendJson(res, 200, cartView(userId));
  }
  if (method === 'POST' && pathname === '/api/cart/items') {
    return handleCartAdd(userId, body, res);
  }
  if (method === 'POST' && pathname === '/api/cart/merge') {
    return handleCartMerge(userId, body, res);
  }
  if ((m = /^\/api\/cart\/items\/([^/]+)$/.exec(pathname))) {
    const itemId = m[1];
    if (method === 'PATCH') return handleCartPatch(userId, itemId, body, res);
    if (method === 'DELETE') return handleCartRemove(userId, itemId, res);
  }

  // ----- 订单 -----
  if (method === 'GET' && pathname === '/api/orders') {
    return handleOrdersList(userId, query, res);
  }
  if (method === 'POST' && pathname === '/api/orders') {
    const key = req.headers['idempotency-key'];
    return handleOrderCreate(userId, Array.isArray(key) ? key[0] : key, body, res);
  }
  if (method === 'GET' && (m = /^\/api\/orders\/([^/]+)$/.exec(pathname))) {
    const order = state.orders.find((o) => o.id === m[1] && o.user_id === userId);
    if (!order) return sendError(res, 404, 'NOT_FOUND', '订单不存在');
    return sendJson(res, 200, { item: clone(order) });
  }
  if (method === 'POST' && (m = /^\/api\/orders\/([^/]+)\/(pay|prepare|ready|complete|cancel)$/.exec(pathname))) {
    return handleOrderAction(userId, m[1], m[2], res);
  }

  return sendError(res, 404, 'NOT_FOUND', '接口不存在');
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    if (!res.writableEnded) sendError(res, 500, 'INTERNAL_ERROR', '服务器内部错误');
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[yunduo-order-server] listening on http://127.0.0.1:${PORT}`);
});
