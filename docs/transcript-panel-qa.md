# Transcript panel: manual QA checklist

The transcript is off by default in both places it appears. Automated coverage
is in `tests/e2e/transcript-panel.spec.ts` (run by `npm run test:ux-ui`); use
this list for a quick pass on a real screen.

## Where it lives

- **Orb mode**: a left-docked **Transcript** panel. Toggle: the captions icon in
  the top bar (**Show live captions** / **Hide live captions**), the **✕** in the
  panel, or the **Transcript** pill on very narrow screens.
- **Dashboard > Screen**: **Show transcripts** / **Hide transcripts** above the
  viewport. Docks left of the viewport on wide screens (≥ 1280 px) and stacks
  below it on narrower ones.
- The choice is remembered (`jasper.captionsEnabled`, `jasper.dashboardTranscriptPanel`).

## Orb mode

1. Open Orb mode with a fresh profile. **No transcript panel**, the eye fills the screen.
2. Turn the transcript on. It slides in from the left; the eye glides right and
   gets a little smaller. Turn it off: everything glides back.
3. With it on, check at **1440×900, 1280×720, 1024×768, 800×1000, 390×844**:
   - [ ] The panel never touches the eye, the mic button, **Hands-free / Mute**, the top bar buttons or the Activity card.
   - [ ] On a phone the panel is a strip at the top and the eye sits below it.
   - [ ] Nothing jumps: the bottom controls and top bar do not move.
4. Resize the window while it is open (drag the edge, or rotate a tablet). Same checks, live.
5. Open the display hub (say "show the memory map"). The hub stays to the right of the panel and never covers it.
6. Camera inspection (docked viewport): the viewport starts to the right of the panel.
7. Say a few sentences. Lines appear in the panel, **You** and **Jasper** are easy to tell apart, long text wraps and scrolls inside the panel.

## Staying in Orb mode

8. While in Orb mode, say things that mention "voice", "log", "terminal", "tokens" or "calendar". Orb mode **stays open**; at most a small notice says the dashboard view is ready.
9. The Alerts bell, Settings, ✕, **Esc** and the ⌘J command bar still take you to the dashboard on purpose.

## Dashboard > Screen

10. Open **Screen**. No Recorder/Calls column; the viewport has the full width.
11. **Show transcripts**: Recorder and Calls appear on the left (wide) or below (narrow). The viewport never sits under them. **Hide transcripts** removes them.
12. At 1440 wide, floating cards such as *Today's headlines* do not cover the viewport.

## Keyboard and screen reader

13. Tab order in Orb mode: top bar → transcript panel (close button, then the transcript log) → Activity → mic and chips.
14. The toggle announces as pressed / not pressed. After closing the panel with **✕**, focus returns to the toggle.
15. The transcript is a polite live log; new lines are read without stealing focus.
16. With **Reduce motion** on in macOS, the panel and eye move instantly.
17. Text is readable (WCAG AA) on the dark glass.
