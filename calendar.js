/* RFC 5545 date-only calendar export. */
(function attachCollegeHubCalendar(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CollegeHubCalendar = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createCalendar() {
  'use strict';
  function escapeText(value) {
    return String(value ?? '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');
  }
  function foldLine(line) {
    const chars = Array.from(String(line));
    const rows = [];
    let current = '';
    let byteCount = 0;
    for (const char of chars) {
      const bytes = new TextEncoder().encode(char).length;
      if (byteCount + bytes > 73) {
        rows.push(current);
        current = ' ';
        byteCount = 1;
      }
      current += char;
      byteCount += bytes;
    }
    rows.push(current);
    return rows.join('\r\n');
  }
  function isValidDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  function toICS(events, calendarName = 'College Hub Calendar') {
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//College Hub//Academic Calendar 2.0//EN',
      'CALSCALE:GREGORIAN',
      `X-WR-CALNAME:${escapeText(calendarName)}`
    ];
    (Array.isArray(events) ? events : []).filter(event => isValidDate(event.date)).forEach(event => {
      const date = String(event.date).replace(/-/g, '');
      lines.push(
        'BEGIN:VEVENT',
        `UID:${escapeText(event.id || `${date}-${event.title || 'event'}`)}@collegehub.local`,
        `DTSTART;VALUE=DATE:${date}`,
        `SUMMARY:${escapeText(event.title || 'College event')}`,
        `CATEGORIES:${escapeText(event.type || 'Other')}`
      );
      const description = [event.subject, event.details].filter(Boolean).join(' — ');
      if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.map(foldLine).join('\r\n') + '\r\n';
  }
  return { toICS, escapeText };
});
