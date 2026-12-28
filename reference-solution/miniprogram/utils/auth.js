// 会话存储工具：统一管理 token / 用户信息的读写键
const TOKEN_KEY = 'auth_token';
const REFRESH_KEY = 'refresh_token';
const USER_KEY = 'user_info';

function getToken() {
  return wx.getStorageSync(TOKEN_KEY) || '';
}

function getRefreshToken() {
  return wx.getStorageSync(REFRESH_KEY) || '';
}

function getUser() {
  const user = wx.getStorageSync(USER_KEY);
  return user && typeof user === 'object' ? user : null;
}

function setSession(session) {
  if (!session) return;
  if (session.token) wx.setStorageSync(TOKEN_KEY, session.token);
  if (session.refreshToken) wx.setStorageSync(REFRESH_KEY, session.refreshToken);
  if (session.user) wx.setStorageSync(USER_KEY, session.user);
}

function setTokens(tokens) {
  if (!tokens) return;
  if (tokens.token) wx.setStorageSync(TOKEN_KEY, tokens.token);
  if (tokens.refreshToken) wx.setStorageSync(REFRESH_KEY, tokens.refreshToken);
}

function clearSession() {
  wx.removeStorageSync(TOKEN_KEY);
  wx.removeStorageSync(REFRESH_KEY);
  wx.removeStorageSync(USER_KEY);
}

function isLoggedIn() {
  return !!getToken();
}

module.exports = {
  TOKEN_KEY,
  REFRESH_KEY,
  USER_KEY,
  getToken,
  getRefreshToken,
  getUser,
  setSession,
  setTokens,
  clearSession,
  isLoggedIn,
};
