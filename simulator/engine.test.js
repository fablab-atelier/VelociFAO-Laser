'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const simulator=require('./engine.js');

const line=(from,to)=>({type:'line',p:[from,to]});
const operation=(mode,paths,settings={})=>({layer:mode,mode,speed:30,power:25,passes:1,paths,...settings});
const plan=(operations=[operation('cut',[line([0,0],[30,0])])],units=4)=>({
  format:'velocivector-laser-plan',version:1,name:'Éprouvette',units,controller:'644XS',connection:'usb',operations
});

test('USB reception acknowledges ordered chunks and stores a job only after the complete transfer',()=>{
  const saved=[], updates=[];
  const send=simulator.receiver(job=>saved.push(job),(...update)=>updates.push(update));
  const job=plan();
  const bytes=new TextEncoder().encode(JSON.stringify(job));
  const prefix=bytes.slice(0,39).buffer, suffix=bytes.slice(39).buffer;
  assert.throws(()=>send({action:'end'}),{message:'transfer'});
  assert.throws(()=>send({action:'begin',bytes:simulator.maxBytes+1}),{message:'size'});
  send({action:'begin',bytes:bytes.length});
  assert.throws(()=>send({action:'chunk',offset:1,data:prefix}),{message:'transfer'});
  send({action:'chunk',offset:0,data:prefix});
  assert.throws(()=>send({action:'end'}),{message:'transfer'});
  assert.deepEqual(saved,[]);
  send({action:'chunk',offset:39,data:suffix});
  assert.deepEqual(saved,[]);
  send({action:'end'});
  assert.deepEqual(saved,[job]);
  assert.deepEqual(updates,[[0,bytes.length],[39,bytes.length],[bytes.length,bytes.length]]);
  assert.throws(()=>send({action:'end'}),{message:'transfer'});
});

test('USB reception rejects a complete invalid job without saving it',()=>{
  const send=simulator.receiver(()=>assert.fail('The job must never be saved'));
  const data=new TextEncoder().encode(JSON.stringify({...plan(),version:2})).buffer;
  send({action:'begin',bytes:data.byteLength});
  send({action:'chunk',offset:0,data});
  assert.throws(()=>send({action:'end'}),{message:'job'});
});

test('job coordinates convert to millimetres and obey the 1130 by 800 travel envelope',()=>{
  const inches=plan([operation('cut',[line([1,1],[2,1])])],1);
  const program=simulator.prepare(simulator.validate(inches),[10,20]);
  assert.deepEqual(program.min,[35.4,45.4]);
  assert.deepEqual(program.max,[60.8,45.4]);
  assert.doesNotThrow(()=>simulator.prepare(plan([operation('cut',[line([1120,790],[1130,800])])]),[0,0]));
  assert.throws(()=>simulator.prepare(inches,[1090,0]),{message:'bounds'});
  assert.throws(()=>simulator.prepare(inches,[0,780]),{message:'bounds'});
  assert.throws(()=>simulator.prepare(inches,[-26,0]),{message:'bounds'});
  const barelyOutside=plan([operation('cut',[{type:'circle',c:[50,790.001],r:10}])]);
  assert.throws(()=>simulator.prepare(barelyOutside,[0,0]),{message:'bounds'});
});

test('paths preserve layer and pass order, while travel and frame moves keep the beam off',()=>{
  const job=plan([
    operation('engrave',[line([10,10],[40,10])],{passes:2,power:15}),
    operation('cut',[line([40,20],[60,20])],{speed:10,power:70})
  ]);
  const program=simulator.prepare(job,[0,0]);
  const moves=simulator.trajectory(program,[0,0]);
  assert.deepEqual(moves.map(({kind,power})=>[kind,power]),[
    ['travel',0],['engrave',15],['travel',0],['engrave',15],['travel',0],['cut',70]
  ]);
  const frame=simulator.trajectory(program,[0,0],true);
  assert.deepEqual(frame.map(move=>move.to),[[10,10],[60,10],[60,20],[10,20],[10,10]]);
  assert.ok(frame.every(({kind,power})=>kind==='frame'&&power===0));
});

test('the simulation clock crosses speed changes and interpolates the active move',()=>{
  const program=simulator.prepare(plan([
    operation('engrave',[line([0,0],[30,0])]),
    operation('cut',[line([30,0],[60,0])],{speed:10})
  ]),[0,0]);
  const moves=simulator.trajectory(program,[0,0]), complete=[];
  const run={moves,index:0,offset:0,elapsed:0}, record=move=>complete.push(move.kind);
  const mid=simulator.advance(run,2.5,record);
  assert.deepEqual(mid.position,[45,0]);
  assert.equal(mid.move.kind,'cut');
  assert.deepEqual(complete,['engrave']);
  const finished=simulator.advance(run,6,record);
  assert.deepEqual(finished,{position:[60,0],move:null});
  assert.equal(run.elapsed,4);
  assert.deepEqual(complete,['engrave','cut']);
});

test('raster scan rows alternate direction and preserve each pixel’s intensity',()=>{
  const image={center:[20,20],width:2,height:2,angle:0,pixelSize:1,scale:1};
  const job=plan([{...operation('engrave',undefined,{power:40}),image}]);
  const samples=new Map([[image,[[0,1],[0.25,0.5]]]]);
  const program=simulator.prepare(job,[0,0],samples);
  const ink=simulator.trajectory(program,[0,0]).filter(move=>move.kind==='raster');
  assert.deepEqual(ink.map(({to,power})=>[to,power]),[
    [[20,20.5],0],[[21,20.5],40],[[20,19.5],20],[[19,19.5],10]
  ]);
});
