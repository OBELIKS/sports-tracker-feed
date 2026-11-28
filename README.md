# sports-tracker-feed

Collects sport calendars, race schedules and results from public pages into static JSON, served by GitHub Pages.
It feeds a personal Android app (SportsTracker). Phase 1: FIS World Cup alpine skiing and ski jumping, season 2026/27.

Data: FIS, fis-ski.com. Personal, non-commercial use only. The collector uses public pages with a normal request,
one request at a time, at least 500 ms apart, and an identifying User-Agent.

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

MIT, see `LICENSE`. The data itself belongs to its source.
