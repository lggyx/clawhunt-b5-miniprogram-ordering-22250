# 参考解：云朵点单 · 小程序接口联调

零 npm 依赖，Node 18+ 可直接运行（实跑环境 Node v26.10.0）。

## 结构

- `server.js`：后端契约服务（Node 原生 http，`PORT` 环境变量，默认 3000；启动加载 `data/seed.json`，每次重启重置）。
- `data/seed.json`：4 个分类、12 个虚构商品、演示用户 `u-demo` 与 7 条虚构订单（O-7001 ~ O-7007）。
- `miniprogram/runtime.js`：小程序运行时模拟器（模拟 `Page()/App()/getApp()/wx.request/wx.setStorageSync/wx.showLoading` 等，记录请求/加载/导航/下拉刷新行为，支持 `failNextRequests` 注入 5xx 或网络错误）。
- `miniprogram/app.js`：`App` 生命周期、登录（含本地游客购物车合并）、角标同步、退出登录。
- `miniprogram/utils/auth.js`：会话存储键封装（`auth_token` / `refresh_token` / `user_info`）。
- `miniprogram/utils/request.js`：`wx.request` 统一封装：统一错误体映射、Bearer token 注入、401 单飞刷新并重放、loading 计数、网络错误/5xx 重试（4xx 不重试）。
- `miniprogram/api/auth.js`、`catalog.js`、`cart.js`、`order.js`：业务 API 模块。
- `miniprogram/pages/menu/menu.js`：点单页（分类 + 分页 + 上拉加载更多 + 下拉刷新 + 加购/游客本地购物车）。
- `miniprogram/pages/cart/cart.js`：购物车页（游客本地视图 / 登录态服务端视图 + 本地合并、增减删清、幂等提交订单）。
- `miniprogram/pages/orders/orders.js`：订单页（状态筛选 + 分页 + 下拉刷新 + 支付/取消/确认收货状态机）。
- `miniprogram/pages/login/login.js`：登录页（调用 `app.login()`）。
- `miniprogram/app.json`、`app.wxss`、`pages/*/*.wxml|json|wxss`、`project.config.json`：小程序静态配置与模板（模拟器不执行 WXML/WXSS；`appid` 为微信官方测试占位 `touristappid`）。
- `tests/smoke.js`：启动服务 + 模拟器加载点单页的冒烟脚本。

## 运行

```bash
node server.js                       # 默认 3000；PORT=3100 node server.js 可改端口
node tests/smoke.js                  # 冒烟
node ../verifier/run.mjs             # 参考解验收：54 passed, 0 failed
```

## 模拟器用法

```js
const { createRuntime } = require('./miniprogram/runtime.js');
const rt = createRuntime({ baseUrl: 'http://127.0.0.1:3000', storage: {}, moduleRoot: __dirname + '/miniprogram' });
rt.installGlobals();                 // 注入 global.wx / Page / App / getApp / getCurrentPages
const app = await rt.startApp(__dirname + '/miniprogram/app.js');
const page = rt.loadPage(__dirname + '/miniprogram/pages/menu/menu.js');
await page.onLoad({});
console.log(page.data.items.length, rt.requests.length, rt.loadings);
```

## 关键实现说明

- 鉴权：`POST /api/auth/login` 的 `code === 'mock-code-demo'` 映射到演示用户 `u-demo`，其余 code 稳定哈希为 `u-<8位>` 独立用户；每次登录创建独立会话。`refresh` 轮换令牌（旧 refresh 失效、旧 access 返回 `TOKEN_EXPIRED`）；`POST /api/auth/expire-access` 为联调辅助接口，仅使当前 access 过期，保留 refresh 用于验证 401 刷新链路。
- 幂等下单：`Idempotency-Key` 按「用户 + key」记录，同 key 同 note 重放返回 200 与原订单且不重复扣库存/清购物车，同 key 不同 note 返回 409 `IDEMPOTENCY_CONFLICT`。客户端把 key 存在 `pending_order_key`，失败保留、成功清除。
- 状态机：`pending_payment → paid → preparing → ready → completed`，`pending_payment → cancelled`（恢复库存）；其余流转 422 `INVALID_TRANSITION`。订单写操作在单次事件循环内同步完成，保证并发同 key 只建一单、并发争抢最后库存不超卖。
- 页面方法均返回 Promise，失败时不抛出异常，而是写入 `error` / toast 并按契约返回 `{ ok:false, error }`。
