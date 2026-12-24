# @snapreacher/web

The single-page UI: runs, the branch tree, each branch's step timeline with "fork from here", branch diff, and the clone-safety log. snapreacherd serves the built files (`dist/`) on its API port.

```bash
npm run build -w @snapreacher/web           # snapreacherd serves dist/
SNAPREACHER_API=http://127.0.0.1:7780 npm run dev -w @snapreacher/web   # dev server, API proxied
```

From a laptop, `infra/boxd/ui-tunnel.sh` forwards the API port from the Virtax host over SSH.

Recorded request and response bodies are untrusted and are only ever rendered as text.

UI components under `src/components`, `src/styles` and `src/utils` come from the free tier of [BoardUI](https://github.com/BoardUI/boardui) (MIT License), copied in with its CLI. `AGENTS.md` holds BoardUI's design rules.
