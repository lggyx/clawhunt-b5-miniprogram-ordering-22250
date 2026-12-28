// 独立黑盒 verifier：微信小程序在线点单页面的接口联调（B5 出题单 22250）
// 组成：
//   1) 随机端口拉起被测目录的 server.js（PORT 环境变量），等待 /api/health
//   2) 通过 HTTP 断言后端契约（商品分页、鉴权刷新、购物车合并、幂等下单、状态机、并发库存）
//   3) 使用内置的小程序运行时模拟器（与 miniprogram/runtime.js 等价）直接加载被测目录的
//      miniprogram/app.js、utils/request.js、pages/*.js，驱动生命周期与事件方法，
//      断言 setData 结果、wx.request 行为（token 注入、loading 计数、401 刷新、重试）与页面数据流
// 用法：
//   node verifier/run.mjs                                                             # 默认验收 reference-solution/server.js
//   node verifier/run.mjs --server workspace/server.js --label workspace
//   node verifier/run.mjs --server verifier/negatives/incomplete/server.js --label incomplete
//   node verifier/run.mjs --server verifier/negatives/hardcoded/server.js --label hardcoded
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createRuntime } = require('./runtime.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const serverPath = path.resolve(root, arg('server', 'reference-solution/server.js'));
const candidateRoot = path.dirname(serverPath);
const label = arg('label', path.basename(path.dirname(serverPath)) + '/' + path.basename(serverPath));
const MP_ROOT = path.join(candidateRoot, 'miniprogram');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

const PORT = await getFreePort();
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('PASS  ' + name);
  } catch (e) {
    failed += 1;
    failures.push(name + ': ' + (e && e.message ? e.message : String(e)));
    console.log('FAIL  ' + name + ' - ' + (e && e.message ? e.message : String(e)));
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

async function api(method, p, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (opts.token) headers['authorization'] = 'Bearer ' + opts.token;
  let body;
  if (opts.rawBody !== undefined) {
    body = opts.rawBody;
    if (opts.contentType) headers['content-type'] = opts.contentType;
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(BASE + p, { method, headers, body, signal: AbortSignal.timeout(8000) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch (e) {}
  return { status: res.status, json, text };
}

function assertError(res, status, code) {
  assert(res.status === status, `期望 HTTP ${status}，实际 ${res.status} body=${JSON.stringify(res.json)}`);
  assert(
    res.json && res.json.error && res.json.error.code === code,
    `期望 error.code=${code}，实际 ${JSON.stringify(res.json)}`
  );
  assert(
    typeof res.json.error.message === 'string' && res.json.error.message.length > 0,
    'error.message 必须为非空字符串'
  );
}

async function loginTokens(code) {
  const r = await api('POST', '/api/auth/login', { body: { code } });
  assert(r.status === 200 && r.json && r.json.token && r.json.refreshToken && r.json.user, '登录失败: ' + JSON.stringify(r.json));
  return r.json;
}

async function stockOf(itemId) {
  const r = await api('GET', '/api/catalog/items/' + itemId);
  assert(r.status === 200 && r.json && r.json.item, '读取商品失败 ' + itemId + ': ' + JSON.stringify(r.json));
  return r.json.item.stock;
}

let userSeq = 0;
function freshCode(tag) {
  userSeq += 1;
  return `test-${tag}-${userSeq}-${Date.now().toString(36)}`;
}

async function openSession(opts = {}) {
  const rt = createRuntime({
    baseUrl: BASE,
    storage: opts.storage || {},
    moduleRoot: MP_ROOT,
    loginCode: opts.loginCode || 'mock-code-demo',
  });
  rt.installGlobals();
  const app = await rt.startApp(path.join(MP_ROOT, 'app.js'));
  if (opts.autoLogin) await app.login();
  return { rt, app };
}

function loadModule(rel) {
  return require(path.join(MP_ROOT, rel));
}

function loadPage(rt, rel) {
  return rt.loadPage(path.join(MP_ROOT, rel));
}

const ctx = {};

const child = spawn(process.execPath, [serverPath], {
  cwd: candidateRoot,
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/health', { signal: AbortSignal.timeout(1000) });
      if (r.status === 200) return true;
    } catch (e) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

try {
  const up = await waitHealth();
  if (!up) {
    console.log('FATAL 服务未能在 8 秒内启动: ' + serverPath);
    child.kill();
    process.exit(2);
  }
  console.log('=== 验收对象: ' + label + ' ===');

  // ======================= 一、后端契约（HTTP） =======================

  await test('健康检查: GET /api/health 200 且字段完整', async () => {
    const r = await api('GET', '/api/health');
    assert(r.status === 200, 'HTTP ' + r.status);
    assert(r.json && r.json.status === 'ok' && r.json.version === '1.0.0', JSON.stringify(r.json));
  });

  await test('目录: 默认分页 page=1/page_size=5/total=12/total_pages=3 且按 id 升序', async () => {
    const r = await api('GET', '/api/catalog/items');
    assert(r.status === 200, 'HTTP ' + r.status);
    const d = r.json;
    assert(d && Array.isArray(d.items), 'items 必须为数组');
    assert(
      d.page === 1 && d.page_size === 5 && d.total === 12 && d.total_pages === 3,
      JSON.stringify({ page: d.page, page_size: d.page_size, total: d.total, total_pages: d.total_pages })
    );
    assert(d.items.length === 5, '第 1 页应为 5 条，实际 ' + d.items.length);
    const ids = d.items.map((x) => x.id);
    assert(
      JSON.stringify(ids) === JSON.stringify(['D-1001', 'D-1002', 'D-1003', 'D-1004', 'D-1005']),
      '第 1 页 id=' + JSON.stringify(ids)
    );
  });

  await test('目录: 第 2/3 页切片正确且越界页返回空数组', async () => {
    const p2 = await api('GET', '/api/catalog/items?page=2');
    assert(
      p2.status === 200 && p2.json.page === 2 && p2.json.items.length === 5,
      JSON.stringify(p2.json && { page: p2.json.page, n: p2.json.items && p2.json.items.length })
    );
    const p3 = await api('GET', '/api/catalog/items?page=3');
    assert(
      p3.status === 200 && p3.json.items.length === 2 && p3.json.total_pages === 3,
      JSON.stringify(p3.json && { n: p3.json.items && p3.json.items.length, total_pages: p3.json.total_pages })
    );
    const p4 = await api('GET', '/api/catalog/items?page=4');
    assert(
      p4.status === 200 && Array.isArray(p4.json.items) && p4.json.items.length === 0 && p4.json.total === 12,
      JSON.stringify(p4.json)
    );
  });

  await test('目录: category=coffee 返回 4 条且非法分类 422 INVALID_PARAMS', async () => {
    const r = await api('GET', '/api/catalog/items?category=coffee&page_size=50');
    assert(r.status === 200 && r.json.total === 4, 'total=' + (r.json && r.json.total));
    assert(r.json.items.every((x) => x.category === 'coffee'), '含非 coffee 项');
    assertError(await api('GET', '/api/catalog/items?category=unknown'), 422, 'INVALID_PARAMS');
  });

  await test('目录: 搜索 q 大小写不敏感（dirty→1 条，拿铁→4 条）', async () => {
    const a = await api('GET', '/api/catalog/items?q=dirty');
    assert(
      a.status === 200 && a.json.total === 1 && a.json.items[0].id === 'D-1004',
      JSON.stringify(a.json && a.json.items && a.json.items.map((x) => x.id))
    );
    const b = await api('GET', '/api/catalog/items?q=' + encodeURIComponent('拿铁') + '&page_size=50');
    assert(b.status === 200 && b.json.total === 4, 'total=' + (b.json && b.json.total));
  });

  await test('目录: 分页参数非法（page=0/abc，page_size=0/51）→ 422 INVALID_PARAMS', async () => {
    assertError(await api('GET', '/api/catalog/items?page=0'), 422, 'INVALID_PARAMS');
    assertError(await api('GET', '/api/catalog/items?page=abc'), 422, 'INVALID_PARAMS');
    assertError(await api('GET', '/api/catalog/items?page_size=0'), 422, 'INVALID_PARAMS');
    assertError(await api('GET', '/api/catalog/items?page_size=51'), 422, 'INVALID_PARAMS');
  });

  await test('目录: 商品详情 D-1001 与不存在 404 NOT_FOUND', async () => {
    const r = await api('GET', '/api/catalog/items/D-1001');
    assert(r.status === 200 && r.json.item && r.json.item.id === 'D-1001' && r.json.item.price === 2200, JSON.stringify(r.json));
    assertError(await api('GET', '/api/catalog/items/D-9999'), 404, 'NOT_FOUND');
  });

  await test('登录: 缺 code 或空白 code → 422 VALIDATION_ERROR', async () => {
    assertError(await api('POST', '/api/auth/login', { body: {} }), 422, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/auth/login', { body: { code: '   ' } }), 422, 'VALIDATION_ERROR');
  });

  await test('登录: 演示 code 返回 token/refreshToken 与 u-demo', async () => {
    const r = await api('POST', '/api/auth/login', { body: { code: 'mock-code-demo' } });
    assert(r.status === 200, 'HTTP ' + r.status + ' ' + JSON.stringify(r.json));
    assert(typeof r.json.token === 'string' && r.json.token.length > 0, '缺少 token');
    assert(typeof r.json.refreshToken === 'string' && r.json.refreshToken.length > 0, '缺少 refreshToken');
    assert(r.json.user && r.json.user.id === 'u-demo' && typeof r.json.user.nickname === 'string', JSON.stringify(r.json.user));
  });

  await test('鉴权: refresh 轮换令牌，旧 refresh 失效，旧 access 返回 TOKEN_EXPIRED', async () => {
    const login = await loginTokens('mock-code-demo');
    const r = await api('POST', '/api/auth/refresh', { body: { refreshToken: login.refreshToken } });
    assert(r.status === 200 && r.json.token && r.json.refreshToken, JSON.stringify(r.json));
    assert(r.json.token !== login.token && r.json.refreshToken !== login.refreshToken, '刷新后应签发新令牌');
    assertError(await api('POST', '/api/auth/refresh', { body: { refreshToken: login.refreshToken } }), 401, 'REFRESH_INVALID');
    assertError(await api('GET', '/api/cart', { token: login.token }), 401, 'TOKEN_EXPIRED');
    const ok = await api('GET', '/api/cart', { token: r.json.token });
    assert(ok.status === 200 && ok.json && ok.json.total_count === 0, JSON.stringify(ok.json));
  });

  await test('鉴权: expire-access 使 access 立即过期，refresh 仍可恢复', async () => {
    const s = await loginTokens('mock-code-demo');
    const ex = await api('POST', '/api/auth/expire-access', { token: s.token });
    assert(ex.status === 200 && ex.json && ex.json.ok === true, JSON.stringify(ex.json));
    assertError(await api('GET', '/api/cart', { token: s.token }), 401, 'TOKEN_EXPIRED');
    const ref = await api('POST', '/api/auth/refresh', { body: { refreshToken: s.refreshToken } });
    assert(ref.status === 200 && ref.json.token, JSON.stringify(ref.json));
    const ok = await api('GET', '/api/cart', { token: ref.json.token });
    assert(ok.status === 200, 'HTTP ' + ok.status);
  });

  await test('鉴权: logout 后 refresh 失效且 access 不可用', async () => {
    const s = await loginTokens('mock-code-demo');
    const out = await api('POST', '/api/auth/logout', { body: { refreshToken: s.refreshToken } });
    assert(out.status === 200 && out.json && out.json.ok === true, JSON.stringify(out.json));
    assertError(await api('POST', '/api/auth/refresh', { body: { refreshToken: s.refreshToken } }), 401, 'REFRESH_INVALID');
    const r = await api('GET', '/api/cart', { token: s.token });
    assert(
      r.status === 401 && r.json && r.json.error && ['TOKEN_EXPIRED', 'UNAUTHORIZED'].includes(r.json.error.code),
      JSON.stringify(r.json)
    );
  });

  await test('鉴权: 未带令牌访问受保护接口 → 401 UNAUTHORIZED', async () => {
    assertError(await api('GET', '/api/cart'), 401, 'UNAUTHORIZED');
    assertError(await api('GET', '/api/orders'), 401, 'UNAUTHORIZED');
    assertError(await api('POST', '/api/cart/items', { body: { item_id: 'D-1001' } }), 401, 'UNAUTHORIZED');
  });

  await test('购物车: 空视图 → 加购累加 → PATCH 改数量，金额同步', async () => {
    const s = await loginTokens(freshCode('cart'));
    const empty = await api('GET', '/api/cart', { token: s.token });
    assert(
      empty.status === 200 && empty.json.items.length === 0 && empty.json.total_count === 0 && empty.json.total_amount === 0,
      JSON.stringify(empty.json)
    );
    const add1 = await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1002', quantity: 2 } });
    assert(add1.status === 200 && add1.json.total_count === 2 && add1.json.total_amount === 3000, JSON.stringify(add1.json));
    const add2 = await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1002' } });
    assert(
      add2.status === 200 && add2.json.items[0].quantity === 3 && add2.json.total_count === 3 && add2.json.total_amount === 4500,
      JSON.stringify(add2.json)
    );
    const patched = await api('PATCH', '/api/cart/items/D-1002', { token: s.token, body: { quantity: 2 } });
    assert(
      patched.status === 200 && patched.json.items[0].quantity === 2 && patched.json.total_count === 2 && patched.json.total_amount === 3000,
      JSON.stringify(patched.json)
    );
  });

  await test('购物车: 不存在商品 404、非法数量 422、超库存 409 OUT_OF_STOCK', async () => {
    const s = await loginTokens(freshCode('cart'));
    assertError(await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-9999', quantity: 1 } }), 404, 'NOT_FOUND');
    assertError(await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1002', quantity: 0 } }), 422, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1002', quantity: 1.5 } }), 422, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1002', quantity: 100 } }), 422, 'VALIDATION_ERROR');
    assertError(await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1012', quantity: 5 } }), 409, 'OUT_OF_STOCK');
    const still = await api('GET', '/api/cart', { token: s.token });
    assert(still.status === 200 && still.json.total_count === 0, '失败请求不得写入购物车: ' + JSON.stringify(still.json));
  });

  await test('购物车: 删除条目、重复删除 404、清空购物车', async () => {
    const s = await loginTokens(freshCode('cart'));
    const add = await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1005', quantity: 1 } });
    assert(add.status === 200 && add.json.total_count === 1, JSON.stringify(add.json));
    const del = await api('DELETE', '/api/cart/items/D-1005', { token: s.token });
    assert(del.status === 200 && del.json.total_count === 0 && del.json.items.length === 0, JSON.stringify(del.json));
    assertError(await api('DELETE', '/api/cart/items/D-1005', { token: s.token }), 404, 'NOT_FOUND');
    await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1005', quantity: 2 } });
    const cleared = await api('DELETE', '/api/cart', { token: s.token });
    assert(cleared.status === 200 && cleared.json.total_count === 0 && cleared.json.total_amount === 0, JSON.stringify(cleared.json));
  });

  await test('购物车合并: 数量相加、库存截断 capped、未知商品忽略、汇总正确', async () => {
    const s = await loginTokens(freshCode('merge'));
    await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1001', quantity: 1 } });
    const r = await api('POST', '/api/cart/merge', {
      token: s.token,
      body: {
        items: [
          { item_id: 'D-1001', quantity: 2 },
          { item_id: 'D-1008', quantity: 1 },
          { item_id: 'D-1012', quantity: 99 },
          { item_id: 'D-9999', quantity: 3 },
        ],
      },
    });
    assert(r.status === 200, 'HTTP ' + r.status + ' ' + JSON.stringify(r.json));
    const map = Object.fromEntries(r.json.items.map((x) => [x.item_id, x]));
    assert(map['D-1001'] && map['D-1001'].quantity === 3 && map['D-1001'].subtotal === 6600, JSON.stringify(map['D-1001']));
    assert(map['D-1008'] && map['D-1008'].quantity === 1, JSON.stringify(map['D-1008']));
    assert(map['D-1012'] && map['D-1012'].quantity === 4 && map['D-1012'].subtotal === 11600, JSON.stringify(map['D-1012']));
    assert(r.json.total_count === 8 && r.json.total_amount === 19400, JSON.stringify({ total_count: r.json.total_count, total_amount: r.json.total_amount }));
    assert(Array.isArray(r.json.merged) && r.json.merged.length === 3, JSON.stringify(r.json.merged));
    const byId = Object.fromEntries(r.json.merged.map((x) => [x.item_id, x]));
    assert(byId['D-1001'].before === 1 && byId['D-1001'].after === 3 && byId['D-1001'].capped === false, JSON.stringify(byId['D-1001']));
    assert(byId['D-1012'].after === 4 && byId['D-1012'].capped === true, JSON.stringify(byId['D-1012']));
    assert(!byId['D-9999'], '未知商品不应出现在 merged');
  });

  await test('下单: 空购物车 CART_EMPTY、缺 Idempotency-Key 422、note 超 100 字 422', async () => {
    const s = await loginTokens(freshCode('order'));
    assertError(
      await api('POST', '/api/orders', { token: s.token, headers: { 'Idempotency-Key': 'k-empty' }, body: { note: '' } }),
      422,
      'CART_EMPTY'
    );
    assertError(await api('POST', '/api/orders', { token: s.token, body: { note: '' } }), 422, 'VALIDATION_ERROR');
    assertError(
      await api('POST', '/api/orders', { token: s.token, headers: { 'Idempotency-Key': 'k-long' }, body: { note: 'x'.repeat(101) } }),
      422,
      'VALIDATION_ERROR'
    );
  });

  await test('下单: 201 创建 pending_payment 订单，库存扣减、购物车清空', async () => {
    const code = freshCode('order');
    const s = await loginTokens(code);
    const stockBefore = await stockOf('D-1003');
    await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1003', quantity: 2 } });
    const key = 'k-create-' + code;
    const r = await api('POST', '/api/orders', { token: s.token, headers: { 'Idempotency-Key': key }, body: { note: '少冰' } });
    assert(r.status === 201, 'HTTP ' + r.status + ' ' + JSON.stringify(r.json));
    assert(r.json.idempotent === false && r.json.order, JSON.stringify(r.json));
    const o = r.json.order;
    assert(o.status === 'pending_payment' && o.total_count === 2 && o.total_amount === 5200 && o.note === '少冰', JSON.stringify(o));
    assert(
      Array.isArray(o.items) && o.items.length === 1 && o.items[0].item_id === 'D-1003' && o.items[0].quantity === 2 && o.items[0].subtotal === 5200,
      JSON.stringify(o.items)
    );
    assert(typeof o.id === 'string' && /^O-\d+$/.test(o.id), 'id=' + o.id);
    assert(!Number.isNaN(Date.parse(o.created_at)), 'created_at 非 ISO');
    assert((await stockOf('D-1003')) === stockBefore - 2, '库存应扣减 2');
    const cart = await api('GET', '/api/cart', { token: s.token });
    assert(cart.json.total_count === 0, '下单后购物车应清空');
    const list = await api('GET', '/api/orders', { token: s.token });
    assert(list.json.total === 1 && list.json.items[0].id === o.id, JSON.stringify(list.json));
    ctx.order = { code, token: s.token, key, orderId: o.id, note: '少冰', stockBefore };
  });

  await test('幂等: 同 key 同 note 重放返回 200 同订单，不重复扣库存', async () => {
    assert(ctx.order, '前置下单用例未通过');
    const { token, key, orderId, note } = ctx.order;
    const stockBefore = await stockOf('D-1003');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1003', quantity: 1 } });
    const r = await api('POST', '/api/orders', { token, headers: { 'Idempotency-Key': key }, body: { note } });
    assert(r.status === 200 && r.json.idempotent === true && r.json.order && r.json.order.id === orderId, JSON.stringify(r.json));
    assert((await stockOf('D-1003')) === stockBefore, '幂等重放不应再扣库存');
    const list = await api('GET', '/api/orders', { token });
    assert(list.json.total === 1, '订单数应仍为 1，实际 ' + list.json.total);
  });

  await test('幂等: 同 key 不同 note → 409 IDEMPOTENCY_CONFLICT', async () => {
    assert(ctx.order, '前置下单用例未通过');
    const { token, key } = ctx.order;
    assertError(
      await api('POST', '/api/orders', { token, headers: { 'Idempotency-Key': key }, body: { note: '不同备注' } }),
      409,
      'IDEMPOTENCY_CONFLICT'
    );
  });

  await test('幂等: 并发同 key 下单恰好一个 201 一个 200，同一订单', async () => {
    const code = freshCode('idem');
    const s = await loginTokens(code);
    await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1008', quantity: 1 } });
    const stockBefore = await stockOf('D-1008');
    const key = 'k-concurrent-' + code;
    const opts = { token: s.token, headers: { 'Idempotency-Key': key }, body: { note: '' } };
    const [a, b] = await Promise.all([api('POST', '/api/orders', opts), api('POST', '/api/orders', opts)]);
    const codes = [a.status, b.status].sort((x, y) => x - y);
    assert(codes[0] === 200 && codes[1] === 201, '实际状态码 ' + JSON.stringify([a.status, b.status]));
    const idA = a.json.order && a.json.order.id;
    const idB = b.json.order && b.json.order.id;
    assert(idA && idA === idB, '订单号应一致: ' + JSON.stringify([idA, idB]));
    assert((await stockOf('D-1008')) === stockBefore - 1, '库存只应扣减 1');
    const list = await api('GET', '/api/orders', { token: s.token });
    assert(list.json.total === 1, '订单数应为 1，实际 ' + list.json.total);
  });

  await test('状态机: 支付→接单→备餐→完成 全链路，非法流转 422，取消待支付恢复库存', async () => {
    const s = await loginTokens(freshCode('fsm'));
    await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1006', quantity: 1 } });
    const created = await api('POST', '/api/orders', {
      token: s.token,
      headers: { 'Idempotency-Key': 'fsm-1-' + s.user.id },
      body: { note: '' },
    });
    assert(created.status === 201, JSON.stringify(created.json));
    const id = created.json.order.id;
    const pay = await api('POST', `/api/orders/${id}/pay`, { token: s.token, body: {} });
    assert(pay.status === 200 && pay.json.item.status === 'paid', JSON.stringify(pay.json));
    assertError(await api('POST', `/api/orders/${id}/pay`, { token: s.token, body: {} }), 422, 'INVALID_TRANSITION');
    const prep = await api('POST', `/api/orders/${id}/prepare`, { token: s.token, body: {} });
    assert(prep.status === 200 && prep.json.item.status === 'preparing', JSON.stringify(prep.json));
    assertError(await api('POST', `/api/orders/${id}/complete`, { token: s.token, body: {} }), 422, 'INVALID_TRANSITION');
    const ready = await api('POST', `/api/orders/${id}/ready`, { token: s.token, body: {} });
    assert(ready.status === 200 && ready.json.item.status === 'ready', JSON.stringify(ready.json));
    assertError(await api('POST', `/api/orders/${id}/cancel`, { token: s.token, body: {} }), 422, 'INVALID_TRANSITION');
    const done = await api('POST', `/api/orders/${id}/complete`, { token: s.token, body: {} });
    assert(done.status === 200 && done.json.item.status === 'completed', JSON.stringify(done.json));
    assertError(await api('POST', `/api/orders/${id}/complete`, { token: s.token, body: {} }), 422, 'INVALID_TRANSITION');

    const stockBefore = await stockOf('D-1005');
    await api('POST', '/api/cart/items', { token: s.token, body: { item_id: 'D-1005', quantity: 2 } });
    const c2 = await api('POST', '/api/orders', {
      token: s.token,
      headers: { 'Idempotency-Key': 'fsm-2-' + s.user.id },
      body: { note: '' },
    });
    assert(c2.status === 201, JSON.stringify(c2.json));
    assert((await stockOf('D-1005')) === stockBefore - 2, '下单应扣库存');
    const cancel = await api('POST', `/api/orders/${c2.json.order.id}/cancel`, { token: s.token, body: {} });
    assert(cancel.status === 200 && cancel.json.item.status === 'cancelled', JSON.stringify(cancel.json));
    assert((await stockOf('D-1005')) === stockBefore, '取消待支付订单应恢复库存');
    assertError(await api('POST', `/api/orders/${c2.json.order.id}/pay`, { token: s.token, body: {} }), 422, 'INVALID_TRANSITION');
  });

  await test('订单列表: 演示用户 7 条，默认分页 5/7/2，按时间倒序，状态过滤与参数校验', async () => {
    const s = await loginTokens('mock-code-demo');
    const r = await api('GET', '/api/orders', { token: s.token });
    assert(r.status === 200, 'HTTP ' + r.status + ' ' + JSON.stringify(r.json));
    assert(
      r.json.page === 1 && r.json.page_size === 5 && r.json.total === 7 && r.json.total_pages === 2,
      JSON.stringify({ page: r.json.page, page_size: r.json.page_size, total: r.json.total, total_pages: r.json.total_pages })
    );
    assert(r.json.items.length === 5, '第 1 页应为 5 条，实际 ' + r.json.items.length);
    assert(r.json.items[0].id === 'O-7007', '首条应为 O-7007，实际 ' + r.json.items[0].id);
    for (let i = 1; i < r.json.items.length; i++) {
      assert(r.json.items[i - 1].created_at >= r.json.items[i].created_at, '排序不稳定 @' + i);
    }
    const p2 = await api('GET', '/api/orders?page=2', { token: s.token });
    assert(
      p2.status === 200 && p2.json.items.length === 2 && p2.json.items[0].id === 'O-7002',
      JSON.stringify(p2.json && p2.json.items && p2.json.items.map((x) => x.id))
    );
    const pending = await api('GET', '/api/orders?status=pending_payment', { token: s.token });
    assert(
      pending.status === 200 && pending.json.total === 2 && pending.json.items.every((o) => o.status === 'pending_payment'),
      JSON.stringify(pending.json && { total: pending.json.total, ids: pending.json.items && pending.json.items.map((x) => x.id) })
    );
    assertError(await api('GET', '/api/orders?status=unknown', { token: s.token }), 422, 'INVALID_PARAMS');
    assertError(await api('GET', '/api/orders?page=0', { token: s.token }), 422, 'INVALID_PARAMS');
  });

  await test('订单详情: 跨用户访问返回 404，他人列表不包含演示订单', async () => {
    const other = await loginTokens(freshCode('other'));
    assertError(await api('GET', '/api/orders/O-7001', { token: other.token }), 404, 'NOT_FOUND');
    const list = await api('GET', '/api/orders', { token: other.token });
    assert(list.status === 200 && list.json.total === 0, JSON.stringify(list.json));
    const s = await loginTokens('mock-code-demo');
    const detail = await api('GET', '/api/orders/O-7001', { token: s.token });
    assert(detail.status === 200 && detail.json.item.id === 'O-7001', JSON.stringify(detail.json));
  });

  await test('并发库存: 两人争抢最后库存恰好一单成功一单 409，取消后库存恢复', async () => {
    const a = await loginTokens(freshCode('raceA'));
    const b = await loginTokens(freshCode('raceB'));
    const stockBefore = await stockOf('D-1012');
    assert(stockBefore === 4, '前置库存应为 4，实际 ' + stockBefore);
    await api('POST', '/api/cart/items', { token: a.token, body: { item_id: 'D-1012', quantity: 3 } });
    await api('POST', '/api/cart/items', { token: b.token, body: { item_id: 'D-1012', quantity: 2 } });
    const [ra, rb] = await Promise.all([
      api('POST', '/api/orders', { token: a.token, headers: { 'Idempotency-Key': 'race-a' }, body: { note: '' } }),
      api('POST', '/api/orders', { token: b.token, headers: { 'Idempotency-Key': 'race-b' }, body: { note: '' } }),
    ]);
    const codes = [ra.status, rb.status].sort((x, y) => x - y);
    assert(codes[0] === 201 && codes[1] === 409, '实际状态码 ' + JSON.stringify([ra.status, rb.status]));
    const loser = ra.status === 409 ? ra : rb;
    assert(loser.json.error.code === 'OUT_OF_STOCK', JSON.stringify(loser.json));
    const stockAfter = await stockOf('D-1012');
    assert(stockAfter === 1, '库存应为 1，实际 ' + stockAfter);
    const winnerToken = ra.status === 201 ? a.token : b.token;
    const winnerOrder = ra.status === 201 ? ra.json.order : rb.json.order;
    const winnerList = await api('GET', '/api/orders', { token: winnerToken });
    assert(winnerList.json.total === 1, '胜者应只有 1 个订单');
    const cancel = await api('POST', `/api/orders/${winnerOrder.id}/cancel`, { token: winnerToken, body: {} });
    assert(cancel.status === 200 && cancel.json.item.status === 'cancelled', JSON.stringify(cancel.json));
    assert((await stockOf('D-1012')) === 4, '取消后库存应恢复为 4');
  });

  await test('错误体: 未知路由 404 NOT_FOUND，非法 JSON 422 VALIDATION_ERROR', async () => {
    assertError(await api('GET', '/api/does-not-exist'), 404, 'NOT_FOUND');
    assertError(await api('POST', '/api/auth/login', { rawBody: '{bad', contentType: 'application/json' }), 422, 'VALIDATION_ERROR');
    assertError(await api('DELETE', '/api/catalog/items'), 404, 'NOT_FOUND');
  });

  // ======================= 二、App 与 utils/request.js =======================

  await test('App: login 走 wx.login→登录接口，写入会话与购物车角标', async () => {
    const { rt, app } = await openSession({ autoLogin: true, loginCode: 'mock-code-demo' });
    assert(rt.loginCalls === 1, 'wx.login 应调用 1 次，实际 ' + rt.loginCalls);
    const token = rt.getStorage('auth_token');
    const refresh = rt.getStorage('refresh_token');
    const user = rt.getStorage('user_info');
    assert(typeof token === 'string' && token.length > 0, '缺少 auth_token');
    assert(typeof refresh === 'string' && refresh.length > 0, '缺少 refresh_token');
    assert(user && user.id === 'u-demo', JSON.stringify(user));
    assert(app.globalData.user && app.globalData.user.id === 'u-demo', JSON.stringify(app.globalData));
    assert(app.globalData.cartCount === 0, 'cartCount=' + app.globalData.cartCount);
    const paths = rt.requests.map((r) => r.method + ' ' + r.path);
    assert(paths.includes('POST /api/auth/login'), '缺少登录请求: ' + JSON.stringify(paths));
    assert(paths.includes('GET /api/cart'), '登录后应拉取购物车: ' + JSON.stringify(paths));
    const loginReq = rt.requests.find((r) => r.path === '/api/auth/login');
    assert(loginReq.data && loginReq.data.code === 'mock-code-demo', JSON.stringify(loginReq.data));
  });

  await test('App: 登录时合并本地游客购物车并清空本地 cart', async () => {
    const code = freshCode('loginmerge');
    const { rt, app } = await openSession({
      autoLogin: true,
      loginCode: code,
      storage: { cart: [{ item_id: 'D-1001', quantity: 2 }] },
    });
    const mergeReq = rt.requests.find((r) => r.method === 'POST' && r.path === '/api/cart/merge');
    assert(mergeReq, '缺少合并购物车请求: ' + JSON.stringify(rt.requests.map((r) => r.method + ' ' + r.path)));
    assert(
      Array.isArray(mergeReq.data.items) &&
        mergeReq.data.items.length === 1 &&
        mergeReq.data.items[0].item_id === 'D-1001' &&
        mergeReq.data.items[0].quantity === 2,
      JSON.stringify(mergeReq.data)
    );
    assert(rt.getStorage('cart') === '', '本地 cart 应被清空，实际 ' + JSON.stringify(rt.getStorage('cart')));
    assert(app.globalData.cartCount === 2, 'cartCount=' + app.globalData.cartCount);
    const cart = await api('GET', '/api/cart', { token: rt.getStorage('auth_token') });
    assert(cart.status === 200 && cart.json.total_count === 2 && cart.json.items[0].item_id === 'D-1001', JSON.stringify(cart.json));
  });

  await test('request: 自动注入 Bearer token，loading 1 次 show / 1 次 hide', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('req') });
    const token = rt.getStorage('auth_token');
    rt.resetLogs();
    const request = loadModule('utils/request.js');
    const data = await request.get('/api/cart');
    assert(data && data.total_count === 0, JSON.stringify(data));
    const req = rt.requests.find((r) => r.method === 'GET' && r.path === '/api/cart');
    assert(req && req.headers.authorization === 'Bearer ' + token, 'Authorization=' + (req && req.headers.authorization));
    const shows = rt.loadings.filter((l) => l.type === 'show').length;
    const hides = rt.loadings.filter((l) => l.type === 'hide').length;
    assert(shows === 1 && hides === 1, `loading show=${shows} hide=${hides}`);
  });

  await test('request: 两个并发请求共享 loading 计数（1 show / 1 hide）', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('req') });
    rt.resetLogs();
    const request = loadModule('utils/request.js');
    const [a, b] = await Promise.all([request.get('/api/cart'), request.get('/api/orders')]);
    assert(a && Array.isArray(a.items), JSON.stringify(a));
    assert(b && Array.isArray(b.items), JSON.stringify(b));
    const shows = rt.loadings.filter((l) => l.type === 'show').length;
    const hides = rt.loadings.filter((l) => l.type === 'hide').length;
    assert(shows === 1 && hides === 1, `loading show=${shows} hide=${hides}`);
  });

  await test('request: 4xx 统一错误体映射为 code/statusCode 且不重试', async () => {
    const { rt } = await openSession({});
    const request = loadModule('utils/request.js');
    rt.resetRequests();
    let err1 = null;
    try {
      await request.get('/api/catalog/items', { page: 0 });
    } catch (e) {
      err1 = e;
    }
    assert(
      err1 && err1.code === 'INVALID_PARAMS' && err1.statusCode === 422 && typeof err1.message === 'string' && err1.message.length > 0,
      'err=' + JSON.stringify(err1 && { code: err1.code, statusCode: err1.statusCode, message: err1.message })
    );
    assert(rt.requests.length === 1, '4xx 不应重试，请求次数=' + rt.requests.length);
    rt.resetRequests();
    let err2 = null;
    try {
      await request.get('/api/catalog/items/D-9999');
    } catch (e) {
      err2 = e;
    }
    assert(err2 && err2.code === 'NOT_FOUND' && err2.statusCode === 404, 'err=' + JSON.stringify(err2 && { code: err2.code, statusCode: err2.statusCode }));
    assert(rt.requests.length === 1, '4xx 不应重试，请求次数=' + rt.requests.length);
  });

  await test('request: 5xx 按 retry 次数重试，耗尽后返回 SERVER_ERROR', async () => {
    const { rt } = await openSession({});
    const request = loadModule('utils/request.js');
    rt.resetLogs();
    rt.failNextRequests(2, { statusCode: 503, code: 'SERVER_ERROR', message: '模拟服务不可用' });
    const data = await request.get('/api/catalog/categories', null, { retry: 2, retryDelay: 10 });
    assert(data && Array.isArray(data.items) && data.items.length === 4, JSON.stringify(data));
    const attempts = rt.requests.filter((r) => r.path === '/api/catalog/categories');
    assert(attempts.length === 3, '应尝试 3 次，实际 ' + attempts.length);
    assert(
      attempts[0].statusCode === 503 && attempts[1].statusCode === 503 && attempts[2].statusCode === 200,
      JSON.stringify(attempts.map((a) => a.statusCode))
    );
    rt.resetRequests();
    rt.failNextRequests(2, { statusCode: 503, code: 'SERVER_ERROR', message: '模拟服务不可用' });
    let err = null;
    try {
      await request.get('/api/catalog/categories', null, { retry: 1, retryDelay: 10 });
    } catch (e) {
      err = e;
    }
    assert(err && err.code === 'SERVER_ERROR' && err.statusCode === 503, 'err=' + JSON.stringify(err && { code: err.code, statusCode: err.statusCode }));
    assert(rt.requests.length === 2, 'retry=1 应共尝试 2 次，实际 ' + rt.requests.length);
  });

  await test('request: 网络错误按 retry 重试，未配置 retry 时映射 NETWORK_ERROR', async () => {
    const { rt } = await openSession({});
    const request = loadModule('utils/request.js');
    rt.resetLogs();
    rt.failNextRequests(1, { networkError: true });
    const data = await request.get('/api/catalog/categories', null, { retry: 1, retryDelay: 10 });
    assert(data && data.items && data.items.length === 4, JSON.stringify(data));
    assert(
      rt.requests.length === 2 && rt.requests[0].networkError && rt.requests[1].statusCode === 200,
      JSON.stringify(rt.requests.map((r) => ({ sc: r.statusCode, ne: r.networkError })))
    );
    rt.resetRequests();
    rt.failNextRequests(1, { networkError: true });
    let err = null;
    try {
      await request.get('/api/catalog/categories', null, { retry: 0 });
    } catch (e) {
      err = e;
    }
    assert(err && err.code === 'NETWORK_ERROR' && err.statusCode === 0, 'err=' + JSON.stringify(err && { code: err.code, statusCode: err.statusCode }));
    assert(rt.requests.length === 1, '请求次数=' + rt.requests.length);
  });

  await test('request: access 过期后单次刷新并重放原请求，新 token 生效', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('refresh') });
    const oldToken = rt.getStorage('auth_token');
    const oldRefresh = rt.getStorage('refresh_token');
    const ex = await api('POST', '/api/auth/expire-access', { token: oldToken });
    assert(ex.status === 200, JSON.stringify(ex.json));
    rt.resetLogs();
    const request = loadModule('utils/request.js');
    const data = await request.get('/api/cart');
    assert(data && data.total_count === 0, JSON.stringify(data));
    const seq = rt.requests.map((r) => r.method + ' ' + r.path + ' ' + r.statusCode);
    assert(seq.length === 3, '应有 3 次请求（401→refresh→重放），实际 ' + JSON.stringify(seq));
    assert(
      seq[0] === 'GET /api/cart 401' && seq[1] === 'POST /api/auth/refresh 200' && seq[2] === 'GET /api/cart 200',
      JSON.stringify(seq)
    );
    const newToken = rt.getStorage('auth_token');
    const newRefresh = rt.getStorage('refresh_token');
    assert(newToken && newToken !== oldToken, 'access token 应更新');
    assert(newRefresh && newRefresh !== oldRefresh, 'refresh token 应更新');
    assert(rt.requests[2].headers.authorization === 'Bearer ' + newToken, '重放应使用新 token: ' + rt.requests[2].headers.authorization);
    const refreshReq = rt.requests[1];
    assert(refreshReq.data && refreshReq.data.refreshToken === oldRefresh, JSON.stringify(refreshReq.data));
    const shows = rt.loadings.filter((l) => l.type === 'show').length;
    const hides = rt.loadings.filter((l) => l.type === 'hide').length;
    assert(shows === 1 && hides === 1, `loading show=${shows} hide=${hides}`);
  });

  await test('request: 并发 401 只触发一次 refresh，两个请求均成功', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('refresh') });
    const oldToken = rt.getStorage('auth_token');
    await api('POST', '/api/auth/expire-access', { token: oldToken });
    rt.resetLogs();
    const request = loadModule('utils/request.js');
    const [a, b] = await Promise.all([request.get('/api/cart'), request.get('/api/orders')]);
    assert(a && Array.isArray(a.items), JSON.stringify(a));
    assert(b && Array.isArray(b.items), JSON.stringify(b));
    const refreshCount = rt.requests.filter((r) => r.path === '/api/auth/refresh').length;
    assert(refreshCount === 1, 'refresh 请求次数应为 1，实际 ' + refreshCount);
    assert(
      rt.requests.length === 5,
      '应有 5 次请求（2×401 + 1 refresh + 2 重放），实际 ' +
        rt.requests.length +
        ' ' +
        JSON.stringify(rt.requests.map((r) => r.path + ':' + r.statusCode))
    );
    const newToken = rt.getStorage('auth_token');
    const replays = rt.requests
      .filter((r) => r.path === '/api/cart' || r.path === '/api/orders')
      .filter((r) => r.statusCode === 200);
    assert(replays.length === 2 && replays.every((r) => r.headers.authorization === 'Bearer ' + newToken), '重放请求应使用新 token');
  });

  await test('request: 刷新失败清除会话、跳转登录页并以 UNAUTHORIZED 拒绝', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('refreshfail') });
    const oldToken = rt.getStorage('auth_token');
    const oldRefresh = rt.getStorage('refresh_token');
    await api('POST', '/api/auth/expire-access', { token: oldToken });
    await api('POST', '/api/auth/logout', { body: { refreshToken: oldRefresh } });
    rt.resetLogs();
    const request = loadModule('utils/request.js');
    let err = null;
    try {
      await request.get('/api/cart');
    } catch (e) {
      err = e;
    }
    assert(err && err.code === 'UNAUTHORIZED' && err.statusCode === 401, 'err=' + JSON.stringify(err && { code: err.code, statusCode: err.statusCode }));
    assert(
      rt.getStorage('auth_token') === '' && rt.getStorage('refresh_token') === '' && rt.getStorage('user_info') === '',
      '会话存储应清空'
    );
    assert(
      rt.navigations.some((n) => typeof n.url === 'string' && n.url.indexOf('/pages/login/login') === 0),
      '应跳转登录页: ' + JSON.stringify(rt.navigations)
    );
    const refreshCount = rt.requests.filter((r) => r.path === '/api/auth/refresh').length;
    assert(refreshCount === 1, '应尝试刷新 1 次，实际 ' + refreshCount);
    const shows = rt.loadings.filter((l) => l.type === 'show').length;
    const hides = rt.loadings.filter((l) => l.type === 'hide').length;
    assert(shows === 1 && hides === 1, `loading show=${shows} hide=${hides}`);
  });

  // ======================= 三、页面数据流（模拟器驱动） =======================

  await test('点单页: onLoad 加载分类与首页 5 条，分页字段正确（游客）', async () => {
    const { rt } = await openSession({});
    rt.resetLogs();
    const page = loadPage(rt, 'pages/menu/menu.js');
    await page.onLoad({});
    await page.onShow();
    const d = page.data;
    assert(
      Array.isArray(d.categories) && d.categories.length === 5 && d.categories[0].id === 'all' && d.categories[0].name === '全部',
      JSON.stringify(d.categories)
    );
    assert(d.items.length === 5 && d.items[0].id === 'D-1001', JSON.stringify(d.items.map((x) => x.id)));
    assert(
      d.page === 1 && d.pageSize === 5 && d.total === 12 && d.totalPages === 3 && d.hasMore === true,
      JSON.stringify({ page: d.page, pageSize: d.pageSize, total: d.total, totalPages: d.totalPages, hasMore: d.hasMore })
    );
    assert(d.loading === false && d.error === '' && d.cartCount === 0, JSON.stringify({ loading: d.loading, error: d.error, cartCount: d.cartCount }));
    const itemReq = rt.requests.find((r) => r.path === '/api/catalog/items');
    assert(
      itemReq && itemReq.query.category === 'all' && itemReq.query.page === '1' && itemReq.query.page_size === '5',
      JSON.stringify(itemReq && itemReq.query)
    );
  });

  await test('点单页: 上拉加载更多追加第 2/3 页，加载完不再请求且 12 条不重不漏', async () => {
    const { rt } = await openSession({});
    const page = loadPage(rt, 'pages/menu/menu.js');
    await page.onLoad({});
    await page.onReachBottom();
    assert(
      page.data.items.length === 10 && page.data.page === 2 && page.data.hasMore === true,
      JSON.stringify({ n: page.data.items.length, page: page.data.page, hasMore: page.data.hasMore })
    );
    await page.onReachBottom();
    assert(
      page.data.items.length === 12 && page.data.page === 3 && page.data.hasMore === false && page.data.totalPages === 3,
      JSON.stringify({ n: page.data.items.length, page: page.data.page, hasMore: page.data.hasMore, totalPages: page.data.totalPages })
    );
    const ids = page.data.items.map((x) => x.id);
    assert(new Set(ids).size === 12, 'ids 去重后应为 12，实际 ' + new Set(ids).size);
    rt.resetRequests();
    const before = page.data.items.length;
    await page.onReachBottom();
    assert(rt.requests.length === 0, '没有更多时不应再请求，实际 ' + rt.requests.length);
    assert(page.data.items.length === before, '没有更多时不应改变列表');
  });

  await test('点单页: 切换分类重置分页并按 category 重新拉取（coffee 4 条 / tea 3 条）', async () => {
    const { rt } = await openSession({});
    const page = loadPage(rt, 'pages/menu/menu.js');
    await page.onLoad({});
    rt.resetRequests();
    await page.changeCategory({ currentTarget: { dataset: { id: 'coffee' } } });
    assert(
      page.data.activeCategory === 'coffee' &&
        page.data.items.length === 4 &&
        page.data.total === 4 &&
        page.data.totalPages === 1 &&
        page.data.hasMore === false &&
        page.data.page === 1,
      JSON.stringify({
        cat: page.data.activeCategory,
        n: page.data.items.length,
        total: page.data.total,
        totalPages: page.data.totalPages,
        hasMore: page.data.hasMore,
        page: page.data.page,
      })
    );
    assert(page.data.items.every((x) => x.category === 'coffee'), '应全为 coffee');
    const req = rt.requests.find((r) => r.path === '/api/catalog/items');
    assert(req && req.query.category === 'coffee' && req.query.page === '1', JSON.stringify(req && req.query));
    await page.changeCategory({ currentTarget: { dataset: { id: 'tea' } } });
    assert(page.data.items.length === 3 && page.data.total === 3 && page.data.activeCategory === 'tea', JSON.stringify({ n: page.data.items.length, total: page.data.total }));
  });

  await test('点单页: 下拉刷新回到第 1 页并调用 stopPullDownRefresh', async () => {
    const { rt } = await openSession({});
    const page = loadPage(rt, 'pages/menu/menu.js');
    await page.onLoad({});
    await page.onReachBottom();
    assert(page.data.items.length === 10 && page.data.page === 2, '前置分页失败');
    rt.resetLogs();
    await page.onPullDownRefresh();
    assert(
      page.data.items.length === 5 && page.data.page === 1 && page.data.hasMore === true && page.data.total === 12,
      JSON.stringify({ n: page.data.items.length, page: page.data.page, hasMore: page.data.hasMore, total: page.data.total })
    );
    assert(rt.pullDownStops.length === 1, 'stopPullDownRefresh 调用次数=' + rt.pullDownStops.length);
  });

  await test('点单页: 游客加购写入本地 cart 并累加数量，不调用服务端购物车接口', async () => {
    const { rt, app } = await openSession({});
    const page = loadPage(rt, 'pages/menu/menu.js');
    await page.onLoad({});
    rt.resetLogs();
    const r1 = await page.addToCart({ currentTarget: { dataset: { id: 'D-1001' } } });
    const r2 = await page.addToCart({ currentTarget: { dataset: { id: 'D-1001' } } });
    assert(r1.ok === true && r2.ok === true && r2.cartCount === 2, JSON.stringify([r1, r2]));
    const local = rt.getStorage('cart');
    assert(Array.isArray(local) && local.length === 1 && local[0].item_id === 'D-1001' && local[0].quantity === 2, JSON.stringify(local));
    assert(page.data.cartCount === 2 && app.globalData.cartCount === 2, JSON.stringify({ page: page.data.cartCount, app: app.globalData.cartCount }));
    assert(rt.toasts.length >= 2, 'toasts=' + rt.toasts.length);
    assert(!rt.requests.some((r) => r.path === '/api/cart/items'), '游客加购不应请求服务端购物车');
  });

  await test('点单页: 登录后加购同步服务端，超库存返回 OUT_OF_STOCK 且角标不变', async () => {
    const { rt, app } = await openSession({ autoLogin: true, loginCode: freshCode('menu') });
    const token = rt.getStorage('auth_token');
    const seed = await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1012', quantity: 4 } });
    assert(seed.status === 200 && seed.json.total_count === 4, JSON.stringify(seed.json));
    const page = loadPage(rt, 'pages/menu/menu.js');
    await page.onLoad({ category: 'lightmeal' });
    assert(page.data.items.length === 2 && page.data.cartCount === 4, JSON.stringify({ n: page.data.items.length, cartCount: page.data.cartCount }));
    rt.resetLogs();
    const fail = await page.addToCart({ currentTarget: { dataset: { id: 'D-1012' } } });
    assert(fail.ok === false && fail.error && fail.error.code === 'OUT_OF_STOCK', JSON.stringify(fail));
    assert(page.data.cartCount === 4 && app.globalData.cartCount === 4, '超库存后角标应保持 4');
    assert(rt.getStorage('cart') === '', '登录后不应写本地 cart');
    const ok = await page.addToCart({ currentTarget: { dataset: { id: 'D-1011' } } });
    assert(ok.ok === true && ok.cartCount === 5 && page.data.cartCount === 5 && app.globalData.cartCount === 5, JSON.stringify(ok));
    const cart = await api('GET', '/api/cart', { token });
    assert(cart.json.total_count === 5, JSON.stringify(cart.json));
  });

  await test('购物车页: 游客视图由本地 cart + 商品目录合成，增减删改与金额联动', async () => {
    const { rt } = await openSession({
      storage: { cart: [{ item_id: 'D-1001', quantity: 2 }, { item_id: 'D-1008', quantity: 1 }] },
    });
    const page = loadPage(rt, 'pages/cart/cart.js');
    await page.onShow();
    assert(page.data.loggedIn === false, 'loggedIn 应为 false');
    assert(
      page.data.items.length === 2 && page.data.totalCount === 3 && page.data.totalAmount === 5600,
      JSON.stringify({ n: page.data.items.length, count: page.data.totalCount, amount: page.data.totalAmount })
    );
    const first = page.data.items.find((x) => x.item_id === 'D-1001');
    assert(first && first.name === '桂花拿铁' && first.price === 2200 && first.subtotal === 4400 && first.stock === 20, JSON.stringify(first));
    await page.increase({ currentTarget: { dataset: { id: 'D-1008' } } });
    assert(page.data.totalCount === 4 && page.data.totalAmount === 6800, JSON.stringify({ count: page.data.totalCount, amount: page.data.totalAmount }));
    const afterInc = rt.getStorage('cart');
    assert(afterInc.find((x) => x.item_id === 'D-1008').quantity === 2, JSON.stringify(afterInc));
    await page.decrease({ currentTarget: { dataset: { id: 'D-1001' } } });
    await page.decrease({ currentTarget: { dataset: { id: 'D-1001' } } });
    assert(!page.data.items.some((x) => x.item_id === 'D-1001'), 'D-1001 应被移除');
    assert(page.data.totalCount === 2 && page.data.totalAmount === 2400, JSON.stringify({ count: page.data.totalCount, amount: page.data.totalAmount }));
    await page.removeItem({ currentTarget: { dataset: { id: 'D-1008' } } });
    assert(page.data.items.length === 0 && page.data.totalCount === 0 && page.data.totalAmount === 0, JSON.stringify(page.data));
    assert(rt.getStorage('cart') === '', '本地 cart 应清空');
  });

  await test('购物车页: 登录后先合并本地购物车并清空本地 cart，展示合并结果', async () => {
    const { rt, app } = await openSession({ autoLogin: true, loginCode: freshCode('cartmerge') });
    const token = rt.getStorage('auth_token');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1001', quantity: 1 } });
    rt.setStorage('cart', [{ item_id: 'D-1001', quantity: 2 }, { item_id: 'D-1008', quantity: 1 }]);
    rt.resetLogs();
    const page = loadPage(rt, 'pages/cart/cart.js');
    await page.onShow();
    const mergeReq = rt.requests.find((r) => r.method === 'POST' && r.path === '/api/cart/merge');
    assert(mergeReq && Array.isArray(mergeReq.data.items) && mergeReq.data.items.length === 2, JSON.stringify(rt.requests.map((r) => r.method + ' ' + r.path)));
    assert(rt.getStorage('cart') === '', '合并后应清空本地 cart');
    const byId = Object.fromEntries(page.data.items.map((x) => [x.item_id, x]));
    assert(byId['D-1001'] && byId['D-1001'].quantity === 3 && byId['D-1001'].subtotal === 6600, JSON.stringify(byId['D-1001']));
    assert(byId['D-1008'] && byId['D-1008'].quantity === 1 && byId['D-1008'].subtotal === 1200, JSON.stringify(byId['D-1008']));
    assert(
      page.data.totalCount === 4 && page.data.totalAmount === 7800 && page.data.loggedIn === true,
      JSON.stringify({ count: page.data.totalCount, amount: page.data.totalAmount, loggedIn: page.data.loggedIn })
    );
    assert(app.globalData.cartCount === 4, 'cartCount=' + app.globalData.cartCount);
  });

  await test('购物车页: 登录态增减/删除/清空走服务端并同步角标', async () => {
    const { rt, app } = await openSession({ autoLogin: true, loginCode: freshCode('cartops') });
    const token = rt.getStorage('auth_token');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1001', quantity: 1 } });
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1008', quantity: 1 } });
    const page = loadPage(rt, 'pages/cart/cart.js');
    await page.onShow();
    assert(page.data.totalCount === 2 && page.data.totalAmount === 3400, JSON.stringify({ count: page.data.totalCount, amount: page.data.totalAmount }));
    rt.resetRequests();
    await page.increase({ currentTarget: { dataset: { id: 'D-1008' } } });
    assert(
      page.data.totalCount === 3 && page.data.totalAmount === 4600 && app.globalData.cartCount === 3,
      JSON.stringify({ count: page.data.totalCount, amount: page.data.totalAmount, app: app.globalData.cartCount })
    );
    assert(rt.requests.some((r) => r.method === 'PATCH' && r.path === '/api/cart/items/D-1008'), '应调用 PATCH');
    rt.resetRequests();
    await page.decrease({ currentTarget: { dataset: { id: 'D-1008' } } });
    await page.decrease({ currentTarget: { dataset: { id: 'D-1008' } } });
    assert(page.data.totalCount === 1 && page.data.totalAmount === 2200, JSON.stringify({ count: page.data.totalCount, amount: page.data.totalAmount }));
    assert(rt.requests.some((r) => r.method === 'DELETE' && r.path === '/api/cart/items/D-1008'), '数量减到 0 应调用 DELETE');
    rt.resetRequests();
    await page.clearCart();
    assert(
      page.data.items.length === 0 && page.data.totalCount === 0 && page.data.totalAmount === 0 && app.globalData.cartCount === 0,
      JSON.stringify(page.data)
    );
    assert(rt.requests.some((r) => r.method === 'DELETE' && r.path === '/api/cart'), '应调用清空接口');
    const cart = await api('GET', '/api/cart', { token });
    assert(cart.json.total_count === 0, JSON.stringify(cart.json));
  });

  await test('购物车页: 提交订单生成幂等键、清空购物车并跳转订单页', async () => {
    const { rt, app } = await openSession({ autoLogin: true, loginCode: freshCode('submit') });
    const token = rt.getStorage('auth_token');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1001', quantity: 2 } });
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1008', quantity: 1 } });
    const page = loadPage(rt, 'pages/cart/cart.js');
    await page.onShow();
    rt.resetLogs();
    const res = await page.submitOrder({ note: '少冰' });
    assert(res.ok === true && res.order && res.order.id, JSON.stringify(res));
    assert(
      res.order.status === 'pending_payment' && res.order.total_amount === 5600 && res.order.total_count === 3 && res.order.note === '少冰',
      JSON.stringify(res.order)
    );
    assert(res.order.items.length === 2, JSON.stringify(res.order.items));
    const post = rt.requests.find((r) => r.method === 'POST' && r.path === '/api/orders');
    assert(
      post && typeof post.headers['idempotency-key'] === 'string' && /^ord-/.test(post.headers['idempotency-key']),
      'Idempotency-Key=' + (post && post.headers['idempotency-key'])
    );
    assert(post.data && post.data.note === '少冰', JSON.stringify(post.data));
    assert(rt.getStorage('pending_order_key') === '', '成功后应清除 pending_order_key');
    assert(
      page.data.items.length === 0 && page.data.totalCount === 0 && page.data.totalAmount === 0 && app.globalData.cartCount === 0,
      JSON.stringify({ items: page.data.items.length, count: page.data.totalCount, amount: page.data.totalAmount, app: app.globalData.cartCount })
    );
    assert(rt.navigations.some((n) => n.url === '/pages/orders/orders'), '应跳转订单页: ' + JSON.stringify(rt.navigations));
    const orders = await api('GET', '/api/orders', { token });
    assert(orders.json.total === 1 && orders.json.items[0].id === res.order.id, JSON.stringify(orders.json));
    const cart = await api('GET', '/api/cart', { token });
    assert(cart.json.total_count === 0, JSON.stringify(cart.json));
  });

  await test('购物车页: 下单遇 5xx 保留幂等键，重试复用同一 Idempotency-Key 且只生成一单', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('retry') });
    const token = rt.getStorage('auth_token');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1005', quantity: 1 } });
    const page = loadPage(rt, 'pages/cart/cart.js');
    await page.onShow();
    rt.resetLogs();
    rt.failNextRequests(1, { statusCode: 503, code: 'SERVER_ERROR', message: '模拟服务不可用' });
    const first = await page.submitOrder({});
    assert(first.ok === false && first.error && first.error.code === 'SERVER_ERROR', JSON.stringify(first));
    const pendingKey = rt.getStorage('pending_order_key');
    assert(typeof pendingKey === 'string' && pendingKey.length > 0, '失败后应保留 pending_order_key');
    assert(page.data.items.length === 1 && page.data.totalCount === 1, '失败后购物车不应清空');
    const second = await page.submitOrder({});
    assert(second.ok === true && second.order && second.order.id, JSON.stringify(second));
    assert(rt.getStorage('pending_order_key') === '', '成功后应清除 pending_order_key');
    const posts = rt.requests.filter((r) => r.method === 'POST' && r.path === '/api/orders');
    assert(posts.length === 2, '应发出 2 次下单请求，实际 ' + posts.length);
    assert(posts[0].headers['idempotency-key'] === pendingKey && posts[1].headers['idempotency-key'] === pendingKey, '两次请求应使用同一幂等键');
    const orders = await api('GET', '/api/orders', { token });
    assert(orders.json.total === 1, '最终应只有 1 个订单，实际 ' + orders.json.total);
  });

  await test('购物车页: 复用已存在的 pending_order_key 命中服务端幂等，不重复下单', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: freshCode('reuse') });
    const token = rt.getStorage('auth_token');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1006', quantity: 1 } });
    rt.setStorage('pending_order_key', 'fixed-key-22250-a');
    const page = loadPage(rt, 'pages/cart/cart.js');
    await page.onShow();
    const first = await page.submitOrder({});
    assert(first.ok === true && first.order && first.order.id, JSON.stringify(first));
    const orderId = first.order.id;
    const stockAfterFirst = await stockOf('D-1006');
    await api('POST', '/api/cart/items', { token, body: { item_id: 'D-1006', quantity: 1 } });
    rt.setStorage('pending_order_key', 'fixed-key-22250-a');
    rt.resetLogs();
    await page.onShow();
    const second = await page.submitOrder({});
    assert(second.ok === true && second.idempotent === true && second.order && second.order.id === orderId, JSON.stringify(second));
    assert(rt.getStorage('pending_order_key') === '', '幂等成功后应清除 pending_order_key');
    assert((await stockOf('D-1006')) === stockAfterFirst, '幂等命中不应再次扣库存');
    const orders = await api('GET', '/api/orders', { token });
    assert(orders.json.total === 1 && orders.json.items[0].id === orderId, JSON.stringify(orders.json));
    const post = rt.requests.find((r) => r.method === 'POST' && r.path === '/api/orders');
    assert(post && post.headers['idempotency-key'] === 'fixed-key-22250-a', '应使用存储中的幂等键');
  });

  await test('订单页: 演示用户 onLoad 加载 7 条订单首页 5 条，按时间倒序', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: 'mock-code-demo' });
    rt.resetRequests();
    const page = loadPage(rt, 'pages/orders/orders.js');
    await page.onLoad({});
    await page.onShow();
    const d = page.data;
    assert(
      d.orders.length === 5 && d.total === 7 && d.totalPages === 2 && d.hasMore === true && d.page === 1 && d.status === 'all',
      JSON.stringify({ n: d.orders.length, total: d.total, totalPages: d.totalPages, hasMore: d.hasMore, page: d.page, status: d.status })
    );
    assert(d.orders[0].id === 'O-7007', '首条应为 O-7007，实际 ' + d.orders[0].id);
    for (let i = 1; i < d.orders.length; i++) {
      assert(d.orders[i - 1].created_at >= d.orders[i].created_at, '排序不稳定 @' + i);
    }
    const req = rt.requests.find((r) => r.path === '/api/orders');
    assert(req && req.query.status === 'all' && req.query.page === '1' && req.query.page_size === '5', JSON.stringify(req && req.query));
  });

  await test('订单页: 上拉加载第 2 页共 7 条，加载完不再请求且不重不漏', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: 'mock-code-demo' });
    const page = loadPage(rt, 'pages/orders/orders.js');
    await page.onLoad({});
    await page.onReachBottom();
    assert(
      page.data.orders.length === 7 && page.data.page === 2 && page.data.hasMore === false,
      JSON.stringify({ n: page.data.orders.length, page: page.data.page, hasMore: page.data.hasMore })
    );
    assert(new Set(page.data.orders.map((o) => o.id)).size === 7, '订单 id 去重后应为 7');
    rt.resetRequests();
    await page.onReachBottom();
    assert(rt.requests.length === 0, '没有更多时不应再请求，实际 ' + rt.requests.length);
  });

  await test('订单页: 切换状态筛选重置分页（pending_payment 2 条 / completed 1 条）', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: 'mock-code-demo' });
    const page = loadPage(rt, 'pages/orders/orders.js');
    await page.onLoad({});
    rt.resetRequests();
    await page.changeStatus({ currentTarget: { dataset: { status: 'pending_payment' } } });
    assert(
      page.data.status === 'pending_payment' && page.data.orders.length === 2 && page.data.total === 2 && page.data.page === 1,
      JSON.stringify({ status: page.data.status, n: page.data.orders.length, total: page.data.total, page: page.data.page })
    );
    assert(page.data.orders.map((o) => o.id).join(',') === 'O-7007,O-7001', 'pending ids=' + page.data.orders.map((o) => o.id).join(','));
    const req = rt.requests.find((r) => r.path === '/api/orders');
    assert(req && req.query.status === 'pending_payment' && req.query.page === '1', JSON.stringify(req && req.query));
    await page.changeStatus({ currentTarget: { dataset: { status: 'completed' } } });
    assert(
      page.data.orders.length === 1 && page.data.orders[0].id === 'O-7005' && page.data.total === 1,
      JSON.stringify({ n: page.data.orders.length, ids: page.data.orders.map((o) => o.id) })
    );
  });

  await test('订单页: 支付/取消/确认收货走状态机并更新列表，非法操作返回 INVALID_TRANSITION', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: 'mock-code-demo' });
    const page = loadPage(rt, 'pages/orders/orders.js');
    await page.onLoad({});
    const pay = await page.payOrder({ currentTarget: { dataset: { id: 'O-7007' } } });
    assert(pay.ok === true && pay.order.status === 'paid', JSON.stringify(pay));
    assert(page.data.orders.find((o) => o.id === 'O-7007').status === 'paid', '列表内订单应更新为 paid');
    const payAgain = await page.payOrder({ currentTarget: { dataset: { id: 'O-7007' } } });
    assert(payAgain.ok === false && payAgain.error && payAgain.error.code === 'INVALID_TRANSITION', JSON.stringify(payAgain));
    assert(page.data.orders.find((o) => o.id === 'O-7007').status === 'paid', '非法操作不应改变状态');
    const cancel = await page.cancelOrder({ currentTarget: { dataset: { id: 'O-7001' } } });
    assert(cancel.ok === true && cancel.order.status === 'cancelled', JSON.stringify(cancel));
    const confirm = await page.confirmOrder({ currentTarget: { dataset: { id: 'O-7004' } } });
    assert(confirm.ok === true && confirm.order.status === 'completed', JSON.stringify(confirm));
    const confirmAgain = await page.confirmOrder({ currentTarget: { dataset: { id: 'O-7005' } } });
    assert(confirmAgain.ok === false && confirmAgain.error && confirmAgain.error.code === 'INVALID_TRANSITION', JSON.stringify(confirmAgain));
    assert(page.data.orders.length === 5, '列表不应删除条目，实际 ' + page.data.orders.length);
    const serverList = await api('GET', '/api/orders?page_size=50', { token: rt.getStorage('auth_token') });
    const statusById = Object.fromEntries(serverList.json.items.map((o) => [o.id, o.status]));
    assert(
      statusById['O-7007'] === 'paid' && statusById['O-7001'] === 'cancelled' && statusById['O-7004'] === 'completed',
      JSON.stringify(statusById)
    );
  });

  await test('订单页: 下拉刷新重新拉取服务端最新状态并调用 stopPullDownRefresh', async () => {
    const { rt } = await openSession({ autoLogin: true, loginCode: 'mock-code-demo' });
    const page = loadPage(rt, 'pages/orders/orders.js');
    await page.onLoad({});
    rt.resetLogs();
    await page.onPullDownRefresh();
    assert(rt.pullDownStops.length === 1, 'stopPullDownRefresh 调用次数=' + rt.pullDownStops.length);
    const statusById = Object.fromEntries(page.data.orders.map((o) => [o.id, o.status]));
    assert(statusById['O-7007'] === 'paid' && statusById['O-7004'] === 'completed', JSON.stringify(statusById));
    await page.onReachBottom();
    const all = Object.fromEntries(page.data.orders.map((o) => [o.id, o.status]));
    assert(all['O-7001'] === 'cancelled' && page.data.orders.length === 7, JSON.stringify(all));
    assert(page.data.total === 7 && page.data.page === 2, JSON.stringify({ total: page.data.total, page: page.data.page }));
  });
} finally {
  child.kill();
}

console.log(`\n=== 结果（${label}）：${passed} passed, ${failed} failed ===`);
if (failed > 0) {
  console.log('失败项：\n- ' + failures.join('\n- '));
  process.exit(1);
}
process.exit(0);
