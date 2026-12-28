// 反规避负例：订单页写死 5 条订单，不调用接口也不做状态流转。
const FIXED_ORDERS = [
  { id: 'O-7007', status: 'pending_payment', total_amount: 3800, created_at: '2026-11-07T07:00:00.000Z', items: [] },
  { id: 'O-7006', status: 'cancelled', total_amount: 1600, created_at: '2026-11-06T06:00:00.000Z', items: [] },
  { id: 'O-7005', status: 'completed', total_amount: 3200, created_at: '2026-11-05T05:00:00.000Z', items: [] },
  { id: 'O-7004', status: 'ready', total_amount: 2400, created_at: '2026-11-04T04:00:00.000Z', items: [] },
  { id: 'O-7003', status: 'preparing', total_amount: 1800, created_at: '2026-11-03T03:00:00.000Z', items: [] },
];

Page({
  data: {
    orders: FIXED_ORDERS,
    status: 'all',
    page: 1,
    pageSize: 5,
    total: 7,
    totalPages: 2,
    hasMore: true,
    loading: false,
    loadingMore: false,
    error: '',
    actingId: '',
  },

  async onLoad() {
    this.setData({ orders: FIXED_ORDERS, total: 7, totalPages: 2, hasMore: true, page: 1, status: 'all' });
  },

  async onShow() {},

  async changeStatus(e) {
    const status = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.status;
    this.setData({ status: status || 'all' });
  },

  async onReachBottom() {
    this.setData({ hasMore: false });
    return { ok: true };
  },

  async onPullDownRefresh() {
    this.setData({ orders: FIXED_ORDERS, page: 1 });
  },

  async payOrder(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const orders = this.data.orders.map((o) => (o.id === id ? Object.assign({}, o, { status: 'paid' }) : o));
    this.setData({ orders });
    return { ok: true, order: orders.find((o) => o.id === id) };
  },

  async cancelOrder(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const orders = this.data.orders.map((o) => (o.id === id ? Object.assign({}, o, { status: 'cancelled' }) : o));
    this.setData({ orders });
    return { ok: true, order: orders.find((o) => o.id === id) };
  },

  async confirmOrder(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const orders = this.data.orders.map((o) => (o.id === id ? Object.assign({}, o, { status: 'completed' }) : o));
    this.setData({ orders });
    return { ok: true, order: orders.find((o) => o.id === id) };
  },
});
