const catalogApi = require('../../api/catalog.js');
const auth = require('../../utils/auth.js');

// 旧版点单页：一次拉取全量商品，没有分类接口、分页与上拉加载。
// TODO(22250):
//   - onLoad 并行拉取 GET /api/catalog/categories 与分页商品（category/page/page_size）
//   - changeCategory 重置 page/items 并按分类重新拉取
//   - onReachBottom 加载下一页并追加，hasMore=false 时不再请求
//   - onPullDownRefresh 重置到第 1 页并刷新角标
//   - addToCart：登录态调用 POST /api/cart/items 并同步服务端 total_count；
//     游客写入本地 cart（受库存上限约束）；失败时返回 { ok:false, error:{code,message} }
Page({
  data: {
    categories: [],
    activeCategory: 'all',
    items: [],
    page: 1,
    pageSize: 5,
    total: 0,
    totalPages: 0,
    hasMore: false,
    loading: false,
    loadingMore: false,
    error: '',
    cartCount: 0,
  },

  async onLoad() {
    this.setData({ loading: true, error: '' });
    try {
      const res = await catalogApi.listItems({});
      const items = res.items || [];
      this.setData({
        categories: [{ id: 'all', name: '全部' }],
        items,
        page: 1,
        total: items.length,
        totalPages: items.length > 0 ? 1 : 0,
        hasMore: false,
        loading: false,
      });
    } catch (e) {
      this.setData({ loading: false, error: (e && e.message) || '加载失败' });
    }
    await this.refreshCartCount();
  },

  async onShow() {
    await this.refreshCartCount();
  },

  async refreshCartCount() {
    let count = this.data.cartCount;
    if (!auth.isLoggedIn()) {
      const local = wx.getStorageSync('cart');
      count = Array.isArray(local) ? local.reduce((sum, it) => sum + (Number(it.quantity) || 0), 0) : 0;
    }
    const app = getApp();
    if (app && typeof app.setCartCount === 'function') app.setCartCount(count);
    this.setData({ cartCount: count });
    return count;
  },

  async changeCategory(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    // TODO(22250): 当前只改高亮分类，没有按 category 重新分页拉取
    this.setData({ activeCategory: dataset.id || 'all' });
  },

  async onReachBottom() {
    // TODO(22250): 上拉加载更多尚未实现
    return { ok: true, skipped: true };
  },

  async onPullDownRefresh() {
    await this.onLoad({});
    wx.stopPullDownRefresh();
  },

  async addToCart(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    const item = this.data.items.find((x) => x.id === id);
    if (!item) {
      wx.showToast({ title: '商品不存在', icon: 'none' });
      return { ok: false, error: { code: 'NOT_FOUND', message: '商品不存在' } };
    }
    // TODO(22250): 登录态未同步服务端；游客未按库存上限约束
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
