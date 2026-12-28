// 旧版登录页：直接调用 app.login 后跳转点单页。
// TODO(22250): 登录成功后应由 app.login 合并本地购物车并同步角标。
Page({
  data: {
    logging: false,
    error: '',
  },

  async handleLogin() {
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
});
