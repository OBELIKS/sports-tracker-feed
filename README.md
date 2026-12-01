# sports-tracker-feed

Collects sport calendars, race schedules and results from public pages into static JSON, served by GitHub Pages.
It feeds a personal Android app (SportsTracker). Phase 1: FIS World Cup alpine skiing and ski jumping, season 2026/27. Phase 2: Formula 1 (sessions and results).

Data sources (personal, non-commercial use only):
- Winter sports: FIS, fis-ski.com (public pages, one request at a time, at least 500 ms apart, identifying User-Agent).
- Formula 1: [Jolpica-F1 API](https://github.com/jolpica/jolpica-f1) (Ergast-compatible), at most one request every 2 s.
  Jolpica data is licensed [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/); the F1 data in
  `docs/` is shared under the same license.

## Output

Served from `https://obeliks.github.io/sports-tracker-feed/`:

- `v1/calendar.json` - all sports, all events with their races (schema version 1)
- `v1/events/<eventId>.json` - one event with results / start lists per race
- `v1/status.json` - last run: time, request count, errors

## Run locally

```
npm ci
npm test
npm run build      # writes docs/
```

A GitHub Actions workflow (`.github/workflows/feed.yml`) runs the build every 15 minutes and commits `docs/`
when something changed. Runs are incremental: only events near today are refetched, the rest comes from the previous output.

## License

Code: MIT, see `LICENSE`. The data itself belongs to its source (F1 data: CC BY-NC-SA 4.0, see above).
