import {createReelPlayer} from './reel-player.mjs';
import {pointRanges} from './point-phases.mjs?v=3';
import {flightArea,fullCourt} from './vision.mjs';
const $=id=>document.getElementById(id), player=$('video'), picker=$('picker');
let file, duration=0, ranges=[], worker, previewEnd=null, objectURL, resultURL, loadId=0;
const reel=createReelPlayer(player,$('playReel'),$('fullVideo'),$('playbackNote'),()=>{previewEnd=null;});
let cachedScan=null, reviewed=false;
let livePreview=null;
const displayedRanges=()=>livePreview?.ranges||ranges;
let activeRequest=null, suspendedRequest=null, wasHidden=false;
let detectedArea=null, testTrack=null;
let court={...fullCourt}, ballPoints=[];
function status(message){
  const importing=$('workspace').hidden;
  $('importStatus').textContent=importing?message:'';
  $('status').textContent=importing?'':message;
}
$('detailsView').addEventListener('toggle',()=>{
  $('workspace').classList.toggle('detailed',$('detailsView').open);
  paintBall();
});
function invalidate(){if(resultURL) URL.revokeObjectURL(resultURL); resultURL=null; $('download').hidden=true; $('exportResult').textContent=''; }
function merged(){
  const output=[];
  for(const r of displayedRanges().map(r=>({...r})).sort((a,b)=>a.start-b.start)){
    const last=output.at(-1);
    if(last && r.start<=last.end) last.end=Math.max(last.end,r.end);
    else output.push(r);
  }
  return output;
}
function reduction(keptSeconds, sourceSeconds){
  if(!Number.isFinite(sourceSeconds)||sourceSeconds<=0||!Number.isFinite(keptSeconds))return '';
  const fraction=Math.min(1,Math.max(0,1-keptSeconds/sourceSeconds));
  return new Intl.NumberFormat('en',{style:'percent',maximumFractionDigits:1}).format(fraction)+' of runtime removed';
}
function stats(){
  const kept=merged(), seconds=kept.reduce((n,r)=>n+r.end-r.start,0);
  const hasRallies=displayedRanges().length>0;
  $('rallyCount').hidden=!hasRallies;
  const count=displayedRanges().length;
  $('rallyCount').textContent=count+(count===1?' rally':' rallies');
  const cutSummary=[clock(seconds)+' kept of '+clock(duration),reduction(seconds,duration)].filter(Boolean).join(' · ');
  $('reelHint').textContent=livePreview?clock(seconds)+' kept from '+clock(livePreview.scannedTo)+' scanned · '+reduction(seconds,livePreview.scannedTo)+' so far. Preview cuts may change as processing continues.':hasRallies?cutSummary
    :reviewed?cutSummary+'. Review skipped footage or adjust detection in Detailed view.'
    :'Find the rallies in your match to build your reel.';
  $('scan').textContent=reviewed||hasRallies?'Find rallies again':'Find rallies';
  $('scan').classList.toggle('primary',!hasRallies);
  $('exportPanel').hidden=!hasRallies||!!livePreview;
  reel.update(kept,activeRequest?.job==='analyze');
  renderGaps(kept);
  $('export').disabled=!seconds||!!worker;
  $('track').replaceChildren(...kept.map(r=>{
    const bar=document.createElement('i');
    bar.style.left=(100*r.start/duration)+'%';bar.style.width=(100*(r.end-r.start)/duration)+'%';return bar;
  }));
}
function clock(t){
  const tenths=Math.round(t*10);
  return Math.floor(tenths/600)+':'+((tenths%600)/10).toFixed(1).padStart(4,'0');
}
function renderGaps(kept){
  const gaps=[];
  let end=0;
  for(const r of kept){if(r.start-end>.01)gaps.push({start:end,end:r.start});end=r.end;}
  if(duration-end>.01)gaps.push({start:end,end:duration});
  $('gapPanel').hidden=!!livePreview||!reviewed||!gaps.length;
  $('gapSummary').textContent='Review skipped footage ('+gaps.length+')';
  $('gapRows').replaceChildren(...gaps.map(g=>{
    const row=document.createElement('div');row.className='gapRow';
    const label=document.createElement('span');label.textContent=clock(g.start)+' – '+clock(g.end);
    const play=document.createElement('button');play.textContent='Preview';play.setAttribute('aria-label','Preview skipped footage at '+clock(g.start));
    play.onclick=()=>{reel.leave();previewEnd=g.end;player.currentTime=g.start;player.play().catch(e=>status(e.message));};
    const keep=document.createElement('button');keep.textContent='Keep';keep.setAttribute('aria-label','Keep skipped footage at '+clock(g.start));
    keep.onclick=()=>{ranges.push({...g});ranges=merged();invalidate();draw();status('Added the skipped footage back to the reel.');};
    row.append(label,play,keep);return row;
  }));
}
function showPreset(){
  $('presetHint').textContent=$('preset').value==='original'
    ? 'Copies the original video and audio. Cuts expand to nearby keyframes and may include extra footage.'
    : 'Re-encodes the selected times. Resolution and frame rate are capped at the preset.';
}
$('preset').onchange=()=>{invalidate();showPreset();};showPreset();
function setBusy(value,redraw=true){
  $('localProcessing').classList.toggle('is-processing',value);
  for(const id of ['preset','areaMode','test','method','speed','scan','mode','before','after','add','replace','sample']) $(id).disabled=value;
  $('skipHandoffs').disabled=value||$('method').value!=='vision';
  $('rows').inert=value && activeRequest?.job!=='analyze';$('gapRows').inert=value;$('cancel').hidden=!value;$('progress').hidden=!value;$('progress').value=0;if(redraw)draw();
}
function draw(){
  $('rows').replaceChildren(...displayedRanges().map((r,i)=>{
    const row=document.createElement('div');row.className='row';
    const play=document.createElement('button');play.className='play';play.textContent='▶ Rally '+(i+1);play.setAttribute('aria-label','Play range '+(i+1));
    play.onclick=()=>{reel.leave();previewEnd=r.end;player.currentTime=r.start;player.play().catch(e=>status(e.message));};row.append(play);
    const times=document.createElement('span');times.className='range-time';
    function showTimes(){times.textContent=clock(r.start)+' – '+clock(r.end);}
    showTimes();row.append(times);
    for(const k of ['start','end']){
      const input=document.createElement('input');input.className='fine';input.type='number';input.step='.05';input.min=0;input.max=duration;input.value=r[k].toFixed(2);input.setAttribute('aria-label','Range '+(i+1)+' '+k+' in seconds');
      const update=()=>{
        const val=input.valueAsNumber;
        if(!Number.isFinite(val)||val<0||val>duration||(k==='start'?val>=r.end:val<=r.start))return false;
        if(r[k]!==val){r[k]=val;showTimes();invalidate();stats();}
        return true;
      };
      input.oninput=update;
      input.onchange=()=>{if(!update()){input.value=r[k].toFixed(2);status('Start must come before end, within the video duration.');}};
      input.disabled=!!worker||!!suspendedRequest;
      row.append(input);
    }
    const remove=document.createElement('button');remove.className='fine remove';remove.disabled=!!worker||!!suspendedRequest;remove.textContent='×';remove.setAttribute('aria-label','Remove range '+(i+1));remove.onclick=()=>{ranges.splice(i,1);invalidate();draw();};row.append(remove);return row;
  }));stats();
}
function stop(redraw=true){worker?.terminate();worker=null;activeRequest=null;suspendedRequest=null;livePreview=null;setBusy(false,redraw);}
function updateVisibility(){
  const visible=document.visibilityState==='visible';
  if (!visible && worker) wasHidden=true;
  if (visible && suspendedRequest) {
    const request=suspendedRequest;
    suspendedRequest=null;
    startWorker(request,undefined,true);
    status('Restarting after the browser interrupted processing…');
  } else worker?.postMessage({type:'visibility',visible});
}
document.addEventListener('visibilitychange',updateVisibility);
window.addEventListener('pageshow',updateVisibility);

function applyTrack(scan,mode,padding,message,skipHandoffs){
  testTrack=null;duration=scan.duration;
  ballPoints=scan.tracks[mode];
  const table=$('areaMode').value==='auto'?detectedArea?.table:null;
  ranges=pointRanges(ballPoints,duration,padding,table,scan.motion,player.videoWidth/player.videoHeight || 16/9,{
    skipHandoffs
  });reviewed=true;
  if(ranges.reduce((n,r)=>n+r.end-r.start,0)<duration*.25){
    $('gapPanel').open=true;message+=' Less than a quarter was kept. Preview skipped footage for missed points.';
  }
  draw();paintBall();
  status(message+(ranges.length?' Review the suggested cuts before exporting.':' No rallies found. Open Detailed view to adjust detection.'));
}
function run(job){
  if(!file||worker||suspendedRequest)return;
  if(job!=='test')invalidate();
  reel.leave();previewEnd=null;player.pause();
  if(job==='analyze')livePreview=null;status(job==='locate'?'Looking for the table nearest the center…':job==='test'?'Checking ball sightings at the playhead…':job==='analyze'?($('method').value==='vision'?'Following moving ball candidates inside the selected area…':'Listening for paddle and ball impacts…'):'Exporting with the selected quality…');
  const mode=$('mode').value, speed=$('speed').value;
  const skipHandoffs=$('skipHandoffs').checked;
  const padding={before:Number($('before').value),after:Number($('after').value)};
  const table=$('areaMode').value==='auto'?detectedArea?.table:null;
  const key=JSON.stringify([court,table,speed]);
  if(job==='analyze' && $('method').value==='vision' && cachedScan?.key===key){
    applyTrack(cachedScan,mode,padding,'Cuts recalculated with your current settings using the previous ball scan.',skipHandoffs);
    return;
  }
  startWorker({job,file,court,table,playhead:player.currentTime,method:$('method').value,mode,speed,skipHandoffs,padding,preset:$('preset').value,ranges:merged()},key);
}
function startWorker(request,key=JSON.stringify([request.court,request.table,request.speed]),retried=false){
  const {job,mode,padding,skipHandoffs}=request;
  const started=performance.now();
  activeRequest=request;
  wasHidden=document.visibilityState!=='visible';
  try{worker=new Worker(new URL('./media-worker.mjs?v=settings1', import.meta.url),{type:'module'});}catch(e){stop();status(e.message);return;}
  setBusy(true);
  const currentWorker=worker;
  function recover() {
    const hidden=document.visibilityState!=='visible';
    if (retried || !(wasHidden || hidden) || !['analyze','export'].includes(job)) return false;
    currentWorker.terminate();
    worker=null;
    livePreview=null;
    if (hidden) {
      suspendedRequest=request;
      status('The browser interrupted processing. Return to PongClip to restart.');
    } else {
      startWorker(request,key,true);
      status('Restarting after the browser interrupted processing…');
    }
    return true;
  }
  worker.onerror=e=>{if(worker!==currentWorker||recover())return;stop();status('Processing failed. '+(e.message||'Try desktop Chrome or use the CLI.'));};
  worker.onmessage=({data})=>{
    if(worker!==currentWorker)return;
    if(data.type==='preview'){
      livePreview={ranges:data.ranges,scannedTo:data.scannedTo};
      draw();return;
    }
    if(data.type==='notice'){status(data.message);return;}
    if(data.type==='progress'){$('progress').value=data.fraction;return;}
    if(data.type==='error' && recover())return;
    stop(data.type!=='cuts');
    if(data.type==='error'){if(job==='locate'){showArea();status('Using the full frame. Choose Find rallies to continue.');}else status(data.message);return;}
    if(data.type==='area'){
      detectedArea=data.table?{table:data.table,court:flightArea(data.table,data.width,data.height)}:null;
      showArea();status('');return;
    }
    if(data.type==='test'){
      testTrack=data;$('overlay').checked=true;player.currentTime=data.start;previewEnd=data.end;
      paintBall(data.start);
      status('Ball candidate in '+data.sightings.length+' of '+data.sampled+' sampled frames in this test. Check the dot against the ball.');
      player.play().catch(()=>{});return;
    }
    if(data.type==='cuts' && data.tracks){
      cachedScan={key,tracks:data.tracks,motion:data.motion||[],duration:data.duration};
      const elapsed=((performance.now()-started)/1000).toFixed(1);
      applyTrack(cachedScan,mode,padding,data.restored?'Previous ball scan restored from this device in '+elapsed+' s.':'Ball scan finished in '+elapsed+' s.',skipHandoffs);
      return;
    }
    if(data.type==='cuts'){reviewed=true;duration=data.duration;ranges=data.ranges;ballPoints=data.points||[];draw();paintBall();
      status(ranges.length?'Suggested cuts are ready. Review them before exporting.':'No rallies found. Increase sensitivity or add ranges manually.');}
    if(data.type==='file'){
      resultURL=URL.createObjectURL(data.blob);
      const a=$('download');a.href=resultURL;a.download=file.name.replace(/\.[^.]+$/,'')+'-rallies.'+data.ext;a.hidden=false;
      const exportSummary=[clock(data.duration)+' exported',reduction(data.duration,duration)].filter(Boolean).join(' · ');
      $('exportResult').textContent=exportSummary;
      status(($('preset').value==='original'?'Original video and audio copied.':data.width+' × '+data.height+' at '+data.fps.toFixed(2)+' fps.'));
    }
  };
  worker.postMessage({type:'visibility',visible:document.visibilityState==='visible'});
  worker.postMessage(request);
}
function load(f){
  if(!f)return;
  ++loadId;reel.leave();cachedScan=null;reviewed=false;$('gapPanel').open=false;stop();detectedArea=null;$('areaMode').value='auto';court={...fullCourt};testTrack=null;ballPoints=[];showArea();paintBall();invalidate();file=f;ranges=[];duration=0;previewEnd=null;
  if(objectURL)URL.revokeObjectURL(objectURL);
  objectURL=URL.createObjectURL(file);player.src=objectURL;
  $('filename').textContent=f.name;$('empty').hidden=true;$('workspace').hidden=false;
  $('editor').scrollIntoView({behavior:'smooth',block:'start'});draw();$('areaHint').textContent='Looking for the center table…';run('locate');
}
player.onloadedmetadata=()=>{if(Number.isFinite(player.duration)){duration=player.duration;stats();}};
player.ontimeupdate=()=>{paintBall();if(previewEnd!==null&&player.currentTime>=previewEnd){player.pause();previewEnd=null;}};
$('choose').onclick=$('replace').onclick=()=>picker.click();
picker.onchange=()=>{load(picker.files[0]);picker.value='';};
$('sample').onclick=async()=>{
  const id=++loadId;
  try{status('Opening the sample match…');const res=await fetch('./sample.mp4');if(!res.ok)throw Error('Sample download failed.');
    const blob=await res.blob();if(id===loadId)load(new File([blob],'Ravne league final.mp4',{type:'video/mp4'}));}
  catch(e){if(id===loadId)status(e.message);}
};
for(const event of ['dragover','dragleave','drop']) $('dropZone').addEventListener(event,e=>{
  e.preventDefault();$('dropZone').classList.toggle('over',event==='dragover');
  if(event==='drop')load(e.dataTransfer.files[0]);
});
$('scan').onclick=()=>run('analyze');$('export').onclick=()=>run('export');
$('cancel').onclick=()=>{stop();status('Processing cancelled.');};
$('add').onclick=()=>{
  if(!duration)return;
  const start=Math.min(player.currentTime,Math.max(0,duration-.1));
  reviewed=true;ranges.push({start,end:Math.min(duration,start+3)});invalidate();draw();$('rows').lastElementChild?.scrollIntoView({block:'nearest'});
};

function paintBall(time=player.currentTime){
  const dot=$('ballDot');
  const points=testTrack && time>=testTrack.start && time<testTrack.end ? testTrack.sightings : ballPoints;
  let lo=0,hi=points.length;
  while(lo<hi){const mid=(lo+hi)>>1;if(points[mid].t<time)lo=mid+1;else hi=mid;}
  const a=points[lo-1],b=points[lo],p=a&&(!b||time-a.t<b.t-time)?a:b;
  dot.hidden=$('method').value!=='vision'||!$('overlay').checked||!p||Math.abs(time-p.t)>.033;
  if(!dot.hidden){dot.style.left=p.x*100+'%';dot.style.top=p.y*100+'%';}
}
if(player.requestVideoFrameCallback){
  const onFrame=(_,frame)=>{reel.advance();paintBall(frame.mediaTime);player.requestVideoFrameCallback(onFrame);};player.requestVideoFrameCallback(onFrame);
}
$('overlay').onchange=()=>paintBall();
function outline(id,rect){
  const el=$(id);el.hidden=!rect;
  if(rect)Object.assign(el.style,{left:rect.x*100+'%',top:rect.y*100+'%',width:rect.w*100+'%',height:rect.h*100+'%'});
}
function showArea(){
  const vision=$('method').value==='vision';
  const automatic=$('areaMode').value==='auto';
  const area=automatic?detectedArea:null;
  court=area?.court||{...fullCourt};
  const corners=vision&&area?.table.corners;
  $('tableOutline').toggleAttribute('hidden',!corners);
  $('tableEdges').setAttribute('points',corners?corners.map(p=>p.x+','+p.y).join(' '):'');
  outline('areaOutline',vision?area?.court:null);
  $('trackingGroup').hidden=!vision;$('areaControl').hidden=!vision;$('test').hidden=!vision;$('areaHint').hidden=!vision;
  $('areaHint').textContent=area?'The white outline marks the table. Inside the green search area, PongClip follows the ball and checks player movement for hidden serves.'
    :automatic?'No consistent center table found. Tracking the full frame.':'Tracking the full frame.';
}
$('areaMode').onchange=()=>{
  testTrack=null;ballPoints=[];showArea();paintBall();
  status('Choose Find rallies to apply the tracking area, or test three seconds first.');
};
$('test').onclick=()=>run('test');
$('method').onchange=()=>{$('skipHandoffs').disabled=$('method').value!=='vision';$('speedControl').hidden=$('method').value!=='vision';showArea();testTrack=null;paintBall();status('Select Find rallies to apply the new detection method.');};
