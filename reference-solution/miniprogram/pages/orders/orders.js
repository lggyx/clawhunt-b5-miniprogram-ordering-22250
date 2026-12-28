const orderApi = require('../../api/order.js');

const PAGE_SIZE = 5;

Page({
  data: {
    orders: [],
    status: 'all',
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    totalPages: 0,
    hasMore: true,
    loading: false,
    loadingMore: false,
    error: '',
    actingId: '',
  },

  async onLoad(options) {
    const status =
      options && typeof options.status === 'string' && options.status ? options.status : 'all';
    this.setData({ status });
    await this.loadFirstPage();
  },

  async onShow() {
    await this.loadFirstPage();
  },

  async loadFirstPage() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await orderApi.listOrders({
        status: this.data.status,
        page: 1,
        pageSize: this.data.pageSize,
      });
      const totalPages = res.total_pages || 0;
      const page = res.page || 1;
      this.setData({
        orders: res.items || [],
        page,
        total: res.total || 0,
        totalPages,
        hasMore: page < totalPages,
        loading: false,
        error: '',
      });
      return { ok: true };
    } catch (e) {
      this.setData({ loading: false, error: (e && e.message) || '加载订单失败' });
      return { ok: false, error: e };
    }
  },

  async changeStatus(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const status = dataset.status || 'all';
    this.setData({ status, page: 1, orders: [], total: 0, totalPages: 0, hasMore: true, error: '' });
    return this.loadFirstPage();
  },

  async onReachBottom() {
    if (!this.data.hasMore || this.data.loading || this.data.loadingMore) {
      return { ok: true, skipped: true };
    }
    const nextPage = this.data.page + 1;
    this.setData({ loadingMore: true, error: '' });
    try {
      const res = await orderApi.listOrders({
        status: this.data.status,
        page: nextPage,
        pageSize: this.data.pageSize,
      });
      const orders = this.data.orders.concat(res.items || []);
      const totalPages = res.total_pages || 0;
      const page = res.page || nextPage;
      this.setData({
        orders,
        page,
        total: res.total || 0,
        totalPages,
        hasMore: page < totalPages,
        loadingMore: false,
        error: '',
      });
      return { ok: true, added: (res.items || []).length };
    } catch (e) {
      this.setData({ loadingMore: false, error: (e && e.message) || '加载更多失败' });
      return { ok: false, error: e };
    }
  },

  async onPullDownRefresh() {
    try {
      await this.loadFirstPage();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async payOrder(e) {
    return this.runAction(e, orderApi.payOrder);
  },

  async cancelOrder(e) {
    return this.runAction(e, orderApi.cancelOrder);
  },

  async confirmOrder(e) {
    return this.runAction(e, orderApi.completeOrder);
  },

  async runAction(e, actionFn) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    if (!id) return { ok: false, error: { code: 'NOT_FOUND', message: '缺少订单号' } };
    this.setData({ actingId: id, error: '' });
    try {
      const res = await actionFn(id);
      const order = res && res.item ? res.item : res;
      const orders = this.data.orders.map((o) => (o.id === order.id ? order : o));
      this.setData({ orders, actingId: '', error: '' });
      wx.showToast({ title: '操作成功', icon: 'success' });
      return { ok: true, order };
    } catch (err) {
      const message = (err && err.message) || '操作失败';
      this.setData({ actingId: '', error: message });
      wx.showToast({ title: message, icon: 'none' });
      return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
    }
  },
});
