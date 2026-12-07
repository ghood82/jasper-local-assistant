# Widgets, helpers, connections and Jasper's browser

Five newer voice features. All of them show up on the **Home** screen.

## Connection chips

Home shows a row of chips, one per app Jasper can reach (Gmail, calendars, Wave, your MCP connectors and plugins):

- **Green:** connected.
- **Orange:** needs setup.
- **Red:** has a problem.
- **Grey:** turned off.

Click any chip to open **Connections**.

Jasper reads the same list. If you ask for something that needs an app you haven't connected, it tells you which one to turn on instead of failing halfway.

Code: `server/connectors/connectorStatus.mjs` (local-agent action `connector_status`).

## Widgets on Home

Ask for things like "show this week's revenue as a chart" or "move revenue to the top". Jasper puts a card on Home or rearranges the cards. There are six kinds of card:

| Kind | What it shows |
|---|---|
| Stat | One number |
| Bar | A bar chart |
| Line | A trend |
| Funnel | Steps that shrink |
| List | A list of items |
| Brief | Short headed paragraphs |

Rules:

- A chart only shows numbers Jasper got from a real tool, and the card says where they came from ("From: …"). If Jasper can't say where a number came from, it can't put it on a chart.
- The layout, including each card's refresh settings, is saved in your JASPER folder at `Widgets/board.json`. It survives restarts, browser resets and reinstalls.
- The app also keeps a copy in its own storage, so Home opens straight away and still works while Jasper's helper isn't running. Changes made then are saved to the folder once the helper is back.
- If `board.json` gets damaged (for example by a bad hand edit), Jasper won't overwrite it. Fix or delete the file and Jasper picks it up next time it opens.
- **Delete my local data → Local records** removes this file, along with your helpers.
- Press ✕ on a card to remove it.

### Cards that refresh themselves

A card can remember which connector tool its numbers came from and update itself. For example:

1. Connect Stripe in **Connections**.
2. Say "show my daily revenue as a chart and keep it updated".
3. Jasper asks Stripe for the charges, works out how to read the numbers (which list, which date and amount fields, cents to dollars), and saves that with the card.
4. The card refreshes every 15 minutes, or at whatever interval you ask for (5 minutes to once a day). It only refreshes while Jasper is on screen.

Each card shows when it last refreshed. Press ↻ to refresh it now, or say "refresh my revenue chart".

If a refresh fails (the connector is off, or Stripe changed its format), the card keeps the last good numbers and shows "Couldn't refresh" with the reason.

Safety rules for refreshes, which nobody is there to approve:

- Only tools marked read-only **and** switched **On** in Connectors & plugins can refresh a card. A tool that writes or asks first never runs on a timer.
- Connectors that run a command on your Mac need your approval every time, so they can't refresh cards. Web-address connectors (like Stripe's) and web plugins can.
- No AI is used during a refresh. The numbers are read straight out of the tool's result, so they can't be made up.

Brief cards don't refresh.

Code: `utils/widgetBoard.ts`, `components/GenerativeWidgets.tsx` (voice tool `showWidget`), `server/widgets/widgetBoardStore.mjs` (local-agent actions `widget_board_load` and `widget_board_save`). The refresh goes through the local-agent action `widget_data`, which calls `readOnlyCall` in `server/extensions/extensionRegistry.mjs`.

## Helpers (sub-agents)

Say "create a helper for social media". Jasper then:

1. Drafts the helper: a name, what it's for, its instructions, and which apps it needs.
2. Shows the draft on Home with **Approve** and **Discard**. Nothing runs until you approve, by button or with a clear spoken yes.
3. Once approved, asks the helper's setup questions one at a time (goal, tone, and whether it should only suggest or may ask before acting). You can answer out loud or type in the card.
4. Marks it ready. Then say "ask the social media helper to …".

Each helper is a Markdown file in `<your JASPER folder>/agents/`, so you can read or edit it in Obsidian.

### Helpers that use tools

A helper can use the tools of the apps listed on it, for example GitHub or Stripe from **Connections**. You choose those apps when the helper is drafted. To change them later, say "let the triage helper use Stripe" (Jasper asks for your yes first).

When you give a helper a task, it works step by step:

- **Looking things up runs by itself, but only with tools you switched On yourself.** The tool must be marked read-only, and you must have set it to **On** in Connectors & plugins. A read-only tool that is only On by default (because the app says it is read-only) waits for your yes, like any change.
- **Every step it runs by itself is logged and checks the kill switch.** Each one goes in the activity log. If the kill switch is on, the helper stops at once.
- **Changing something waits for your yes.** That means creating, sending, deleting or paying. Jasper tells you exactly what the helper wants to do, and the Home card shows it with **Allow** and **Don't allow**. If you allow it, the step runs through Jasper's normal connector path, so the tool's own setting and any Mac approval still apply. The helper then carries on.
- **A helper set to "only suggest"** (your answer to its third setup question) can look things up with tools you switched On, but never changes anything. It describes what it would do instead, including any lookup that needs a tool you have not switched On.
- **Only its own apps.** A helper can't touch tools from apps not listed on it.
- **Suspicious text stops it.** If a tool result contains text that tries to give orders, the helper ignores it, and every later step in that task needs your yes, even lookups.
- **Tools that run a command on your Mac** always need your yes, even if they only read.
- **A task stops after 6 tool steps**, and the helper answers with what it found.

They use the model chosen for **Quick answers** in Brain settings, or the **Work brain** model if no Quick answers model is set.

If a helper needs an app that isn't connected, its card says so.

Code: `server/agents/subAgentRegistry.mjs` (voice tool `subAgent`, local-agent action `sub_agent`). Approved steps run through `call_extension_tool` from `utils/assistantExtras.ts`.

## Jasper's browser

Say "open the council's bin collection page and find my next pickup", or "fill in this form". Jasper opens its own Chrome window. It has a separate profile, so it can't see your normal Chrome logins.

What it may do on its own:

- Read pages, scroll, and go back.
- Follow plain links.
- Type into normal fields.

What needs your spoken yes first:

- Clicking any button.
- Pressing Enter.

Those can submit, send, buy or delete, so Jasper says exactly what it is about to do and waits. While it waits, Home shows "Waiting for your yes".

Jasper never types passwords. When a site asks for one, type it in the window yourself.

If a page contains text that tries to give an AI orders, Jasper flags it, ignores it, and asks before every action on that page.

To manage the window:

- Say "show the browser" to bring the window to the front, or "make it small" to tuck it away.
- On the Home card, **Show window**, **Preview here** and **Close** do the same.

Jasper looks for Chrome, Chromium, Brave or Edge. To use another Chromium-based browser, set `JASPER_BROWSER_PATH`.

Code: `server/browser/browserController.mjs` (voice tool `browser`, local-agent action `browser_action`).

## Talking over Jasper

Jasper stops talking as soon as you speak.

On Gemini with an ElevenLabs voice, it now also stops when you talk over the end of a reply that is still playing. Before, it kept talking there. To avoid stopping on its own echo, it ignores words that match what it just said.

Jasper's speaking style: short for commands and status updates, relaxed and natural for conversation. If you cut in, it answers what you just said instead of restarting.
