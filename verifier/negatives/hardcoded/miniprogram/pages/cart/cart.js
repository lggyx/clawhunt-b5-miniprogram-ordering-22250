// 反规避负例：购物车页写死 2 条数据与合计，不读写服务端。
const FIXED_ITEMS = [
  { item_id: 'D-1001', name: '桂花拿铁', price: 2200, quantity: 2, stock: 20, subtotal: 4400 },
  { item_id: 'D-1008', name: '黄油可颂', price: 1200, quantity: 1, stock: 10, subtotal: 1200 },
];

Page({
  data: {
    items: FIXED_ITEMS,
    totalCount: 3,
    totalAmount: 5600,
    loading: false,
    submitting: false,
    error: '',
    loggedIn: false,
  },

  async onShow() {
    this.setData({ items: FIXED_ITEMS, totalCount: 3, totalAmount: 5600 });
  },

  async increase() {
    this.setData({ totalCount: 4, totalAmount: 6800 });
    return { ok: true };
  },

  async decrease() {
    return { ok: true };
  },

  async removeItem() {
    return { ok: true };
  },

  async clearCart() {
    this.setData({ items: [], totalCount: 0, totalAmount: 0 });
    return { ok: true };
  },

  async submitOrder() {
    const order = { id: 'O-9999', status: 'pending_payment', total_count: 3, total_amount: 5600, note: '', items: [] };
    wx.showToast({ title: '下单成功', icon: 'success' });
    return { ok: true, order, idempotent: false };
  },
});
