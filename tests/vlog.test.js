const assert = require('assert');
process.env.SESSION_ID = 'pgwiz_secretvalue123';
const vlog = require('../lib/vlog');
assert(!vlog.scrub('id pgwiz_secretvalue123 end').includes('secretvalue'));
assert(!vlog.scrub('phone 254712345678').includes('712345'));
assert(vlog.scrub('[AUTH] purged mongo=3 sqlite=2').includes('purged mongo=3'));
console.log('vlog tests pass');
