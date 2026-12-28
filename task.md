# 任务说明：云朵点单 · 微信小程序点单页面的接口联调（B5 出题单 #13237 / 22250）

## 背景与目标

「云朵点单」是一家虚构咖啡轻食店的微信小程序点单项目：点单页按分类分页浏览商品并加入购物车，购物车页在登录后把游客期间保存在本地的购物车合并到服务端，提交订单要求幂等，订单页按状态筛选、分页加载并完成支付/取消/确认收货等状态流转。

当前仓库是一个**可启动但功能不完整**的旧版项目：商品列表一次返回全量、没有分页与分类过滤；登录只返回固定令牌，没有会话与刷新；`utils/request.js` 没有 token 注入、401 刷新、loading 计数、重试与统一错误码映射；购物车/订单页面只有本地占位逻辑；后端缺少购物车、合并、幂等下单、状态机与库存扣减；错误体也不统一。需要你在保持目录结构与启动方式不变的前提下，把「点单页 → 购物车 → 下单 → 订单页」整条链路补齐并联调通过。

**本地验收说明**：本机没有微信开发者工具。项目自带一个纯 Node、零依赖的轻量「小程序运行时模拟器」`miniprogram/runtime.js`（模拟 `Page()/App()/getApp()/wx.request/wx.setStorageSync/wx.showLoading` 等 API），可直接执行页面模块与 API 调用；后端契约服务 `server.js` 使用 Node 原生 `http`（零 npm 依赖，`PORT` 环境变量，默认 3000，每次启动加载 `data/seed.json` 重置数据）。验收脚本 `verifier/run.mjs` 会以随机端口拉起被测目录的 `server.js`，并用**与 `miniprogram/runtime.js` 等价的内置运行时**加载 `miniprogram/app.js`、`miniprogram/utils/request.js` 与 `miniprogram/pages/*/*.js`，断言页面 `setData` 结果与 `wx.request` 行为。**不要通过修改 `runtime.js` 来规避验收**（验收脚本不读取被测目录的 `runtime.js`）。

## 初始 workspace 内容

- `workspace/server.js`：旧版后端（零依赖 Node 原生 http）。已可用：`/api/health`、`/api/catalog/categories`、全量 `/api/catalog/items`、`/api/catalog/items/:id`、固定令牌登录、空购物车/空订单；缺失或不符合契约的部分见 `TODO(22250)`。
- `workspace/data/seed.json`：4 个分类、12 个虚构商品（D-1001 ~ D-1012）、演示用户 `u-demo`、7 条虚构订单（O-7001 ~ O-7007，覆盖 6 种状态，其中待支付 2 条）。
- `workspace/miniprogram/runtime.js`：运行时模拟器（请勿修改）。
- `workspace/miniprogram/app.js`：旧版 App（基础登录，未合并本地购物车、未拉取服务端角标）。
- `workspace/miniprogram/utils/request.js`：旧版 `wx.request` 包装（仅基础 Promise 化）。
- `workspace/miniprogram/api/*.js`：业务 API 模块（路径已列出）。
- `workspace/miniprogram/pages/menu/menu.js`、`cart/cart.js`、`orders/orders.js`、`login/login.js`：旧版页面逻辑（全量列表、无分页、无合并、无幂等下单、无订单状态机）。
- `workspace/tests/smoke.js`：冒烟脚本；`workspace/README.md`：启动与待办说明。

种子数据要点：分类 `coffee`（4 个商品）、`tea`（3 个）、`bakery`（3 个）、`lightmeal`（2 个）；`D-1004` 名称含英文 `Dirty`，`D-1007` 名称含「拿铁」；`D-1012` 库存 4；演示用户订单按 `created_at` 倒序为 O-7007（pending_payment）… O-7001（pending_payment）。

## 目标契约

### 0. 通用约定与错误码

所有 API 响应 `Content-Type: application/json`。所有错误响应体统一为：

`{"error": {"code": "<错误码>", "message": "<非空可读说明>"}}`

| 错误码 | HTTP | 场景 |
|---|---|---|
| `VALIDATION_ERROR` | 422 | 字段/请求体校验失败（含非法 JSON、缺 `Idempotency-Key`、`note` 超长、数量非法） |
| `INVALID_PARAMS` | 422 | 查询参数非法（`page` / `page_size` / `status` / `category`） |
| `UNAUTHORIZED` | 401 | 缺少或无效的访问令牌 |
| `TOKEN_EXPIRED` | 401 | 访问令牌已过期/已失效（刷新轮换、`expire-access`、`logout` 后） |
| `REFRESH_INVALID` | 401 | `refreshToken` 缺失、无效、已轮换或已登出 |
| `NOT_FOUND` | 404 | 资源不存在、跨用户访问他人订单、未知路由/方法 |
| `OUT_OF_STOCK` | 409 | 加购、修改数量或下单时库存不足 |
| `CART_EMPTY` | 422 | 空购物车下单 |
| `IDEMPOTENCY_CONFLICT` | 409 | 同一 `Idempotency-Key` 但 `note` 不一致 |
| `INVALID_TRANSITION` | 422 | 订单非法状态流转 |
| `INTERNAL_ERROR` | 500 | 服务器内部错误 |

未匹配的路由或方法返回 404 `NOT_FOUND`；请求体不是合法 JSON 返回 422 `VALIDATION_ERROR`。金额一律为**整数分**。

### 1. 后端 HTTP 接口契约

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/health` | 否 | 200 `{status:"ok", version:"1.0.0"}` |
| POST | `/api/auth/login` | 否 | 登录 |
| POST | `/api/auth/refresh` | 否 | 刷新令牌（轮换） |
| POST | `/api/auth/logout` | 否 | 注销（按 refreshToken 撤销会话） |
| POST | `/api/auth/expire-access` | 是 | 联调辅助：使当前 access token 立即过期（refresh 保持有效） |
| GET | `/api/catalog/categories` | 否 | 200 `{items:[{id,name}]}`（4 个真实分类，不含 `all`） |
| GET | `/api/catalog/items` | 否 | 商品分页列表 |
| GET | `/api/catalog/items/:id` | 否 | 200 `{item}`；不存在 404 `NOT_FOUND` |
| GET | `/api/cart` | 是 | 购物车视图 |
| POST | `/api/cart/items` | 是 | 加购（同商品累加） |
| PATCH | `/api/cart/items/:itemId` | 是 | 设置数量 |
| DELETE | `/api/cart/items/:itemId` | 是 | 删除条目 |
| DELETE | `/api/cart` | 是 | 清空购物车 |
| POST | `/api/cart/merge` | 是 | 合并本地游客购物车 |
| POST | `/api/orders` | 是 | 幂等下单（购物车结算） |
| GET | `/api/orders` | 是 | 我的订单分页列表 |
| GET | `/api/orders/:id` | 是 | 订单详情（仅本人） |
| POST | `/api/orders/:id/pay` | 是 | 支付：`pending_payment → paid` |
| POST | `/api/orders/:id/prepare` | 是 | 接单：`paid → preparing` |
| POST | `/api/orders/:id/ready` | 是 | 备餐完成：`preparing → ready` |
| POST | `/api/orders/:id/complete` | 是 | 确认收货：`ready → completed` |
| POST | `/api/orders/:id/cancel` | 是 | 取消：`pending_payment → cancelled`（恢复库存） |

#### 鉴权

- 受保护接口从 `Authorization: Bearer <token>` 读取访问令牌：缺失或未知 → 401 `UNAUTHORIZED`；会话已过期/已失效 → 401 `TOKEN_EXPIRED`。
- `POST /api/auth/login` 请求体 `{code}`：`code` 为字符串，trim 后长度 1–64，否则 422 `VALIDATION_ERROR`。`code === "mock-code-demo"` 登录演示用户 `u-demo`（昵称「演示用户」，种子订单属于该用户）；其他 `code` 按 code 稳定映射到独立用户 `u-<8位十六进制>`（同一 code 多次登录是同一用户、不同会话）。返回 200 `{token, refreshToken, user:{id, nickname}}`。
- `POST /api/auth/refresh` 请求体 `{refreshToken}`：有效则返回 200 新的 `{token, refreshToken}`，同时旧 access token 立即失效（返回 `TOKEN_EXPIRED`）、旧 refresh token 立即失效（再用返回 401 `REFRESH_INVALID`）；缺失/无效/已失效一律 401 `REFRESH_INVALID`。
- `POST /api/auth/logout` 请求体 `{refreshToken}`：始终返回 200 `{ok:true}`；若该 refresh token 属于有效会话，则撤销会话（access 失效、refresh 失效）。
- `POST /api/auth/expire-access`（需登录）：200 `{ok:true}`，仅把当前 access token 标记为过期，refresh token 仍可用于刷新。
- 跨用户访问订单（`GET /api/orders/:id` 或状态动作）一律 404 `NOT_FOUND`；列表只返回本人订单。

#### 商品目录

- `GET /api/catalog/items` 查询参数：`category` 默认 `all`（取值 `all` 或 4 个分类 id，非法 → 422 `INVALID_PARAMS`）；`q` 默认空串（对 `name` 做 trim + 大小写不敏感子串匹配）；`page` 默认 1（≥1 整数）；`page_size` 默认 5（1–50 整数）。空值（如 `?page=`）视为未提供取默认值；非整数、0、越界 → 422 `INVALID_PARAMS`。
- 排序：`id` 升序（字典序）；`total` 为过滤后总数，`total_pages = ceil(total / page_size)`（`total=0` 时为 0）；`page` 超出 `total_pages` 时 `items` 为 `[]`，其余字段照常返回。响应 `{items, page, page_size, total, total_pages}`。
- 商品对象字段：`id, name, description, price, stock, category`。

#### 购物车与合并

- 购物车视图：`{items:[{item_id, name, price, quantity, stock, subtotal}], total_count, total_amount}`，`items` 按 `item_id` 升序；`subtotal = price * quantity`；`total_count` 为数量之和；`total_amount` 为 `subtotal` 之和。
- `POST /api/cart/items` 请求体 `{item_id, quantity?}`：`item_id` 必填非空字符串；`quantity` 缺省 1，必须为 1–99 整数，否则 422 `VALIDATION_ERROR`；商品不存在 404 `NOT_FOUND`；累加后数量 > 99 → 422 `VALIDATION_ERROR`；累加后数量 > 库存 → 409 `OUT_OF_STOCK`（不写入）。成功 200 返回购物车视图。
- `PATCH /api/cart/items/:itemId` 请求体 `{quantity}`：`quantity` 必须为 1–99 整数否则 422 `VALIDATION_ERROR`；不在购物车 → 404 `NOT_FOUND`；超过库存 → 409 `OUT_OF_STOCK`；成功 200 返回购物车视图。
- `DELETE /api/cart/items/:itemId`：不在购物车 → 404 `NOT_FOUND`；成功 200 返回购物车视图。`DELETE /api/cart`：清空，200 返回空视图。
- `POST /api/cart/merge` 请求体 `{items:[{item_id, quantity}]}`：`items` 必须为数组否则 422 `VALIDATION_ERROR`；非法条目（非对象、`item_id` 非字符串、`quantity` 非正整数）忽略；未知商品忽略。对每个有效且存在的商品：`before = 服务端当前数量`，`raw = before + local`，`after = max(before, min(raw, stock, 99))`；若 `after > before` 则写回。响应为购物车视图加上 `merged` 数组（按 `item_id` 升序，仅包含存在的商品），每项 `{item_id, before, local, after, capped}`，其中 `capped = after < raw`。

#### 订单、幂等与状态机

- 订单对象：`{id, user_id, items:[{item_id, name, price, quantity, subtotal}], total_count, total_amount, status, note, created_at, updated_at}`；`id` 形如 `O-<递增数字>`（种子为 O-7001 ~ O-7007，新订单从 O-7008 起递增）；`items` 按 `item_id` 升序；时间为 ISO 字符串。
- `POST /api/orders`：请求头 `Idempotency-Key` 必填，trim 后 1–64 字符，否则 422 `VALIDATION_ERROR`；请求体可选 `{note}`，`note` 为字符串且长度 ≤100（缺省空串），否则 422 `VALIDATION_ERROR`。处理顺序：
  1. 幂等查找（按「当前用户 + key」）：已存在且 `note` 相同 → 200 `{order: 原订单, idempotent:true}`（不扣库存、不清购物车）；已存在但 `note` 不同 → 409 `IDEMPOTENCY_CONFLICT`。
  2. 购物车为空 → 422 `CART_EMPTY`。
  3. 任一商品数量 > 当前库存 → 409 `OUT_OF_STOCK`（订单不创建、购物车不变）。
  4. 创建订单：`status="pending_payment"`，按购物车快照生成 `items` 与合计，扣减对应商品库存，清空购物车，记录幂等键，返回 201 `{order, idempotent:false}`。
- 状态流转（动作接口无需请求体；订单不存在或非本人 → 404 `NOT_FOUND`；当前状态不匹配 → 422 `INVALID_TRANSITION`）：
  - `POST /api/orders/:id/pay`：`pending_payment → paid`
  - `POST /api/orders/:id/prepare`：`paid → preparing`
  - `POST /api/orders/:id/ready`：`preparing → ready`
  - `POST /api/orders/:id/complete`：`ready → completed`
  - `POST /api/orders/:id/cancel`：`pending_payment → cancelled`，并恢复订单内各商品库存
  - 成功均返回 200 `{item}`（更新后的订单），更新 `updated_at`。其余流转（含重复支付、已支付后取消、已取消后支付、已完成再确认等）一律 422 `INVALID_TRANSITION`。
- 并发安全：同一用户同一 key 并发下单恰好一个 201、一个 200，且只生成一个订单、只扣一次库存；不同用户并发争抢最后库存时恰好一单成功（201）、另一单 409 `OUT_OF_STOCK`，不得超卖；取消订单只恢复一次库存。实现上可在单次事件循环内同步完成「读取-判断-写入」。
- `GET /api/orders` 查询参数：`status` 默认 `all`，取值 `all|pending_payment|paid|preparing|ready|completed|cancelled`，非法 → 422 `INVALID_PARAMS`；`page` 默认 1（≥1 整数）；`page_size` 默认 5（1–50 整数），非法 → 422 `INVALID_PARAMS`。排序：`created_at` 降序，相同按 `id` 降序。响应 `{items, page, page_size, total, total_pages}`。

### 2. 小程序运行时模拟器契约（`miniprogram/runtime.js`）

模块导出 `{ createRuntime }`。`createRuntime({ baseUrl, storage, moduleRoot, loginCode })` 返回运行时对象 `rt`：

- `rt.installGlobals()`：注入全局 `wx`、`Page`、`App`、`getApp`、`getCurrentPages`。
- `rt.startApp(appPath)`（async）：加载 `app.js`（调用 `App(config)` 或导出配置），创建 app 实例并执行 `onLaunch({})`（若返回 Promise 会等待），返回 app。
- `rt.loadPage(pagePath)`：加载页面模块（调用 `Page(config)` 或导出配置），返回页面实例：`page.data` 为初始数据深拷贝；`page.setData(patch, cb)` 合并数据（支持 `a.b` / `a[0].b` 路径）；配置中的方法绑定到 `page`（`this` 指向页面实例）。
- 记录字段：`rt.requests`（每次 `wx.request` 一条：`method, url, path, query, headers（键小写）, data, statusCode, response, networkError, simulated, startedAt, endedAt`）、`rt.loadings`（`{type:'show'|'hide', title}`）、`rt.toasts`、`rt.navigations`（`{type, url}`）、`rt.pullDownStops`、`rt.loginCalls`。
- 测试辅助：`rt.getStorage(key)` / `rt.setStorage(key,value)` / `rt.removeStorage(key)`、`rt.resetRequests()`、`rt.resetLoadings()`、`rt.resetLogs()`、`rt.failNextRequests(n, {statusCode?, code?, message?, networkError?})`（让接下来 n 次 `wx.request` 直接得到指定 5xx 响应或网络失败）、`rt.clearFailQueue()`、`rt.getApp()`。
- `wx.request` 语义：相对 URL 自动拼接 `baseUrl`；GET 的对象 `data` 转为查询串；非 GET 的对象 `data` 序列化为 JSON 并默认带 `content-type: application/json`；HTTP 4xx/5xx 仍进入 `success`（`res.statusCode` 为状态码，`res.data` 为解析后的 JSON 或文本），仅网络错误/超时进入 `fail`；超时默认 5000ms。
- `wx.login({success})` 返回 `{code: loginCode}`（默认 `mock-code-demo`）。
- `wx.setStorageSync/getStorageSync/removeStorageSync/clearStorageSync` 为内存存储；未命中返回 `''`。`wx.showToast/showLoading/hideLoading/showModal/navigateTo/redirectTo/switchTab/reLaunch/navigateBack/stopPullDownRefresh` 均记录调用并调用回调（`showModal` 默认确认）。

### 3. `utils/request.js` 封装契约

导出 `{ request, get, post, patch, put, del }`，`get/post/patch/put/del(url, data?, options?)` 内部调用 `request`。`request(options)` 选项：`{url, method='GET', data, header, auth=true, loading=true, retry=0, retryDelay=50, timeout}`，返回 Promise：

- 成功（HTTP 2xx）：resolve 响应体（`res.data`）。
- 失败：reject 一个 `Error`，带 `code`、`message`（非空）、`statusCode`、`data`。映射规则：响应体含 `error.code` 时使用之；否则 HTTP ≥500 → `SERVER_ERROR`，其余 → `HTTP_ERROR`；网络错误/超时 → `NETWORK_ERROR`、`statusCode=0`。
- 鉴权：`auth !== false` 且存储有 `auth_token` 时，自动注入 `Authorization: Bearer <token>`（请求头已显式提供 Authorization 时不覆盖）。
- loading 计数：按**逻辑请求**计数（重试与 401 刷新不重复计数）。`loading !== false` 时，并发请求中第一个调用 `wx.showLoading({title:'加载中', mask:true})`，全部逻辑请求结束后调用一次 `wx.hideLoading()`；`loading:false` 不参与计数。
- 重试：仅对 `NETWORK_ERROR` 或 HTTP ≥500 重试，最多 `retry` 次（共 `retry+1` 次尝试），每次间隔 `retryDelay` 毫秒；4xx 不重试；重试耗尽后抛出最后一次错误。
- 401 刷新：对非认证接口（`/api/auth/login`、`/api/auth/refresh`、`/api/auth/logout` 除外）返回 401 且 `auth !== false` 时，用存储的 `refresh_token` 调用 `POST /api/auth/refresh` 一次（**并发 401 共享同一个刷新 Promise，只发一次 refresh**），成功后保存新的 `token` / `refreshToken` 并以新 token 重放原请求一次；刷新失败（含没有 refresh token）时清除 `auth_token`、`refresh_token`、`user_info`，调用 `wx.navigateTo({url:'/pages/login/login'})`，并以 `{code:'UNAUTHORIZED', statusCode:401}` 拒绝。刷新请求本身失败不得递归刷新。

### 4. App 契约与本地存储键

本地存储键：`auth_token`（访问令牌）、`refresh_token`（刷新令牌）、`user_info`（`{id,nickname}`）、`cart`（游客购物车数组 `[{item_id, quantity}]`）、`cart_count`（购物车角标数字）、`pending_order_key`（待提交订单的幂等键）。

- `App.globalData` 含 `{user: null, cartCount: 0}`。
- `onLaunch()`：从 `user_info` 恢复 `globalData.user`，从 `cart_count` 恢复 `globalData.cartCount`（无网络请求）。
- `setCartCount(n)`：写入 `globalData.cartCount` 与存储 `cart_count`，返回归一化后的非负整数。
- `login()`：`wx.login` 取 code → `POST /api/auth/login` → 保存 `auth_token` / `refresh_token` / `user_info`，设置 `globalData.user`；若本地 `cart` 非空（合法条目）→ `POST /api/cart/merge`，成功后移除本地 `cart`，角标取合并响应的 `total_count`；否则 `GET /api/cart` 取 `total_count`；调用 `setCartCount` 并返回 user。
- `refreshCartCount()`：未登录时按本地 `cart` 数量之和更新角标（不发请求）；已登录时 `GET /api/cart` 取 `total_count` 更新角标，返回数量。
- `logout()`：尽力调用 `POST /api/auth/logout`（`{refreshToken}`），清除会话存储与 `cart_count`，重置 `globalData.user=null`、`cartCount=0`，返回 `{ok:true}`。

### 5. 页面契约

页面方法均返回 Promise；**失败时不向调用方抛异常**，而是写入 `error`/toast 并按约定返回 `{ok:false, error:{code,message}}`。事件对象按微信风格 `e.currentTarget.dataset` 取值。

#### 点单页 `miniprogram/pages/menu/menu.js`

`data` 字段：`categories, activeCategory, items, page, pageSize, total, totalPages, hasMore, loading, loadingMore, error, cartCount`。

- `onLoad(options)`：`options.category` 可选（缺省 `all`），设为 `activeCategory`；并行请求 `GET /api/catalog/categories` 与 `GET /api/catalog/items?category=<activeCategory>&page=1&page_size=5`；`categories` 首位补 `{id:'all', name:'全部'}`；写入 `items, page, pageSize, total, totalPages, hasMore = page < totalPages, loading:false, error:''`；随后刷新 `cartCount`。
- `onShow()`：只刷新 `cartCount`（游客按本地 `cart` 计算、不发请求；登录态走 `GET /api/cart`）。
- `changeCategory({currentTarget:{dataset:{id}}})`：设置 `activeCategory`，重置 `page=1/items=[]/total=0/totalPages=0/hasMore=true/error:''` 并重新加载第 1 页（请求必须带 `category=<id>`）。
- `onReachBottom()`：`hasMore` 为 false 或正在加载时不发请求；否则请求 `page+1` 并追加 `items`，更新 `page/total/totalPages/hasMore/loadingMore`；失败时保留原有 `items/page`，设置 `error` 并复位 `loadingMore:false`。
- `onPullDownRefresh()`：重置到第 1 页（保持当前分类）重新加载并刷新 `cartCount`，结束时无论成功失败都调用 `wx.stopPullDownRefresh()`。
- `addToCart({currentTarget:{dataset:{id}}})`：商品不在当前列表或 `stock<=0` → toast 并返回 `{ok:false, error}`。游客：把商品合并进本地 `cart`（数量 +1，超过 `item.stock` 则拒绝并返回 `OUT_OF_STOCK`），更新 `cartCount` 与 `app.setCartCount`，toast，返回 `{ok:true, cartCount}`，**不得请求服务端购物车接口**。登录态：`POST /api/cart/items` `{item_id:id, quantity:1}`，用响应的 `total_count` 更新 `cartCount` 与 `app.setCartCount`，toast，返回 `{ok:true, cartCount}`；接口失败（如 409 `OUT_OF_STOCK`）时设置 `error`、toast、返回 `{ok:false, error:{code,message}}`，`cartCount` 保持不变。

#### 购物车页 `miniprogram/pages/cart/cart.js`

`data` 字段：`items, totalCount, totalAmount, loading, submitting, error, loggedIn`。

- `onShow()`：登录态——本地 `cart` 非空则先 `POST /api/cart/merge`（请求体 `{items: 本地 cart}`），成功后移除本地 `cart` 并直接用合并响应作为视图；本地 `cart` 为空则 `GET /api/cart`。游客——读取本地 `cart`，请求商品目录（`GET /api/catalog/items?category=all&page=1&page_size=50`）合成 `items`（`item_id,name,price,quantity,stock,subtotal`），目录中不存在的 `item_id` 忽略。更新 `items/totalCount/totalAmount/loggedIn` 并同步 `app.setCartCount(totalCount)`。
- `increase({currentTarget:{dataset:{id}}})`：数量 +1 超过 `stock` → toast 并返回 `{ok:false,error:{code:'OUT_OF_STOCK'}}`，数据不变；登录态 `PATCH /api/cart/items/:id {quantity}`，游客更新本地 `cart` 后重算视图；成功返回 `{ok:true}`。
- `decrease({currentTarget:{dataset:{id}}})`：数量 -1；减到 0 时按删除处理；登录态走 `PATCH` 或 `DELETE`，游客更新本地 `cart`；成功返回 `{ok:true}`。
- `removeItem({currentTarget:{dataset:{id}}})`：登录态 `DELETE /api/cart/items/:id`，游客从本地 `cart` 删除；更新视图与角标；成功返回 `{ok:true}`。
- `clearCart()`：登录态 `DELETE /api/cart`，游客清空本地 `cart`；视图置空、角标 0；成功返回 `{ok:true}`。
- `submitOrder(options)`：`options.note` 可选（字符串，缺省 `''`）。正在提交时返回 `{ok:false,error:{code:'BUSY'}}`；未登录 → 设置 `error`、toast、`wx.navigateTo({url:'/pages/login/login'})`，返回 `{ok:false,error:{code:'UNAUTHORIZED'}}`；购物车为空 → 返回 `{ok:false,error:{code:'CART_EMPTY'}}`。幂等键：若存储已有非空 `pending_order_key` 则复用，否则生成以 `ord-` 开头的新键并写入存储；调用 `POST /api/orders`，请求体 `{note}`，请求头 `Idempotency-Key: <key>`。成功（201 新建或 200 幂等命中）→ 移除 `pending_order_key`，清空页面购物车与角标（`app.setCartCount(0)`），toast，`wx.redirectTo({url:'/pages/orders/orders'})`，返回 `{ok:true, order, idempotent}`（`idempotent` 为布尔值）。失败（网络/5xx/4xx）→ **保留 `pending_order_key` 以便重试**，设置 `error`、toast，返回 `{ok:false, error:{code,message}}`，购物车保持不变。

#### 订单页 `miniprogram/pages/orders/orders.js`

`data` 字段：`orders, status, page, pageSize, total, totalPages, hasMore, loading, loadingMore, error, actingId`。

- `onLoad(options)`：`status = options.status || 'all'`，加载第 1 页（请求带 `status/page/page_size`）。`onShow()`：按当前 `status` 重新加载第 1 页。
- `changeStatus({currentTarget:{dataset:{status}}})`：设置 `status`，重置分页并加载第 1 页。
- `onReachBottom()`：同点单页分页语义（追加、`hasMore` 判定、加载完不再请求）。
- `onPullDownRefresh()`：重新加载第 1 页，并调用 `wx.stopPullDownRefresh()`。
- `payOrder({currentTarget:{dataset:{id}}})` → `POST /api/orders/:id/pay`；`cancelOrder` → `/cancel`；`confirmOrder` → `/complete`。成功时用返回的订单**原位替换** `orders` 中同 id 项（不删除、不重排），返回 `{ok:true, order}`；失败时设置 `error`、toast、返回 `{ok:false, error:{code,message}}`，列表保持不变。

#### 登录页 `miniprogram/pages/login/login.js`

`handleLogin()` 调用 `getApp().login()`，成功后 `wx.redirectTo({url:'/pages/menu/menu'})` 并返回 `{ok:true, user}`；失败返回 `{ok:false, error}`。

## 通用规则

- 校验、状态机、幂等、库存扣减必须真实生效，不能只返回固定形状；所有写操作失败时不得留下半完成状态。
- 不同正确实现均可通过：接口路径、字段名、状态码、排序、分页与存储键以本文件为准；内部模块拆分、函数命名、错误 `message` 文案、客户端幂等键其余部分格式不作限制（生成键只需以 `ord-` 开头）。
- 金额单位统一为整数分；时间统一为 ISO 字符串；页面方法必须 await 所有异步更新后再 resolve，保证验收脚本读取到稳定的 `data`。

## 交付要求

1. 任务说明、初始 workspace、参考解、verifier 四件套齐全。
2. 环境可独立启动并稳定复现：`node server.js`（`PORT` 环境变量，默认 3000）加载 `data/seed.json`，每次启动数据重置；零 npm 依赖、无需 `npm install`、无需微信开发者工具。
3. `verifier/run.mjs` 为独立黑盒验收脚本：支持 `--server <path>` 与 `--label <name>`，随机端口拉起被测服务并等待 `/api/health`；用内置运行时驱动 `miniprogram/` 下的页面与 `utils/request.js`；对参考解全部通过（exit 0），对初始 workspace 与 `verifier/negatives/` 下的不完整实现、硬编码规避实现大量失败（exit 1）；输出 `=== 结果（label）：N passed, M failed ===`。
4. 附来源与授权说明：全部源码与数据自写，MIT 许可，数据纯虚构，无真实生产数据、有效凭证或隐私。
5. 参考解拆分合理：后端契约服务与小程序页面/请求封装/API 模块分层清晰，README 说明结构与运行方式。

## 验收标准

1. 四件套齐全且 README 列明文件用途与启动方式。
2. `node verifier/run.mjs` 对参考解全绿（exit 0），对初始 workspace 与负例明确失败（exit 非 0）。
3. verifier 断言 24 条以上，覆盖：健康检查、商品分页/分类/搜索/参数校验、登录与 refresh 轮换/过期/登出、购物车加购/改量/删除/清空、本地购物车合并（累加与库存截断）、空购物车与非法参数下单、幂等下单（顺序重放/冲突/并发同 key）、订单状态机与取消恢复库存、并发争抢最后库存、订单列表分页过滤与跨用户隔离、`utils/request.js` 的 token 注入/loading 计数/4xx 错误码映射/5xx 与网络重试/401 单飞刷新与刷新失败跳转、点单页分类分页与上拉加载更多、购物车页游客与登录态合并及提交、订单页分页筛选与状态操作、分页不重不漏回归。
4. 不同正确实现均可通过：verifier 仅依赖本文件契约与页面/模块路径，不绑定参考解内部实现；对硬编码固定响应的规避实现大量失败。
5. 来源与授权说明齐备（LICENSE + README 声明），数据为纯虚构种子数据。
