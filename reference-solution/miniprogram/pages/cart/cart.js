const catalogApi = require('../../api/catalog.js');
const cartApi = require('../../api/cart.js');
const orderApi = require('../../api/order.js');
const auth = require('../../utils/auth.js');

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

function sortByItemId(items) {
  return items.slice().sort((a, b) => (a.item_id < b.item_id ? -1 : a.item_id > b.item_id ? 1 : 0));
}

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

  applyView(view) {
    const rawItems = view && Array.isArray(view.items) ? view.items : [];
    const items = sortByItemId(
      rawItems.map((it) => ({
        item_id: it.item_id,
        name: it.name,
        price: it.price,
        quantity: it.quantity,
        stock: it.stock,
        subtotal: it.subtotal !== undefined ? it.subtotal : it.price * it.quantity,
      }))
    );
    const totalCount =
      view && view.total_count !== undefined
        ? view.total_count
        : items.reduce((sum, it) => sum + it.quantity, 0);
    const totalAmount =
      view && view.total_amount !== undefined
        ? view.total_amount
        : items.reduce((sum, it) => sum + it.subtotal, 0);
    this.setData({ items, totalCount, totalAmount });
  },

  syncCartCount(count) {
    const app = getApp();
    if (app && typeof app.setCartCount === 'function') app.setCartCount(count);
    else if (app && app.globalData) app.globalData.cartCount = count;
  },

  async onShow() {
    this.setData({ loading: true, error: '', loggedIn: auth.isLoggedIn() });
    try {
      if (auth.isLoggedIn()) {
        const local = normalizeLocalCart(wx.getStorageSync('cart'));
        let view;
        if (local.length > 0) {
          view = await cartApi.mergeCart(local);
          wx.removeStorageSync('cart');
        } else {
          view = await cartApi.getCart();
        }
        this.applyView(view);
        this.syncCartCount(view.total_count || 0);
      } else {
        await this.loadGuestCart();
      }
      this.setData({ loading: false, error: '' });
    } catch (e) {
      this.setData({ loading: false, error: (e && e.message) || '加载购物车失败' });
    }
  },

  async loadGuestCart() {
    const local = normalizeLocalCart(wx.getStorageSync('cart'));
    if (local.length === 0) {
      this.applyView({ items: [], total_count: 0, total_amount: 0 });
      this.syncCartCount(0);
      return;
    }
    const catalog = await catalogApi.listItems({ category: 'all', page: 1, pageSize: 50 });
    const productMap = new Map((catalog.items || []).map((p) => [p.id, p]));
    const items = [];
    for (const entry of local) {
      const product = productMap.get(entry.item_id);
      if (!product) continue;
      items.push({
        item_id: product.id,
        name: product.name,
        price: product.price,
        quantity: entry.quantity,
        stock: product.stock,
        subtotal: product.price * entry.quantity,
      });
    }
    this.applyView({
      items,
      total_count: items.reduce((sum, it) => sum + it.quantity, 0),
      total_amount: items.reduce((sum, it) => sum + it.subtotal, 0),
    });
    this.syncCartCount(this.data.totalCount);
  },

  recomputeGuestFromStorage() {
    const local = normalizeLocalCart(wx.getStorageSync('cart'));
    const productMap = new Map(this.data.items.map((it) => [it.item_id, it]));
    const items = [];
    for (const entry of local) {
      const product = productMap.get(entry.item_id);
      if (!product) continue;
      items.push({
        item_id: product.item_id,
        name: product.name,
        price: product.price,
        quantity: entry.quantity,
        stock: product.stock,
        subtotal: product.price * entry.quantity,
      });
    }
    this.applyView({
      items,
      total_count: items.reduce((sum, it) => sum + it.quantity, 0),
      total_amount: items.reduce((sum, it) => sum + it.subtotal, 0),
    });
    this.syncCartCount(this.data.totalCount);
  },

  async increase(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    const item = this.data.items.find((it) => it.item_id === id);
    if (!item) return { ok: false, error: { code: 'NOT_FOUND', message: '商品不在购物车中' } };
    if (item.quantity + 1 > item.stock) {
      wx.showToast({ title: '库存不足', icon: 'none' });
      return { ok: false, error: { code: 'OUT_OF_STOCK', message: '库存不足' } };
    }
    try {
      if (auth.isLoggedIn()) {
        const view = await cartApi.updateItem(id, item.quantity + 1);
        this.applyView(view);
        this.syncCartCount(view.total_count || 0);
      } else {
        const local = normalizeLocalCart(wx.getStorageSync('cart'));
        const found = local.find((it) => it.item_id === id);
        if (found) found.quantity += 1;
        else local.push({ item_id: id, quantity: 1 });
        wx.setStorageSync('cart', local);
        this.recomputeGuestFromStorage();
      }
      this.setData({ error: '' });
      return { ok: true };
    } catch (err) {
      const message = (err && err.message) || '修改数量失败';
      this.setData({ error: message });
      wx.showToast({ title: message, icon: 'none' });
      return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
    }
  },

  async decrease(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    const item = this.data.items.find((it) => it.item_id === id);
    if (!item) return { ok: false, error: { code: 'NOT_FOUND', message: '商品不在购物车中' } };
    if (item.quantity <= 1) return this.removeItem(e);
    try {
      if (auth.isLoggedIn()) {
        const view = await cartApi.updateItem(id, item.quantity - 1);
        this.applyView(view);
        this.syncCartCount(view.total_count || 0);
      } else {
        const local = normalizeLocalCart(wx.getStorageSync('cart'));
        const found = local.find((it) => it.item_id === id);
        if (found) found.quantity -= 1;
        wx.setStorageSync('cart', local);
        this.recomputeGuestFromStorage();
      }
      this.setData({ error: '' });
      return { ok: true };
    } catch (err) {
      const message = (err && err.message) || '修改数量失败';
      this.setData({ error: message });
      wx.showToast({ title: message, icon: 'none' });
      return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
    }
  },

  async removeItem(e) {
    const dataset = (e && e.currentTarget && e.currentTarget.dataset) || {};
    const id = dataset.id;
    try {
      if (auth.isLoggedIn()) {
        const view = await cartApi.removeItem(id);
        this.applyView(view);
        this.syncCartCount(view.total_count || 0);
      } else {
        const local = normalizeLocalCart(wx.getStorageSync('cart')).filter((it) => it.item_id !== id);
        if (local.length > 0) wx.setStorageSync('cart', local);
        else wx.removeStorageSync('cart');
        this.recomputeGuestFromStorage();
      }
      this.setData({ error: '' });
      return { ok: true };
    } catch (err) {
      const message = (err && err.message) || '删除商品失败';
      this.setData({ error: message });
      wx.showToast({ title: message, icon: 'none' });
      return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
    }
  },

  async clearCart() {
    try {
      if (auth.isLoggedIn()) {
        const view = await cartApi.clearCart();
        this.applyView(view);
        this.syncCartCount(view.total_count || 0);
      } else {
        wx.removeStorageSync('cart');
        this.applyView({ items: [], total_count: 0, total_amount: 0 });
        this.syncCartCount(0);
      }
      this.setData({ error: '' });
      return { ok: true };
    } catch (err) {
      const message = (err && err.message) || '清空购物车失败';
      this.setData({ error: message });
      wx.showToast({ title: message, icon: 'none' });
      return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
    }
  },

  async submitOrder(options) {
    const opts = options || {};
    if (this.data.submitting) {
      return { ok: false, error: { code: 'BUSY', message: '正在提交订单，请稍候' } };
    }
    if (!auth.isLoggedIn()) {
      this.setData({ error: '请先登录' });
      wx.showToast({ title: '请先登录', icon: 'none' });
      wx.navigateTo({ url: '/pages/login/login' });
      return { ok: false, error: { code: 'UNAUTHORIZED', message: '请先登录' } };
    }
    if (!this.data.items.length) {
      this.setData({ error: '购物车为空' });
      return { ok: false, error: { code: 'CART_EMPTY', message: '购物车为空' } };
    }

    let key = wx.getStorageSync('pending_order_key');
    if (typeof key !== 'string' || !key) {
      key = 'ord-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      wx.setStorageSync('pending_order_key', key);
    }

    this.setData({ submitting: true, error: '' });
    try {
      const note = typeof opts.note === 'string' ? opts.note : '';
      const res = await orderApi.createOrder(note, key);
      const order = res && res.order ? res.order : res;
      wx.removeStorageSync('pending_order_key');
      this.applyView({ items: [], total_count: 0, total_amount: 0 });
      this.syncCartCount(0);
      this.setData({ submitting: false, error: '' });
      wx.showToast({ title: '下单成功', icon: 'success' });
      wx.redirectTo({ url: '/pages/orders/orders' });
      return { ok: true, order, idempotent: !!(res && res.idempotent) };
    } catch (err) {
      const message = (err && err.message) || '下单失败';
      this.setData({ submitting: false, error: message });
      wx.showToast({ title: message, icon: 'none' });
      return { ok: false, error: { code: (err && err.code) || 'ERROR', message } };
    }
  },
});
