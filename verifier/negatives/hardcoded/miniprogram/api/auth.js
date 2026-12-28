const request = require('../utils/request.js');
module.exports = {
  login: (code) => request.post('/api/auth/login', { code }),
  refresh: (refreshToken) => request.post('/api/auth/refresh', { refreshToken }),
  logout: (refreshToken) => request.post('/api/auth/logout', { refreshToken }),
  expireAccess: () => request.post('/api/auth/expire-access', {}),
};
