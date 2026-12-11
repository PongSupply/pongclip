import assert from 'node:assert/strict';
import {DecoderLifecycle} from '../decoder-lifecycle.mjs';

const lifecycle = new DecoderLifecycle();
const frame = timestamp => ({timestamp,close(){}});
let opens=0;
async function* open(start) {
  if (++opens===1) {
    yield frame(1);
    throw Error('Decoder suspended');
  }
  assert.equal(start,1);
  yield frame(1);
  yield frame(2);
}
const frames=lifecycle.samples(open,0,3);
lifecycle.setVisible(false);
assert.equal((await frames.next()).value.timestamp,1);
const next=frames.next();
await new Promise(resolve=>setImmediate(resolve));
assert.equal(opens,1);
lifecycle.setVisible(true);
assert.equal((await next).value.timestamp,2);
assert.equal((await frames.next()).done,true);
