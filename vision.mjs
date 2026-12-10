// Three contiguous images, in the BGR order and normalization of the trained checkpoint.
export const WIDTH=384, HEIGHT=216, AREA=WIDTH*HEIGHT;
export const fullCourt={x:0,y:0,w:1,h:1};
// Convert the tabletop's image-space bounding box to a search area in display pixels.
export function flightArea(table,width,height){
  const span=Math.max(table.w*width,table.h*height);
  const side=.45*span/width,top=.45*span/height,bottom=.20*span/height;
  const x=Math.max(0,table.x-side),y=Math.max(0,table.y-top);
  return {x,y,w:Math.min(1,table.x+table.w+side)-x,h:Math.min(1,table.y+table.h+bottom)-y};
}
const means=[.485,.456,.406],std=[.229,.224,.225];
const normalized=means.map((mean,c)=>Float32Array.from({length:256},(_,v)=>(v/255-mean)/std[c]));
export function putFrame(pixels,channels,input,index){
  for(let c=0;c<3;c++){
    const offset=(index*3+c)*AREA,lookup=normalized[c];
    for(let i=0,j=2-c;i<AREA;i++,j+=channels)input[offset+i]=lookup[pixels[j]];
  }
}
export class RallyTracker{
  constructor(mode,transform,sightings=null){
    this.threshold={strict:.83,balanced:.70,sensitive:.50}[mode]??.70;
    this.sightings=sightings;this.transform=transform;this.points=[];this.last=null;
  }
  observe(heatmaps,times){
    observeBatch([this],heatmaps,times,this.transform);
  }
  observeCandidates(candidates,t){
    let best=null;
    for(const point of candidates){
      const confidence=point.confidence;
      if(confidence<this.threshold)continue;
      let score=confidence;
      if(this.last && t-this.last.t<.15){
        const dist=Math.hypot(point.x-this.last.x,point.y-this.last.y);
        if(dist>.40)continue;
        score-=dist*.15;
      }
      if(!best||score>best.score)best={...point,t,score};
    }
    if(best){
      this.sightings?.push({x:best.x,y:best.y,t});
      const q=this.last;
      if(q && t-q.t<=.48){
        const d=Math.hypot(best.x-q.x,best.y-q.y),dt=t-q.t;
        if(dt>0&&d>Math.max(.003,.026*dt)&&d<.035+dt*3.6){
          if(!this.points.length||q.t>this.points.at(-1).t)this.points.push(q);
          this.points.push(best);
        }
      }
      this.last=best;
    }
  }

}

export function observeBatch(trackers,heatmaps,times,transform){
  const minimum=Math.min(...trackers.map(tracker=>tracker.threshold));
  replayCandidates(trackers, collectCandidates(heatmaps,times.length,transform,minimum), times);
}

export function collectCandidates(heatmaps,frameCount,transform,minimum){
  const batch=[];
  for(let frame=0;frame<frameCount;frame++){
    const candidates=[], offset=frame*AREA;
    for(let i=0;i<AREA;i++){
      const confidence=heatmaps[offset+i];
      if(confidence<minimum)continue;
      const point=transform((i%WIDTH+.5)/WIDTH,(Math.floor(i/WIDTH)+.5)/HEIGHT);
      if(point)candidates.push({...point,confidence});
    }
    batch.push(candidates);
  }
  return batch;
}

export function replayCandidates(trackers,batch,times){
  for(let frame=0;frame<times.length;frame++){
    for(const tracker of trackers)tracker.observeCandidates(batch[frame],times[frame]);
  }
}

// Map a letterboxed model image back to the original frame, excluding padding.
export function fromCourt(court,w,h){
  const k=Math.min(WIDTH/(court.w*w),HEIGHT/(court.h*h));
  const dx=(WIDTH-k*court.w*w)/2,dy=(HEIGHT-k*court.h*h)/2;
  return (x,y)=>{
    const tx=(x*WIDTH-dx)/(k*w),ty=(y*HEIGHT-dy)/(k*h);
    return tx<0||ty<0||tx>court.w||ty>court.h?null:{x:court.x+tx,y:court.y+ty};
  };
}

export function motionThumbnail(pixels,channels=4){
  const thumb=new Uint8Array(32*18);
  for(let row=0;row<18;row++)for(let col=0;col<32;col++){
    let sum=0;
    for(let y=2;y<12;y+=4)for(let x=2;x<12;x+=4){
      const i=channels*((row*12+y)*WIDTH+col*12+x);
      sum+=(pixels[i]+2*pixels[i+1]+pixels[i+2])/4;
    }
    thumb[row*32+col]=sum/9;
  }
  return thumb;
}
export function changedFraction(previous,current){
  let changed=0;
  for(let i=0;i<current.length;i++)if(Math.abs(previous[i]-current[i])>=12)changed++;
  return changed/current.length;
}
