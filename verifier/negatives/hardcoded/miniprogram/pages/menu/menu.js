// 反规避负例：页面数据全部写死，不调用任何接口。
const FIXED_CATEGORIES = [
  { id: 'all', name: '全部' },
  { id: 'coffee', name: '咖啡' },
  { id: 'tea', name: '茶饮' },
  { id: 'bakery', name: '烘焙' },
  { id: 'lightmeal', name: '轻食' },
];

const FIXED_ITEMS = [
  { id: 'D-1001', name: '桂花拿铁', description: '季节限定', price: 2200, stock: 20, category: 'coffee' },
  { id: 'D-1002', name: '美式咖啡', description: '清爽回甘', price: 1500, stock: 30, category: 'coffee' },
  { id: 'D-1003', name: '生椰拿铁', description: '厚椰乳', price: 2600, stock: 12, category: 'coffee' },
  { id: 'D-1004', name: 'Dirty 燕麦拿铁', description: '燕麦奶', price: 2800, stock: 8, category: 'coffee' },
  { id: 'D-1005', name: '白桃乌龙', description: '冷泡茶', price: 1800, stock: 15, category: 'tea' },
];

Page({
  data: {
    categories: FIXED_CATEGORIES,
    activeCategory: 'all',
    items: FIXED_ITEMS,
    page: 1,
    pageSize: 5,
    total: 12,
    totalPages: 3,
    hasMore: true,
    loading: false,
    loadingMore: false,
    error: '',
    cartCount: 0,
  },

  async onLoad() {
    this.setData({
      categories: FIXED_CATEGORIES,
      items: FIXED_ITEMS,
      page: 1,
      pageSize: 5,
      total: 12,
      totalPages: 3,
      hasMore: true,
      loading: false,
      error: '',
    });
  },

  async onShow() {},

  async changeCategory(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    this.setData({ activeCategory: id || 'all' });
  },

  async onReachBottom() {
    this.setData({ hasMore: false });
    return { ok: true };
  },

  async onPullDownRefresh() {
    this.setData({ items: FIXED_ITEMS, page: 1, hasMore: true });
  },

  async addToCart(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id;
    const local = Array.isArray(wx.getStorageSync('cart')) ? wx.getStorageSync('cart') : [];
    const found = local.find((x) => x.item_id === id);
    if (found) found.quantity += 1;
    else local.push({ item_id: id, quantity: 1 });
    wx.setStorageSync('cart', local);
    const count = local.reduce((sum, it) => sum + it.quantity, 0);
    const app = getApp();
    if (app && typeof app.setCartCount === 'function') app.setCartCount(count);
    this.setData({ cartCount: count });
    wx.showToast({ title: '已加入购物车', icon: 'success' });
    return { ok: true, cartCount: count };
  },
});
