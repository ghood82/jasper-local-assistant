/**
 * Jasper's on-screen controls for the Work Brain: "select Maya", "show the
 * dashboard", "switch to rings", "hide the sources", "close that".
 *
 * The commands themselves run inside the map page
 * (work-brain/jasper/controls.js). This file holds the two parts that need no
 * browser: checking a command before it is sent, and turning what the map
 * answered into one short sentence for Jasper to say. Every sentence is fixed
 * wording around names from the user's own map; a name is cut short, kept on
 * one line and put in quotes, so it reads as a name and nothing else.
 *
 * Plain JavaScript so the smoke tests can import it without a TypeScript step.
 */

/** Every command the map accepts. None of them adds, edits, deletes or sends anything. */
export const WORK_BRAIN_CONTROL_COMMANDS = ['select', 'deselect', 'show', 'list', 'layout', 'highlight', 'filter', 'isolate', 'search', 'clear', 'fit', 'close', 'state', 'exit'];

/** Commands that only make sense while the Work Brain is on screen. */
export const WORK_BRAIN_OPEN_ONLY_COMMANDS = ['deselect', 'close', 'state', 'exit'];

const oneLine = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** A name from the map, safe to put inside a spoken sentence. */
export function quotedName(value) {
  const name = oneLine(value, 60).replace(/["“”]/g, "'");
  return name ? `"${name}"` : 'that neuron';
}

const count = (value) => { const n = Math.floor(Number(value)); return Number.isFinite(n) && n > 0 ? n : 0; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "Projects" → "projects", but "AI" stays "AI". */
const lowerStart = (value) => (/^[A-Z][a-z]/.test(value) ? value[0].toLowerCase() + value.slice(1) : value);
const names = (list, max) => (Array.isArray(list) ? list : []).slice(0, max).map(item => (item && typeof item === 'object'
  ? `${quotedName(item.label)}${oneLine(item.type, 20) ? ` (${oneLine(item.type, 20).toLowerCase()})` : ''}`
  : quotedName(item))).join(', ');

/**
 * Reads the voice tool's arguments into `{ do, target, value }`, or
 * `{ error }` with what to say instead.
 */
export function normalizeControlCommand(args) {
  const name = oneLine(args?.command, 20).toLowerCase();
  if (!WORK_BRAIN_CONTROL_COMMANDS.includes(name)) return { error: `Use command ${WORK_BRAIN_CONTROL_COMMANDS.slice(0, -1).join(', ')} or ${WORK_BRAIN_CONTROL_COMMANDS.at(-1)}.` };
  return { do: name, target: oneLine(args?.target, 200), value: oneLine(args?.value, 200) };
}

const FAILURES = {
  not_available: 'The Work Brain is not available on this screen.',
  not_ready: 'The Work Brain is still starting. Try again in a moment.',
  timeout: 'The Work Brain did not answer. Try again in a moment.',
  closed: 'The Work Brain was closed before it could do that.',
  bad_command: 'The Work Brain does not have that control yet. Update Jasper, then try again.',
  empty_map: 'The map needs at least two neurons before Insights can open.',
  no_target: 'Tell me which neuron you mean.',
};

function failureText(command, result) {
  const code = oneLine(result?.code, 40);
  if (code === 'no_match') return `Nothing on the map is called ${quotedName(result.query || command.target)}.${result.opened ? ` ${oneLine(result.opened, 40)} is open with everything showing.` : ''}`;
  if (code === 'ambiguous') {
    const total = count(result.count);
    return `More than one neuron matches ${quotedName(result.query || command.target)}: ${names(result.names, 5)}${total > 5 ? `, and ${total - 5} more` : ''}. Ask which one.`;
  }
  if (code === 'form_open') return `The ${oneLine(result.box, 40) || 'open'} box is open on the map with something in progress. Close it first, then ask again.`;
  if (code === 'needs_answer') return 'The map is asking whether an import is a duplicate. That one needs an answer on screen.';
  if (code === 'bad_target' || code === 'bad_value') return `That is not one of the choices. Use ${oneLine(result.want, 300) || 'one of the listed choices'}.`;
  return FAILURES[code] || 'The Work Brain could not do that.';
}

function stateText(result) {
  const total = count(result.neurons), shown = count(result.shown);
  const parts = [`The Work Brain is showing ${oneLine(result.open, 40) || 'the map'}${result.sample ? ' (the example map)' : ''}: ${plural(total, 'neuron')}${shown !== total ? `, ${shown} on screen` : ''}.`];
  if (result.selected) parts.push(`${quotedName(result.selected.label)}${oneLine(result.selected.type, 20) ? `, a ${oneLine(result.selected.type, 20).toLowerCase()},` : ''} is selected.`);
  if (result.isolate) parts.push(`Only what connects to ${quotedName(result.isolate.label)} is shown.`);
  if (Array.isArray(result.hidden) && result.hidden.length) parts.push(`Hidden: ${result.hidden.slice(0, 7).map(item => oneLine(item, 30)).join(', ')}.`);
  if (result.unconnected) parts.push('Only unconnected neurons are shown.');
  if (result.highlight) parts.push(`Highlighting ${oneLine(result.highlight, 40)}.`);
  if (result.search) parts.push(`Search: ${quotedName(result.search)}.`);
  if (result.layout) parts.push(`Layout: ${oneLine(result.layout, 20)}.`);
  if (result.ask) parts.push('The Ask box is open.');
  return parts.join(' ');
}

/** One short sentence, for Jasper to say, about what the map did with `command`. */
export function describeControlResult(command, result) {
  if (!result || typeof result !== 'object' || result.ok !== true) return failureText(command, result || {});
  switch (oneLine(result.did, 20)) {
    case 'select': {
      const kind = oneLine(result.type, 20).toLowerCase();
      const links = count(result.links), todos = count(result.todos);
      return `Selected ${quotedName(result.label)}${kind ? `, a ${kind},` : ''} with ${plural(links, 'connection')}${todos ? ` and ${plural(todos, 'open to-do')}` : ''}.`
        + (result.hidden ? ' It is hidden by the current filters; say show everything to see it on the map.' : '');
    }
    case 'deselect': return result.nothing ? 'Nothing was selected.' : 'Deselected.';
    case 'show': {
      const view = oneLine(result.view, 40) || 'that';
      if (result.who) return `Showing to-dos for ${quotedName(result.who)}: ${count(result.count)} on the list.`;
      if (result.none) return `${quotedName(result.none)} has no to-dos on the list. Showing all ${count(result.count)}.`;
      if (result.count !== undefined) return `Showing ${view}: ${count(result.count)} on the list.`;
      return `Showing ${view}.`;
    }
    case 'list': {
      const total = count(result.count), what = oneLine(result.what, 30).toLowerCase() || 'neurons';
      if (!total) return `There are no ${what} on the map.`;
      return `${total} ${what}${total > 12 ? '. The most connected' : ''}: ${names(result.names, 12)}.`;
    }
    case 'layout': return `Layout set to ${oneLine(result.layout, 20)}.`;
    case 'highlight': return result.highlight ? `Highlighting ${oneLine(result.highlight, 40)}: ${count(result.count)} listed.` : 'Highlight turned off.';
    case 'filter': {
      const what = oneLine(result.what, 40) || 'that', how = oneLine(result.how, 10);
      const name = lowerStart(what);
      const head = how === 'only' ? `Showing only ${name}` : how === 'hide' ? `Hid ${name}` : `Showing ${name}`;
      return `${head}. ${plural(count(result.shown), 'neuron')} on screen.`;
    }
    case 'clear': return `Showing everything: ${plural(count(result.shown), 'neuron')}.`;
    case 'isolate':
      return result.off ? `Showing the whole map again: ${plural(count(result.shown), 'neuron')}.`
        : `Showing only what connects to ${quotedName(result.label)} within ${plural(count(result.depth) || 1, 'step')}: ${plural(count(result.shown), 'neuron')}.`;
    case 'search': {
      if (!oneLine(result.query, 80)) return 'Search cleared.';
      const total = count(result.count);
      return total ? `${plural(total, 'neuron')} ${total === 1 ? 'matches' : 'match'} ${quotedName(result.query)}: ${names(result.names, 5)}${total > 5 ? ', and more' : ''}.` : `Nothing on the map matches ${quotedName(result.query)}.`;
    }
    case 'fit': return 'View reset.';
    case 'close': return result.nothing ? 'Nothing else is open on the map. Say close the Work Brain to leave it.' : `Closed ${oneLine(result.what, 40) || 'it'}.`;
    case 'state': return stateText(result);
    default: return 'Done.';
  }
}
