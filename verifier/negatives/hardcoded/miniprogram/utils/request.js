// 反规避负例：只做最基础的 wx.request 包装，不做 token、loading、刷新、重试与错误码映射。
function request(options) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: options.url,
      method: options.method || 'GET',
      data: options.data,
      header: options.header || {},
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data);
        else reject(new Error('请求失败'));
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
