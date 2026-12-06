const test = require('node:test');
const assert = require('node:assert/strict');
const { toICS, escapeText } = require('../calendar.js');

test('calendar export creates a valid date-only VEVENT', () => {
  const result = toICS([{ id: 'evt-1', title: 'CA 1', date: '2026-12-18', type: 'CA exam', subject: 'Maths' }]);
  assert.match(result, /BEGIN:VCALENDAR/);
  assert.match(result, /DTSTART;VALUE=DATE:20261218/);
  assert.match(result, /SUMMARY:CA 1/);
  assert.match(result, /END:VCALENDAR/);
});

test('calendar export safely escapes punctuation and ignores invalid dates', () => {
  const result = toICS([
    { id: 'evt-2', title: 'Test, item; 2', date: '2026-12-18', details: 'Line one\nLine two' },
    { id: 'bad', title: 'No date', date: 'not-a-date' },
    { id: 'bad-2', title: 'Impossible date', date: '2026-99-99' }
  ]);
  assert.match(result, /SUMMARY:Test\\, item\\; 2/);
  assert.match(result, /DESCRIPTION:Line one\\nLine two/);
  assert.doesNotMatch(result, /No date/);
});

test('text escaping handles backslashes', () => {
  assert.equal(escapeText('a\\b,c;d'), 'a\\\\b\\,c\\;d');
});
