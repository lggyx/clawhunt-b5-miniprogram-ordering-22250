const request = require('../utils/request.js');

function login(code) {
  return request.post('/api/auth/login', { code }, { auth: false, loading: false });
}

function refresh(refreshToken) {
  return request.post('/api/auth/refresh', { refreshToken }, { auth: false, loading: false });
}

function logout(refreshToken) {
  return request.post('/api/auth/logout', { refreshToken }, { auth: false, loading: false });
}

function expireAccess() {
  return request.post('/api/auth/expire-access', {}, { loading: false });
}

module.exports = { login, refresh, logout, expireAccess };
