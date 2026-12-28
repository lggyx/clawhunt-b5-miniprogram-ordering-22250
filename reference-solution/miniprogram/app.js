const auth = require('./utils/auth.js');
const authApi = require('./api/auth.js');
const cartApi = require('./api/cart.js');

function normalizeLocalCart(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const map = new Map();
  for (const entry of list) {
    if (!entry || typeof entry.item_id !== 'string' || !entry.item_id) continue;
    const quantity = Number(entry.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) continue;
    map.set(entry.item_id, (map.get(entry.item_id) || 0) + quantity);
  }
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([item_id, quantity]) => ({ item_id, quantity }));
}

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
    auth.setSession({ token: res.token, refreshToken: res.refreshToken, user: res.user });
    this.globalData.user = res.user;

    const local = normalizeLocalCart(wx.getStorageSync('cart'));
    let cartCount = 0;
    if (local.length > 0) {
      const merged = await cartApi.mergeCart(local);
      wx.removeStorageSync('cart');
      cartCount = merged.total_count || 0;
    } else {
      const cart = await cartApi.getCart();
      cartCount = cart.total_count || 0;
    }
    this.setCartCount(cartCount);
    return res.user;
  },

  async refreshCartCount() {
    if (!auth.isLoggedIn()) {
      const local = normalizeLocalCart(wx.getStorageSync('cart'));
      const count = local.reduce((sum, it) => sum + it.quantity, 0);
      return this.setCartCount(count);
    }
    const cart = await cartApi.getCart();
    return this.setCartCount(cart.total_count || 0);
  },

  async logout() {
    const refreshToken = auth.getRefreshToken();
    try {
      if (refreshToken) await authApi.logout(refreshToken);
    } catch (e) {
      // 退出登录的网络错误不阻塞本地会话清理
    }
    auth.clearSession();
    wx.removeStorageSync('cart_count');
    this.globalData.user = null;
    this.globalData.cartCount = 0;
    return { ok: true };
  },
});
