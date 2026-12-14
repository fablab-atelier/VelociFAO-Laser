'use strict';
const LaserSimulator=(()=>{
  const geometry=typeof module==='undefined'?G:require('../geometry.js');
  const formats=typeof module==='undefined'?Formats:require('../formats.js');
  const laser=typeof module==='undefined'?LaserJob:require('../laser-job.js');
  const bed=Object.freeze({width:1130,height:800});
  const capacity=64, rapid=300, maxSegments=200000, maxBytes=24*1024*1024, packetSize=4096;
  const within=([x,y])=>x>=-1e-6&&y>=-1e-6&&x<=bed.width+1e-6&&y<=bed.height+1e-6;
  const clamp=([x,y])=>[Math.max(0,Math.min(x,bed.width)),Math.max(0,Math.min(y,bed.height))];

  function validate(job) {
    if(job?.format!=='velocivector-laser-plan'||job.version!==1||
      typeof job.name!=='string'||!job.name.trim()||job.name.length>240||
      !Number.isInteger(job.units)||!formats.millimeters[job.units]||
      !laser.controllers.includes(job.controller)||job.connection!=='usb'||
      !Array.isArray(job.operations)||!job.operations.length||job.operations.length>capacity) throw Error('job');
    for(const operation of job.operations) {
      if(!laser.valid(operation,Boolean(operation?.image))||typeof operation.layer!=='string'||
        !operation.layer.trim()||operation.passes>100) throw Error('job');
      if(operation.image) {
        if(!formats.validRasterPlacement(operation.image)||!formats.rasterSource(operation.image)?.match?.(/^data:image\/(png|jpeg|gif|webp|avif);base64,[a-z\d+/]+=*$/i)) throw Error('job');
      } else if(!Array.isArray(operation.paths)||!operation.paths.length||
        operation.paths.length>maxSegments||!operation.paths.every(path=>geometry.serial(path)&&path.type!=='point')) throw Error('job');
    }
    return job;
  }

  function prepare(job,origin,rasterSamples=new Map()) {
    const units=formats.millimeters[job.units];
    const place=point=>geometry.add(origin,geometry.mul(point,units));
    const min=[Infinity,Infinity], max=[-Infinity,-Infinity];
    let segments=0;
    function check(point) {
      if(!within(point)) throw Error('bounds');
      const position=clamp(point);
      for(let axis=0;axis<2;axis++) {
        min[axis]=Math.min(min[axis],position[axis]);
        max[axis]=Math.max(max[axis],position[axis]);
      }
      return position;
    }
    function makeStroke(points,operation,kind,powers) {
      segments+=(points.length-1)*operation.passes;
      if(segments>maxSegments) throw Error('complex');
      return {points:points.map(check),layer:operation.layer,kind,speed:operation.speed,
        power:operation.power,powers};
    }
    const operations=job.operations.map(operation=>{
      const {image}=operation;
      if(!image) {
        const zoom=Math.max(0.01,units*8);
        const strokes=operation.paths.map(path=>{
          const parts=path.type==='path'?path.segments:path.type==='spline'?geometry.splineSpans(path):[path];
          const points=[];
          for(const part of parts) {
            geometry.boundsPoints(part).forEach(point=>check(place(point)));
            const trace=geometry.trace(part,zoom);
            if((points.length+trace.length-1)*operation.passes+segments>maxSegments) throw Error('complex');
            points.push(...(points.length?trace.slice(1):trace).map(place));
          }
          return makeStroke(points,operation,operation.mode);
        });
        return {passes:operation.passes,strokes};
      }
      const size=image.pixelSize*image.scale, angle=image.angle*Math.PI/180;
      const imagePoint=(u,v)=>{
        const x=(u-.5)*size*image.width, y=(.5-v)*size*image.height;
        return place([image.center[0]+x*Math.cos(angle)-y*Math.sin(angle),
          image.center[1]+x*Math.sin(angle)+y*Math.cos(angle)]);
      };
      for(const [u,v] of [[0,0],[1,0],[1,1],[0,1]]) check(imagePoint(u,v));
      const rows=rasterSamples.get(image);
      if(!rows) throw Error('image');
      const strokes=rows.map((pixels,row)=>{
        const v=(row+.5)/rows.length, reverse=row%2===1, length=pixels.length;
        const points=Array.from({length:length+1},(_,i)=>imagePoint(reverse?1-i/length:i/length,v));
        const powers=(reverse?pixels.slice().reverse():pixels).map(level=>level*operation.power);
        return makeStroke(points,operation,'raster',powers);
      });
      return {passes:operation.passes,strokes};
    });
    return {operations,min,max};
  }

  function trajectory(program,position,frame=false) {
    const moves=[];
    const step=(end,speed,kind,layer='',power=0)=>{
      const seconds=geometry.dist(position,end)/speed;
      if(seconds>1e-9) moves.push({from:position,to:end,seconds,kind,layer,power,speed});
      position=end;
    };
    if(frame) {
      const [x0,y0]=program.min,[x1,y1]=program.max;
      for(const point of [[x0,y0],[x1,y0],[x1,y1],[x0,y1],[x0,y0]]) step(point,rapid,'frame');
    } else for(const {passes,strokes} of program.operations) {
      for(let pass=0;pass<passes;pass++) for(const {points,speed,kind,layer,power,powers} of strokes) {
        step(points[0],rapid,'travel');
        for(let i=1;i<points.length;i++) step(points[i],speed,kind,layer,powers?.[i-1]??power);
      }
    }
    return moves;
  }

  function advance(run,seconds,completed) {
    while(run.index<run.moves.length) {
      const move=run.moves[run.index], remaining=move.seconds-run.offset;
      if(seconds<remaining) {
        run.offset+=seconds;
        run.elapsed+=seconds;
        const t=run.offset/move.seconds;
        return {position:move.from.map((value,i)=>value+t*(move.to[i]-value)),move};
      }
      seconds-=remaining;
      run.elapsed+=remaining;
      completed(move);
      run.offset=0;
      run.index++;
    }
    return {position:run.moves.at(-1)?.to,move:null};
  }

  function receiver(save,progress=()=>{}) {
    let payload=null, received=0;
    return message=>{
      switch(message?.action) {
        case 'begin':
          if(!Number.isSafeInteger(message.bytes)||message.bytes<1||message.bytes>maxBytes) throw Error('size');
          payload=new Uint8Array(message.bytes);
          received=0;
          progress(received,payload.length);
          break;
        case 'chunk':
          if(!payload||!(message.data instanceof ArrayBuffer)||message.offset!==received||!message.data.byteLength||
            message.data.byteLength>packetSize||received+message.data.byteLength>payload.length) throw Error('transfer');
          payload.set(new Uint8Array(message.data),received);
          received+=message.data.byteLength;
          progress(received,payload.length);
          break;
        case 'end': {
          if(!payload||received!==payload.length) throw Error('transfer');
          const bytes=payload;
          payload=null;
          let job;
          try {job=validate(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));}
          catch {throw Error('job');}
          return save(job);
        }
        default: throw Error('transfer');
      }
    };
  }

  return {bed,capacity,rapid,maxBytes,packetSize,clamp,validate,prepare,trajectory,advance,receiver};
})();
if(typeof module!=='undefined') module.exports=LaserSimulator;
