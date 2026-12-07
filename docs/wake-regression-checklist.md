# Wake Regression Checklist

Use this checklist before and after changes to wake listening, Gemini Live startup, optional morning intro audio, reset behavior, or morning briefing delivery.

## Automated Checks

Run:

```bash
npm run verify
```

This must complete successfully. It runs:

- `npm run typecheck`
- `npm run test:wake`
- `npm run build`

For OpenAI Realtime wake changes, also run:

```bash
npm run test:live-wake-audio -- --fake-device
```

See [OpenAI Realtime Audio Release Gate](./openai-realtime-audio-gate.md) for the provider matrix and human-microphone confirmation.

## Runtime Wake Flow

Start the app and local agent:

```bash
npm run dev
```

Then verify this flow in the browser:

1. Refresh the page.
2. Arm wake listening and confirm the UI says `Listening for 'Hey Jasper'`.
3. Say: `Hey Jasper, what is two plus two?`
4. Confirm the sys log records an `inline` handoff with a command and Jasper answers once.
5. Re-arm wake listening.
6. Say `Hey Jasper`, pause briefly, then say `what is three plus three?`.
7. Confirm the sys log records a `followup` handoff and does not expire while follow-up speech is active.
8. Re-arm wake listening.
9. Say only `Hey Jasper` and remain silent.
10. Confirm the sys log records a `grace_expired` handoff without a command and starts active listening silently.
11. Confirm no path creates duplicate responses, greetings, commands, or briefing delivery.
12. Confirm idle timeout returns Jasper to wake listening when no meeting, call assist, active speech, or morning routine is running.

## Sys Log Red Flags

Treat any of these as a regression:

- `Init Failed`
- `Morning Intro Failed`
- `Morning intro audio is blocked by the browser`
- duplicate `voice:wake_handoff_ready` events for one phrase
- `grace_expired` while the user is still speaking a follow-up command
- duplicate `Morning Routine: greeting requested`
- duplicate `Morning Briefing: preparing` after one reset/wake flow unless one came from arming wake and one came from routine start
- active session closes before the morning greeting begins

## Refactor Rule

Do not extract the Gemini Live or wake-session lifecycle unless the current branch passes `npm run verify` first and the runtime wake flow above has been checked against the current baseline.
