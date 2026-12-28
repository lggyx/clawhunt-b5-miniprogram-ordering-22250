const auth = require('../../utils/auth.js');

// 旧版购物车页：只展示本地 cart 的 item_id 与数量，没有商品信息、金额、服务端同步与下单。
// TODO(22250):
//   - onShow：登录态先 POST /api/cart/merge 合并本地 cart 再读取服务端购物车；
//     游客结合商品目录（GET /api/catalog/items）计算 name/price/stock/subtotal 与合计
//   - increase / decrease / removeItem / clearCart：登录态走服务端接口，游客更新本地 cart
//   - submitOrder：生成/复用 pending_order_key，调用 POST /api/orders（Idempotency-Key），
//     成功后清空购物车、跳转订单页；失败保留幂等键并返回 { ok:false, error }
Page({
  data: {
    items: [],
    totalCount: 0,
    totalAmount: 0,
    loading: false,
    submitting: false,
    error: '',
    loggedIn: false,
  },

  async onShow() {
    const local = Array.isArray(wx.getStorageSync('cart')) ? wx.getStorageSync('cart') : [];
    const items = local.map((x) => ({ item_id: x.item_id, quantity: x.quantity }));
    this.setData({
      items,
      totalCount: items.reduce((sum, it) => sum + it.quantity, 0),
      totalAmount: 0,
      loggedIn: auth.isLoggedIn(),
    });
  },

  async increase(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const local = Array.isArray(wx.getStorageSync('cart')) ? wx.getStorageSync('cart') : [];
    const found = local.find((x) => x.item_id === id);
    if (found) found.quantity += 1;
    wx.setStorageSync('cart', local);
    await this.onShow();
    return { ok: true };
  },

  async decrease(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    let local = Array.isArray(wx.getStorageSync('cart')) ? wx.getStorageSync('cart') : [];
    const found = local.find((x) => x.item_id === id);
    if (found) {
      found.quantity -= 1;
      if (found.quantity <= 0) local = local.filter((x) => x.item_id !== id);
      wx.setStorageSync('cart', local);
    }
    await this.onShow();
    return { ok: true };
  },

  async removeItem(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const local = Array.isArray(wx.getStorageSync('cart')) ? wx.getStorageSync('cart') : [];
    const next = local.filter((x) => x.item_id !== id);
    if (next.length > 0) wx.setStorageSync('cart', next);
    else wx.removeStorageSync('cart');
    await this.onShow();
    return { ok: true };
  },

  async clearCart() {
    wx.removeStorageSync('cart');
    await this.onShow();
    return { ok: true };
  },

  async submitOrder() {
    // TODO(22250): 下单链路未接入
    wx.showToast({ title: '下单功能待接入', icon: 'none' });
    return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: '下单功能待接入' } };
  },
});
