import assert from 'node:assert/strict';
import { dashboardViewFromToolCall, dashboardViewFromUserText } from '../utils/dashboardRouting.ts';

const textCases = [
  ["What's on my calendar?", 'calendar'],
  ["What's on my schedule today?", 'calendar'],
  ["What's on my tasks?", 'tasks'],
  ["What's in my inbox?", 'inbox'],
  ["What's my overview for today?", 'overview'],
  ['Show me the weather', 'display'],
  ['Pull up the map of Philadelphia', 'display'],
  ['Open the memory map', 'display'],
  ['Open settings', 'settings'],
  ['Show my preferences', 'settings'],
  ['Change my voice', 'voice'],
];

for (const [text, expected] of textCases) {
  assert.equal(dashboardViewFromUserText(text), expected, text);
}

const toolCases = [
  ['readCalendarEvents', {}, 'calendar'],
  ['listTodos', {}, 'tasks'],
  ['computerAction', { action: 'read_email_digest' }, 'inbox'],
  ['performGoogleSearch', { query: 'weather today' }, 'display'],
  ['showMapLocation', { location: 'Philadelphia' }, 'display'],
  ['openYouTubeVideo', { query: 'latest AI news' }, 'display'],
];

for (const [toolName, args, expected] of toolCases) {
  assert.equal(dashboardViewFromToolCall(toolName, args), expected, toolName);
}

console.log('dashboard routing smoke passed.');
