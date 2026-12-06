// Short competitor-style datetime line ("Sat, Jul 18 • 22:00") for the
// info block and the related-events cards. Rendered uppercase via CSS
// (text-transform), so the string itself stays mixed-case.
var DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
var MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatShortDatetime(dateStr, startTime) {
  if (!dateStr) return '';
  var parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr + (startTime ? ' • ' + startTime : '');
  var d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  var s = DAYS_SHORT[d.getDay()] + ', ' + MONTHS_SHORT[d.getMonth()] + ' ' + d.getDate();
  return s + (startTime ? ' • ' + startTime : '');
}

// Builds the actual end Date for an event from date + startTime + endTime.
// Nightlife events routinely run past midnight (e.g. startTime "22:00",
// endTime "04:00" meaning 4am the FOLLOWING calendar day) — there's no
// separate endDate field, only one `date` for the whole event, so an
// endTime that's numerically <= startTime is treated as rolling over to
// the next day. Returns null if dateStr is missing/unparseable.
function computeEventEndDate(dateStr, startTime, endTime) {
  if (!dateStr) return null;
  var parts = dateStr.split('-');
  if (parts.length !== 3) return null;
  var y = parseInt(parts[0], 10), m = parseInt(parts[1], 10) - 1, d = parseInt(parts[2], 10);
  var endParts = (endTime || '00:00').split(':');
  var eh = parseInt(endParts[0], 10) || 0, em = parseInt(endParts[1], 10) || 0;
  var endDate = new Date(y, m, d, eh, em, 0, 0);
  if (startTime) {
    var startParts = startTime.split(':');
    var sh = parseInt(startParts[0], 10) || 0, sm = parseInt(startParts[1], 10) || 0;
    var startMinutes = sh * 60 + sm;
    var endMinutes = eh * 60 + em;
    if (endMinutes <= startMinutes) {
      endDate.setDate(endDate.getDate() + 1);
    }
  }
  return endDate;
}

// The admin's rich-text <editor> (Quill-based) bakes inline style="..."
// attributes directly onto elements it generates (e.g. <h2 style="line-
// height:1.42;...">). An inline style always wins over an external WXSS
// selector like .section-content h2, so any styling we set in WXSS for
// the rendered description (font-size, line-height, etc.) would silently
// have no visible effect. Stripping inline style attributes here means our
// own CSS classes fully control the rendered look, as intended.
function stripInlineStyles(html) {
  if (!html) return html;
  return html.replace(/\s*style\s*=\s*"[^"]*"/gi, '').replace(/\s*style\s*=\s*'[^']*'/gi, '');
}

module.exports = { formatShortDatetime, computeEventEndDate, stripInlineStyles };
