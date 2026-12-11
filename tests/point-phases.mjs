import assert from 'node:assert/strict';
import {pointRanges} from '../point-phases.mjs';

const table = {
  x:.25,y:.42,w:.5,h:.24,
  corners:[{x:.25,y:.42},{x:.75,y:.42},{x:.75,y:.66},{x:.25,y:.66}]
};
const pass = [.36,.32,.30,.30,.32,.36].map((y,i)=>({t:2+i*.1,x:.28+i*.088,y}));
const hold = [2.6,2.7,2.8].map(t=>({...pass.at(-1),t}));
const track = [...pass,...hold];
const analyze = (points, {skipHandoffs=true,court=table,motion=[]}={}) =>
  pointRanges(points,8,{before:.5,after:.5},court,motion,16/9,{skipHandoffs});

assert.equal(analyze(track,{skipHandoffs:false}).length,1);
assert.deepEqual(analyze(track),[]);
assert.equal(analyze(pass).length,1,'Preserve an unreturned serve or occluded endpoint');
assert.equal(analyze(track,{court:null}).length,1,'Preserve clips without table geometry');
assert.equal(analyze(track,{motion:[
  {t:1.7,players:[0,0]},{t:1.9,players:[0,.12]}
]}).length,1,'Preserve a possible serve with a nearby stroke cue');
assert.equal(analyze([
  ...pass,...[.65,.56,.47].map((x,i)=>({t:2.6+i*.1,x,y:.36}))
]).length,1,'Preserve a return');
const bounced = track.map((p,i)=>i===3?{...p,y:.46}:p);
assert.equal(analyze(bounced).length,1,'Preserve a possible table bounce');
