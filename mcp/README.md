# MCP Server Configs & Quick-Start Guide

Connect Claude, Cursor, Windsurf, or n8n AI Agents to our **zero-auth Cloudflare Streamable-HTTP MCP servers** (free instant single lookups) and our **Apify Pay-Per-Event Actors** (bulk Shopify catalog exports, domain enrichment, and ATS job scraping).

## 1. Free Zero-Auth Remote MCP Servers & Web Tools

No API keys or sign-up required — both servers implement Streamable HTTP MCP (`2025-03-26` / `2025-06-18`).

| Service | Live Web Tool | Streamable-HTTP MCP Endpoint | Exposed MCP Tools |
| --- | --- | --- | --- |
| **SiteLens AI** | [sitelens-ai.daniel-191.workers.dev](https://sitelens-ai.daniel-191.workers.dev) | `https://sitelens-ai.daniel-191.workers.dev/mcp` | `audit_domain` — Live AI/GEO readiness score (`llms.txt`, `robots.txt` AI crawlers, `sitemap.xml`, JSON-LD), DNS/email deliverability (MX, SPF, DMARC), 85+ tech signatures, and public contacts |
| **Hiring Signals** | [hiring-signals.daniel-191.workers.dev](https://hiring-signals.daniel-191.workers.dev) | `https://hiring-signals.daniel-191.workers.dev/mcp` | `search_hiring_signals` — Find B2B companies hiring for specific tech stacks/departments without knowing ATS slugs<br>`search_ats_jobs` — Search live Greenhouse, Ashby, and Lever roles by keyword, remote scope, seniority, and USD salary |

### Additional Free SiteLens Web Checkers
- Shopify Store & App Checker: [sitelens-ai.daniel-191.workers.dev/shopify-checker](https://sitelens-ai.daniel-191.workers.dev/shopify-checker)
- DMARC & Email Deliverability Checker: [sitelens-ai.daniel-191.workers.dev/dmarc-checker](https://sitelens-ai.daniel-191.workers.dev/dmarc-checker)

---

## 2. Bulk Data Extraction: All 7 Public Apify Store Listings

When your agent or workflow needs bulk enrichment, full catalog snapshots, or scheduled monitoring, connect the Apify MCP Server pointing to [`apify.com/danhper`](https://apify.com/danhper):

| # | Listing | Type | Pay-Per-Event Pricing | Best For |
| --- | --- | --- | --- | --- |
| 1 | [`danhper/shopify-store-intelligence`](https://apify.com/danhper/shopify-store-intelligence) | Actor | `$5 / 1k stores` + `$0.80 / 1k products` | Full Shopify store profiles (110+ apps, theme, contacts, pricing analytics) and/or full product/variant catalogs |
| 2 | [`danhper/domain-lead-intelligence`](https://apify.com/danhper/domain-lead-intelligence) | Actor | `$3 / 1k domains` | Bulk B2B enrichment: MX/SPF/DMARC/MTA-STS audit, 117 tech signatures, AI/GEO readiness, and public contacts |
| 3 | [`danhper/ats-remote-jobs-engine`](https://apify.com/danhper/ats-remote-jobs-engine) | Actor | `$2 / 1k jobs` | Direct Greenhouse, Lever, Ashby & SmartRecruiters scraping with USD salary normalization and geo-scope tagging |
| 4 | [`danhper/shopify-products-catalog-export`](https://apify.com/danhper/shopify-products-catalog-export) | Task | `$0.80 / 1k products` | Pre-configured `catalog_only` exporter for daily price, SKU, compare-at discount, and stock monitoring |
| 5 | [`danhper/shopify-app-detector`](https://apify.com/danhper/shopify-app-detector) | Task | `$5 / 1k stores` | Pre-configured `profile_only` detector for 110+ Shopify apps (Klaviyo, Recharge, Yotpo, Gorgias, Attentive) & themes |
| 6 | [`danhper/bulk-dmarc-spf-checker`](https://apify.com/danhper/bulk-dmarc-spf-checker) | Task | `$3 / 1k domains` | Pre-configured bulk MX, SPF, DMARC, MTA-STS, and tech-stack deliverability auditor |
| 7 | [`danhper/greenhouse-ashby-jobs-scraper`](https://apify.com/danhper/greenhouse-ashby-jobs-scraper) | Task | `$2 / 1k jobs` | Pre-configured direct ATS board scraper for Greenhouse, Lever, Ashby, and SmartRecruiters |

---

## 3. Client Setup Guides

### Claude Desktop
Copy [`claude_desktop_config.json`](./claude_desktop_config.json) into your Claude Desktop config file:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`

Replace `apify_api_REPLACE_WITH_YOUR_TOKEN` with your token from [console.apify.com/settings/integrations](https://console.apify.com/settings/integrations) (or remove `apify-danhper` if you only want the two free zero-auth Cloudflare MCP servers), then restart Claude Desktop.

> **Claude Code CLI shortcut:**
> ```bash
> claude mcp add --transport http sitelens-ai https://sitelens-ai.daniel-191.workers.dev/mcp
> claude mcp add --transport http hiring-signals https://hiring-signals.daniel-191.workers.dev/mcp
> ```

### Cursor
Copy [`cursor_mcp.json`](./cursor_mcp.json) to `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` globally), update `APIFY_TOKEN` if using `apify-danhper`, and reload MCP servers in **Settings → MCP**.

### Windsurf
Open `~/.codeium/windsurf/mcp_config.json` and paste:

```json
{
  "mcpServers": {
    "sitelens-ai": {
      "serverUrl": "https://sitelens-ai.daniel-191.workers.dev/mcp"
    },
    "hiring-signals": {
      "serverUrl": "https://hiring-signals.daniel-191.workers.dev/mcp"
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
2. Set **Transport** to `HTTP Streamable` (or `Server Sent Events` fallback if on an older n8n build).
3. Paste `https://sitelens-ai.daniel-191.workers.dev/mcp` or `https://hiring-signals.daniel-191.workers.dev/mcp` with **Authentication: None**.
4. For bulk scheduled pipelines (without an LLM loop), import the ready-made templates in [`../n8n/`](../n8n/).

---

## 4. Example Prompts to Try Immediately

- **SiteLens AI (`audit_domain`):**
  > "Audit `stripe.com` and `linear.app` using `sitelens-ai` — compare their DMARC policy, SPF strictness, `llms.txt` status, and AI crawler permissions."
- **Hiring Signals (`search_hiring_signals` & `search_ats_jobs`):**
  > "Use `hiring-signals` to find SaaS companies actively hiring for `snowflake` or `kubernetes` in `data` or `ai_ml`, then list their open remote roles above $180,000 USD."
- **Bulk Apify (`apify-danhper`):**
  > "Run `danhper/shopify-store-intelligence` in `catalog_only` mode on `https://www.allbirds.com` (`maxProductsPerStore: 25`) and list every discounted SKU."
