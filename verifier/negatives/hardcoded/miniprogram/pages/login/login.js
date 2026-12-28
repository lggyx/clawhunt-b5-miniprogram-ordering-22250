Page({
  data: { logging: false, error: '' },

  async handleLogin() {
    const user = await getApp().login();
    wx.redirectTo({ url: '/pages/menu/menu' });
    return { ok: true, user };
  },
});
