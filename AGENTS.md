# Local web previews

Always start or reuse the local web server and analytics API before opening
or sharing a preview. The map and trip planner require same-origin API calls.
Never link to a local HTML file or use a static-only server for a preview.

When `data/bench/preview.yaml` exists, run this from the repository root
for the development preview on port 8772.

```powershell
docker compose -p dsb-bench -f compose.mirror.yaml -f data/bench/preview.yaml up -d --build --no-deps analytics web
```

Otherwise use the preview command in README.md on port 8768. Reload the
analytics worker after changes to mounted server code. Verify that the
requested page loads and `/api/stations` returns station data. Share the
working HTTP URL for `/map/` or `/map/plan.html` and leave the server running.
