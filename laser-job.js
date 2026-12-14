'use strict';
const LaserJob=(()=>{
  const geometry=typeof module==='undefined'?G:require('./geometry.js');
  const editing=typeof module==='undefined'?Edit:require('./editing.js');
  const controllers=Object.freeze(['644XS','644XG','320','633X','634XG','654XG','633XM','RDC6442-DFM','658XG','644VP','656XG']);
  const defaultController=controllers[0];

  function valid(settings,raster=false) {
    return Boolean(settings&&typeof settings==='object'&&
      (settings.mode==='engrave'||settings.mode==='cut'&&!raster)&&
      Number.isFinite(settings.speed)&&settings.speed>0&&
      Number.isFinite(settings.power)&&settings.power>0&&settings.power<=100&&
      Number.isSafeInteger(settings.passes)&&settings.passes>0);
  }

  function build(doc,name,textOutlines=[]) {
    const active=new Map(doc.layers.filter(layer=>layer.visible&&layer.laser).map(layer=>[
      layer.name,{layer,geometry:[]}
    ]));
    for(const entity of [...doc.entities,...textOutlines]) {
      const operation=active.get(entity.layer);
      if(!operation||entity.type==='point'||!geometry.hasRegularStroke(entity)) continue;
      const removed=new Set(geometry.strokeParts(entity).flatMap((_,i)=>geometry.constructionAt(entity,i)?[i]:[]));
      operation.geometry.push(...editing.removeSegments(entity,removed));
    }
    const operations=[];
    for(const {layer,geometry:paths} of active.values()) {
      if(!layer.raster&&!paths.length) continue;
      const {mode,speed,power,passes}=layer.laser;
      operations.push({layer:layer.name,color:layer.color,mode,speed,power,passes,
        ...(layer.raster?{image:layer.raster}:{paths})});
    }
    return {format:'velocivector-laser-plan',version:1,name,units:doc.units,
      controller:doc.laserController??defaultController,connection:'usb',operations};
  }

  return {controllers,defaultController,valid,build};
})();
if(typeof module!=='undefined') module.exports=LaserJob;
