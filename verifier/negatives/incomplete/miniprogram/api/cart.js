const request = require('../utils/request.js');

function getCart() {
  return request.get('/api/cart');
}

function addItem(itemId, quantity) {
  return request.post('/api/cart/items', {
    item_id: itemId,
    quantity: quantity === undefined ? 1 : quantity,
  });
}

function updateItem(itemId, quantity) {
  return request.patch('/api/cart/items/' + encodeURIComponent(itemId), { quantity });
}

function removeItem(itemId) {
  return request.del('/api/cart/items/' + encodeURIComponent(itemId));
}

function clearCart() {
  return request.del('/api/cart');
}

function mergeCart(items) {
  return request.post('/api/cart/merge', { items });
}

module.exports = { getCart, addItem, updateItem, removeItem, clearCart, mergeCart };
