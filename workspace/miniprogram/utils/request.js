// 旧版 wx.request 封装：只做最基础的 Promise 包装。
// TODO(22250): 按 task.md 补齐：
//   1) 注入 Authorization: Bearer <auth_token>
//   2) 统一错误体 { error: { code, message } } 映射（err.code / err.statusCode / err.message）
//   3) 401 时单飞刷新 refresh_token 并重放原请求；刷新失败清会话并跳转 /pages/login/login
//   4) loading 计数（首个 showLoading，归零 hideLoading）
//   5) 网络错误 / HTTP 5xx 的 retry 重试（4xx 不重试）

function request(options) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: options.url,
      method: options.method || 'GET',
      data: options.data,
      header: options.header || {},
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data);
        } else {
          const err = new Error('请求失败（HTTP ' + res.statusCode + '）');
          err.statusCode = res.statusCode;
          err.data = res.data;
          reject(err);
        }
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '网络错误'));
      },
    });
  });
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
