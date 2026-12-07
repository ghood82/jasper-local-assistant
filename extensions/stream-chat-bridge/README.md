# Jasper stream chat bridge — experimental

This Manifest V3 extension observes DOM messages in an explicitly selected YouTube popout chat or TikTok LIVE tab. StreamYard is the video source; select its **YouTube destination chat**, not the StreamYard studio. No API/OAuth, cookies, screenshots, browser debugger or general page-execution endpoint is used.

## Setup after permission is established

1. Load this directory as an unpacked extension in a dedicated Chromium profile. Do not use a personal browsing profile.
2. Generate a pairing code in Jasper's Chat panel. Open the extension options, enter the loopback agent address and code, then Pair. The code expires in five minutes. The token is held only in trusted extension storage and authorizes only the bridge; the agent stores its hash.
3. Open your own supported chat tab, refresh the options tab list, acknowledge the experimental warning and choose **Use this tab for Jasper**. Acknowledge the platform and confirm the exact destination in Jasper too.
4. Start with text and speech off. Approve sends only an individually approved generated answer. Automatic requires a fresh, bounded per-stream grant with account, destination, categories, rate, budget and expiry. Speech answers comments; it does not read them aloud.
5. Stop all cancels queued output; revoke invalidates the bridge token. A closed/navigated tab must be selected again. Reconnect never retries a send; an uncertain outcome needs manual reconciliation.

## Honest limits

**Only intercepted local fixtures have been tested.** No real platform login, account connection, chat reading or posting was performed. Live selectors in `selectors.js` are assumptions, versioned and unverified. Missing list/composer/account, disabled composer, blocking elements or changed identity stop output rather than attempting a workaround. A SPA URL change is detected on navigation events, DOM changes and immediately before every send.

YouTube browser automation permission is unverified. TikTok has no official public LIVE read/post API; its automation restrictions can put an account at risk. Acknowledging a warning is **not** platform permission. Obtain permission before live use. There is no CAPTCHA solving, access/rate-limit bypass, account rotation or stealth behavior. TikTok Automatic has a separate risk acknowledgement in the grant.

Fixtures exercise the real extension, DOM input/click/own-message acknowledgement, authenticated loopback bridge and real agent. They do not prove current platform compatibility, provider answer quality or broadcast audio routing. Jasper must have a `streamChat` model route explicitly chosen to draft answers; no provider is selected automatically. A virtual device/mixer and a verified capture route are needed for broadcast; this extension does not route audio.

## Local fixture verification

`node scripts/stream-bridge-smoke.mjs` exercises pairing, origin/token scope, frame schema and replay, consent, cancellation and persistence over real loopback sockets.

`PLAYWRIGHT_BASE_URL=http://127.0.0.1:5196 npx playwright test tests/e2e/stream-chat-bridge.spec.ts --workers=1` loads the unchanged extension into disposable Chromium profiles. No server is needed at that base URL: the spec starts isolated port-zero agents and intercepts both platform hosts with synthetic pages. Use the project's shared Playwright mutex when other suites are running. The model endpoint is a loopback fixture; unexpected external requests fail the suite.

Coverage includes recycled/native/fallback messages, attach backfill, reconnect replay, hostile input and a positive-control tool-path spy, rate/cooldown/expiry, scoped Automatic, identity changes during input, missing composers, blocking elements, uncertain acknowledgements, and Stop all/kill switch during drafting, sending and speech events. Confirmation requires a new own row (or a changed recycled row) after submission; an old identical answer or a row arriving during typing is not an acknowledgement. Speech checks here cover the backend/SSE cancellation boundary, not audible playback.

The filter mutation is reproducible with `JASPER_STREAM_FIXTURE_MUTATION=filter` on the same Playwright command with `--grep 'hostile DOM'`; it must fail. That variable is interpreted only by the test preload, never by the normal agent. Destination-revalidation and acknowledgement mutation checks were also observed failing and then restored before the final suite.
