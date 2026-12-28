# ClawHunt 22250 — 微信小程序在线点单页面接口联调（B5 出题单 #13237）出题单交付

本交付是一套完整的「微信小程序 · 接口联调」开发任务：任务说明、初始 workspace 骨架、参考解、独立 verifier、负例与运行取证。零 npm 依赖，Node 18+ 可直接运行（实跑环境 Node v26.10.0，Windows Git Bash）；本机无微信开发者工具，交付轻量「小程序运行时模拟器」`miniprogram/runtime.js` 驱动页面逻辑，并由参考解的零依赖后端契约服务 `server.js` 提供联调接口。

## 目录结构

- `task.md`：任务说明与完整契约（后端接口表、错误码、鉴权/刷新、商品分页过滤搜索、购物车与本地合并、幂等下单、订单状态机与库存、并发不变量、运行时模拟器契约、`utils/request.js` 封装契约、App 与存储键、三个页面的 data/方法/返回值、验收标准 5 条）。
- `workspace/`：初始 workspace（可启动但不完整）
  - `server.js`：旧版零依赖后端（`PORT` 可配、启动加载 `data/seed.json` 重启重置；health、全量商品、商品详情、固定令牌登录、空购物车/空订单；`TODO(22250)` 标出待补项）。
  - `data/seed.json`：4 个分类、12 个虚构商品、演示用户 `u-demo`、7 条虚构订单（O-7001 ~ O-7007）。
  - `miniprogram/runtime.js`：运行时模拟器（纯 Node，模拟 `Page()/App()/getApp()/wx.request/wx.setStorageSync/wx.showLoading` 等，请勿修改）。
  - `miniprogram/app.js`、`utils/auth.js`、`utils/request.js`、`api/*.js`、`pages/menu|cart|orders|login/*`：旧版 App、基础 request 包装（无 token/刷新/loading/重试/错误码映射）、全量列表页面、仅本地占位的购物车与订单页。
  - `tests/smoke.js`：冒烟脚本；`README.md`：启动与待办说明。
- `reference-solution/`：完整参考解
  - `server.js`：后端契约服务（会话与 refresh 轮换、目录分页过滤搜索、购物车与合并、幂等下单、订单状态机、库存扣减/恢复、并发同步处理、统一错误体）。
  - `data/seed.json`：同 workspace 的虚构种子数据。
  - `miniprogram/runtime.js`：运行时模拟器；`miniprogram/app.js`：登录合并本地购物车与角标同步；`utils/auth.js`、`utils/request.js`：token 注入、401 单飞刷新并重放、loading 计数、重试、错误码映射；`api/*.js`：业务 API 模块。
  - `miniprogram/pages/menu/menu.js`（分类 + 分页 + 上拉加载更多 + 下拉刷新 + 加购）、`pages/cart/cart.js`（游客本地视图 / 登录态合并与增减删清 / 幂等提交）、`pages/orders/orders.js`（状态筛选 + 分页 + 支付/取消/确认收货）、`pages/login/login.js`；`app.json`、`app.wxss`、`pages/*/*.wxml|json|wxss`、`project.config.json`（静态模板，`appid` 为微信测试占位 `touristappid`）。
  - `tests/smoke.js`；`README.md`：结构、运行与实现说明。
- `verifier/run.mjs`：独立黑盒验收脚本（Node 原生 `fetch` + 内置等价运行时 `verifier/runtime.cjs`；支持 `--server <path>` 与 `--label <name>`，随机端口自动拉起被测 `server.js` 并等待 `/api/health`，再加载被测目录 `miniprogram/` 的 `app.js`、`utils/request.js`、`pages/*/*.js` 驱动页面并断言 `setData` 结果与 `wx.request` 行为；不读参考解源码）。
- `verifier/negatives/incomplete/`：不完整实现负例（初始骨架副本）；`verifier/negatives/hardcoded/`：固定响应/写死页面数据的硬编码规避负例。
- `verifier-output.txt`：参考解完整验收输出（54 passed, 0 failed，exit 0）真实运行取证。
- `README.md`、`LICENSE`（MIT，Copyright (c) 2026 lggyx）、`solution-body.json`（交付说明正文）。

## 快速验证

依赖：Node 18+（实跑 Node v26.10.0），无需 `npm install`。

```bash
node verifier/run.mjs                                                                    # 参考解：54 passed, 0 failed，exit 0
node verifier/run.mjs --server workspace/server.js --label workspace                     # 初始 workspace：4 passed, 50 failed，exit 1
node verifier/run.mjs --server verifier/negatives/incomplete/server.js --label incomplete  # 骨架副本：4 passed, 50 failed，exit 1
node verifier/run.mjs --server verifier/negatives/hardcoded/server.js --label hardcoded   # 硬编码负例：5 passed, 49 failed，exit 1
```

手动启动参考解：

```bash
cd reference-solution
PORT=3100 node server.js
curl http://127.0.0.1:3100/api/health
curl "http://127.0.0.1:3100/api/catalog/items?category=coffee&page=1&page_size=5"
node tests/smoke.js
```

## 验收对照

| 验收标准 | 对应断言 / 证据 | 结果 |
|---|---|---|
| 1. 任务说明、初始 workspace、参考解、verifier 齐全 | 目录结构 + `task.md` + `README.md`；四件套与两类负例齐备 | PASS |
| 2. 环境能独立启动并稳定复现 | 零依赖 `server.js`（`PORT` 可配、启动加载 `data/seed.json` 重启重置）；verifier 随机端口拉起并轮询 `/api/health`；`verifier-output.txt` 真实输出 | PASS |
| 3. verifier 独立设计，覆盖功能与回归、正确性、交互 | 54 条断言：后端 HTTP 契约 27 条（健康 1；商品分页切片/分类/搜索/非法参数/详情 6；登录校验与演示登录/refresh 轮换/expire-access/logout/未鉴权 6；购物车增改删清与校验/合并截断 4；下单校验/创建/幂等重放/幂等冲突/并发同 key/状态机与库存恢复/演示订单列表分页/跨用户隔离/并发争抢最后库存 9；统一错误体 1）；App 与 `utils/request.js` 10 条（登录与本地合并 2；token 注入与 loading 计数/并发 loading/4xx 错误映射/5xx 重试/网络重试/401 单飞刷新/刷新失败清会话跳转 8）；页面数据流 17 条（点单页 6：onLoad/上拉分页/切分类/下拉刷新/游客加购/登录加购与超库存；购物车页 6：游客视图与增减删/登录合并/服务端操作/提交订单/失败重试复用幂等键/复用存储幂等键；订单页 5：onLoad 分页/上拉/筛选/状态机操作/下拉刷新） | PASS |
| 4. 不完整实现与规避测试不通过；不同正确实现均通过 | 参考解 54/54；workspace 4/54（50 失败）；incomplete 4/54（50 失败）；hardcoded 5/54（49 失败）；verifier 只依赖 `task.md` 契约与固定页面/模块路径，不绑定内部实现、错误文案或幂等键其余格式 | PASS |
| 5. 附来源与授权说明 | 全部源码/文档/数据自写，MIT LICENSE，纯虚构数据声明 | PASS |

## 来源与合规声明

全部源码、文档、测试脚本、运行时模拟器与种子数据均由本人从零编写，未复制任何第三方代码；品牌「云朵点单」、商品、分类、演示用户、订单与金额均为虚构演示数据，`project.config.json` 使用微信官方测试占位 appid `touristappid`，不含真实生产数据、有效凭证、个人隐私或第三方闭源素材；以 MIT 许可证授权模型训练、评测与改写加工。
