import {EncodedPacketSink,EncodedVideoPacketSource,EncodedAudioPacketSource,Output,Mp4OutputFormat,WebMOutputFormat,StreamTarget} from './vendor/media.mjs';

// Keep large exports in separate blobs so a high-bitrate match never needs a single giant ArrayBuffer.
export function blobOutput(format){
  const blocks=[], blockSize=4*1024*1024;
  const target=new StreamTarget(new WritableStream({
    write({position,data}){
      let read=0;
      while(read<data.length){
        const index=Math.floor(position/blockSize), offset=position%blockSize;
        const size=Math.min(blockSize-offset,data.length-read);
        const previous=blocks[index]||new Blob();
        const parts=[previous.slice(0,offset)];
        if(previous.size<offset)parts.push(new Uint8Array(offset-previous.size));
        parts.push(data.subarray(read,read+size),previous.slice(offset+size));
        blocks[index]=new Blob(parts);
        position+=size;read+=size;
      }
    }
  }),{chunked:true,chunkSize:blockSize});
  return {output:new Output({format,target}),blob:()=>new Blob(blocks,{type:format.mimeType})};
}

export async function copyOriginal(video,audio,ranges,origin,report,createOutput=blobOutput){
  const vc=await video.getCodec(),ac=await audio?.getCodec();
  const format=[new Mp4OutputFormat({fastStart:false}),new WebMOutputFormat()].find(f=>
    f.getSupportedVideoCodecs().includes(vc) && (!audio||f.getSupportedAudioCodecs().includes(ac)));
  if(!format)throw Error('The original codecs cannot be copied together into MP4 or WebM. Choose a re-encoded preset.');
  const videoSink=new EncodedPacketSink(video), audioSink=audio&&new EncodedPacketSink(audio);
  const first=await videoSink.getFirstPacket(), endOfVideo=await video.computeDuration();
  if(!first)throw Error('No video frames found.');
  const spans=[];
  for(const r of ranges){
    const begin=await videoSink.getKeyPacket(origin+r.start) || first;
    const last=await videoSink.getKeyPacket(origin+r.end);
    const stop=last && last.timestamp>=origin+r.end-.000001 ? last : last && await videoSink.getNextKeyPacket(last);
    const end=stop?.timestamp??endOfVideo;
    if(end<=begin.timestamp)continue;
    const previous=spans.at(-1);
    if(previous && begin.timestamp<=previous.end+.000001){
      if(end>previous.end){previous.end=end;previous.stop=stop;}
    }else spans.push({begin,stop,end});
  }
  if(!spans.length)throw Error('The selected ranges contain no video frames.');
  const result=createOutput(format);
  const vs=new EncodedVideoPacketSource(vc),as=audio&&new EncodedAudioPacketSource(ac);
  result.output.addVideoTrack(vs,{transformationMatrix:await video.getTransformationMatrix()});
  if(as)result.output.addAudioTrack(as);
  const vm={decoderConfig:await video.getDecoderConfig()},am=audio&&{decoderConfig:await audio.getDecoderConfig()};
  await result.output.start();
  const total=spans.reduce((sum,s)=>sum+s.end-s.begin.timestamp,0);
  let offset=0;
  for(const {begin,stop,end} of spans){
    const start=begin.timestamp;
    // Packet iteration uses decode order, including reordered B-frames.
    const copyVideo=async()=>{
      for await(const p of videoSink.packets(begin,stop??undefined)){
        await vs.add(p.clone({timestamp:p.timestamp-start+offset}),vm);
        report((offset+p.timestamp-start)/total);
      }
    };
    const copyAudio=async()=>{
      const firstAudio=await audioSink.getPacket(start)||await audioSink.getFirstPacket();
      if(!firstAudio)return;
      for await(const p of audioSink.packets(firstAudio)){
        if(p.timestamp>=end-.000001)break;
        if(p.timestamp<start-.000001)continue;
        await as.add(p.clone({timestamp:p.timestamp-start+offset}),am);
      }
    };
    await Promise.all([copyVideo(),as?copyAudio():null]);
    offset+=end-start;
  }
  vs.close();as?.close();await result.output.finalize();
  return {blob:result.blob?.(),ext:format.fileExtension.slice(1),duration:total};
}
