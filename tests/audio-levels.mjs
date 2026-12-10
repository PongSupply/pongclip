import assert from 'node:assert/strict';
import { ImpactEnvelope, detect } from '../detector.mjs';

const rate = 48000;
const meter = new ImpactEnvelope(rate, 5);
const audio = new Float32Array(5 * rate);
for (const index of [24000, 43200, 62400]) audio[index] = 1;
meter.push(audio);
const cuts = detect(meter.levels, 5, 'balanced', {before: 0, after: 0});
assert.deepEqual(cuts, [{start: 0, end: 1.3}]);
assert.throws(() => meter.push(audio, NaN), /timestamp/);
assert.throws(() => meter.push(audio, -1), /timestamp/);
assert.throws(() => meter.push(audio, 2), /timestamp/);

const sparse = new ImpactEnvelope(rate, 10000000);
sparse.push(audio);
sparse.push(new Float32Array(100), 9999999);
assert.ok(Array.from(sparse.levels.indices()).length < 2048);
assert.deepEqual(detect(sparse.levels, 10000000, 'balanced', {before: 0, after: 0}), cuts);
console.log('Audio timestamp and rally regression checks passed.');
