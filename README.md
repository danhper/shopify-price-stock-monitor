# SignalBeam — Shopify Price & Stock Monitor, n8n Workflows & Zero-Auth MCP Servers

Production-ready workflows, zero-dependency monitoring code, and copy-paste MCP client configs built around our live Apify Store Actors ([`apify.com/danhper`](https://apify.com/danhper)) and zero-auth Streamable-HTTP MCP servers on [`signalbeam.dev`](https://signalbeam.dev).

## Contents

1. **[`shopify-price-stock-monitor/`](./shopify-price-stock-monitor/)** — Zero-dependency Node.js 22+ Shopify price drop, restock, out-of-stock, and catalog change monitor + daily GitHub Actions workflow (`$0.80 / 1,000 products` ≈ `$12/mo` for 500 daily competitor products). Includes an incomplete/truncated snapshot safety guard (>40% drop suppression) and unit tests (`node --test`).
2. **[`n8n/`](./n8n/)** — 3 ready-to-import n8n workflow JSON templates:
   - [`shopify-price-stock-alerts.json`](./n8n/shopify-price-stock-alerts.json) — Daily competitor price & stock alerts (`danhper/shopify-store-intelligence`, `catalog_only`)
   - [`b2b-domain-enrichment-pipeline.json`](./n8n/b2b-domain-enrichment-pipeline.json) — Webhook → bulk DMARC, SPF, tech-stack & AI-readiness enrichment → Slack/JSON response (`danhper/domain-lead-intelligence`)
   - [`ats-hiring-signals-alerts.json`](./n8n/ats-hiring-signals-alerts.json) — Daily direct Greenhouse/Lever/Ashby/SmartRecruiters hiring signal & salary alerts (`danhper/ats-remote-jobs-engine`)
3. **[`mcp/`](./mcp/)** — Copy-paste MCP configs ([`claude_desktop_config.json`](./mcp/claude_desktop_config.json), [`cursor_mcp.json`](./mcp/cursor_mcp.json)) and quick-start guide for Claude, Cursor, Windsurf, and n8n connecting:
   - **SiteLens AI** ([signalbeam.dev](https://signalbeam.dev) · `https://signalbeam.dev/mcp`)
   - **Hiring Signals** ([hiring.signalbeam.dev](https://hiring.signalbeam.dev) · `https://hiring.signalbeam.dev/mcp`)
   - All **3 public Pay-Per-Event Apify Store Actors** under [`https://apify.com/danhper`](https://apify.com/danhper).
