'use strict';

// 轻量「小程序运行时模拟器」（纯 Node，零依赖）
// 模拟 Page() / App() / getApp() / wx.request / wx.setStorageSync / wx.showLoading 等 API，
// 用于在没有微信开发者工具的环境下执行页面逻辑与 API 调用，并记录请求/加载/导航等行为。
//
// 用法：
//   const { createRuntime } = require('./runtime.js');
//   const rt = createRuntime({ baseUrl: 'http://127.0.0.1:3000', storage: {}, moduleRoot: __dirname });
//   rt.installGlobals();
//   const app = await rt.startApp(path.join(__dirname, 'app.js'));
//   const page = rt.loadPage(path.join(__dirname, 'pages/menu/menu.js'));
//   await page.onLoad({});

const path = require('node:path');

function deepClone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function setByPath(target, key, value) {
  if (!/[.[\]]/.test(key)) {
    target[key] = value;
    return;
  }
  const tokens = [];
  const re = /([^.[\]]+)|\[(\d+)\]/g;
  let m;
  while ((m = re.exec(key))) tokens.push(m[1] !== undefined ? m[1] : Number(m[2]));
  let cur = target;
  for (let i = 0; i < tokens.length - 1; i++) {
    const t = tokens[i];
    const nextIsIndex = typeof tokens[i + 1] === 'number';
    if (cur[t] === undefined || cur[t] === null) cur[t] = nextIsIndex ? [] : {};
    cur = cur[t];
  }
  cur[tokens[tokens.length - 1]] = value;
}

function clearModuleCache(rootDir) {
  if (!rootDir) return;
  const prefix = path.resolve(rootDir) + path.sep;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(prefix)) delete require.cache[key];
  }
}

function createRuntime(options) {
  options = options || {};
  const baseUrl = String(options.baseUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const moduleRoot = options.moduleRoot ? path.resolve(options.moduleRoot) : null;
  const loginCode = options.loginCode || 'mock-code-demo';

  if (moduleRoot) clearModuleCache(moduleRoot);

  const storage = {};
  if (options.storage && typeof options.storage === 'object') {
    for (const k of Object.keys(options.storage)) storage[k] = deepClone(options.storage[k]);
  }

  let pendingAppConfig = null;
  let pendingPageConfig = null;
  let appInstance = null;
  const pageStack = [];

  const rt = {
    baseUrl,
    loginCode,
    requests: [],
    loadings: [],
    toasts: [],
    modals: [],
    navigations: [],
    pullDownStops: [],
    loginCalls: 0,
    pendingRequests: 0,
    failQueue: [],

    getStorage(key) {
      return Object.prototype.hasOwnProperty.call(storage, key) ? deepClone(storage[key]) : '';
    },
    setStorage(key, value) {
      storage[key] = deepClone(value);
    },
    removeStorage(key) {
      delete storage[key];
    },
    resetRequests() {
      rt.requests.length = 0;
    },
    resetLoadings() {
      rt.loadings.length = 0;
    },
    resetLogs() {
      rt.requests.length = 0;
      rt.loadings.length = 0;
      rt.toasts.length = 0;
      rt.modals.length = 0;
      rt.navigations.length = 0;
      rt.pullDownStops.length = 0;
    },
    // 联调测试钩子：让接下来的 count 次 wx.request 直接失败（模拟 5xx 或网络错误）
    failNextRequests(count, opts) {
      for (let i = 0; i < count; i++) {
        rt.failQueue.push(Object.assign({ statusCode: 503 }, opts || {}));
      }
    },
    clearFailQueue() {
      rt.failQueue.length = 0;
    },
    getApp() {
      return appInstance;
    },
    getPageStack() {
      return pageStack.slice();
    },
  };

  function resolveUrl(url) {
    const u = String(url || '');
    if (/^https?:\/\//i.test(u)) return u;
    if (u.startsWith('/')) return baseUrl + u;
    return baseUrl + '/' + u;
  }

  function pushRequestEntry(entry) {
    rt.requests.push(entry);
    rt.pendingRequests += 1;
  }

  function finishEntry(entry, kind, payload, opts) {
    rt.pendingRequests = Math.max(0, rt.pendingRequests - 1);
    entry.endedAt = Date.now();
    if (kind === 'success') {
      entry.statusCode = payload.statusCode;
      entry.response = payload.data;
    } else {
      entry.networkError = payload.errMsg || 'request:fail';
    }
    if (typeof opts.success === 'function' && kind === 'success') opts.success(payload);
    if (typeof opts.fail === 'function' && kind === 'fail') opts.fail(payload);
    if (typeof opts.complete === 'function') opts.complete(payload);
  }

  const wx = {
    request(opts) {
      opts = opts || {};
      const method = String(opts.method || 'GET').toUpperCase();
      const rawUrl = String(opts.url || '');
      const resolved = resolveUrl(rawUrl);
      const headers = {};
      const srcHeaders = opts.header || {};
      for (const k of Object.keys(srcHeaders)) {
        if (srcHeaders[k] !== undefined) headers[k] = srcHeaders[k];
      }

      let finalUrl = resolved;
      let body;
      if (method === 'GET' || method === 'HEAD') {
        if (opts.data && typeof opts.data === 'object' && !Array.isArray(opts.data)) {
          const usp = new URLSearchParams();
          for (const k of Object.keys(opts.data)) {
            const v = opts.data[k];
            if (v === undefined || v === null) continue;
            usp.append(k, String(v));
          }
          const qs = usp.toString();
          if (qs) finalUrl = resolved + (resolved.includes('?') ? '&' : '?') + qs;
        }
      } else if (opts.data !== undefined && opts.data !== null) {
        const hasCt = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
        if (typeof opts.data === 'string') {
          body = opts.data;
        } else {
          body = JSON.stringify(opts.data);
          if (!hasCt) headers['content-type'] = 'application/json';
        }
      }

      let parsed = null;
      try {
        parsed = new URL(finalUrl);
      } catch (e) {
        parsed = null;
      }
      const lowerHeaders = {};
      for (const k of Object.keys(headers)) lowerHeaders[k.toLowerCase()] = headers[k];
      const entry = {
        seq: rt.requests.length + 1,
        method,
        url: finalUrl,
        path: parsed ? parsed.pathname : rawUrl.split('?')[0],
        query: parsed ? Object.fromEntries(parsed.searchParams.entries()) : {},
        headers: lowerHeaders,
        data: opts.data === undefined ? undefined : deepClone(opts.data),
        statusCode: 0,
        response: null,
        networkError: null,
        simulated: false,
        startedAt: Date.now(),
        endedAt: 0,
      };
      pushRequestEntry(entry);

      const simulated = rt.failQueue.shift();
      if (simulated) {
        entry.simulated = true;
        setTimeout(() => {
          if (simulated.networkError) {
            finishEntry(entry, 'fail', { errMsg: 'request:fail simulated network error' }, opts);
          } else {
            const statusCode = Number(simulated.statusCode) || 503;
            const data = {
              error: {
                code: simulated.code || 'INTERNAL_ERROR',
                message: simulated.message || 'simulated failure',
              },
            };
            finishEntry(entry, 'success', { data, statusCode, header: { 'content-type': 'application/json' } }, opts);
          }
        }, 1);
        return { abort() {} };
      }

      const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : 5000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      const fetchOpts = { method, headers, signal: controller.signal };
      if (body !== undefined) fetchOpts.body = body;

      fetch(finalUrl, fetchOpts)
        .then(async (res) => {
          clearTimeout(timer);
          const text = await res.text();
          let data = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch (e) {
              data = text;
            }
          }
          const resHeaders = {};
          res.headers.forEach((v, k) => {
            resHeaders[k.toLowerCase()] = v;
          });
          finishEntry(entry, 'success', { data, statusCode: res.status, header: resHeaders }, opts);
        })
        .catch((err) => {
          clearTimeout(timer);
          const aborted = err && (err.name === 'AbortError' || /aborted/i.test(String(err.message || '')));
          const msg = aborted
            ? 'request:fail timeout'
            : 'request:fail ' + (err && err.message ? err.message : 'network error');
          finishEntry(entry, 'fail', { errMsg: msg }, opts);
        });

      return {
        abort() {
          controller.abort();
        },
      };
    },

    login(opts) {
      opts = opts || {};
      rt.loginCalls += 1;
      setTimeout(() => {
        const payload = { code: loginCode, errMsg: 'login:ok' };
        if (typeof opts.success === 'function') opts.success(payload);
        if (typeof opts.complete === 'function') opts.complete(payload);
      }, 1);
    },

    getStorageSync(key) {
      return rt.getStorage(key);
    },
    setStorageSync(key, value) {
      rt.setStorage(key, value);
    },
    removeStorageSync(key) {
      rt.removeStorage(key);
    },
    clearStorageSync() {
      for (const k of Object.keys(storage)) delete storage[k];
    },
    getStorageInfoSync() {
      return { keys: Object.keys(storage), currentSize: 0, limitSize: 10240 };
    },

    showToast(opts) {
      opts = opts || {};
      rt.toasts.push({ title: opts.title || '', icon: opts.icon || 'success', duration: opts.duration || 1500 });
      setTimeout(() => {
        if (typeof opts.success === 'function') opts.success({ errMsg: 'showToast:ok' });
        if (typeof opts.complete === 'function') opts.complete({ errMsg: 'showToast:ok' });
      }, 0);
    },
    showLoading(opts) {
      opts = opts || {};
      rt.loadings.push({ type: 'show', title: opts.title || '', mask: !!opts.mask });
    },
    hideLoading() {
      rt.loadings.push({ type: 'hide' });
    },
    showModal(opts) {
      opts = opts || {};
      rt.modals.push({ title: opts.title || '', content: opts.content || '' });
      setTimeout(() => {
        const payload = { confirm: true, cancel: false, errMsg: 'showModal:ok' };
        if (typeof opts.success === 'function') opts.success(payload);
        if (typeof opts.complete === 'function') opts.complete(payload);
      }, 0);
    },

    navigateTo(opts) {
      opts = opts || {};
      rt.navigations.push({ type: 'navigateTo', url: opts.url || '' });
      setTimeout(() => {
        if (typeof opts.success === 'function') opts.success({ errMsg: 'navigateTo:ok' });
        if (typeof opts.complete === 'function') opts.complete({ errMsg: 'navigateTo:ok' });
      }, 0);
    },
    redirectTo(opts) {
      opts = opts || {};
      rt.navigations.push({ type: 'redirectTo', url: opts.url || '' });
      setTimeout(() => {
        if (typeof opts.success === 'function') opts.success({ errMsg: 'redirectTo:ok' });
        if (typeof opts.complete === 'function') opts.complete({ errMsg: 'redirectTo:ok' });
      }, 0);
    },
    reLaunch(opts) {
      opts = opts || {};
      rt.navigations.push({ type: 'reLaunch', url: opts.url || '' });
      setTimeout(() => {
        if (typeof opts.success === 'function') opts.success({ errMsg: 'reLaunch:ok' });
        if (typeof opts.complete === 'function') opts.complete({ errMsg: 'reLaunch:ok' });
      }, 0);
    },
    switchTab(opts) {
      opts = opts || {};
      rt.navigations.push({ type: 'switchTab', url: opts.url || '' });
      setTimeout(() => {
        if (typeof opts.success === 'function') opts.success({ errMsg: 'switchTab:ok' });
        if (typeof opts.complete === 'function') opts.complete({ errMsg: 'switchTab:ok' });
      }, 0);
    },
    navigateBack(opts) {
      opts = opts || {};
      rt.navigations.push({ type: 'navigateBack', delta: opts.delta || 1 });
      setTimeout(() => {
        if (typeof opts.success === 'function') opts.success({ errMsg: 'navigateBack:ok' });
        if (typeof opts.complete === 'function') opts.complete({ errMsg: 'navigateBack:ok' });
      }, 0);
    },
    stopPullDownRefresh() {
      rt.pullDownStops.push({ at: Date.now() });
    },
    setNavigationBarTitle(opts) {
      opts = opts || {};
      if (typeof opts.success === 'function') opts.success({ errMsg: 'setNavigationBarTitle:ok' });
      if (typeof opts.complete === 'function') opts.complete({ errMsg: 'setNavigationBarTitle:ok' });
    },
    getSystemInfoSync() {
      return {
        platform: 'devtools',
        model: 'simulator',
        SDKVersion: '3.0.0',
        windowWidth: 375,
        windowHeight: 667,
        pixelRatio: 2,
      };
    },
    canIUse() {
      return true;
    },
  };

  function installGlobals() {
    global.wx = wx;
    global.App = (config) => {
      pendingAppConfig = config;
    };
    global.Page = (config) => {
      pendingPageConfig = config;
    };
    global.getApp = () => appInstance;
    global.getCurrentPages = () => pageStack.slice();
  }

  async function startApp(appPath) {
    installGlobals();
    pendingAppConfig = null;
    const resolved = require.resolve(path.resolve(appPath));
    delete require.cache[resolved];
    const exported = require(resolved);
    const config =
      pendingAppConfig ||
      (exported && typeof exported === 'object' && (exported.globalData || exported.onLaunch || exported.login)
        ? exported
        : null);
    if (!config) throw new Error('app.js 未调用 App() 且未导出应用配置');
    const app = {};
    for (const key of Object.keys(config)) {
      if (key === 'globalData') continue;
      app[key] = typeof config[key] === 'function' ? config[key].bind(app) : config[key];
    }
    app.globalData = deepClone(config.globalData || {});
    appInstance = app;
    if (typeof app.onLaunch === 'function') await app.onLaunch({});
    return app;
  }

  function loadPage(pagePath) {
    installGlobals();
    pendingPageConfig = null;
    const resolved = require.resolve(path.resolve(pagePath));
    delete require.cache[resolved];
    const exported = require(resolved);
    const config =
      pendingPageConfig ||
      (exported && typeof exported === 'object' && (exported.data || exported.onLoad || exported.onShow)
        ? exported
        : null);
    if (!config) throw new Error('页面模块未调用 Page() 且未导出页面配置: ' + pagePath);
    const page = {};
    for (const key of Object.keys(config)) {
      if (key === 'data') continue;
      page[key] = typeof config[key] === 'function' ? config[key].bind(page) : config[key];
    }
    page.data = deepClone(config.data || {});
    page.__setDataLog = [];
    page.route = pagePath;
    page.setData = function setData(patch, cb) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) setByPath(page.data, k, deepClone(patch[k]));
      }
      page.__setDataLog.push({ patch: deepClone(patch), at: Date.now() });
      if (typeof cb === 'function') cb();
    };
    pageStack.push(page);
    return page;
  }

  async function waitForIdle(timeoutMs) {
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 3000;
    const start = Date.now();
    while (rt.pendingRequests > 0 && Date.now() - start < limit) {
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 5));
  }

  rt.wx = wx;
  rt.installGlobals = installGlobals;
  rt.startApp = startApp;
  rt.loadPage = loadPage;
  rt.waitForIdle = waitForIdle;

  return rt;
}

module.exports = { createRuntime };
