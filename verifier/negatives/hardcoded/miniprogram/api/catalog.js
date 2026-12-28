const request = require('../utils/request.js');
module.exports = {
  listCategories: () => request.get('/api/catalog/categories'),
  listItems: (params) => request.get('/api/catalog/items', params || {}),
  getItem: (id) => request.get('/api/catalog/items/' + id),
};
