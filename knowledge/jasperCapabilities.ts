// Shared product facts. Account access, current settings and personal history require live tools.
const proactive = 'With Proactive Watch on, I can bring things to your attention before you ask, including calendar conflicts or changes, important email, new texts, Teams unread activity and Wave meeting actions. You choose the sources. Eligible alerts can be spoken when I’m idle.';
const habits = 'Habit Coach is opt-in under Tasks → Habit Coach. It learns from opening Calendar, adding a to-do and completing a to-do in Jasper. After at least three days at similar times, it can propose a reminder, a planning suggestion or a wrap-up checklist. You approve each routine. With Proactive Watch enabled it can nudge you, and you can pause a habit or turn on quiet mode.';
const overview = 'I can give you a heads-up before you ask with Proactive Watch, and learn your calendar and task routines with Habit Coach if you opt in. I can also help manage your day and communications, record meetings, remember people and projects, search the web, work with files and control your Mac. Ask for the full list or more about any one of those.';

const catalog = [
  ['Proactive Watch', proactive],
  ['Habit Coach', habits],
  ['Daily planning', 'Read Apple or Google calendars, create events, manage tasks and reminders, and give Chief of Staff and follow-up briefings.'],
  ['Communications', 'Prioritize Apple Mail and Gmail, draft replies, stage Gmail actions, read and send Messages, help compose Teams replies, and stage FaceTime or iPhone Continuity calls. Call Assist can transcribe and suggest what to say.'],
  ['Meetings', 'Record audio, transcribe, summarize and extract actions. A connected Wave account adds search, transcripts, sync and supported updates.'],
  ['Memory and Work Brain', 'Save and recall memories, keep an Obsidian-compatible vault and session journals, and map people, projects, owners and decisions. Work Brain can prepare meeting briefs.'],
  ['Search and media', 'Look up current facts, read AI-news briefings, display street maps and control YouTube playback.'],
  ['Documents and images', 'Read supported documents, PDFs and tables, create and export Word files, and generate or edit images with a configured provider.'],
  ['Mac, browser and vision', 'Control apps, windows, media, typing, clipboard and display, run Jasper Shortcuts, browse and fill forms, inspect screens and camera snapshots, and use hand gestures.'],
  ['Voice and dashboard', 'Use spoken or typed conversation, interrupt an answer, choose a voice and switch between dashboard, orb and glass views. Create charts, lists and briefing widgets.'],
  ['Helpers and development', 'Create custom helpers and workflows, connect MCP tools and plugins, build and test local apps and games, and monitor configured projects with Code Sentinel.'],
  ['Optional integrations', 'Use experimental Stream Cohost for YouTube or TikTok Live, pair a phone, use Home Intercom and set a configured HomeKit thermostat.'],
  ['Configuration and privacy', 'Choose models by task, estimate costs, manage permissions and local data, review activity, use the kill switch and inspect diagnostics.'],
].map(([name, description]) => name + ' — ' + description).join('\n\n');

export const capabilityInstructions = `When asked what Jasper can do, answer from this catalog. Name Proactive Watch and Habit Coach even in a short overview. Cover every area for a full list. Distinguish product capabilities from current access and settings. Use tools for live status when available. Never assume an account is connected, a habit is approved or learning is enabled.\n\n${catalog}`;

// Only standalone product questions get a local answer. Requests to change a
// setting, execute a task or inspect the user's data follow the normal route.
export function builtInCapabilityAnswer(text: string): string {
  const question = text.toLowerCase().replace(/[’']/g, '').replace(/[.,?!]/g, '').trim()
    .replace(/\s+/g, ' ').replace(/^(?:hey )?jasper /, '').replace(/^please /, '').replace(/ please$/, '')
    .replace(/^(?:could|would|can) you (?:please )?(?=(?:list|show|tell|give) )/, '')
    .replace(/\bjaspers (capabilities|features|skills)\b/g, 'your $1');
  if (/^(?:what (?:all )?can (?:you|jasper) do(?: for me)?|what are your (?:capabilities|features|skills)|what are you capable of)$/.test(question)) return overview;
  const listRequest = /^(?:list(?: out)?|show|tell|give)(?: me)? (?:(?:all|(?:a|the) (?:full )?list of) )?(?:your |jasper )?(?:capabilities|features|skills)$/;
  const fullListQuestion = /^(?:what are all your (?:capabilities|features|skills)|(?:what is |whats )?(?:your|the) full list of (?:your )?(?:capabilities|features|skills)|(?:what is |whats |give me |show me )?the full (?:capability |capabilities )?list|(?:tell me |list )everything you can do)$/;
  if (listRequest.test(question) || fullListQuestion.test(question)) return catalog;
  if (/^(?:how (?:are you|can you be) proactive|what (?:can you do proactively|is proactive watch)|how does proactive watch work)$/.test(question)) return proactive;
  if (/^(?:what is habit coach|how (?:does habit coach work|do you learn (?:my )?habits)|can you learn (?:my )?habits)$/.test(question)) return habits;
  return '';
}
