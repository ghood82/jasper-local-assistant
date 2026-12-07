# JASPER Full Regression Test Plan

## Purpose

Use this checklist after any Jasper change that touches wake behavior, local-agent actions, dashboard controls, memory storage, tasks, reminders, meetings, camera, search, image generation, or audio. The goal is to prove the app works as a local command center, not just that it builds.

## Test Environment

- Project: repo root checkout.
- Dashboard URL: `http://127.0.0.1:3000/`
- Local agent URL: `http://127.0.0.1:8787`
- Required for core voice/wake: `GEMINI_API_KEY`
- Required for local computer actions, memory, todos, reminders, meetings, morning briefing cache: `npm run agent`
- Required for OpenAI contest features: `OPENAI_API_KEY`
- Google Calendar developer UI sync only: `GOOGLE_CLIENT_ID` plus `JASPER_EXPOSE_CLIENT_OAUTH_CONFIG=1` under `npm run dev`; disabled in all artifact builds.
- Optional: `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID`

## Preflight Checks

1. Install/runtime
   - Command: `npm install`
   - Expected: dependencies install without errors.

2. Static build
   - Command: `npm run build`
   - Expected: Vite build succeeds.
   - Acceptable warning: Vite chunk-size warning.

3. Autonomy safety smoke
   - Command: `npm run test:autonomy`
   - Expected: `Autonomy smoke checks passed.`

4. Local agent syntax
   - Command: `node --check server/localAgent.mjs`
   - Expected: no syntax errors.

5. Storage hydration
   - Command: `ls -lO "$HOME/Documents/JASPER/.jasper/"*.json`
   - Expected: no required JSON index shows `dataless`.
   - Critical indexes: `todos.json`, `reminders.json`, `meetings.json`, `morning-briefings.json`, `conversations.json`.
   - If any show `dataless`, download the file from iCloud/Finder before testing that feature.

## Service Startup

1. Start local agent
   - Command: `npm run agent`
   - Expected: `JASPER Local Agent listening on http://127.0.0.1:8787`

2. Start dashboard
   - Command: `npm run dev -- --host 127.0.0.1 --port 3000`
   - Expected: Vite serves `http://127.0.0.1:3000/`

3. Health check
   - Command: `curl -sS http://127.0.0.1:8787/health`
   - Expected: JSON with `ok: true`, service `JASPER Local Agent`, capabilities list, allowed apps list.

4. Dashboard check
   - Command: `curl -I http://127.0.0.1:3000/`
   - Expected: `HTTP/1.1 200 OK`.

## Dashboard Load

1. Open `http://127.0.0.1:3000/`
   - Expected: dashboard renders without blank screen.

2. Initial widgets
   - Expected: task matrix loads todos or shows a clear partial-sync/storage error.
   - Expected: terminal logs show sync attempts.
   - Expected: RST, WAKE, CAM, REC controls are visible in the footer.

3. No local agent
   - Stop local agent and reload.
   - Expected: dashboard remains usable, and local-agent-backed actions show a clear error instead of hanging forever.

## RST / Morning Routine Reset

1. Backend reset endpoint
   - Command: `curl -sS -X POST http://127.0.0.1:8787/action -H 'Content-Type: application/json' -d '{"action":"reset_morning_intro","args":{}}'`
   - Expected: `ok: true` and message `Morning intro and cached briefing reset for today.`

2. UI RST click
   - Click `RST`.
   - Expected: button changes to `RST...` while pending.
   - Expected: terminal logs success or a clear failure.
   - Expected: main viewport shows `Morning Routine Reset` or `Morning Reset Failed`.
   - Expected: request times out visibly if local agent is wedged or unreachable.

3. Reset while active
   - Connect Jasper, then click `RST`.
   - Expected: RST still clicks and does not stay disabled just because Jasper is connected.

4. Wake after reset
   - Arm wake listener.
   - Say `Hey Jasper` or `Jasper Wake Up`.
   - Expected: morning intro can play again for the day if reset succeeded.

## Wake Listener

1. Arm wake listener
   - Click `WAKE`.
   - Expected: terminal log `Wake Listener: ARMED`.
   - Expected: footer status shows `WAKE ARMED`.

2. Wake phrase: `Hey Jasper`
   - Say `Hey Jasper`.
   - Expected: wake listener disconnects, active session connects, Jasper responds.

3. Wake phrase: `Jasper Wake Up`
   - Say `Jasper Wake Up`.
   - Expected: same behavior as `Hey Jasper`.

4. Wake plus queued command
   - Say `Hey Jasper what time is it?`
   - Expected: Jasper wakes, queues the command, and answers the time.

5. Sleep phrase
   - Say `go to sleep` or `stand down`.
   - Expected: active session disconnects and returns to wake mode.

6. Idle return
   - After active session finishes speaking, wait at least 10 seconds.
   - Expected: Jasper returns to wake mode without manual action.

## Voice and Audio

1. Built-in Gemini voice
   - Select default `Schedar`.
   - Connect.
   - Expected: audio output works.

2. Orb movement
   - Ask Jasper to speak a multi-sentence answer.
   - Expected: orb reacts to real output audio level.

3. ElevenLabs unavailable path
   - Select `ElevenLabs` or `Jarvis (British)` without ElevenLabs env vars.
   - Expected: connection fails clearly with `ElevenLabs credentials missing.`

4. Interruption
   - Speak while Jasper is talking.
   - Expected: output stops or interruption is logged; app remains connected.

## Todos

1. List open todos
   - Command: `curl -sS -X POST http://127.0.0.1:8787/action -H 'Content-Type: application/json' -d '{"action":"list_todos","args":{"status":"open","limit":5}}'`
   - Expected: `ok: true` and open todo list.

2. Add todo from UI
   - Add a todo in `TASK_MATRIX`.
   - Expected: item appears after sync.

3. Complete todo from UI
   - Click the checkbox on an open todo.
   - Expected: checkbox shows busy state, item disappears from open list.
   - Expected: no reminder-storage failure prevents todo refresh.

4. Complete todo by voice
   - Ask Jasper to complete a todo by title.
   - Expected: todo status becomes complete and task widget refreshes.

5. Dataless index behavior
   - If `todos.json` is dataless, list/add/complete should fail loudly.
   - Expected: no silent empty list, no accidental index overwrite.

## Reminders

1. List reminders
   - Command: `curl -sS -X POST http://127.0.0.1:8787/action -H 'Content-Type: application/json' -d '{"action":"list_reminders","args":{"status":"open","limit":5}}'`
   - Expected: `ok: true` if `reminders.json` is hydrated.
   - Expected: clear dataless error if iCloud has offloaded it.

2. Add reminder from UI
   - Add reminder with due date.
   - Expected: reminder appears in reminder mode.

3. Complete reminder from UI
   - Click checkbox on a reminder.
   - Expected: item disappears from open reminders.

4. Due reminder notification
   - Create a reminder due now.
   - Expected: macOS notification appears or a `notification_failed` status records the permission failure.

## Memory

1. Save memory
   - Ask: `Remember that my preferred Jasper test phrase is blue sky.`
   - Expected: memory is saved to JSON and Markdown.

2. Search memory
   - Ask: `What do you remember about blue sky?`
   - Expected: Jasper retrieves the saved memory.

3. Memory context
   - Call `get_memory_context`.
   - Expected: index, schema, and working context load.

4. Memory lint
   - Call `lint_memory_wiki`.
   - Expected: clear pass/finding output.

## Calendar

1. Google auth (developer server only)
   - Click `Google` in the Calendar panel (visible only under `npm run dev` with the developer opt-in below).
   - Expected: OAuth popup appears only under `npm run dev` with `GOOGLE_CLIENT_ID` and `JASPER_EXPOSE_CLIENT_OAUTH_CONFIG=1`. Every artifact build hides this unavailable action; Mac Calendar remains available.

2. Calendar sync
   - Click `Sync`.
   - Expected: upcoming events populate; holiday calendars are excluded.

3. Add calendar event by voice
   - Ask Jasper to schedule a test event.
   - Expected: event appears locally and syncs to Google Calendar if auth token is active.

4. No token path
   - Without Google auth, ask to add event.
   - Expected: local event display updates and cloud sync failure does not crash app.

## Camera / Vision

1. Enable camera
   - Click `CAM`.
   - Expected: browser requests camera permission if needed, camera panel shows active feed.

2. General snapshot
   - Ask: `What do you see?`
   - Expected: brief visual answer and visual display info card.

3. OCR
   - Show text to camera and ask Jasper to read it.
   - Expected: OCR mode captures readable text only.

4. Detail mode
   - Show object/product and ask `What is this?`
   - Expected: concise object identification with uncertainty if needed.

5. Disable camera
   - Click `CAM` again or ask Jasper to stop looking.
   - Expected: tracks stop, panel shows offline.

## Search / Weather

1. Weather current
   - Ask: `What's the weather?`
   - Expected: uses configured default weather location or asks for location.

2. Weather tomorrow
   - Ask: `What's the weather tomorrow in Happy Valley, Oregon?`
   - Expected: Open-Meteo forecast card with high/low/precip/wind.

3. News/search
   - Ask for current AI news.
   - Expected: Google-grounded search result, no stale model answer.

4. Local places
   - Ask for restaurants or stores near a specific city.
   - Expected: Google search path with list results.

## Image Generation

1. Gemini image generation
   - In Gemini profile, ask for a simple generated image.
   - Expected: image appears in main viewport or clear provider error appears.

2. Visual-context edit
   - Enable camera, show object, ask Jasper to make an edited image based on it.
   - Expected: camera frame is captured; image generation/edit path runs.

3. Save generated image
   - Click visual download or ask Jasper to save current asset.
   - Expected: image downloads.

4. OpenAI profile
   - Run OpenAI profile with local agent.
   - Expected: image routes to OpenAI local-agent action.
   - Known gate: `gpt-image-2` can fail if the OpenAI organization is not verified.

## File IO

1. Create text file
   - Ask Jasper to write a short note and save it.
   - Expected: browser downloads file and viewport shows file confirmation.

2. Save current asset
   - Generate image, then ask to save/download it.
   - Expected: asset downloads.

3. No asset path
   - Ask to save current asset when none is displayed.
   - Expected: clear `no visual asset` response.

## Local Computer Actions

1. Current time
   - Ask: `What time is it?`
   - Expected: local-agent current time in configured timezone.

2. Open app
   - Ask: `Open Calculator.`
   - Expected: macOS opens Calculator.

3. Open URL
   - Ask: `Open https://calendar.google.com.`
   - Expected: browser opens URL.

4. Run built-in routine
   - Ask: `Run JASPER Focus Mode.`
   - Expected: opens Claude, Claude Code, Codex, Terminal.

5. Unsafe shortcut
   - Ask to run a shortcut not starting with `JASPER`.
   - Expected: local agent refuses.

## Messages

1. Read recent messages
   - Ask Jasper to read recent messages.
   - Expected: either summarized recent messages or clear Full Disk Access error.

2. Send message guardrail
   - Ask Jasper to text someone without exact recipient or exact body.
   - Expected: Jasper asks for clarification and does not invent content.

3. Send explicit message
   - Provide exact recipient and exact body.
   - Expected: macOS Messages send path runs or reports Automation permission error.

## Meeting Recorder

1. Start recording from UI
   - Click `REC`.
   - Expected: recorder status `recording`, timer increments.

2. Pause/resume
   - Click pause and resume.
   - Expected: status changes correctly and timer behavior remains sane.

3. Stop/save
   - Stop recording.
   - Expected: processing state, audio saved, summary/action items created if transcript exists.

4. Voice start
   - Ask Jasper to record a meeting.
   - Expected: Jasper mutes itself and records silently.

5. Voice stop phrase
   - Say `Hey Jasper stop recording`.
   - Expected: stop phrase detected, meeting saved, Jasper returns to wake mode.

6. Action items to todos
   - Use a meeting transcript with clear action items.
   - Expected: action items appear as todos.

## Morning Briefing

1. Prepare briefing
   - Call `prepare_morning_briefing`.
   - Expected: status becomes `preparing` then `ready` or a clear provider error.

2. Read briefing
   - Ask Jasper for the morning AI briefing.
   - Expected: uses `morningBriefing`, not generic search.

3. Wake routine once per day
   - Reset with RST, arm wake, say wake phrase.
   - Expected: intro song starts, greeting speaks, briefing follows.

4. Stop morning song
   - Say `stop the intro song`.
   - Expected: song stops, Jasper stays awake.

5. Already-played path
   - Wake again without RST.
   - Expected: morning routine does not replay that day.

## Autonomy

1. Autonomy smoke
   - Command: `npm run test:autonomy`
   - Expected: pass.

2. Dashboard sections schema
   - Validate `public/dashboard-sections.json`.
   - Expected: no duplicate ids, valid placement/widgetType/dataSource/tone.

3. Protected paths
   - Confirm autonomy cannot edit `.env*`, `node_modules`, `dist`, `package-lock.json`, `.jasper-autonomy`.
   - Expected: protected paths reject/rollback.

## OpenAI Contest Profile

1. Start local agent
   - Command: `npm run agent`
   - Expected: local agent online.

2. Start OpenAI UI
   - Command: `npm run dev:openai`
   - Expected: dashboard shows OpenAI contest interface label.

3. Voice still Gemini
   - Connect with OpenAI profile.
   - Expected: still requires Gemini key for live voice.

4. OpenAI vision
   - Camera snapshot analysis routes through `openai_vision`.
   - Expected: result shows OpenAI model label.

5. OpenAI meeting summary
   - Record meeting and save.
   - Expected: summary routes through OpenAI local-agent action.

## Failure/Recovery Tests

1. Stop local agent during dashboard session
   - Expected: actions fail visibly with local-agent error and do not hang forever.

2. Restart local agent
   - Expected: actions recover without refreshing the page where possible.

3. Offload an index file
   - Expected: affected feature fails loudly; unrelated features keep working.

4. Live session closes
   - Expected: close details logged, recoverable close returns to wake listener.

5. Audio cleanup
   - Connect/disconnect repeatedly.
   - Expected: no `cannot close a closed AudioContext` error.

## Release Signoff

Minimum release-ready bar:

- `npm run build` passes.
- `npm run test:autonomy` passes.
- Local agent health passes.
- Dashboard serves HTTP 200.
- RST click shows success or clear failure within 12 seconds.
- Todo add/complete works.
- Wake works for both `Hey Jasper` and `Jasper Wake Up`.
- Voice connect/disconnect works.
- Camera enable/disable works.
- Search/weather works.
- Meeting recorder start/stop/save works.
- No required `.jasper/*.json` index is dataless for features being tested.
