import {DecoderLifecycle} from './decoder-lifecycle.mjs?v=background1';
import {scanWithCache} from './scan-cache.mjs';
import {openBallDetector} from './ball-inference.mjs';
import {WIDTH,HEIGHT,AREA,RallyTracker,collectCandidates,replayCandidates,changedFraction,putFrame,fromCourt} from './vision.mjs?v=3';
import {Input, BlobSource, ALL_FORMATS, AudioSampleSink, AudioSampleSource, VideoSampleSink, CanvasSink, CanvasSource, Mp4OutputFormat, WebMOutputFormat, canEncodeVideo, canEncodeAudio} from './vendor/media.mjs';
import {ImpactEnvelope, detect} from './detector.mjs?v=security1';
import {sampleTimes,thumbnailSize,tabletopCandidate,stableTable} from './table.mjs';
import {copyOriginal,blobOutput} from './export.mjs';
import {pointRanges} from './point-phases.mjs?v=3';
import {playerMasks,playerActivity} from './player-motion.mjs';
const lifecycle=new DecoderLifecycle(message=>postMessage({type:'notice',message}));
let lastReport=0;
function progress(fraction) {
  if (performance.now()-lastReport>140) {
    postMessage({type:'progress', fraction:Math.max(0,Math.min(1,fraction))}); lastReport=performance.now();
  }
}
async function analyze(track,duration,origin,mode,padding) {
  if (!track || !await track.canDecode()) throw Error('Automatic detection needs a readable audio track. Add ranges manually or use the CLI to decode this file.');
  const meter=new ImpactEnvelope(await track.getSampleRate(), duration);
  for await (const s of new AudioSampleSink(track).samples()) {
    try {
      const data=new Float32Array(s.numberOfFrames);
      s.copyTo(data,{planeIndex:0,format:'f32-planar'});
      if (s.timestamp+s.duration>origin) meter.push(data,Math.max(0,s.timestamp-origin));
      progress((s.timestamp-origin)/duration);
    } finally { s.close(); }
  }
  return detect(meter.levels,duration,mode,padding);
}
function* times(start,end,fps) { for(let n=0;start+n/fps<end-1e-6;n++) yield start+n/fps; }
async function writeAudio(track,source,start,end,offset) {
  for await (const s of new AudioSampleSink(track).samples(Math.max(0,start-.12),end)) {
    try {
      const from=Math.max(0,Math.ceil((start-s.timestamp)*s.sampleRate));
      const to=Math.min(s.numberOfFrames,Math.round((end-s.timestamp)*s.sampleRate));
      if (from>=to) continue;
      const slice=s.trim(from,to);
      try { slice.setTimestamp(offset+Math.max(0,slice.timestamp-start)); await source.add(slice); }
      finally {slice.close();}
    } finally {s.close();}
  }
}
async function locateTable(video,origin,duration){
  const w=await video.getDisplayWidth(),h=await video.getDisplayHeight();
  const {width,height}=thumbnailSize(w,h);
  const sink=new CanvasSink(video,{width,height,fit:'fill',poolSize:1});
  const samples=[];
  for await(const frame of sink.canvasesAtTimestamps(sampleTimes(duration).map(t=>origin+t))){
    if(!frame){samples.push(null);continue;}
    const rgba=frame.canvas.getContext('2d').getImageData(0,0,width,height).data;
    samples.push(tabletopCandidate(rgba,width,height));
  }
  return {table:stableTable(samples),width:w,height:h};
}
async function trackBall(video,origin,duration,{court,table,speed,job,playhead,mode,padding,skipHandoffs=false}){
  if(!await video.canDecode())throw Error('This browser cannot decode the video for tracking. Use the CLI or try another browser.');
  const w=await video.getDisplayWidth(),h=await video.getDisplayHeight();
  const crop={left:Math.round(court.x*w),top:Math.round(court.y*h),width:Math.max(1,Math.round(court.w*w)),height:Math.max(1,Math.round(court.h*h))};
  const transform=fromCourt({x:crop.left/w,y:crop.top/h,w:crop.width/w,h:crop.height/h},w,h);
  const masks=playerMasks(table,transform,w/h);
  const makeTrackers=()=>Object.fromEntries(['balanced','sensitive','strict'].map(mode=>[mode,new RallyTracker(mode,transform)]));
  const trackers=makeTrackers();
  const canvas=new OffscreenCanvas(WIDTH,HEIGHT);
  const context=canvas.getContext('2d',{alpha:false});
  const fit={fit:'contain',crop};
  const tensor=new Float32Array(9*AREA);
  const detector=openBallDetector(tensor);
  postMessage({type:'notice',message:'Tracking the ball on the selected court…'});
  const motion=[];
  const motionCtx=new OffscreenCanvas(32,18).getContext('2d',{alpha:false,willReadFrequently:true});
  let lastThumb,olderThumb,nextMotion=0;
  function sampleMotion(frame,t){
    frame.drawWithFit(motionCtx,fit);
    const rgba=motionCtx.getImageData(0,0,32,18).data,thumb=new Uint8Array(32*18);
    for(let i=0;i<thumb.length;i++)thumb[i]=(rgba[i*4]+2*rgba[i*4+1]+rgba[i*4+2])/4;
    if(lastThumb){
      const change=changedFraction(lastThumb,thumb);
      const players=playerActivity(olderThumb||lastThumb,thumb,masks,change);
      motion.push({t,change,players});
    }
    olderThumb=lastThumb;lastThumb=thumb;nextMotion=t+.12;
  }
  // The fine pass can request exactly the same three frames as the broad pass.
  // Cache candidates before tracking so each pass still applies its own history.
  const reuse=speed==='fast' && job==='analyze';
  const batches=new Map();
  let cacheWeight=0;
  const maxWeight=120000; // Includes empty batches; bounded independently of match length.
  function remember(key,batch){
    const weight=4+batch.reduce((sum,points)=>sum+points.length,0);
    if(weight>maxWeight || batches.has(key))return;
    while(cacheWeight+weight>maxWeight){
      const first=batches.keys().next().value;
      cacheWeight-=batches.get(first).weight;
      batches.delete(first);
    }
    batches.set(key,{batch,weight});
    cacheWeight+=weight;
  }
  let lastPreview=0;
  function preview(scannedTo,points=trackers[mode].points,force=false){
    if(job!=='analyze' || (!force && performance.now()-lastPreview<2000))return;
    lastPreview=performance.now();
    postMessage({
      type:'preview',scannedTo,
      ranges:pointRanges(points,scannedTo,padding,table,motion,w/h,{skipHandoffs})
    });
  }
  async function scan(start,end,interval,target,report,measureMotion=false){
    const times=[], allTrackers=Object.values(target);
    const minimum=Math.min(...allTrackers.map(tracker=>tracker.threshold));
    let nextStart=start,activeUntil=-1;
    for await(const frame of lifecycle.samples((start,end)=>new VideoSampleSink(video).samples(start,end),origin+start,origin+end)){
      const t=Math.max(0,frame.timestamp-origin);
      try{
        if(measureMotion && t+.001>=nextMotion)sampleMotion(frame,t);
        if(!times.length && t+.001<nextStart)continue;
        if(times.length && t-times.at(-1)<1/32-.0001)continue;
        frame.drawWithFit(context,fit);
      }finally{frame.close();}
      const pixels=context.getImageData(0,0,WIDTH,HEIGHT).data;
      putFrame(pixels,4,tensor,times.length);times.push(t);
      if(times.length<3)continue;
      const key=reuse ? times.join(',') : null;
      let candidates=reuse && !measureMotion ? batches.get(key)?.batch : null;
      if(!candidates){
        candidates=collectCandidates(await detector.run(),times.length,transform,minimum);
        if(reuse && measureMotion)remember(key,candidates);
      }
      replayCandidates(allTrackers,candidates,times);
      const lastPoint=target.balanced?.points.at(-1);
      if(lastPoint && t-lastPoint.t<.11)activeUntil=t+.70;
      nextStart=times[0]+(interval>.2 && t<activeUntil ? .24 : interval);times.length=0;report(t);
    }
  }
  try{
    if(job==='test'){
      const start=Math.max(0,Math.min(playhead,duration-3)),end=Math.min(duration,start+3);
      const sightings=[];
      const tracker=new RallyTracker(mode,transform,sightings);
      let sampled=0;
      await scan(start,end,0,{[mode]:tracker},t=>{sampled+=3;progress((t-start)/(end-start));});
      return {start,end,sightings,sampled};
    }
    const fast=speed==='fast';
    await scan(0,duration,fast ? .40 : .12,trackers,t=>{progress(t/duration*(fast ? .78 : 1));preview(t);},true);
    preview(duration,trackers[mode].points,true);
    if(fast){
      // Only revisit the serve and exit of a proposed point. Rechecking the
      // interior of long rallies used to account for much of a second scan.
      const rough=pointRanges(trackers.sensitive.points,duration,{before:0,after:0},table,motion,w/h);
      const windows=[];
      function addWindow(start,end){
        start=Math.max(0,start);end=Math.min(duration,end);
        const last=windows.at(-1);
        if(last && start<=last.end)last.end=Math.max(last.end,end);
        else if(end>start)windows.push({start,end});
      }
      for(const r of rough){
        addWindow(r.start-.90,r.start+.18);
        addWindow(r.end-.20,r.end+1.45);
      }
      // Short, incompletely resolved tracks deserve a second look as well.
      if(!rough.length)for(const p of trackers.sensitive.points)addWindow(p.t-.55,p.t+.55);
      const extra=Object.fromEntries(Object.keys(trackers).map(k=>[k,[]]));
      const total=windows.reduce((sum,r)=>sum+r.end-r.start,0);
      let elapsed=0;
      if(windows.length)postMessage({type:'notice',message:'Checking the serve and the ball’s exit…'});
      for(const {start,end} of windows){
        const fine=makeTrackers();
        await scan(start,end,.12,fine,t=>progress(.78+.22*(elapsed+t-start)/total));
        for(const key of Object.keys(fine))for(const p of fine[key].points)extra[key].push(p);
        elapsed+=end-start;
        const points=trackers[mode].points.concat(extra[mode]).sort((a,b)=>a.t-b.t);
        preview(duration,points.filter((p,i)=>!i||p.t-points[i-1].t>.00001));

      }
      for(const key of Object.keys(trackers)){
        const sorted=trackers[key].points.concat(extra[key]).sort((a,b)=>a.t-b.t);
        trackers[key].points=sorted.filter((p,i)=>!i||p.t-sorted[i-1].t>.00001);
      }
    }
  }finally{await detector.close();}
  const tracks={};
  for(const [mode,tracker] of Object.entries(trackers)){
    tracks[mode]=tracker.points.map(({x,y,t})=>({x,y,t}));
  }
  return {tracks,motion};
}
async function render(video,audio,ranges,origin,preset) {
  if(preset==='original'){
    const file=await copyOriginal(video,audio,ranges,origin,progress);
    postMessage({type:'file',...file});return;
  }
  if (!video || !await video.canDecode()) throw Error('This browser cannot decode the video. Try desktop Chrome or the CLI.');
  if (audio && !await audio.canDecode()) throw Error('This browser cannot decode the soundtrack. Use the CLI to preserve it.');
  const w=await video.getDisplayWidth(),h=await video.getDisplayHeight();
  const small=preset==='720';
  const stats=await video.computePacketStats(180);
  const fps=Math.min(small?30:60,Number.isFinite(stats.averagePacketRate)&&stats.averagePacketRate>0?stats.averagePacketRate:30);
  const scale=Math.min(1,(small?1280:1920)/Math.max(w,h),(small?720:1080)/Math.min(w,h));
  const width=Math.max(2,2*Math.round(w*scale/2)),height=Math.max(2,2*Math.round(h*scale/2));
  const bitrate=small?3_000_000:Math.max(4_000_000,Math.round(width*height*fps*.15));
  const config={width,height,frameRate:fps,bitrate};
  const aconfig=audio ? {numberOfChannels:await audio.getNumberOfChannels(),sampleRate:await audio.getSampleRate()} : {};
  let codecs;
  for (const pair of [['avc','aac','mp4'],['vp8','opus','webm'],['vp9','opus','webm']]) {
    if (await canEncodeVideo(pair[0],config) && (!audio || await canEncodeAudio(pair[1],aconfig))) {codecs=pair;break;}
  }
  if (!codecs) throw Error('This browser has no compatible video encoder. Try desktop Chrome or use the CLI.');
  const [vc,ac,ext]=codecs;
  const {output:out,blob}=blobOutput(ext==='mp4'?new Mp4OutputFormat({fastStart:false}):new WebMOutputFormat());
  const canvas=new OffscreenCanvas(width,height),ctx=canvas.getContext('2d');
  const videos=new CanvasSource(canvas,{codec:vc,bitrate});
  const sink=new CanvasSink(video,{width,height,fit:'contain',poolSize:1});
  out.addVideoTrack(videos,{frameRate:fps});
  const sounds=audio?new AudioSampleSource({codec:ac,bitrate:small?128000:192000}):null;
  if(sounds) out.addAudioTrack(sounds);
  const total=ranges.reduce((n,r)=>n+r.end-r.start,0);
  await out.start();
  let offset=0;
  for(const r of ranges) {
    const start=origin+r.start,end=origin+r.end;
    const frames=async()=>{
      let n=0;
      for await(const frame of sink.canvasesAtTimestamps(times(start,end,fps))) {
        const time=n++/fps;
        if(frame) ctx.drawImage(frame.canvas,0,0);
        await videos.add(offset+time,Math.min(1/fps,end-start-time));
        progress((offset+time)/total);
      }
    };
    await Promise.all([frames(),sounds?writeAudio(audio,sounds,start,end,offset):null]);
    offset+=end-start;
  }
  videos.close(); sounds?.close(); await out.finalize();
  postMessage({type:'file',ext,blob:blob(),duration:total,width,height,fps});
}
self.onmessage=async({data})=>{
  if(data.type==='visibility'){lifecycle.setVisible(data.visible);return;}
  let input;
  try {
    input=new Input({formats:ALL_FORMATS,source:new BlobSource(data.file)});
    const video=await input.getPrimaryVideoTrack(),audio=await input.getPrimaryAudioTrack();
    if(!video) throw Error('No video track found.');
    const origin=Math.max(0,await input.getFirstTimestamp());
    const duration=(await input.computeDuration())-origin;
    if(!Number.isFinite(origin)||!Number.isFinite(duration)||duration<=0)throw Error('Invalid media timeline.');
    if(data.job==='locate'){
      postMessage({type:'area',...await locateTable(video,origin,duration)});
    } else if(data.job==='test'){
      postMessage({type:'test',...await trackBall(video,origin,duration,data)});
    } else if(data.job==='analyze') {
      const result=data.method==='sound' ? {ranges:await analyze(audio,duration,origin,data.mode,data.padding),points:[]} : await scanWithCache(data.file,data,()=>trackBall(video,origin,duration,data));
      postMessage({type:'cuts',duration,...result});
    } else await render(video,audio,data.ranges,origin,data.preset);
  } catch(e){postMessage({type:'error',message:e.message||String(e)});}
  finally{input?.dispose();}
};
