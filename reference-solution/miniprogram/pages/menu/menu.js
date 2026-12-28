const catalogApi = require('../../api/catalog.js');
const cartApi = require('../../api/cart.js');
const auth = require('../../utils/auth.js');

const PAGE_SIZE = 5;

function normalizeLocalCart(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const map = new Map();
  for (const entry of list) {
    if (!entry || typeof entry.item_id !== 'string' || !entry.item_id) continue;
    const quantity = Number(entry.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) continue;
    map.set(entry.item_id, (map.get(entry.item_id) || 0) + quantity);
  }
  return Array.from(map.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([item_id, quantity]) => ({ item_id, quantity }));
}

Page({
  data: {
    categories: [],
    activeCategory: 'all',
    items: [],
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    totalPages: 0,
    hasMore: true,
    loading: false,
    loadingMore: false,
    error: '',
    cartCount: 0,
  },

  async onLoad(options) {
    const category =
      options && typeof options.category === 'string' && options.category ? options.category : 'all';
    this.setData({ activeCategory: category });
    await this.loadFirstPage();
    await this.refreshCartCount();
  },

  async onShow() {
    await this.refreshCartCount();
  },

  async refreshCartCount() {
    try {
      const app = getApp();
      if (!app || typeof app.refreshCartCount !== 'function') return this.data.cartCount;
      const count = await app.refreshCartCount();
      this.setData({ cartCount: count });
      return count;
    } catch (e) {
      return this.data.cartCount;
    }
  },

  async loadFirstPage() {
    this.setData({ loading: true, error: '' });
    try {
      const [catRes, listRes] = await Promise.all([
        catalogApi.listCategories(),
        catalogApi.listItems({ category: this.data.activeCategory, page: 1, pageSize: PAGE_SIZE }),
      ]);
      const categories = [{ id: 'all', name: '全部' }].concat(
        (catRes && Array.isArray(catRes.items) ? catRes.items : []).map((c) => ({ id: c.id, name: c.name }))
      );
      const totalPages = listRes.total_pages || 0;
      const page = listRes.page || 1;
      this.setData({
        categories,
        items: listRes.items || [],
        page,
        pageSize: listRes.page_size || PAGE_SIZE,
        total: listRes.total || 0,
        totalPages,
        hasMore: page < totalPages,
        loading: false,
        error: '',
      });
      return { ok: true };
    } catch (e) {
      this.setData({ loading: false, error: (e && e.message) || '加载失败' });
      return { ok: false, error: e };
    }
  },

  async changeCategory(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id || 'all';
    this.setData({ activeCategory: id, page: 1, items: [], total: 0, totalPages: 0, hasMore: true, error: '' });
    return this.loadFirstPage();
  },

  async onReachBottom() {
    if (!this.data.hasMore || this.data.loading || this.data.loadingMore) {
      return { ok: true, skipped: true };
    }
    const nextPage = this.data.page + 1;
    this.setData({ loadingMore: true, error: '' });
    try {
      const res = await catalogApi.listItems({
        category: this.data.activeCategory,
        page: nextPage,
        pageSize: this.data.pageSize,
      });
      const items = this.data.items.concat(res.items || []);
      const totalPages = res.total_pages || 0;
      const page = res.page || nextPage;
      this.setData({
        items,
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
    this.setData({ page: 1, items: [], total: 0, totalPages: 0, hasMore: true, error: '' });
    try {
      await this.loadFirstPage();
      await this.refreshCartCount();
    } finally {
      wx.stopPullDownRefresh();
    }
  },

  async addToCart(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    const item = this.data.items.find((x) => x.id === id);
    if (!item) {
      wx.showToast({ title: '商品不存在', icon: 'none' });
      return { ok: false, error: { code: 'NOT_FOUND', message: '商品不存在' } };
    }
    if (item.stock <= 0) {
      wx.showToast({ title: '已售罄', icon: 'none' });
      return { ok: false, error: { code: 'OUT_OF_STOCK', message: '已售罄' } };
    }

    if (auth.isLoggedIn()) {
      try {
        const cart = await cartApi.addItem(id, 1);
        const count = cart.total_count || 0;
        const app = getApp();
        if (app && typeof app.setCartCount === 'function') app.setCartCount(count);
        this.setData({ cartCount: count, error: '' });
        wx.showToast({ title: '已加入购物车', icon: 'success' });
        return { ok: true, cartCount: count };
      } catch (err) {
        const message = (err && err.message) || '加入购物车失败';
        this.setData({ error: message });
        wx.showToast({ title: message, icon: 'none' });
        return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
      }
    }

    const local = normalizeLocalCart(wx.getStorageSync('cart'));
    const found = local.find((x) => x.item_id === id);
    if (found) {
      if (found.quantity + 1 > item.stock) {
        wx.showToast({ title: '库存不足', icon: 'none' });
        return { ok: false, error: { code: 'OUT_OF_STOCK', message: '库存不足' } };
      }
      found.quantity += 1;
    } else {
      local.push({ item_id: id, quantity: 1 });
    }
    local.sort((a, b) => (a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0));
    wx.setStorageSync('cart', local);
    const count = local.reduce((sum, x) => sum + x.quantity, 0);
    const app = getApp();
    if (app && typeof app.setCartCount === 'function') app.setCartCount(count);
    this.setData({ cartCount: count, error: '' });
    wx.showToast({ title: '已加入购物车', icon: 'success' });
    return { ok: true, cartCount: count };
  },
});
