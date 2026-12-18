// Wrangler 3 in Pages Git builds cannot parse JSON import attributes.
// This keeps Node and both Workers bundlers on the same card data.
module.exports = require('./catalog.json');
