// wx.request 统一封装（参考解）：
// - 统一错误体 { error: { code, message } } 映射为带 code/statusCode 的 Error
// - 自动注入 Authorization: Bearer <token>
// - 401 时单飞刷新 refresh_token 并重放原请求；刷新失败清会话并跳转登录页
// - loading 计数按逻辑请求统计（首个 showLoading、归零 hideLoading）
// - 网络错误 / HTTP 5xx 支持 retry 次重试（4xx 不重试）
const auth = require('./auth.js');

const AUTH_PREFIXES = ['/api/auth/login', '/api/auth/refresh', '/api/auth/logout'];

let loadingCount = 0;
let refreshPromise = null;

function isAuthUrl(url) {
  const u = String(url || '');
  return AUTH_PREFIXES.some((prefix) => u === prefix || u.indexOf(prefix + '?') === 0 || u.indexOf(prefix + '/') === 0);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function showLoading() {
  if (loadingCount === 0) wx.showLoading({ title: '加载中', mask: true });
  loadingCount += 1;
}

function hideLoading() {
  loadingCount = Math.max(0, loadingCount - 1);
  if (loadingCount === 0) wx.hideLoading();
}

function makeError(code, message, statusCode, data) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode || 0;
  err.data = data;
  return err;
}

function makeUnauthorized() {
  return makeError('UNAUTHORIZED', '登录已过期，请重新登录', 401, null);
}

function toError(res) {
  const body = res ? res.data : null;
  const statusCode = res && res.statusCode ? res.statusCode : 0;
  let code = '';
  let message = '';
  if (body && typeof body === 'object' && body.error && typeof body.error.code === 'string') {
    code = body.error.code;
    message = typeof body.error.message === 'string' && body.error.message ? body.error.message : code;
  } else {
    code = statusCode >= 500 ? 'SERVER_ERROR' : 'HTTP_ERROR';
    message = '请求失败（HTTP ' + statusCode + '）';
  }
  return makeError(code, message, statusCode, body);
}

function wxRequest(options) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: options.url,
      method: options.method || 'GET',
      data: options.data,
      header: options.header || {},
      timeout: options.timeout || 5000,
      success: (res) => resolve(res),
      fail: (err) => reject(err),
    });
  });
}

async function doRefresh() {
  const refreshToken = auth.getRefreshToken();
  if (!refreshToken) throw makeUnauthorized();
  let res;
  try {
    res = await wxRequest({
      url: '/api/auth/refresh',
      method: 'POST',
      data: { refreshToken },
      header: { 'content-type': 'application/json' },
    });
  } catch (e) {
    throw makeUnauthorized();
  }
  if (res.statusCode >= 200 && res.statusCode < 300 && res.data && res.data.token) {
    auth.setTokens({ token: res.data.token, refreshToken: res.data.refreshToken });
    return res.data;
  }
  throw makeUnauthorized();
}

async function refreshAndRetry(options) {
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  try {
    await refreshPromise;
  } catch (e) {
    auth.clearSession();
    wx.navigateTo({ url: '/pages/login/login' });
    throw makeUnauthorized();
  }
  return rawRequest(Object.assign({}, options, { _refreshed: true }));
}

async function rawRequest(options) {
  const header = Object.assign({}, options.header || {});
  const useAuth = options.auth !== false;
  if (useAuth) {
    const token = auth.getToken();
    const hasAuth = Object.keys(header).some((k) => k.toLowerCase() === 'authorization');
    if (token && !hasAuth) header.Authorization = 'Bearer ' + token;
  }

  let res;
  try {
    res = await wxRequest({
      url: options.url,
      method: options.method || 'GET',
      data: options.data,
      header,
      timeout: options.timeout,
    });
  } catch (e) {
    throw makeError('NETWORK_ERROR', (e && e.errMsg) || '网络异常，请稍后重试', 0, e);
  }

  if (res.statusCode >= 200 && res.statusCode < 300) return res.data;

  if (res.statusCode === 401 && useAuth && !options._refreshed && !isAuthUrl(options.url)) {
    return refreshAndRetry(options);
  }
  throw toError(res);
}

async function performWithRetry(options) {
  const retry = Number.isInteger(options.retry) && options.retry > 0 ? options.retry : 0;
  const retryDelay = Number.isFinite(options.retryDelay) ? options.retryDelay : 50;
  let attempt = 0;
  while (true) {
    try {
      return await rawRequest(options);
    } catch (err) {
      const retryable = err && (err.code === 'NETWORK_ERROR' || Number(err.statusCode) >= 500);
      if (attempt < retry && retryable) {
        attempt += 1;
        await delay(retryDelay);
        continue;
      }
      throw err;
    }
  }
}

function request(options) {
  const opts = Object.assign(
    { method: 'GET', auth: true, loading: true, retry: 0, retryDelay: 50 },
    options || {}
  );
  if (!opts.url) return Promise.reject(makeError('VALIDATION_ERROR', '缺少请求地址', 0));
  if (opts.loading === false) return performWithRetry(opts);
  showLoading();
  return performWithRetry(opts).then(
    (data) => {
      hideLoading();
      return data;
    },
    (err) => {
      hideLoading();
      throw err;
    }
  );
}

function get(url, data, options) {
  return request(Object.assign({}, options || {}, { url, method: 'GET', data }));
}

function post(url, data, options) {
  return request(Object.assign({}, options || {}, { url, method: 'POST', data }));
}

function patch(url, data, options) {
  return request(Object.assign({}, options || {}, { url, method: 'PATCH', data }));
}

function put(url, data, options) {
  return request(Object.assign({}, options || {}, { url, method: 'PUT', data }));
}

function del(url, data, options) {
  return request(Object.assign({}, options || {}, { url, method: 'DELETE', data }));
}

module.exports = { request, get, post, patch, put, del };
