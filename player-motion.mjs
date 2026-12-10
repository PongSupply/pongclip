// Infer which opposite edges are the baselines. Perspective foreshortening can
// make the long sides look shorter on screen. The diagonals bisect one another
// in 3D, giving the relative depths of all four corners on their camera rays.
export function playerEnds(table,aspect=16/9){
  if(!table?.corners)return null;
  const [a,b,c,d]=table.corners;
  const rx=c.x-a.x,ry=c.y-a.y,sx=d.x-b.x,sy=d.y-b.y;
  const det=rx*sy-ry*sx;
  if(Math.abs(det)<1e-7)return null;
  const x=b.x-a.x,y=b.y-a.y;
  const t=(x*sy-y*sx)/det,u=(x*ry-y*rx)/det;
  const depths=[1-t,1-u,t,u];
  const world=table.corners.map((p,i)=>[(p.x-.5)*depths[i],(p.y-.5)*depths[i]/aspect,depths[i]]);
  const lengths=world.map((p,i)=>Math.hypot(...p.map((v,j)=>v-world[(i+1)%4][j])));
  const first=lengths[0]+lengths[2]<lengths[1]+lengths[3]?0:1;
  return [first,first+2].map(i=>{
    const p=table.corners[i],q=table.corners[(i+1)%4];
    return {x:(p.x+q.x)/2,y:(p.y+q.y)/2};
  });
}

export function playerMasks(table,transform,aspect){
  const ends=playerEnds(table,aspect);
  if(!ends)return null;
  const masks=[[],[]];
  const span=Math.max(table.w,table.h/aspect);
  for(let i=0;i<32*18;i++){
    const p=transform((i%32+.5)/32,(Math.floor(i/32)+.5)/18);
    if(!p)continue;
    const distances=ends.map((end,k)=>{
      const other=ends[1-k];
      const dx=(p.x-end.x-.18*(end.x-other.x))/(.35*span);
      const dy=(p.y-end.y-.18*(end.y-other.y)+.19*span*aspect)/(.30*span*aspect);
      return dx*dx+dy*dy;
    });
    const k=distances[0]<distances[1]?0:1;
    if(distances[k]<1)masks[k].push(i);
  }
  return masks.every(mask=>mask.length>=6)?masks:null;
}

export function playerActivity(previous,current,masks,sceneChange){
  if(!masks||sceneChange>.60)return null;
  return masks.map(mask=>{
    let activity=0;
    for(const i of mask)activity+=Math.min(1,Math.max(0,(Math.abs(previous[i]-current[i])-10)/32));
    return Math.max(0,activity/mask.length-.25*sceneChange);
  });
}

// A local acceleration after a quieter sample is a possible stroke. Continuous
// walking and large camera changes are poor evidence of a serve or return.
export function strokeCues(motion){
  const cues=[];
  for(let i=1;i<motion.length;i++){
    const now=motion[i],prev=motion[i-1];
    if(!now.players||!prev.players||now.t-prev.t>.65)continue;
    for(let side=0;side<2;side++){
      const value=now.players[side],rise=value-prev.players[side];
      if(value>=.048 && rise>=.024 && value>=prev.players[side]*1.30 && value>=now.players[1-side]*.9)
        cues.push({t:(prev.t+now.t)/2,side,power:rise});
    }
  }
  return cues;
}

export function cueSide(p,ends){
  if(!ends)return -1;
  const [a,b]=ends,dx=b.x-a.x,dy=b.y-a.y;
  const along=((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy);
  return along<.40?0:along>.60?1:-1;
}

// A player can screen the entire toss. Look for an initiating stroke and a
// response from the other end shortly before the first visible ball flight.
export function serviceCue(cues,from,first,side){
  let direct=null;
  for(let i=from;i<cues.length && cues[i].t<=first+.12;i++){
    const cue=cues[i];
    if(cue.t<first-1.85)continue;
    if(cue.t>=first-1.05 && (side<0 || cue.side===side) && !direct)direct=cue;
    for(let j=i+1;j<cues.length && cues[j].t<=Math.min(first+.12,cue.t+1.15);j++){
      if(cues[j].side!==cue.side && cues[j].t-cue.t>=.18)return cue;
    }
  }
  return direct;
}
