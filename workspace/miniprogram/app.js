const auth = require('./utils/auth.js');
const authApi = require('./api/auth.js');

// 旧版 App：只完成最基础的登录与会话写入。
// TODO(22250):
//   - 登录后合并本地游客购物车（POST /api/cart/merge）并清空本地 cart
//   - 登录后拉取服务端购物车角标（GET /api/cart）
//   - refreshCartCount 登录态应读取服务端 total_count
//   - logout 应调用 POST /api/auth/logout 并清理本地会话
App({
  globalData: {
    user: null,
    cartCount: 0,
  },

  async onLaunch() {
    this.globalData.user = auth.getUser();
    const cached = Number(wx.getStorageSync('cart_count'));
    this.globalData.cartCount = Number.isFinite(cached) && cached > 0 ? cached : 0;
  },

  setCartCount(count) {
    const n = Number(count);
    const safe = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    this.globalData.cartCount = safe;
    wx.setStorageSync('cart_count', safe);
    return safe;
  },

  async login() {
    const code = await new Promise((resolve, reject) => {
      wx.login({
        success: (res) => resolve(res.code),
        fail: (err) => reject(err),
      });
    });
    const res = await authApi.login(code);
    wx.setStorageSync('auth_token', res.token);
    wx.setStorageSync('refresh_token', res.refreshToken);
    wx.setStorageSync('user_info', res.user);
    this.globalData.user = res.user;
    return res.user;
  },

  async refreshCartCount() {
    if (auth.isLoggedIn()) return this.globalData.cartCount;
    const local = wx.getStorageSync('cart');
    const count = Array.isArray(local) ? local.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0) : 0;
    return this.setCartCount(count);
  },

  async logout() {
    auth.clearSession();
    this.globalData.user = null;
    this.setCartCount(0);
    return { ok: true };
  },
});
