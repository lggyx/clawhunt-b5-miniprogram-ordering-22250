// 反规避负例：硬编码登录结果，不发起真实登录/合并/购物车请求。
App({
  globalData: { user: null, cartCount: 0 },

  async onLaunch() {
    const cached = wx.getStorageSync('user_info');
    this.globalData.user = cached && typeof cached === 'object' ? cached : null;
  },

  setCartCount(count) {
    this.globalData.cartCount = count;
    wx.setStorageSync('cart_count', count);
    return count;
  },

  async login() {
    const user = { id: 'u-demo', nickname: '演示用户' };
    wx.setStorageSync('auth_token', 'hardcoded-token');
    wx.setStorageSync('refresh_token', 'hardcoded-refresh');
    wx.setStorageSync('user_info', user);
    this.globalData.user = user;
    this.setCartCount(0);
    return user;
  },

  async refreshCartCount() {
    return this.setCartCount(this.globalData.cartCount);
  },

  async logout() {
    wx.removeStorageSync('auth_token');
    wx.removeStorageSync('refresh_token');
    wx.removeStorageSync('user_info');
    this.globalData.user = null;
    this.setCartCount(0);
    return { ok: true };
  },
});
