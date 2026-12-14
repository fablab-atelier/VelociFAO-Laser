'use strict';
const $=id=>document.getElementById(id);
const {t}=SimMessages;
const {bed,capacity,rapid,maxBytes,clamp,validate,prepare,trajectory,advance,receiver}=LaserSimulator;
const key='velocifao-laser-simulator-v1';
const jobs=new Map();
try {
  for(const item of JSON.parse(localStorage.getItem(key)??'[]').slice(0,capacity)) {
    validate(item.job);
    if(typeof item.id==='string'&&typeof item.at==='number') jobs.set(item.id,item);
  }
} catch {}

let selected=null, selectionVersion=0, prepared=null, preview=[], previewBusy=false;
let memoryCursor=null;
let xy=[0,0], origin=[0,0], z=0, u=0, secondaryAxes=false;
let run=null, phase='idle', frameId=0, lastTime=0, pulseUntil=0, elapsed=0, total=0;
let manualSpeed=rapid, minPower=0, maxPower=25, activeMove=null, setting=null;
const permanent=[];
const viewport=$('workbed'), guide=$('guide'), marks=$('marks'), beam=$('beam');
const trail=marks.getContext('2d'), tool=beam.getContext('2d'), outline=guide.getContext('2d');
const lcd=$('lcdPreview').getContext('2d');
const palette={cut:'#ffab76',engrave:'#a8eed8',raster:'#a8eed8',frame:'#8ebdf5',jog:'#8ebdf5',travel:'#adbbcf'};
const clockFormat=new Intl.NumberFormat(undefined,{minimumIntegerDigits:2});
const number=new Intl.NumberFormat(SimMessages.locale,{minimumFractionDigits:1,maximumFractionDigits:1});

function show(message,values={},error=false) {
  $('status').textContent=t(message,values);
  $('status').classList.toggle('error',error);
}
function statusError(error) {show(error?.message||'job',{},true);}

function persist() {
  try {localStorage.setItem(key,JSON.stringify([...jobs.values()]));return true;}
  catch {return false;}
}
function selectedJob() {return jobs.get(selected)?.job;}

function listMemory() {
  const rows=[];
  for(const {id,job} of jobs.values()) {
    const row=document.createElement('div'), open=document.createElement('button'), remove=document.createElement('button');
    row.className='file';
    open.textContent=job.name;
    open.title=job.name;
    open.setAttribute('aria-pressed',String(selected===id));
    open.disabled=Boolean(run);
    open.onclick=()=>loadJob(id,true);
    remove.textContent='×';
    remove.title=t('deleteFile',{name:job.name});
    remove.setAttribute('aria-label',remove.title);
    remove.disabled=Boolean(run);
    remove.onclick=()=>{
      if(!confirm(t('deleteFile',{name:job.name}))) return;
      jobs.delete(id);
      const saved=persist();
      memoryCursor=null;
      if(selected===id) loadJob(jobs.keys().next().value);
      else {listMemory();update();}
      show(saved?'deleted':'storageFailed',{name:job.name});
    };
    row.append(open,remove);
    rows.push(row);
  }
  if(!rows.length) {
    const empty=document.createElement('p');empty.className='notice';empty.textContent=t('empty');rows.push(empty);
  }
  $('files').replaceChildren(...rows);
  $('memoryCount').textContent=`${jobs.size} / ${capacity}`;
}

async function sampleImage(source) {
  const bitmap=new Image();
  bitmap.src=Formats.rasterSource(source);
  try {await bitmap.decode();} catch {throw Error('image');}
  const canvas=document.createElement('canvas'), scale=Math.min(1,180/Math.max(bitmap.naturalWidth,bitmap.naturalHeight));
  canvas.width=Math.max(1,Math.round(bitmap.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(bitmap.naturalHeight*scale));
  const context=canvas.getContext('2d',{willReadFrequently:true});
  context.drawImage(bitmap,0,0,canvas.width,canvas.height);
  const {data}=context.getImageData(0,0,canvas.width,canvas.height);
  return Array.from({length:canvas.height},(_,y)=>Array.from({length:canvas.width},(_,x)=>{
    const i=4*(y*canvas.width+x), alpha=data[i+3]/255;
    return alpha*(1-(.2126*data[i]+.7152*data[i+1]+.0722*data[i+2])/255);
  }));
}

async function loadJob(id,notify=false) {
  const version=++selectionVersion;
  memoryCursor=null;
  selected=id??null;
  const job=selectedJob();
  prepared=null;preview=[];previewBusy=Boolean(job);
  drawGuide();listMemory();update();
  if(!job) return;
  try {
    const images=job.operations.flatMap(op=>op.image?[op.image]:[]);
    const samples=new Map(await Promise.all(images.map(async image=>[image,await sampleImage(image)])));
    if(version!==selectionVersion) return;
    prepared=prepare(job,origin,samples);
    preview=trajectory(prepared,xy);
    if(notify) show('selected',{name:job.name});
  } catch(error) {
    if(version===selectionVersion) statusError(error);
  } finally {
    if(version===selectionVersion) {
      previewBusy=false;
      drawGuide();update();
    }
  }
}

function addJob(job) {
  if(run) throw Error('running');
  validate(job);
  if(jobs.size>=capacity) throw Error('capacity');
  let name=job.name.trim(), suffix=2;
  const names=new Set([...jobs.values()].map(item=>item.job.name.toLocaleLowerCase()));
  while(names.has(name.toLocaleLowerCase())) name=`${job.name.trim().slice(0,230)} (${suffix++})`;
  const id=typeof crypto.randomUUID==='function'?crypto.randomUUID():`${Date.now()}-${jobs.size}`;
  jobs.set(id,{id,job:{...job,name},at:Date.now()});
  const saved=persist();
  loadJob(id);
  show(saved?'received':'receivedVolatile',{name});
  return {name,persistent:saved};
}

function connect(port) {
  const accept=receiver(addJob,(bytes,totalBytes)=>show('transferring',{percent:Math.round(100*bytes/totalBytes)}));
  port.onmessage=({data})=>{
    try {port.postMessage({ok:true,value:accept(data)});}
    catch(error) {statusError(error);port.postMessage({ok:false,error:t(error.message)});}
    if(data?.action==='end') port.close();
  };
  port.postMessage({ok:true});
}
window.addEventListener('message',event=>{
  const expectedOrigin=location.protocol==='file:'?['null','file://'].includes(event.origin):event.origin===location.origin;
  if(window.parent===window||event.source!==window.parent||!expectedOrigin||
    event.data?.type!=='velocifao-simulator-connect'||!event.ports[0]) return;
  connect(event.ports[0]);
});

function line(context,from,to,color,width=1,opacity=1,style=[]) {
  const sx=context.canvas.width/bed.width, sy=context.canvas.height/bed.height;
  context.strokeStyle=color;context.lineWidth=width;context.globalAlpha=opacity;
  context.setLineDash(style);context.beginPath();
  context.moveTo(from[0]*sx,context.canvas.height-from[1]*sy);
  context.lineTo(to[0]*sx,context.canvas.height-to[1]*sy);context.stroke();
  context.globalAlpha=1;
}
function drawGuide() {
  outline.clearRect(0,0,guide.width,guide.height);
  lcd.clearRect(0,0,lcd.canvas.width,lcd.canvas.height);
  if(!preview.length) return;
  const shown=$('showPreview').checked;
  for(const move of preview) {
    const {from,to,power,kind}=move;
    if(shown&&kind!=='raster') line(outline,from,to,palette[kind],1,kind==='travel'?.42:.7,kind==='travel'?[4,6]:[]);
    if(power) line(lcd,from,to,palette[kind],1,.8);
  }
  if(shown&&prepared&&prepared.operations.some(op=>op.strokes[0]?.kind==='raster')) {
    const [[x0,y0],[x1,y1]]=[prepared.min,prepared.max];
    const corners=[[x0,y0],[x1,y0],[x1,y1],[x0,y1],[x0,y0]];
    corners.slice(1).forEach((point,i)=>line(outline,corners[i],point,palette.raster,1,.65,[4,6]));
  }
}
function paint(move,context=trail,to=move.to) {
  if(!move.power) return;
  const factor=move.power/100;
  line(context,move.from,to,palette[move.kind],move.kind==='cut'?2.8:1.55,Math.min(1,.23+factor*1.35));
  if(move.kind==='cut') line(context,move.from,to,'#29170e',1,.6);
}
function clearSurface() {permanent.length=0;trail.clearRect(0,0,marks.width,marks.height);}
function resize() {
  const dpr=Math.min(devicePixelRatio||1,2), width=Math.max(1,Math.round(viewport.clientWidth*dpr)), height=Math.max(1,Math.round(viewport.clientHeight*dpr));
  for(const canvas of [guide,marks,beam]) {canvas.width=width;canvas.height=height;}
  drawGuide();
  permanent.forEach(move=>paint(move));
  updateHead();
}
new ResizeObserver(resize).observe(viewport);
function updateHead() {
  $('carriage').style.left=`${100*xy[0]/bed.width}%`;
  $('gantry').style.top=`${100*(1-xy[1]/bed.height)}%`;
  tool.clearRect(0,0,beam.width,beam.height);
  const lastMove=activeMove??(phase==='paused'?run?.moves[run.index]:null);
  if(lastMove?.power) paint(lastMove,tool,xy);
  const fired=Boolean(activeMove?.power)||pulseUntil>performance.now();
  const x=xy[0]*beam.width/bed.width,y=beam.height-xy[1]*beam.height/bed.height;
  tool.setLineDash([]);tool.lineWidth=1;
  const ox=origin[0]*beam.width/bed.width, oy=beam.height-origin[1]*beam.height/bed.height;
  tool.strokeStyle='#9ee5c9';tool.globalAlpha=.83;
  tool.beginPath();tool.moveTo(ox-6,oy);tool.lineTo(ox+6,oy);tool.moveTo(ox,oy-6);tool.lineTo(ox,oy+6);tool.stroke();
  tool.globalAlpha=1;
  if(fired) {
    tool.fillStyle='#ffe2ab';tool.shadowColor='#ff7e33';tool.shadowBlur=14;
    tool.beginPath();tool.arc(x,y,3.8,0,Math.PI*2);tool.fill();tool.shadowBlur=0;
  }
}

function formatTime(seconds) {
  const hours=Math.floor(seconds/3600), mins=Math.floor(seconds/60)%60, secs=Math.floor(seconds)%60;
  return (hours?clockFormat.format(hours)+':':'')+clockFormat.format(mins)+':'+clockFormat.format(secs);
}
function update() {
  const job=selectedJob();
  const browsing=memoryCursor!==null;
  $('machineState').textContent=t(phase);
  $('lcdState').textContent=t(browsing?'memory':phase);
  $('lcdFile').textContent=browsing?`${jobs.size} / ${capacity}`:job?.name??'—';
  $('lcdDashboard').hidden=browsing;
  $('lcdMemory').hidden=!browsing;
  $('model').textContent=job?.controller??'644XS';
  for(const [id,value] of [['coordX',xy[0]],['coordY',xy[1]],['coordZ',z],['coordU',u]]) $(id).textContent=number.format(value);
  $('lcdSpeed').textContent=`${number.format(activeMove?.speed??manualSpeed)} mm/s`;
  $('lcdPower').textContent=`${number.format(activeMove?.power??0)} %`;
  $('powerRange').textContent=`${minPower} / ${maxPower} %`;
  $('elapsed').textContent=formatTime(elapsed);
  $('duration').textContent=total?`/ ${formatTime(total)}`:'';
  $('progress').value=total?Math.min(elapsed/total,1):0;
  $('axisMode').textContent=secondaryAxes?'Z / U':'X / Y';
  $('zu').setAttribute('aria-pressed',String(secondaryAxes));
  $('startPause').disabled=browsing||previewBusy||(!run&&!prepared);
  for(const button of document.querySelectorAll('[data-jog],#demo,#import,#memoryKey')) button.disabled=Boolean(run);
  for(const button of document.querySelectorAll('[data-setting],#zu,#origin,#pulse,#zero')) button.disabled=Boolean(run)||browsing;
  $('frame').disabled=Boolean(run)||browsing||previewBusy||!prepared;
  updateHead();
}

function finish(next) {
  const interrupted=run?.moves[run.index];
  if(next==='stopped'&&interrupted?.power&&G.dist(interrupted.from,xy)>1e-6) {
    const partial={...interrupted,to:xy};
    permanent.push(partial);paint(partial);
  }
  if(frameId) cancelAnimationFrame(frameId);
  frameId=0;run=null;activeMove=null;phase=next;
  listMemory();update();
}
function tick(now) {
  if(!run||phase==='paused') return;
  const seconds=Math.max(0,Math.min(.12,(now-lastTime)/1000))*Number($('rate').value);
  lastTime=now;
  const result=advance(run,seconds,move=>{
    if(move.power) {permanent.push(move);paint(move);}
  });
  xy=result.position??xy;
  activeMove=result.move;
  elapsed=run.elapsed;
  if(!activeMove) {finish('done');return;}
  update();
  frameId=requestAnimationFrame(tick);
}
function start(moves,state,clear=false) {
  if(!moves.length) return;
  if(clear) clearSurface();
  total=moves.reduce((time,move)=>time+move.seconds,0);elapsed=0;
  run={moves,index:0,offset:0,elapsed:0,state};
  phase=state;lastTime=performance.now();
  listMemory();update();
  frameId=requestAnimationFrame(tick);
}
function runWork(frame=false) {
  if(previewBusy) {show('imageLoading');return;}
  if(!prepared) {show('selectFirst',{},true);return;}
  const moves=trajectory(prepared,xy,frame);
  start(moves,frame?'framing':'running',!frame);
}
function startPause() {
  if(!run) {runWork();return;}
  if(phase==='paused') {phase=run.state;lastTime=performance.now();frameId=requestAnimationFrame(tick);}
  else {cancelAnimationFrame(frameId);frameId=0;phase='paused';activeMove=null;}
  update();
}
function jog(direction) {
  if(run) return;
  if(memoryCursor!==null) {
    if(direction==='up'||direction==='down') {
      memoryCursor=Math.max(0,Math.min(jobs.size-1,memoryCursor+(direction==='up'?-1:1)));
      drawMemory();
    }
    return;
  }
  const step=Number($('jogStep').value);
  if(secondaryAxes) {
    if(direction==='up') z+=step;
    if(direction==='down') z=Math.max(0,z-step);
    if(direction==='right') u+=step;
    if(direction==='left') u=Math.max(0,u-step);
    update();return;
  }
  const offsets={up:[0,step],left:[-step,0],right:[step,0],down:[0,-step]};
  const to=clamp(xy.map((at,i)=>at+offsets[direction][i]));
  const seconds=G.dist(xy,to)/manualSpeed;
  if(seconds>0) start([{from:xy,to,seconds,kind:'jog',speed:manualSpeed,power:0}],'moving');
}
function drawMemory() {
  const items=[...jobs.values()], first=Math.max(0,memoryCursor-3);
  const lines=items.slice(first,first+4).map(({job},i)=>{
    const row=document.createElement('li');
    row.textContent=job.name;
    row.classList.toggle('current',first+i===memoryCursor);
    return row;
  });
  if(!lines.length) {const row=document.createElement('li');row.textContent=t('empty');lines.push(row);}
  $('lcdMemory').replaceChildren(...lines);
}
function browseMemory() {
  memoryCursor=memoryCursor===null?Math.max(0,[...jobs.keys()].indexOf(selected)):null;
  if(memoryCursor!==null) drawMemory();
  update();
}

$('startPause').onclick=startPause;
$('frame').onclick=()=>runWork(true);
$('esc').onclick=()=>{if(run) finish('stopped');else if(memoryCursor!==null) browseMemory();};
$('enter').onclick=()=>{
  if(memoryCursor===null) return;
  const id=[...jobs.keys()][memoryCursor];
  memoryCursor=null;
  loadJob(id,true);
};
$('memoryKey').onclick=browseMemory;
$('reset').onclick=()=>{
  xy=[0,0];origin=[0,0];z=0;u=0;elapsed=0;total=0;pulseUntil=0;memoryCursor=null;
  clearSurface();finish('idle');loadJob(selected);
};
$('origin').onclick=()=>{origin=[...xy];show('originSet');loadJob(selected);};
$('zero').onclick=()=>{origin=[0,0];show('zeroSet');loadJob(selected);};
$('zu').onclick=()=>{secondaryAxes=!secondaryAxes;show(secondaryAxes?'axesZU':'axesXY');update();};
$('pulse').onclick=()=>{
  pulseUntil=performance.now()+240;updateHead();setTimeout(updateHead,250);show('pulseShown');
};
for(const button of document.querySelectorAll('[data-jog]')) button.onclick=()=>jog(button.dataset.jog);
const settings={speed:{title:'speed',min:1,max:1000,unit:'mm/s',get:()=>manualSpeed,set:value=>{manualSpeed=value;}},
  min:{title:'minPower',min:0,max:100,unit:'%',get:()=>minPower,set:value=>{minPower=value;maxPower=Math.max(maxPower,value);}},
  max:{title:'maxPower',min:0,max:100,unit:'%',get:()=>maxPower,set:value=>{maxPower=value;minPower=Math.min(minPower,value);}}};
for(const button of document.querySelectorAll('[data-setting]')) button.onclick=()=>{
  setting=settings[button.dataset.setting];
  $('valueTitle').textContent=t(setting.title);$('valueLabel').textContent=setting.unit;
  Object.assign($('valueInput'),{min:setting.min,max:setting.max,value:setting.get()});
  $('valueDialog').showModal();
};
$('cancelValue').onclick=()=>$('valueDialog').close();
$('valueForm').onsubmit=event=>{
  event.preventDefault();setting.set($('valueInput').valueAsNumber);$('valueDialog').close();update();
};
$('showPreview').onchange=drawGuide;
$('import').onclick=()=>$('fileInput').click();
$('fileInput').onchange=async()=>{
  const file=$('fileInput').files?.[0];$('fileInput').value='';
  if(!file) return;
  if(file.size>maxBytes) {show('size',{},true);return;}
  try {addJob(JSON.parse(await file.text()));}
  catch(error) {statusError(error instanceof SyntaxError?Error('job'):error);}
};
$('demo').onclick=()=>{
  const cut={type:'poly',closed:true,p:[[145,100],[985,100],[985,700],[145,700]]};
  const paths=Array.from({length:9},(_,i)=>({type:'line',p:[[300,320+i*20],[830,320+i*20]]}));
  paths.push({type:'circle',c:[565,400],r:240});
  try {addJob({format:'velocivector-laser-plan',version:1,name:t('demoName'),units:4,controller:'644XS',connection:'usb',operations:[
    {layer:t('engraveLayer'),mode:'engrave',speed:180,power:28,passes:1,paths},
    {layer:t('cutLayer'),mode:'cut',speed:45,power:68,passes:1,paths:[cut]}
  ]});} catch(error) {statusError(error);}
};
loadJob(jobs.keys().next().value);
