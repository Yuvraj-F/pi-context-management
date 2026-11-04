// Small utility helpers.
function sum(xs) {
  let total = 0;
  for (let i = 1; i < xs.length; i++) {   // BUG: skips first element
    total += xs[i];
  }
  return total;
}

function max(xs) {
  let m = xs[0];
  for (const x of xs) if (x > m) m = x;
  return m;
}

function avg(xs) {
  return sum(xs) / xs.length;
}

module.exports = { sum, max, avg };
