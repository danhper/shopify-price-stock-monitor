# MCP Server Configs & Quick-Start Guide

Connect Claude, Cursor, Windsurf, or n8n AI Agents to our **zero-auth Streamable-HTTP MCP servers** on [`signalbeam.dev`](https://signalbeam.dev) (free instant lookups) and our **Apify Pay-Per-Event Actors** (bulk Shopify catalog exports, domain enrichment, and ATS job scraping).

## 1. Free Zero-Auth Remote MCP Servers & Web Tools

No API keys or sign-up required — both servers implement Streamable HTTP MCP (`2025-03-26` / `2025-06-18`).

| Service | Live Web Tool | Streamable-HTTP MCP Endpoint | Exposed MCP Tools |
| --- | --- | --- | --- |
| **SiteLens AI** | [signalbeam.dev](https://signalbeam.dev) | `https://signalbeam.dev/mcp` | `audit_domain` — Live AI/GEO readiness score (`llms.txt`, `robots.txt` AI crawlers, `sitemap.xml`, JSON-LD), DNS/email deliverability (MX, SPF, DMARC), 88 tech signatures, and public contacts |
| **Hiring Signals** | [hiring.signalbeam.dev](https://hiring.signalbeam.dev) | `https://hiring.signalbeam.dev/mcp` | `search_hiring_signals` — Find B2B companies hiring for specific tech stacks/departments across hundreds of live ATS boards<br>`search_ats_jobs` — Search live Greenhouse, Ashby, and Lever roles by keyword, remote scope, seniority, and USD salary |

### Additional Free SiteLens Web Checkers
- Shopify Store & App Checker: [signalbeam.dev/shopify-checker](https://signalbeam.dev/shopify-checker)
- DMARC & Email Deliverability Checker: [signalbeam.dev/dmarc-checker](https://signalbeam.dev/dmarc-checker)
- `llms.txt` & AI Crawler Validator: [signalbeam.dev/llms-txt-validator](https://signalbeam.dev/llms-txt-validator)
- Website Tech Stack Detector: [signalbeam.dev/tech-stack](https://signalbeam.dev/tech-stack)

---

## 2. Bulk Data Extraction: Public Pay-Per-Event Apify Actors

When your agent or workflow needs bulk enrichment, full SKU catalog snapshots, or scheduled monitoring, connect the Apify MCP Server pointing to [`apify.com/danhper`](https://apify.com/danhper):

| # | Listing | Type | Pay-Per-Event Pricing | Best For |
| --- | --- | --- | --- | --- |
| 1 | [`danhper/shopify-store-intelligence`](https://apify.com/danhper/shopify-store-intelligence) | Actor | `$0.80 / 1k products` (`catalog_only`) · `$5 / 1k stores` (`profile_only`) | Full Shopify product/variant SKU catalogs (price, compare-at discount, stock) and/or store profiles (110 Shopify apps, theme, public contacts, pricing analytics) |
| 2 | [`danhper/domain-lead-intelligence`](https://apify.com/danhper/domain-lead-intelligence) | Actor | `$3 / 1k domains` | Bulk B2B domain enrichment: MX/SPF/DMARC/MTA-STS audit, 117 tech signatures, AI/GEO readiness, and public contacts |
| 3 | [`danhper/ats-remote-jobs-engine`](https://apify.com/danhper/ats-remote-jobs-engine) | Actor | `$2 / 1k jobs` | Direct Greenhouse, Lever, Ashby & SmartRecruiters scraping with USD salary normalization and geo-scope tagging |
| 4 | [Shopify Products & Variant SKU Exporter](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-products-catalog-export) | Task | `$0.80 / 1k products` | Pre-configured `catalog_only` exporter for daily price, SKU, compare-at discount, and stock monitoring |
| 5 | [Shopify 110-App & Theme Detector](https://apify.com/danhper/shopify-store-intelligence/examples/shopify-app-detector) | Task | `$5 / 1k stores` | Pre-configured `profile_only` detector for 110 Shopify apps (Klaviyo, Recharge, Yotpo, Gorgias, Attentive) & themes |
| 6 | [Bulk DMARC, SPF & MX Auditor](https://apify.com/danhper/domain-lead-intelligence/examples/bulk-dmarc-spf-checker) | Task | `$3 / 1k domains` | Pre-configured bulk MX, SPF, DMARC, MTA-STS, and tech-stack deliverability auditor |
| 7 | [Greenhouse, Lever & Ashby Scraper](https://apify.com/danhper/ats-remote-jobs-engine/examples/greenhouse-ashby-jobs-scraper) | Task | `$2 / 1k jobs` | Pre-configured direct ATS board scraper for Greenhouse, Lever, Ashby, and SmartRecruiters |

---

## 3. Client Setup Guides

### Claude Desktop / Claude Code
Copy [`claude_desktop_config.json`](./claude_desktop_config.json) into your Claude Desktop config file, or run:

```bash
claude mcp add --transport http sitelens-ai https://signalbeam.dev/mcp
claude mcp add --transport http hiring-signals https://hiring.signalbeam.dev/mcp
```

### Cursor
Copy [`cursor_mcp.json`](./cursor_mcp.json) to `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` globally), update `APIFY_TOKEN` if using `apify-danhper`, and reload MCP servers in **Settings → MCP**.

### Windsurf
Open `~/.codeium/windsurf/mcp_config.json` and paste:

```json
{
  "mcpServers": {
    "sitelens-ai": {
      "serverUrl": "https://signalbeam.dev/mcp"
    },
    "hiring-signals": {
      "serverUrl": "https://hiring.signalbeam.dev/mcp"
    },
    "apify-danhper": {
      "serverUrl": "https://mcp.apify.com/?actors=danhper/shopify-store-intelligence,danhper/domain-lead-intelligence,danhper/ats-remote-jobs-engine",
      "headers": {
        "Authorization": "Bearer apify_api_REPLACE_WITH_YOUR_TOKEN"
      }
    }
  }
}
```

### n8n (AI Agent MCP Client Tool)
1. In an n8n **AI Agent** workflow, add an **MCP Client Tool** node.
2. Set **Transport** to `HTTP Streamable`.
3. Paste `https://signalbeam.dev/mcp` or `https://hiring.signalbeam.dev/mcp` with **Authentication: None**.
4. For bulk scheduled pipelines (without an LLM loop), import the ready-made templates in [`../n8n/`](../n8n/).
