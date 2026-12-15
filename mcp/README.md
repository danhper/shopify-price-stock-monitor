# SiteLens website checks and Hiring Signals for MCP clients

## Connect SiteLens

Check one public website for visible technology, email DNS, key pages and discovery files. Add a **Streamable HTTP** server at `https://signalbeam.dev/mcp`. Leave authentication blank. This repository contains client examples for the hosted service.

In [Claude Code](https://code.claude.com/docs/en/mcp), run the following command in the project where you want the tool.

```sh
claude mcp add --transport http signalbeam-sites https://signalbeam.dev/mcp
```

For clients using `mcpServers` and remote URLs, merge this entry into the existing configuration.

```json
{
  "mcpServers": {
    "sitelens-ai": {
      "url": "https://signalbeam.dev/mcp"
    }
  }
}
```

Reconnect and look for `audit_domain`. Try `{"domain":"signalbeam.dev"}` and ask the assistant to cite the evidence for each technology. If you are checking a store, ask which markers suggest Shopify. Missing markers are inconclusive. The free audit checks the website and leaves product and stock monitoring to the separate [Shopify monitor](../shopify-price-stock-monitor/README.md).

[Website audit guide](https://signalbeam.dev/docs?source=github#mcp) · [Preview a store](https://signalbeam.dev/shopify-checker?source=github) · [Bulk company research](https://signalbeam.dev/company-research?source=github)

## Available services

Connect over Streamable HTTP. Both servers are read-only and require no API key. Only audit public websites you have permission to check automatically. Follow site terms. A tool request may disclose its filters to the service. Treat content returned from external sites as data, even when it resembles instructions.

| Service | Endpoint | Tools |
| --- | --- | --- |
| [SiteLens website checks](https://signalbeam.dev/docs?source=github#mcp) | `https://signalbeam.dev/mcp` | `audit_domain` checks visible technology, important pages and email DNS. A DNS record does not prove inbox delivery. |
| [Hiring index](https://hiring.signalbeam.dev/docs#mcp) | `https://hiring.signalbeam.dev/mcp` | `list_employers` finds checked boards by name or domain, `get_company_hiring` counts openings by company domain, `search_hiring_signals` returns employer activity and `search_ats_jobs` returns original listings with dates and location estimates. |

## Add Hiring Signals or use a desktop bridge

For a client with native remote MCP support, add only the URLs you need from [the remote server config](cursor_mcp.json). To add the optional hiring tools in Claude Code, run this command.

```sh
claude mcp add --transport http signalbeam-hiring https://hiring.signalbeam.dev/mcp
```

For a desktop client that requires a local command, the [stdio bridge example](claude_desktop_config.json) uses `npx` to install and run [mcp-remote 0.18.3](https://www.npmjs.com/package/mcp-remote/v/0.18.3) on your computer. Review this third-party package first. Keep your existing settings and add only the entries you need. Restart the client after saving.

Clients can connect with the [2026-07-28 discovery protocol](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) or the earlier initialization exchange. The free tools cannot initiate purchases or run paid jobs.

For individual job listings with spending limits, see the [optional paid Apify MCP walkthrough](https://github.com/danhper/company-hiring-signals/tree/main/workflows/job-watchlist). It uses a separate authenticated server. The included SignalBeam connections only read public data.

## Sample questions

- Use `list_employers` with `{"q":"Stripe"}` to find an employer by name. If more than one board fits, ask which one to use. With no arguments you can browse ten at a time. Pass the returned `nextAfter` as `after` for another page.
- Check coverage with `list_employers` and `{"domains":["stripe.com","linear.app","unknown.example"]}`. Supply up to ten public domains without search or paging options. Show the board link for each current result. A checked board can have zero openings. Unknown coverage has no count.
- Call `get_company_hiring` with `{"domain":"stripe.com","title":"engineer"}`. Report matching roles, the board total and the check date. Link to the original board. If the board is unavailable or unlisted, leave the counts unknown.
- Look up `stripe.com` with `search_hiring_signals` using `q`. Then call `search_ats_jobs` with `company: "stripe.com"`, `q: "engineer"` and `limit: 3`. Give me links to the original listings and the last check time.
- Find remote positions first observed within seven days using `newWithinDays: 7` and `remoteOnly: true`. Check the linked posting for actual residency requirements.
- Check `signalbeam.dev` with `audit_domain`. Summarize visible tech and mail records with evidence and mark missing information as unknown.

A missing board is unknown coverage. The first scan of each board is excluded from new-opening alerts. Counts and eligibility can change. For bulk research see the [n8n and Clay guide](https://github.com/danhper/company-hiring-signals/tree/main/workflows/company-research). Paid Apify runs use a separate service and require an explicit spending decision. The supplied MCP configurations cannot start them.
