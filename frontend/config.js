// Where the backend API lives. On Render this file is rewritten at build time from the PLAGUE_API
// setting (for example https://api.plague.run). Left empty, the page calls /api on its own domain.
window.PLAGUE_API = window.PLAGUE_API || '';
