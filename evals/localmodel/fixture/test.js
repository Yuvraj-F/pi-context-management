const assert = require('assert');
const { sum, max, avg } = require('./src/util');
assert.strictEqual(sum([1, 2, 3]), 6, 'sum');
assert.strictEqual(max([3, 9, 2]), 9, 'max');
assert.strictEqual(avg([2, 4]), 3, 'avg');
console.log('ok');
