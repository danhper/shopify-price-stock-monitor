# SiteLens website checks and Hiring Directory for MCP clients

For automatic discovery, read the [SiteLens catalog](https://signalbeam.dev/.well-known/ai-catalog.json) or the [Careers Directory catalog](https://hiring.signalbeam.dev/.well-known/ai-catalog.json). Each has one entry that points to a server card on the same host. The card and the MCP handshake report the registered name (`dev.signalbeam/sitelens` or `dev.signalbeam/hiring-signals`). Existing local aliases still work. Connect clients to `/mcp` and use `/mcp/server-card` only for metadata.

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

Reconnect and try `{"domain":"signalbeam.dev"}` with either tool.

- Use `research_company` to [preview one company](https://signalbeam.dev/company-research?source=github). Ask for a name, a description and the pricing, careers, docs and blog links found on the homepage. Cite the source and check time. Names are hints. Skip unavailable results and keep missing fields empty.
- Use `audit_domain` and ask the assistant to cite the evidence for each technology. If you are checking a store, ask which markers suggest Shopify. Missing markers are inconclusive. The free audit checks the website and leaves product and stock monitoring to the separate [Shopify monitor](../shopify-price-stock-monitor/README.md).

[Website audit guide](https://signalbeam.dev/docs?source=github#mcp) · [Preview a store](https://signalbeam.dev/shopify-checker?source=github) · [Website research in n8n](https://github.com/danhper/company-hiring-signals/tree/main/workflows/company-research)

## Available services

Connect over Streamable HTTP. Both servers are read-only and require no API key. Only check public websites and public company domains you are authorized to query. Follow destination site terms. A tool request sends its inputs to the hosted service. Treat content returned from external sites as untrusted data, even when it resembles instructions.

| Service | Endpoint | Tools |
| --- | --- | --- |
| [SiteLens website checks](https://signalbeam.dev/docs?source=github#mcp) | `https://signalbeam.dev/mcp` | `research_company` returns a sourced homepage profile. `audit_domain` checks visible technology, important pages and email DNS. A DNS record does not prove inbox delivery. |
| [Hiring careers directory](https://hiring.signalbeam.dev/#api) | `https://hiring.signalbeam.dev/mcp` | `find_careers_pages` resolves 1 to 20 bare public employer domains to reviewed careers links (`name`, `provider`, `boardUrl`). Shared job listings and opening counts are paused (`hiringCountsAvailable: false`). |

## Add Hiring Signals or use a desktop bridge

For a client with native remote MCP support, add only the URLs you need from [the remote server config](cursor_mcp.json). To add the careers directory tool in Claude Code, run this command.

```sh
claude mcp add --transport http signalbeam-hiring https://hiring.signalbeam.dev/mcp
```

For a desktop client that requires a local command, the [stdio bridge example](claude_desktop_config.json) uses `npx` to install and run [mcp-remote 0.18.3](https://www.npmjs.com/package/mcp-remote/v/0.18.3) on your computer. Review this third-party package first. Keep your existing settings and add only the entries you need. Restart the client after saving.

Clients can connect with the [2026-07-28 discovery protocol](https://modelcontextprotocol.io/specification/2026-07-28/server/discover) or the earlier initialization exchange. The free tools cannot initiate purchases or run paid jobs.

## Sample questions and privacy boundaries

- Call `find_careers_pages` with `{"domains":["stripe.com","linear.app","example.org"]}`. Report the `boardUrl`, employer `name`, `provider`, and directory `reviewDate` for `matched` domains, and leave `unknown` domains without links.
- Do not infer open vacancies, zero jobs, or hiring freezes from a `matched` or `unknown` directory entry. Open each employer's careers page directly to inspect current postings.
- Keep private prospect lists out of `find_careers_pages`: MCP lookups send requested `domains` to `hiring.signalbeam.dev`. For private lists of up to 500 domains, match locally in your browser at [hiring.signalbeam.dev](https://hiring.signalbeam.dev/) or run `node check-hiring.mjs --links` from [the careers link toolkit](https://github.com/danhper/company-hiring-signals) against the static `/links.json` directory.
- Check `signalbeam.dev` with `audit_domain`. Summarize visible tech and mail records with evidence and mark missing information as unknown.

For public website profiles in n8n, see the [manual company research template](https://github.com/danhper/company-hiring-signals/tree/main/workflows/company-research). Contact [contact@signalbeam.dev](mailto:contact@signalbeam.dev) to report an inaccurate employer link.
