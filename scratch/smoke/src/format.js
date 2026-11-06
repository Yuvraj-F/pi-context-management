// Formatting helpers.
function pad(s, n) {
  var r = String(s)
  while (r.length < n) r = ' ' + r
  return r
}

function title(s) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

module.exports = { pad, title }
