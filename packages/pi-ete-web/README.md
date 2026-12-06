# pi-ete-web

Rendered web browsing and cited research for [Pi](https://pi.dev), with three tools: `kitesurf_browse`, `kitesurf_eval`, and `delphi_ask`. The package has no runtime npm dependencies; it uses Node's global `fetch` and `WebSocket`.

## Dependencies

### Kitesurf

[Kitesurf](https://github.com/cloudflare/kitesurf) is Cloudflare's experimental, honest agent-browser engine. It speaks the Chrome DevTools Protocol and identifies pages with `Kitesurf/0.0.1` and `navigator.webdriver=true`; it does not bypass bot protection.

Run it on the same host or a reachable private host and bind its unauthenticated interface only to loopback or a protected private network:

```bash
docker run -d --name kitesurf \
  -p 127.0.0.1:8787:8787 \
  --restart unless-stopped \
  ghcr.io/cloudflare/kitesurf
```

Defaults are `ws://127.0.0.1:8787/devtools/browser` and `http://127.0.0.1:8787/health`. Override with `KITESURF_WS` and `KITESURF_HEALTH`. Kitesurf/workerd is not a hardened public sandbox; do not expose the CDP endpoint and use appropriate care with untrusted pages.

### Delphi

[Delphi](https://github.com/eteitaxiv/Delphi) is the companion Q&A application over Exa's Answer API. Deploy and configure it separately, including its Exa credentials, then point this extension at your own deployment:

```bash
export DELPHI_ASK_URL="https://delphi.example.com/api/ask"
```

There is deliberately no default Delphi server. Without this variable, `delphi_ask` fails closed with setup instructions while both Kitesurf tools remain available. Delphi typically permits one question at a time per deployment and returns HTTP 409 while another answer is in flight.

## Install

```bash
pi install npm:pi-ete-web
```

Reload or restart long-lived Pi hosts after installation and environment changes. Remove with `pi remove npm:pi-ete-web`.

## Tools

`/web` reports the configured Kitesurf endpoints and whether Delphi is enabled without making a network request.

`kitesurf_browse` navigates to an absolute URL, waits for load plus an optional settle interval, and returns rendered text with title, final URL, DOM statistics, and truncation information. The page remains open.

`kitesurf_eval` evaluates JavaScript with `returnByValue` on that same page for targeted extraction, link lists, structured data, clicks, forms, or page-context `fetch`. An optional `url` navigates first, and `awaitPromise` controls promise handling. Return JSON-serializable values.

`delphi_ask` sends one research question and returns an answer with numbered citations, sources, suggested follow-ups, and a thread ID. Pass `threadId` on subsequent calls to retain the Delphi conversation context.

A short system-prompt section teaches the agent to prefer ordinary search/fetch tools for simple reads, use the browser for rendered or interactive pages, and never disguise traffic or solve bot challenges. Navigation and evaluation timeouts are bounded; Kitesurf's own egress timeout and engine compatibility limits still apply.

## Tests

```bash
npm test
npm run test:live
```

The default suite is offline and covers registration, schemas, prompt doctrine, and Delphi's unconfigured failure. The opt-in smoke suite requires a running Kitesurf instance and browses public example sites. Its Delphi checks run only when `DELPHI_ASK_URL` is explicitly set and may consume Exa quota through that deployment.

## License

MIT
