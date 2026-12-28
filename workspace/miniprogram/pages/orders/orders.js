const orderApi = require('../../api/order.js');

// 旧版订单页：只拉一次全量订单，没有分页/筛选/刷新，也没有支付/取消/确认收货动作。
// TODO(22250):
//   - onLoad/onShow：按 status/page/page_size 拉取订单并维护 total/totalPages/hasMore
//   - changeStatus 重置分页；onReachBottom 加载下一页；onPullDownRefresh 刷新第 1 页
//   - payOrder / cancelOrder / confirmOrder：调用对应动作接口并更新列表内订单状态
Page({
  data: {
    orders: [],
    status: 'all',
    page: 1,
    pageSize: 5,
    total: 0,
    totalPages: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: '',
    actingId: '',
  },

  async onLoad(options) {
    const status = (options && options.status) || 'all';
    this.setData({ status, loading: true, error: '' });
    try {
      const res = await orderApi.listOrders({});
      const orders = res.items || [];
      this.setData({ orders, total: orders.length, totalPages: orders.length > 0 ? 1 : 0, hasMore: false, loading: false });
    } catch (e) {
      this.setData({ loading: false, error: (e && e.message) || '加载失败' });
    }
  },

  async onShow() {},

  async changeStatus(e) {
    const status = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.status;
    this.setData({ status: status || 'all' });
  },

  async onReachBottom() {
    return { ok: true, skipped: true };
  },

  async onPullDownRefresh() {
    await this.onLoad({ status: this.data.status });
    wx.stopPullDownRefresh();
  },

  async payOrder() {
    wx.showToast({ title: '支付功能待接入', icon: 'none' });
    return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: '支付功能待接入' } };
  },

  async cancelOrder() {
    wx.showToast({ title: '取消功能待接入', icon: 'none' });
    return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: '取消功能待接入' } };
  },

  async confirmOrder() {
    wx.showToast({ title: '确认收货待接入', icon: 'none' });
    return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: '确认收货待接入' } };
  },
});
