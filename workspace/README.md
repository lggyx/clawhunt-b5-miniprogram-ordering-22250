# 云朵点单 · 小程序接口联调（初始 workspace）

这是一个可启动但功能不完整的微信小程序点单项目起点：包含旧版页面逻辑、旧版 `utils/request.js` 封装、旧版零依赖后端 `server.js`，以及用于本地联调的轻量「小程序运行时模拟器」`miniprogram/runtime.js`。

## 目录

- `server.js`：旧版后端（零依赖 Node 原生 http，`PORT` 环境变量指定端口，默认 3000；启动加载 `data/seed.json`，每次重启重置）。目前只实现健康检查、商品列表全量返回、商品详情、固定令牌登录、空购物车/空订单；其余接口缺失或不符合契约。
- `data/seed.json`：12 个虚构商品（4 个分类）、演示用户 `u-demo` 与 7 条虚构订单，全部为演示数据。
- `miniprogram/runtime.js`：小程序运行时模拟器（纯 Node，模拟 `Page()/App()/wx.request/wx.setStorageSync/wx.showLoading` 等），供本地执行页面逻辑与联调；**请勿修改**，验收脚本使用等价的内置运行时。
- `miniprogram/app.js`：旧版 App（仅基础登录，未合并本地购物车、未同步服务端角标）。
- `miniprogram/utils/request.js`：旧版 wx.request 封装（未做 token 注入、401 刷新、loading 计数、重试与统一错误码映射）。
- `miniprogram/api/*.js`：业务 API 模块（路径已列出，行为依赖 request 层与后端）。
- `miniprogram/pages/menu/menu.js`、`pages/cart/cart.js`、`pages/orders/orders.js`、`pages/login/login.js`：旧版页面逻辑（全量列表、无分页、无合并、无幂等下单、无订单状态机）。
- `tests/smoke.js`：冒烟脚本（只验证服务能启动、页面模块能加载）。

## 启动与冒烟

```bash
node server.js          # 默认 3000，可用 PORT=3100 node server.js
node tests/smoke.js     # 冒烟：启动服务并加载点单页
```

## 待办

缺失能力已在源码中以 `TODO(22250)` 标出；完整接口契约、页面数据字段、存储键、错误码与验收标准见上级目录 `../task.md`。

本地可用的快速验证（需要完整交付包中的 verifier）：

```bash
node ../verifier/run.mjs --server server.js --label workspace
```
