const request = require('../utils/request.js');
module.exports = {
  getCart: () => request.get('/api/cart'),
  addItem: (itemId, quantity) => request.post('/api/cart/items', { item_id: itemId, quantity: quantity || 1 }),
  updateItem: (itemId, quantity) => request.patch('/api/cart/items/' + itemId, { quantity }),
  removeItem: (itemId) => request.del('/api/cart/items/' + itemId),
  clearCart: () => request.del('/api/cart'),
  mergeCart: (items) => request.post('/api/cart/merge', { items }),
};
