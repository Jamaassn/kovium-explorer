# Kovium Explorer

Responsive, read-only blockchain explorer for Kovium.

Displays live network metrics and recent blocks, supports block lookup by height or hash, and exposes current unspent outputs for Kovium addresses. Data is retrieved client-side through the JSON-RPC endpoint configured as `NODE_URL` in `app.js`; the network overview refreshes every 45 seconds.

Built with HTML, CSS, and vanilla JavaScript. No build step or runtime dependencies.

[Kovium Core](https://github.com/Jamaassn/kovium-core)
