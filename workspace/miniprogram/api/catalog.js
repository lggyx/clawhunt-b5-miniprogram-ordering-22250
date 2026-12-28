const request = require('../utils/request.js');

function listCategories() {
  return request.get('/api/catalog/categories', undefined, { auth: false, loading: false });
}

function listItems(params) {
  const p = params || {};
  const data = {};
  if (p.category !== undefined) data.category = p.category;
  if (p.page !== undefined) data.page = p.page;
  if (p.pageSize !== undefined) data.page_size = p.pageSize;
  if (p.page_size !== undefined) data.page_size = p.page_size;
  if (p.q !== undefined) data.q = p.q;
  return request.get('/api/catalog/items', data);
}

function getItem(id) {
  return request.get('/api/catalog/items/' + encodeURIComponent(id), undefined, { auth: false, loading: false });
}

module.exports = { listCategories, listItems, getItem };
