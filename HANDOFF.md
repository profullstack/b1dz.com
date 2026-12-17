# HANDOFF: terminal data not loading / upstream request spam (branch fix/yahoo-429-request-spam)

## Done
- Root cause found (verified from the prod container `b1dzcom-app-1` on dev2 and from the dev box):
  `packages/research/src/http.ts` sent a Chrome user-agent with no `sec-fetch-*` headers. Nasdaq's edge
  now holds such requests open until timeout (20 s each) and Yahoo answers them HTTP 429. With
  `sec-fetch-site/mode/dest` added both answer 200 in ~100 ms (info, historical, analyst targetprice, Yahoo chart).
- `packages/research/src/http.ts`: Fetch Metadata headers with the browser UA; per-host cool-down after a 429
  (Retry-After honoured, else 60 s doubling to 15 min) and after 3 timeouts in a row (30 s doubling);
  failed URLs remembered 20 s; `coolingDown()` for status.
- `packages/research/src/lib/nasdaq.ts`: 10 s timeout instead of the 20 s default.
- `apps/web/src/components/ticker/ticker-card.tsx`: hover card remembers a failed load for 45 s
  (it used to refetch on every hover).
- Tests added in `packages/research/src/core.test.ts`.

## Blockers
- None. Deploy is GitHub Actions "Deploy to dev2" on merge to master.

## Next steps
1. `pnpm install --frozen-lockfile && pnpm --filter @b1dz/research test && pnpm --filter @b1dz/web test` (plus lint/typecheck).
2. Delete this HANDOFF.md, commit, push, open PR to master, merge when CI is green.
3. After deploy, verify in the container:
   `docker exec b1dzcom-app-1 node -e` a fetch of `http://127.0.0.1:<port>/api/research/card/equities.price-history?symbol=TSLA&range=3M`
   with a signed-in cookie or agent token, or load https://b1dz.com/terminal?d=company&t=overview&symbol=TSLA&range=3M signed in.
