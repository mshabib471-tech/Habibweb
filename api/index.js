let app = null;
let loadError = null;
try {
  app = require('../server.js');
} catch (err) {
  loadError = err;
  console.error('[API Bootstrap Error]:', err);
}

module.exports = (req, res) => {
  if (loadError || typeof app !== 'function') {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({
      success: false,
      error: 'API server failed to initialize: ' + (loadError ? loadError.message : 'Invalid handler')
    }));
  }
  return app(req, res);
};
