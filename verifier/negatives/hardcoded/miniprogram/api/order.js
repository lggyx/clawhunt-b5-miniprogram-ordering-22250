const request = require('../utils/request.js');
module.exports = {
  createOrder: (note, key) => request.post('/api/orders', { note: note || '' }, { header: { 'Idempotency-Key': key } }),
  listOrders: (params) => request.get('/api/orders', params || {}),
  getOrder: (id) => request.get('/api/orders/' + id),
  payOrder: (id) => request.post('/api/orders/' + id + '/pay', {}),
  prepareOrder: (id) => request.post('/api/orders/' + id + '/prepare', {}),
  readyOrder: (id) => request.post('/api/orders/' + id + '/ready', {}),
  completeOrder: (id) => request.post('/api/orders/' + id + '/complete', {}),
  cancelOrder: (id) => request.post('/api/orders/' + id + '/cancel', {}),
};
