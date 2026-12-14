'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Formats=require('./formats.js');
const LaserJob=require('./laser-job.js');

const laser=(mode)=>({mode,speed:45,power:25,passes:2});
const layer=(name,mode,visible=true)=>({name,color:'#000000',visible,...(mode?{laser:laser(mode)}:{})});
const line=(name)=>({type:'line',p:[[0,0],[1,0]],layer:name});

test('laser plans follow visible project layer order and omit construction and empty layers',()=>{
  const doc={...Formats.empty(),units:1,layers:[layer('mark','engrave'),layer('empty','cut'),
    layer('cut','cut'),layer('hidden','cut',false),layer('unassigned')],entities:[
    line('cut'),line('hidden'),line('unassigned'),{...line('mark'),construction:'dashed'},
    {type:'point',p:[0,0],layer:'mark'},
    {type:'poly',p:[[0,0],[1,0],[1,1]],closed:false,constructionParts:{0:'dashed'},layer:'mark'}
  ]};
  const outline={...line('mark'),p:[[2,1],[2,2]]};
  const result=LaserJob.build(doc,'part',[outline]);
  assert.equal(result.controller,'644XS');
  assert.equal(result.connection,'usb');
  assert.equal(result.units,1);
  assert.deepEqual(result.operations.map(({layer,mode})=>[layer,mode]),[['mark','engrave'],['cut','cut']]);
  assert.deepEqual(result.operations[0].paths,[{type:'line',p:[[1,0],[1,1]]},outline]);
  assert.deepEqual(result.operations[1],{layer:'cut',color:'#000000',...laser('cut'),paths:[line('cut')]});
});

test('VCV keeps laser settings and accepts existing projects with neither laser field',()=>{
  const original=Formats.empty();
  assert.deepEqual(Formats.native(JSON.stringify(original)),original);
  const doc={...original,laserController:'644XG',layers:[layer('cut','cut')]};
  assert.deepEqual(Formats.native(JSON.stringify(doc)),doc);
  assert.throws(()=>Formats.validateNative({...doc,laserController:'unsupported'}),/Profil laser invalide/);
  for(const settings of [{power:101},{speed:0},{passes:1.5},{mode:'other'}]) {
    const invalid={...doc,layers:[{...doc.layers[0],laser:{...doc.layers[0].laser,...settings}}]};
    assert.throws(()=>Formats.validateNative(invalid),/Réglages laser invalides/);
  }
  assert.equal(LaserJob.valid(laser('cut'),true),false);
  assert.equal(LaserJob.valid(laser('engrave'),true),true);
});
