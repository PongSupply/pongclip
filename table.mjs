// Locate broad, flat blue or green playing surfaces in a small RGB image.
// Multiple luminance thresholds allow for glare, dark tables and blue barriers.
function surfaceMask(pixels,w,h,green,minimum){
  const size=w*h,mask=new Uint8Array(size);
  for(let p=0;p<size;p++){
    const i=4*p,r=pixels[i],g=pixels[i+1],b=pixels[i+2];
    const colored=green ? g-r>=5 && g-b>=1 : b-r>=4 && b-g>=3;
    if(colored && (r+2*g+b)/4>=minimum)mask[p]=1;
  }
  // Majority filtering breaks thin links to the net, legs and lettering.
  const clean=new Uint8Array(size);
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    const i=y*w+x;
    const sum=mask[i-w-1]+mask[i-w]+mask[i-w+1]+mask[i-1]+mask[i]+mask[i+1]+mask[i+w-1]+mask[i+w]+mask[i+w+1];
    clean[i]=Number(sum>=5);
  }
  return clean;
}
// A convex hull of the surface pixels supplies an initial estimate of its four edges.
function cross(a,b,c){return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);}
function surfaceCorners(top,bottom,left){
  const points=[];
  for(let col=0;col<bottom.length;col++){
    if(bottom[col]<0)continue;
    points.push({x:left+col+.5,y:top[col]+.5},{x:left+col+.5,y:bottom[col]+.5});
  }
  function half(ordered){
    const hull=[];
    for(const p of ordered){
      while(hull.length>=2&&cross(hull.at(-2),hull.at(-1),p)<=0)hull.pop();
      hull.push(p);
    }
    hull.pop();return hull;
  }
  const hull=half(points).concat(half(points.reverse()));
  while(hull.length>4){
    let smallest=Infinity,index=0;
    for(let i=0;i<hull.length;i++){
      const area=cross(hull[(i+hull.length-1)%hull.length],hull[i],hull[(i+1)%hull.length]);
      if(area<smallest){smallest=area;index=i;}
    }
    hull.splice(index,1);
  }
  return hull;
}
function fitEdge(a,b,pixels,w,h){
  const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy);
  if(length<4)return null;
  const nx=-dy/length,ny=dx/length;
  const radius=Math.max(3,Math.min(8,Math.round(length*.11)));
  let best=null;
  // Permit each end of the line to move independently. Corners can converge in perspective.
  for(let da=-radius;da<=radius;da++)for(let db=-radius;db<=radius;db++){
    let strength=0,support=0;
    for(let k=0;k<24;k++){
      const t=.10+.8*(k+.5)/24,offset=da+(db-da)*t;
      const x=a.x+dx*t+nx*offset,y=a.y+dy*t+ny*offset;
      const x1=Math.floor(x+nx*1.45),y1=Math.floor(y+ny*1.45);
      const x2=Math.floor(x-nx*1.45),y2=Math.floor(y-ny*1.45);
      if(Math.min(x1,x2,y1,y2)<0||Math.max(x1,x2)>=w||Math.max(y1,y2)>=h)continue;
      const i=4*(y1*w+x1),j=4*(y2*w+x2);
      const contrast=(Math.abs(pixels[i]-pixels[j])+Math.abs(pixels[i+1]-pixels[j+1])+Math.abs(pixels[i+2]-pixels[j+2]))/3;
      strength+=Math.min(contrast,80);if(contrast>=14)support++;
    }
    const score=strength/24-.9*(Math.abs(da)+Math.abs(db));
    if(!best||score>best.score)best={a:{x:a.x+nx*da,y:a.y+ny*da},b:{x:b.x+nx*db,y:b.y+ny*db},support:support/24,score};
  }
  return best;
}
function fitTable(top,bottom,left,pixels,w,h){
  const initial=surfaceCorners(top,bottom,left);
  if(initial.length!==4)return null;
  const edges=initial.map((a,i)=>fitEdge(a,initial[(i+1)%4],pixels,w,h));
  if(edges.some(e=>!e||e.support<.46))return null;
  const corners=[];
  for(let i=0;i<4;i++){
    const u=edges[(i+3)%4],v=edges[i];
    const ax=u.b.x-u.a.x,ay=u.b.y-u.a.y,bx=v.b.x-v.a.x,by=v.b.y-v.a.y;
    const det=ax*by-ay*bx;
    if(Math.abs(det)<.12*Math.hypot(ax,ay)*Math.hypot(bx,by))return null;
    const t=((v.a.x-u.a.x)*by-(v.a.y-u.a.y)*bx)/det;
    const x=u.a.x+t*ax,y=u.a.y+t*ay;
    if(x<0||y<0||x>w||y>h||Math.hypot(x-initial[i].x,y-initial[i].y)>w*.105)return null;
    corners.push({x:x/w,y:y/h});
  }
  if(corners.some((p,i)=>cross(p,corners[(i+1)%4],corners[(i+2)%4])<=0))return null;
  return corners;
}
function bounds(corners){
  const xs=corners.map(p=>p.x),ys=corners.map(p=>p.y);
  const x=Math.min(...xs),y=Math.min(...ys);
  return {x,y,w:Math.max(...xs)-x,h:Math.max(...ys)-y,corners};
}
function candidates(mask,w,h,pixels){
  const queue=new Int32Array(mask.length),found=[];
  for(let seed=0;seed<mask.length;seed++){
    if(!mask[seed])continue;
    mask[seed]=0;queue[0]=seed;
    let count=1,left=w,right=0,top=h,bottom=0;
    for(let head=0;head<count;head++){
      const i=queue[head],x=i%w,y=Math.floor(i/w);
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      // Border pixels were cleared by the filter, so all four neighbors exist.
      for(const next of [i-1,i+1,i-w,i+w]){
        if(mask[next]){mask[next]=0;queue[count++]=next;}
      }
    }
    const width=right-left+1,height=bottom-top+1,fill=count/(width*height);
    if(width<w*.20||width>w*.93||height<h*.06||height>h*.52||fill<.32)continue;
    const aspect=width/height;
    if(aspect<1.25||aspect>15)continue;
    const cx=(left+right)/(2*w),cy=(top+bottom)/(2*h);
    const distance=Math.hypot((cx-.5)*1.15,cy-.52);
    if(distance>.31)continue;
    if(left<2||right>=w-2)continue;
    const base=new Int16Array(width).fill(-1),cap=new Int16Array(width).fill(h);
    for(let k=0;k<count;k++){
      const i=queue[k],col=i%w-left;
      cap[col]=Math.min(cap[col],Math.floor(i/w));
      base[col]=Math.max(base[col],Math.floor(i/w));
    }
    let darkEdge=0,cols=0;
    for(let col=2;col<width-2;col++){
      const y=base[col],x=left+col;
      if(y<top+2||y+4>=h)continue;
      const inside=4*((y-1)*w+x),below=4*((y+3)*w+x);
      const light=(pixels[inside]+2*pixels[inside+1]+pixels[inside+2])/4;
      const shade=(pixels[below]+2*pixels[below+1]+pixels[below+2])/4;
      if(light-shade>Math.max(18,light*.22))darkEdge++;
      cols++;
    }
    const edge=darkEdge/Math.max(1,cols);
    if(edge<.32)continue;
    const score=(1-distance*2.5)*Math.sqrt(count/(w*h))*Math.sqrt(fill)*(.5+edge);
    if(score<.074)continue;
    const corners=fitTable(cap,base,left,pixels,w,h);
    if(corners)found.push({...bounds(corners),score});
  }
  return found;
}
export function tabletopCandidate(pixels,width,height){
  let best=null;
  for(const green of [false,true])for(const minimum of [55,85,115]){
    const mask=surfaceMask(pixels,width,height,green,minimum);
    for(const candidate of candidates(mask,width,height,pixels)){
      if(!best||candidate.score>best.score)best=candidate;
    }
  }
  return best&&best.score>=.074?best:null;
}
function overlap(a,b){
  const w=Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x));
  const h=Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
  return w*h/(a.w*a.h+b.w*b.h-w*h);
}
function alignedCorners(reference,candidate){
  let best=null,error=Infinity;
  for(let shift=0;shift<4;shift++){
    const points=reference.map((_,i)=>candidate[(i+shift)%4]);
    const sum=points.reduce((n,p,i)=>n+(p.x-reference[i].x)**2+(p.y-reference[i].y)**2,0);
    if(sum<error){best=points;error=sum;}
  }
  return {points:best,error:Math.sqrt(error/4)};
}
export function stableTable(samples){
  let winner=null,bestScore=0;
  for(const sample of samples){
    if(!sample)continue;
    const matches=[];
    let score=0;
    for(const other of samples){
      if(!other||overlap(sample,other)<.55)continue;
      const aligned=alignedCorners(sample.corners,other.corners);
      if(aligned.error>Math.max(.025,Math.hypot(sample.w,sample.h)*.12))continue;
      matches.push(aligned.points);score+=other.score*overlap(sample,other);
    }
    if(matches.length>=2&&score>bestScore){winner=matches;bestScore=score;}
  }
  if(!winner)return null;
  const corners=winner[0].map((_,i)=>{
    const median=key=>{
      const values=winner.map(points=>points[i][key]).sort((a,b)=>a-b),mid=Math.floor(values.length/2);
      return values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
    };
    return {x:median('x'),y:median('y')};
  });
  const table=bounds(corners);
  return samples.some(sample=>sample&&overlap(sample,table)<.10)?null:table;
}
export function thumbnailSize(width,height){
  const scale=480/Math.max(width,height);
  return {width:Math.max(2,2*Math.round(width*scale/2)),height:Math.max(2,2*Math.round(height*scale/2))};
}
export function sampleTimes(duration){
  return [.16,.5,.84].map(fraction=>duration*fraction);
}
