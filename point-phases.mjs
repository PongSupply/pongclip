import {playerEnds,strokeCues,cueSide,serviceCue} from './player-motion.mjs';
// Coordinates and times use the original displayed frame and source timeline.
function courtSection(table, x) {
  const column = Math.max(table.x + 1e-6, Math.min(x, table.x + table.w - 1e-6));
  const edges = [];
  for (let i = 0; i < 4; i++) {
    const a = table.corners[i], b = table.corners[(i + 1) % 4];
    if (column < Math.min(a.x,b.x) || column > Math.max(a.x,b.x) || a.x === b.x) continue;
    edges.push(a.y + (b.y - a.y) * (column - a.x) / (b.x - a.x));
  }
  return edges.length ? [Math.min(...edges), Math.max(...edges)] : [table.y, table.y + table.h];
}

function nearSurface(p, table) {
  if (!table) return p.x > .05 && p.x < .95 && p.y > .14 && p.y < .82;
  if (p.x < table.x - .10 * table.w || p.x > table.x + 1.10 * table.w) return false;
  const [back, front] = courtSection(table, p.x);
  return p.y >= back - Math.max(.10, .70 * table.h) && p.y <= front + Math.max(.035, .20 * table.h);
}

// Independent fast movements near the surface can confirm a point. A toss or
// a stationary ball cannot confirm one on its own. Keep both ends of each flight.
function flightSegments(points, table) {
  const segments = [];
  const width = table?.w || .70, height = Math.max(table?.h || .35, .15);
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i], dt = b.t-a.t;
    if (dt < .009 || dt > .14 || !(nearSurface(a,table) && nearSurface(b,table))) continue;
    const dx = (b.x-a.x)/width, dy = (b.y-a.y)/height;
    // End-on views can have more travel in depth than across the frame.
    if (Math.hypot(dx,dy*.55) < Math.max(.010,dt*.19)) continue;
    if (Math.hypot(b.x-a.x,b.y-a.y) > .03+dt*2.9) continue;
    segments.push({a,b,dx,dy});
  }
  return segments;
}

// Look for the first floor impact along a continuous outgoing track. Image y
// increases downward, so a descent followed by an ascent is the bounce cue.
function outgoingEnd(points,pos,last,table,height){
  let previous=last,finish=last.t,lowest=null,descending=false;
  for(;pos<points.length;pos++){
    const p=points[pos],dt=p.t-previous.t;
    const travel=Math.hypot(p.x-previous.x,p.y-previous.y);
    // Accept a missed sample on a slow outgoing ball only if it reappears
    // close to the previous sighting, within the same brief flight.
    if(p.t-last.t>1.65 || dt>.85 || (dt>.58 && travel>.14) || travel>.035+dt*1.8)break;
    const below=table && p.y>courtSection(table,p.x)[1]+.17*height;
    if(below){
      if(p.y-previous.y>.012*height)descending=true;
      if(descending && (!lowest||p.y>lowest.y))lowest=p;
      if(lowest && lowest.y-p.y>.045*height)return {t:lowest.t,bounce:true};
    }
    if(p.t-last.t>1.10 && !lowest && !below)break;
    finish=p.t;previous=p;
  }
  return {t:lowest?.t??finish,bounce:false};
}

// A complete pass between the players that comes to rest at the receiving
// end is stronger evidence than a short or slow flight alone.
function looksLikeHandoff(flights, points, nextPoint, table, ends, serveCue, nextFlight) {
  if (!table || !ends || serveCue) return false;
  const first = flights[0].a, last = flights.at(-1).b;
  const sender = cueSide(first, ends), receiver = cueSide(last, ends);
  if (sender < 0 || receiver !== 1-sender || last.t-first.t < .32 ||
      last.t-first.t > 1.15 || nextFlight-last.t < 2.2) return false;
  const start = ends[sender], end = ends[receiver];
  const dx = end.x-start.x, dy = end.y-start.y;
  const axis = dx*dx+dy*dy;
  let descending = false, previous = first;
  for (const {a,b} of flights) {
    // Leave fragmented tracks, return strokes and possible table bounces alone.
    if (a.t-previous.t > .14 || ((b.x-a.x)*dx+(b.y-a.y)*dy)/axis < -.025)
      return false;
    const vertical = b.y-a.y;
    if (descending && vertical < -.012*table.h) return false;
    if (vertical > .024*table.h) descending = true;
    previous = b;
  }
  if (!descending) return false;
  const radius = .09*Math.min(table.w,table.h);
  const [back] = courtSection(table,last.x);
  if (last.y >= back-.03*table.h) return false;
  for (let i=nextPoint;i<points.length && points[i].t-last.t<=.60;i++) {
    const p=points[i];
    if (Math.hypot(p.x-last.x,p.y-last.y)>radius || cueSide(p,ends)!==receiver)
      return false;
    if (p.t-last.t>=.22) return true;
  }
  return false;
}

function pointInShot(points, duration, table, padding, shotStart, shotEnd, cues, ends, skipHandoffs) {
  const segments = flightSegments(points,table);
  const groups = [];
  const width = table?.w || .70, height = Math.max(table?.h || .35,.15);
  let group;
  for (const segment of segments) {
    if (!group || segment.a.t-group.at(-1).b.t > 1.25) {
      group = []; groups.push(group);
    }
    group.push(segment);
  }
  const ranges = [];
  let cursor = 0, cueIndex=0;
  for (let groupIndex=0;groupIndex<groups.length;groupIndex++) {
    const flights=groups[groupIndex];
    const first = flights[0].a, last = flights.at(-1).b;
    let xmin=first.x, xmax=first.x, ymin=first.y, ymax=first.y, travelX=0, travelY=0;
    for (const {a,b,dx,dy} of flights) {
      xmin=Math.min(xmin,a.x,b.x); xmax=Math.max(xmax,a.x,b.x);
      ymin=Math.min(ymin,a.y,b.y); ymax=Math.max(ymax,a.y,b.y);
      travelX+=Math.abs(dx); travelY+=Math.abs(dy);
    }
    const spanX=(xmax-xmin)/width, spanY=(ymax-ymin)/height;
    // Accept even an unreturned serve with one well-resolved flight. Short
    // clusters of jitter or someone bouncing a ball in place lack lateral/depth travel.
    const crosses = spanX>=.13 && travelX>=.065;
    const depth = spanY>=.23 && travelY>=.13 && (spanX>=.045 || (table && table.h>table.w*.8));
    while(cueIndex<cues.length && cues[cueIndex].t<first.t-1.85)cueIndex++;
    const side=cueSide(first,ends);
    const serveCue=serviceCue(cues,cueIndex,first.t,side);
    const shortServe=serveCue && first.t-serveCue.t<.7 && crosses;
    if ((flights.length<2 && !shortServe) || !(crosses || depth)) continue;
    let serve = first.t, finish = last.t;
    // Follow a nearby toss back from the first confirmed flight. Bound how much
    // dead time can be recovered when the ball was being held before service.
    while (cursor < points.length && points[cursor].t < first.t-1.05) cursor++;
    let pos=cursor;
    while (pos<points.length && points[pos].t<first.t) pos++;
    let next=first;
    for (let j=pos-1;j>=cursor;j--) {
      const p=points[j],dt=next.t-p.t;
      if (dt>.52 || Math.hypot((p.x-next.x)/width,(p.y-next.y)/height*.45)>.16+dt*1.8) break;
      serve=p.t; next=p;
    }
    if(serveCue && serveCue.t<serve)
      serve=Math.max(shotStart,serveCue.t);
    while (pos<points.length && points[pos].t<=last.t) pos++;
    if (skipHandoffs && looksLikeHandoff(flights,points,pos,table,ends,serveCue,
      groups[groupIndex+1]?.[0].a.t ?? Infinity)) continue;
    const outgoing=outgoingEnd(points,pos,last,table,height);
    finish=outgoing.t;
    // If the ball disappears near the receiver, keep a promptly observed
    // response. Limit the extension so collection after a point stays out.
    const receiver=cueSide(last,ends);
    if(!outgoing.bounce && receiver>=0){
      for(let i=cueIndex;i<cues.length && cues[i].t<=last.t+.62;i++){
        if(cues[i].t>=last.t && cues[i].side===receiver)finish=Math.max(finish,cues[i].t);
      }
    }
    const grace=outgoing.bounce?0:Math.min(.45,padding.after);
    ranges.push({start:Math.max(shotStart,serve-padding.before),end:Math.min(duration,shotEnd,finish+padding.after+grace)});
  }
  return ranges;
}

// A moving camera can interrupt a ball flight. Recover a short opening only
// when play reaches the cut, resumes promptly, and the new shot has both
// sustained motion and moving ball sightings inside the otherwise skipped time.
function playAfterCameraCut(points,motion,cut,nextStart,table){
  if(nextStart<=cut || nextStart-cut>1.6)return false;
  let previous=null,movingBall=false;
  for(const p of points){
    if(p.t>=nextStart)break;
    if(!nearSurface(p,table))continue;
    if(previous){
      const dt=p.t-previous.t,travel=Math.hypot(p.x-previous.x,p.y-previous.y);
      if(dt>0 && dt<=.5 && travel>.04 && travel<.035+dt*3.6){
        movingBall=true;break;
      }
    }
    previous=p;
  }
  if(!movingBall)return false;
  let last=cut,count=0;
  for(const sample of motion){
    if(sample.t<=cut)continue;
    if(sample.t>nextStart)break;
    if(sample.change<.18 || sample.t-last>.35)return false;
    last=sample.t;count++;
  }
  return count>=2 && nextStart-last<=.35;
}

export function pointRanges(points,duration,padding={before:1,after:.65},table=null,motion=[],aspect=16/9,{skipHandoffs=false}={}) {
  const cuts=motion.filter(sample=>sample.change>.78 && sample.t>0 && sample.t<duration).map(sample=>sample.t);
  const ranges=[];
  const ends=playerEnds(table,aspect);
  let index=0,motionIndex=0,start=0;
  for(const end of [...cuts,duration]){
    const first=index;
    while(index<points.length && points[index].t<end) index++;
    const firstMotion=motionIndex;
    while(motionIndex<motion.length && motion[motionIndex].t<end)motionIndex++;
    const shotMotion=motion.slice(firstMotion,motionIndex),shotPoints=points.slice(first,index);
    const cues=ends?strokeCues(shotMotion):[];
    const shotRanges=pointInShot(shotPoints,duration,table,padding,start,end,cues,ends,skipHandoffs);
    const opening=shotRanges[0];
    if(opening && ranges.at(-1)?.end===start && playAfterCameraCut(shotPoints,shotMotion,start,opening.start,table))
      opening.start=start;
    for(const r of shotRanges){
      const prev=ranges.at(-1);
      if(prev && r.start<=prev.end) prev.end=Math.max(prev.end,r.end);
      else if(r.end>r.start) ranges.push(r);
    }
    start=end;
  }
  return ranges;
}
