import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile('server/localAgent.mjs', 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const settings = section('const MACOS_CALENDAR_LOOKAHEAD_DAYS', 'const HOMEKIT_CONTROLLER_APP_PATH')
  + section('const MACOS_CALENDAR_DEFAULT_NAMES', 'const MORNING_BRIEFING_FORMAT_VERSION');
const implementation = section('async function listMacOSCalendarsViaJxa', 'function formatMacOSCalendarEventTime')
  + section('function macOSCalendarWriteSelector', 'function selectMacOSCalendarForWrite');

const start = '2026-04-14T12:00:00.000Z';
const end = '2026-04-15T12:00:00.000Z';
const event = {
  uid: () => 'test-event', summary: () => 'Fixture meeting',
  startDate: () => new Date('2026-04-14T11:30:00.000Z'),
  endDate: () => new Date('2026-04-14T12:30:00.000Z'),
};

function makeReader(env = {}, unavailable = []) {
  const scanned = [];
  const calendarItems = Array.from({length: 28}, (_, index) => ({
    name: () => index === 27 || index === 0 ? 'Calendar' : `Personal ${index}`,
    description: () => index === 0 ? 'Exchange account' : '',
    events: { whose: condition => () => {
      scanned.push(index + 1);
      if (unavailable.includes(index + 1)) throw Object.assign(new Error('calendar unavailable'), { stderr: 'Calendar.app did not respond.' });
      if (index !== 27) return [];
      const [startsBefore, endsAfter] = condition._and || [];
      return event.startDate() < startsBefore?.startDate._lessThan && event.endDate() > endsAfter?.endDate._greaterThan ? [event] : [];
    } },
  }));
  const context = vm.createContext({
    process: { env }, setTimeout, Date,
    runJxaCalendarScript: async script => JSON.parse(vm.runInNewContext(script, {
      Application: () => ({calendars: () => calendarItems}), Date,
    })),
  });
  vm.runInContext(settings + implementation, context);
  return {
    read: (args = {}) => context.readMacOSCalendarEventsViaJxa({timeMin: start, timeMax: end, ...args}),
    writeTarget: () => [...context.macOSCalendarWriteSelector().calendarNames],
    scanned,
  };
}

const reader = makeReader();
const all = await reader.read();
assert.equal(all.selectedCalendarCount, 28, 'read every account, including calendars with the same name');
assert.equal(all.partial, false);
assert.equal(all.events.length, 1, 'include a meeting already in progress');
assert.equal(all.events[0].calendarId, '28');
assert.deepEqual(reader.writeTarget(), ['iCloud'], 'read defaults must not change the default write destination');
const explicit = await reader.read({calendarIds:['1']});
assert.equal(explicit.selectedCalendarCount, 1);
assert.equal(explicit.events.length, 0);
const configured = makeReader({JASPER_MACOS_CALENDAR_DEFAULT_NAMES: 'Personal 16'});
assert.equal((await configured.read()).selectedCalendarCount, 1);
assert.deepEqual(configured.writeTarget(), ['Personal 16']);
assert.equal((await reader.read({calendarIds:['missing']})).ok, false);
const partial = await makeReader({}, [1]).read();
assert.equal(partial.partial, true);
assert.equal(partial.unreadCalendarCount, 1);
assert.equal(partial.events.length, 1);
const limited = await makeReader({JASPER_MACOS_CALENDAR_DEFAULT_SCAN_LIMIT:'8'}).read();
assert.equal(limited.selectedCalendarCount, 8);
assert.equal(limited.unreadCalendarCount, 20);
assert.equal(limited.partial, true);
const failed = await makeReader({}, [1]).read({calendarIds:['1']});
assert.equal(failed.ok, false, 'a failed read must not report an empty schedule');
console.log('Mac Calendar reads passed across 28 fixture calendars, explicit selections, partial reads and failures.');

