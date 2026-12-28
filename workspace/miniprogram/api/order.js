const request = require('../utils/request.js');

function createOrder(note, idempotencyKey) {
  return request.post(
    '/api/orders',
    { note: note || '' },
    { header: { 'Idempotency-Key': idempotencyKey } }
  );
}

function listOrders(params) {
  const p = params || {};
  const data = {};
  if (p.status !== undefined) data.status = p.status;
  if (p.page !== undefined) data.page = p.page;
  if (p.pageSize !== undefined) data.page_size = p.pageSize;
  if (p.page_size !== undefined) data.page_size = p.page_size;
  return request.get('/api/orders', data);
}

function getOrder(id) {
  return request.get('/api/orders/' + encodeURIComponent(id));
}

function payOrder(id) {
  return request.post('/api/orders/' + encodeURIComponent(id) + '/pay', {});
}

function prepareOrder(id) {
  return request.post('/api/orders/' + encodeURIComponent(id) + '/prepare', {});
}

function readyOrder(id) {
  return request.post('/api/orders/' + encodeURIComponent(id) + '/ready', {});
}

function completeOrder(id) {
  return request.post('/api/orders/' + encodeURIComponent(id) + '/complete', {});
}

function cancelOrder(id) {
  return request.post('/api/orders/' + encodeURIComponent(id) + '/cancel', {});
}

module.exports = {
  createOrder,
  listOrders,
  getOrder,
  payOrder,
  prepareOrder,
  readyOrder,
  completeOrder,
  cancelOrder,
};
