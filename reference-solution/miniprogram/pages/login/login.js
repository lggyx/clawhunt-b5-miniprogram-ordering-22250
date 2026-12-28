const auth = require('../../utils/auth.js');

Page({
  data: {
    logging: false,
    error: '',
  },

  async handleLogin() {
    if (this.data.logging) return { ok: false };
    this.setData({ logging: true, error: '' });
    try {
      const user = await getApp().login();
      this.setData({ logging: false });
      wx.redirectTo({ url: '/pages/menu/menu' });
      return { ok: true, user };
    } catch (e) {
      this.setData({ logging: false, error: (e && e.message) || '登录失败' });
      return { ok: false, error: { code: (e && e.code) || 'ERROR', message: (e && e.message) || '登录失败' } };
    }
  },

  async onLoad() {
    if (auth.isLoggedIn()) {
      wx.redirectTo({ url: '/pages/menu/menu' });
    }
  },
});
