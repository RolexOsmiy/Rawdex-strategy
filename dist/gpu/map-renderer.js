'use strict';

function instancedShadowVertexShader(source){
 const input='@location(2) aUV: vec2<f32>) -> VertexOutput {';
 const position='aPosition_1 = aPosition;';
 if(!source.includes(input)||!source.includes(position))throw Error('Forest vertex shader cannot draw shadow instances');
 return source.replace(input,`@location(2) aUV: vec2<f32>, @location(3) center: vec4<f32>,
   @location(4) footprint: vec3<f32>) -> VertexOutput {`)
  .replace(position,`aPosition_1 = center.xyz + vec3<f32>(aPosition.x * center.w,
      dot(aPosition.xz, footprint.yz), aPosition.z * footprint.x);`);
}

function instancedModelVertexShader(source){
 const input='@location(2) aEdge: f32) -> VertexOutput {';
 const position='aPos_1 = aPos;\n    aColor_1 = aColor;\n    aEdge_1 = aEdge;';
 if(!source.includes(input)||!source.includes(position))throw Error('World vertex shader cannot draw model instances');
 return source.replace(input,`@location(2) motion: vec3<f32>, @location(3) pose: vec4<f32>,
    @location(4) heading: vec4<f32>, @location(5) livery: vec3<f32>) -> VertexOutput {`)
  .replace(position,`var p = aPos;
    if (motion.x == 1.0) {
        let radius = p.xy - motion.yz;
        let c = cos(pose.w);
        let s = sin(pose.w);
        p.x = motion.y + radius.x * c - radius.y * s;
        p.y = motion.z + radius.x * s + radius.y * c;
    }
    if (motion.x == 2.0) {
        let bend = clamp((0.68 - p.y) / 0.31, 0.0, 1.0) + clamp((0.37 - p.y) / 0.29, 0.0, 1.0) * 0.32;
        p.x += bend * heading.z * motion.y;
    }
    if (motion.x == 3.0 || motion.x == 5.0) { p.y += sin(pose.w + motion.y) * 0.07; }
    aPos_1 = pose.xyz + vec3<f32>(p.x * heading.x - p.z * heading.y, p.y, p.x * heading.y + p.z * heading.x);
    let material = floor(aColor.r / 2.0) * 2.0;
    let pigment = vec3<f32>(aColor.r - material, aColor.gb);
    let tinted = min(vec3<f32>(1.0), pigment * livery / 0.8);
    aColor_1 = select(aColor, vec3<f32>(tinted.r + material, tinted.gb), motion.x >= 4.0);
    aEdge_1 = 0.0;`);
}

// Submit the campaign mesh streams and materials into a Pixi render texture.
class PixiMapRenderer {
 constructor(renderer, shaders, mapSize, depth, rows, sampleCount=4) {
  Object.assign(this, {renderer, shaders, mapSize, depth, rows, device:renderer.gpu.device,
   sampleCount:[1,4].includes(sampleCount)?sampleCount:4});
  // Constants used by the shared map drawing commands.
  const names=['ARRAY_BUFFER','STATIC_DRAW','DYNAMIC_DRAW','FLOAT','TRIANGLES','TEXTURE_2D',
   'TEXTURE_WRAP_S','TEXTURE_WRAP_T','TEXTURE_MIN_FILTER','TEXTURE_MAG_FILTER','LINEAR',
   'NEAREST','LINEAR_MIPMAP_LINEAR','CLAMP_TO_EDGE','REPEAT','RGBA','LUMINANCE','UNSIGNED_BYTE',
   'STENCIL_TEST','DEPTH_TEST','BLEND','ALWAYS','EQUAL','KEEP','REPLACE','LEQUAL','MAX_TEXTURE_SIZE'];
  names.forEach((key,index)=>this[key]=index+16);
  Object.assign(this,{TEXTURE0:100,COLOR_BUFFER_BIT:1,DEPTH_BUFFER_BIT:2,STENCIL_BUFFER_BIT:4});
  this.attribs=[];this.enabledAttributes=new Set();this.flags=new Set();
  this.units=[];this.groups=new Map();this.pipelines=new Map();this.pages=[];
  this.programs=new Map();this.nextView=1;this.depthWrite=true;this.edge=0;this.treeUnit=2;
  this.framesInFlight=0;
  this.skippedFrames=0;
  this.uniformBytes=(Math.floor(Math.max(...Object.values(shaders.uniforms))/4)+1)*16;
  this.constantEdge=this.device.createBuffer({size:4,usage:GPUBufferUsage.VERTEX});
  const visibility=GPUShaderStage.FRAGMENT;
  this.uniformLayout=this.device.createBindGroupLayout({entries:[{binding:0,visibility:visibility|GPUShaderStage.VERTEX,buffer:{type:'uniform',hasDynamicOffset:true,minBindingSize:this.uniformBytes}}]});
  this.imageUnits=[0,1,2,3,4,5,6,7,11,12,13,14,15,16,17,18]; // 8–10 are the shared samplers.
  this.imageLayout=this.device.createBindGroupLayout({entries:[
   ...this.imageUnits.map(binding=>({binding,visibility,texture:{sampleType:'float'}})),
   ...[8,9,10].map(binding=>({binding,visibility,sampler:{type:'filtering'}}))
  ]});
  this.layout=this.device.createPipelineLayout({bindGroupLayouts:[this.uniformLayout,this.imageLayout]});
  this.paperLayout=this.device.createPipelineLayout({bindGroupLayouts:[this.uniformLayout]});
  this.paperShader=this.device.createShaderModule({label:'Campaign paper edge',code:PAPER_SHADER});
  this.paperPipelines=new Map();
  this.samplers=[
   this.device.createSampler({addressModeU:'repeat',addressModeV:'repeat',minFilter:'linear',magFilter:'linear',mipmapFilter:'linear',maxAnisotropy:4}),
   this.device.createSampler({minFilter:'linear',magFilter:'linear',mipmapFilter:'linear',maxAnisotropy:4}),
   this.device.createSampler({})
  ];
  this.blank=this.createTexture();
  this.setImage(this.blank,new Uint8Array([255,255,255,255]),1,1);
  this.frameTexture=PIXI.RenderTexture.create({width:1,height:1,format:'rgba8unorm',resolution:1,autoGarbageCollect:false});
  this.sprite=new PIXI.Sprite(this.frameTexture);
  this.scene=new PIXI.Container();
  this.scene.addChild(this.sprite);
 }
 createMapProgram(name) {
  if(this.programs.has(name))return this.programs.get(name);
  const values=new Float32Array(this.uniformBytes/4);
  values.set([...this.mapSize,this.depth,this.rows],36);
  const pair=this.shaders.programs[name];
  const program={name,values,vertex:this.device.createShaderModule({label:name+' vertex',code:pair.vert}),
   fragment:this.device.createShaderModule({label:name+' fragment',code:pair.frag})};
  this.programs.set(name,program);
  return program;
 }
 async prepare(){
  const variants=[
   ['world',false,true,true,'off',false],['world',false,true,true,'write',false],
   ['world',true,true,true,'write',false],['world',false,true,true,'outside',false],
   ['world',false,true,false,'off',true],
   ['border',false,false,false,'off',false],['forest',false,true,true,'off',true],
   ['politicalBorder',false,false,false,'off',true],
   ['world',false,true,true,'off',false,true],['forest',false,true,false,'off',true,true]
  ];
  await Promise.all(variants.map(async ([name,...state])=>{
   const program=this.createMapProgram(name);
   const pipeline=await this.device.createRenderPipelineAsync(this.descriptor(program,...state));
   this.pipelines.set([name,...state].join('|'),pipeline);
  }));
  await Promise.all(['mark','fullscreen','outline'].map(async name=>{
   this.paperPipelines.set(this.sampleCount+name,await this.device.createRenderPipelineAsync(this.paperDescriptor(name)));
  }));
 }
 useProgram(program){this.program=program}
 getUniformLocation(program,name){return this.shaders.uniforms[name] ?? name}
 uniform1f(slot,x){this.program.values[slot]=x}
 uniform2f(slot,x,y){this.program.values[slot]=x;this.program.values[slot+1]=y}
 uniform3f(slot,x,y,z){this.program.values.set([x,y,z],slot)}
 uniform1i(name,unit){if(name==='uTree')this.treeUnit=unit} // All other samplers have fixed bindings.
 getAttribLocation(program,name){return {aPos:0,aColor:1,aEdge:2,aPosition:0,aUV:2,aOffset:1,aDirection:1,aSide:2}[name]}
 enableVertexAttribArray(slot){this.enabledAttributes.add(slot)}
 disableVertexAttribArray(slot){this.enabledAttributes.delete(slot)}
 vertexAttribPointer(slot){this.attribs[slot]=this.boundBuffer}
 vertexAttrib1f(slot,value){this.edge=value}
 createBuffer(){return {gpu:null}}
 bindBuffer(target,buffer){this.boundBuffer=buffer}
 bufferData(target,data,usage){
  const handle=this.boundBuffer;
  if(!data.byteLength)return;
  if(!handle.gpu || handle.gpu.size<data.byteLength){
   const size=usage===this.DYNAMIC_DRAW
    ?Math.min(this.device.limits.maxBufferSize,Math.max(data.byteLength,Math.ceil((handle.gpu?.size||0)*1.5/4)*4))
    :data.byteLength;
   handle.gpu?.destroy();
   handle.gpu=this.device.createBuffer({size,usage:GPUBufferUsage.VERTEX|GPUBufferUsage.COPY_DST});
  }
  this.device.queue.writeBuffer(handle.gpu,0,data);
 }
 deleteBuffer(handle){handle?.gpu?.destroy()}
 createTexture(){return {source:null,view:null,id:0}}
 activeTexture(unit){this.activeUnit=unit-this.TEXTURE0}
 bindTexture(target,texture){this.units[this.activeUnit]=texture}
 setImage(handle,resource,width,height){
  handle.source?.destroy();
  const options={resource,width,height,format:'rgba8unorm',alphaMode:'no-premultiply-alpha',autoGarbageCollect:false};
  const bytes=ArrayBuffer.isView(resource);
  if(!bytes && typeof HTMLImageElement!=='undefined' && resource instanceof HTMLImageElement){
   const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
   canvas.getContext('2d').drawImage(resource,0,0);
   options.resource=canvas;
  }
  const Source=bytes?PIXI.BufferImageSource:PIXI.ImageSource;
  handle.source=new Source(options);
  // ImageSource resets this option in its constructor. Pixi cannot track
  // native bind-group usage, so the campaign owns the lifetime of its images.
  handle.source.autoGarbageCollect=false;
  handle.source.on('unload',()=>{
   handle.view=null;
   this.groups.clear();
  });
  handle.view=null;
  this.groups.clear();
 }
 texImage2D(target,level,format,...args){
  const data=args.at(-1);
  const [width,height]=args.length===6?args:[data.width,data.height];
  this.setImage(this.units[this.activeUnit],data,width,height);
 }
 generateMipmap(){this.units[this.activeUnit].source.autoGenerateMipmaps=true}
 image(handle){
  if(!handle?.source)handle=this.blank;
  if(!handle.view){
   handle.view=this.renderer.texture.getGpuSource(handle.source).createView();
   handle.id=this.nextView++;
  }
  return handle;
 }
 material(){
  const images=this.imageUnits.map(unit=>this.image(this.units[unit===2&&this.program.name==='forest'?this.treeUnit:unit]));
  const key=images.map(image=>image.id).join(',');
  let group=this.groups.get(key);
  if(!group){
   group=this.device.createBindGroup({layout:this.imageLayout,entries:[
    ...images.map((image,i)=>({binding:this.imageUnits[i],resource:image.view})),
    ...this.samplers.map((resource,i)=>({binding:i+8,resource}))
   ]});
   this.groups.set(key,group);
  }
  return group;
 }
 getParameter(){return this.device.limits.maxTextureDimension2D}
 getShaderPrecisionFormat(){return {precision:23}}
 getContextAttributes(){return {stencil:true}}
 // Filtering and coordinate orientation are fixed by the material bindings.
 texParameteri(){} pixelStorei(){} depthFunc(){} blendFunc(){} stencilMask(){} stencilOp(){} clearStencil(){}
 enable(flag){this.flags.add(flag)}
 disable(flag){this.flags.delete(flag)}
 depthMask(write){this.depthWrite=write}
 stencilFunc(mode,reference){this.stencilMode=mode;this.reference=reference}
 clearColor(r,g,b,a){this.background={r,g,b,a}}
 viewport(x,y,w,h){this.resize(w,h)}
 resize(w,h){
  if(this.depthTexture?.width===w && this.depthTexture.height===h)return;
  this.renderer.resize(w,h,1);
  const oldFrame=this.frameTexture;
  this.frameTexture=PIXI.RenderTexture.create({width:w,height:h,format:'rgba8unorm',resolution:1,autoGarbageCollect:false});
  this.sprite.texture=this.frameTexture;
  oldFrame.destroy(true);
  this.sprite.width=w;this.sprite.height=h;
  this.depthTexture?.destroy();this.colorTexture?.destroy();
  const descriptor={size:[w,h],sampleCount:this.sampleCount,usage:GPUTextureUsage.RENDER_ATTACHMENT};
  this.depthTexture=this.device.createTexture({...descriptor,format:'depth24plus-stencil8'});
  this.colorTexture=this.sampleCount>1?this.device.createTexture({...descriptor,format:'rgba8unorm'}):null;
 }
  // Переключение сглаживания на лету: пересоздаём мультисэмпловые текстуры,
  // конвейеры пересоберутся при следующем кадре (кэш ключуется состоянием).
  setSampleCount(count){
   count=[1,4].includes(count)?count:4;
   if(this.sampleCount===count)return;
   this.sampleCount=count;
   this.pipelines.clear();
   const canvas=this.renderer.canvas;
   this.depthTexture?.destroy();this.colorTexture?.destroy();
   this.depthTexture=null;this.colorTexture=null;
   this.resize(canvas.width,canvas.height);
  }
 clear(mask){
  if(!(mask&this.COLOR_BUFFER_BIT))return; // Stencil is already cleared at the start of the pass.
  const canvas=this.renderer.canvas;
  this.resize(canvas.width,canvas.height);
  this.cursor=0;
  this.encoder=this.device.createCommandEncoder({label:'Campaign map'});
  // Без мультисэмплинга рендерим прямо в кадровую текстуру: resolveTarget у
  // WebGPU допустим только для мультисэмпловых вложений.
  const msaa=this.sampleCount>1;
  this.pass=this.encoder.beginRenderPass({colorAttachments:[{
   view:msaa?this.colorTexture.createView():this.renderer.texture.getGpuSource(this.frameTexture.source).createView(),
   resolveTarget:msaa?this.renderer.texture.getGpuSource(this.frameTexture.source).createView():undefined,
   // Pixi reads the resolved frame after this pass. With MSAA off, the color attachment is the frame.
   clearValue:this.background,loadOp:'clear',storeOp:msaa?'discard':'store'
  }],depthStencilAttachment:{view:this.depthTexture.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'discard',
   stencilClearValue:0,stencilLoadOp:'clear',stencilStoreOp:'discard'}});
 }
 descriptor(program,weighted,depthTest,depthWrite,stencil,blend,instances=false){
  const attribute=(shaderLocation,offset,format)=>({shaderLocation,offset,format});
  const position=attribute(0,0,'float32x3');
  let buffers,vertex=program.vertex;
  if(instances&&program.name==='forest'){
   buffers=[
    {arrayStride:28,attributes:[position,attribute(1,12,'float32x2'),attribute(2,20,'float32x2')]},
    {arrayStride:32,stepMode:'instance',attributes:[attribute(3,0,'float32x4'),attribute(4,16,'float32x3')]}];
   this.instancedShadowVertex??=this.device.createShaderModule({label:'Instanced shadow vertex',code:instancedShadowVertexShader(this.shaders.programs.forest.vert)});
   vertex=this.instancedShadowVertex;
  }else if(instances){
   buffers=[
   {arrayStride:36,attributes:[position,attribute(1,12,'float32x3'),attribute(2,24,'float32x3')]},
   {arrayStride:48,stepMode:'instance',attributes:[attribute(3,0,'float32x4'),attribute(4,16,'float32x4'),attribute(5,32,'float32x3')]}];
   this.instancedModelVertex??=this.device.createShaderModule({label:'Instanced model vertex',code:instancedModelVertexShader(this.shaders.programs.world.vert)});
   vertex=this.instancedModelVertex;
  }else if(program.name==='world')buffers=[
   {arrayStride:24,attributes:[position,attribute(1,12,'float32x3')]},
   {arrayStride:4,stepMode:weighted?'vertex':'instance',attributes:[attribute(2,0,'float32')]}];
  else if(program.name==='forest')buffers=[{arrayStride:28,attributes:[position,attribute(1,12,'float32x2'),attribute(2,20,'float32x2')]}];
  else if(program.name==='politicalBorder')buffers=[{arrayStride:32,attributes:[position,attribute(1,12,'float32x3'),attribute(2,24,'float32x2')]}];
  else buffers=[{arrayStride:28,attributes:[position,attribute(1,12,'float32x3'),attribute(2,24,'float32')]}];
  const face=stencil==='write'?{passOp:'replace'}:stencil==='outside'?{compare:'equal'}:{};
  const target={format:'rgba8unorm'};
  if(blend)target.blend={color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}};
  return {label:program.name,layout:this.layout,vertex:{module:vertex,entryPoint:'main',buffers},
   fragment:{module:program.fragment,entryPoint:'main',targets:[target]},primitive:{topology:'triangle-list'},
   depthStencil:{format:'depth24plus-stencil8',depthWriteEnabled:depthTest&&depthWrite,depthCompare:depthTest?'less-equal':'always',
    stencilFront:face,stencilBack:face,stencilWriteMask:stencil==='write'?255:0},multisample:{count:this.sampleCount}};
 }
 uniformPage(index){
  if(!this.pages[index]){
   const data=new Float32Array(64*256);
   const buffer=this.device.createBuffer({size:data.byteLength,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
   const group=this.device.createBindGroup({layout:this.uniformLayout,entries:[{binding:0,resource:{buffer,size:this.uniformBytes}}]});
   this.pages[index]={data,buffer,group};
  }
  return this.pages[index];
 }
 paperDescriptor(name){
  const mark=name==='mark',edge=name==='outline';
  const face=mark?{passOp:'replace'}:edge?{}:{compare:'not-equal'};
  const target={format:'rgba8unorm'};
  if(mark)target.writeMask=0;
  if(edge)target.blend={color:{srcFactor:'src-alpha',dstFactor:'one-minus-src-alpha'},alpha:{srcFactor:'one',dstFactor:'one-minus-src-alpha'}};
  const position={shaderLocation:0,offset:0,format:'float32x3'};
  const buffers=mark?[{arrayStride:12,attributes:[position]}]:edge?[{arrayStride:28,attributes:[position,
   {shaderLocation:1,offset:12,format:'float32x3'},{shaderLocation:2,offset:24,format:'float32'}]}]:[];
  return {label:'Paper '+name,layout:this.paperLayout,vertex:{module:this.paperShader,entryPoint:name,buffers},
   fragment:{module:this.paperShader,entryPoint:edge?'ink':'transparent',targets:[target]},primitive:{topology:'triangle-list'},
   depthStencil:{format:'depth24plus-stencil8',depthWriteEnabled:false,depthCompare:'always',
    stencilFront:face,stencilBack:face,stencilWriteMask:mark?255:0},multisample:{count:this.sampleCount}};
 }
 drawPaperEdge(meshes,view){
  const canvas=this.renderer.canvas,width=canvas.width,height=canvas.height;
  const page=this.uniformPage(Math.floor(this.cursor/256)),slot=this.cursor++%256;
  page.data.set([view.x,view.z,width,height,view.c,view.s,view.scale,view.tilt,view.opacity,width/view.width],slot*64);
  for(const [name,mesh] of [['mark',meshes.fill],['fullscreen',null],['outline',meshes.edge]]){
   const key=this.sampleCount+name;
   if(!this.paperPipelines.has(key))this.paperPipelines.set(key,this.device.createRenderPipeline(this.paperDescriptor(name)));
   this.pass.setPipeline(this.paperPipelines.get(key));
   this.pass.setStencilReference(255);
   this.pass.setBindGroup(0,page.group,[slot*256]);
   if(mesh)this.pass.setVertexBuffer(0,mesh.buffer.gpu);
   this.pass.draw(mesh?.count??3);
  }
 }
 drawArrays(kind,first,count,instances=null){
  const program=this.program,world=program.name==='world',weighted=world&&this.enabledAttributes.has(2);
  const stencil=this.flags.has(this.STENCIL_TEST)?(this.stencilMode===this.EQUAL?'outside':'write'):'off';
  const state=[weighted,this.flags.has(this.DEPTH_TEST),this.depthWrite,stencil,this.flags.has(this.BLEND)];
  if(instances)state.push(true);
  const key=[program.name,...state].join('|');
  let pipeline=this.pipelines.get(key);
  if(!pipeline){
   pipeline=this.device.createRenderPipeline(this.descriptor(program,...state));
   this.pipelines.set(key,pipeline);
  }
  const page=this.uniformPage(Math.floor(this.cursor/256)),slot=this.cursor++%256;
  program.values[this.shaders.uniforms.uDefaultEdge]=weighted?0:this.edge;
  page.data.set(program.values,slot*64);
  this.pass.setPipeline(pipeline);
  this.pass.setStencilReference(this.reference||0);
  this.pass.setBindGroup(0,page.group,[slot*256]);
  this.pass.setBindGroup(1,this.material());
  this.pass.setVertexBuffer(0,instances?instances.mesh.gpu:this.attribs[0].gpu);
  if(instances)this.pass.setVertexBuffer(1,instances.instances.gpu);
  else if(world)this.pass.setVertexBuffer(1,weighted?this.attribs[2].gpu:this.constantEdge);
  this.pass.draw(count,instances?.count??1,first,instances?.first??0);
 }
 canPresent(){
  if(this.framesInFlight<2)return true;
  this.skippedFrames++;
  return false;
 }
 discardFrame(){
  this.encoder=null;
  this.pass=null;
  this.flags.clear();
  this.depthWrite=true;
  this.enabledAttributes.clear();
  this.reference=0;
 }
 present(){
  this.pass.end();
  this.pass=null;
  for(let i=0;i<Math.ceil(this.cursor/256);i++){
   const page=this.pages[i];
   this.device.queue.writeBuffer(page.buffer,0,page.data,0,Math.min(256,this.cursor-i*256)*64);
  }
  const commands=this.encoder.finish(),queue=this.device.queue;
  this.encoder=null;
  queue.submit([commands]);
  try{
   this.renderer.render(this.scene);
  }finally{
   this.framesInFlight++;
   const complete=()=>this.framesInFlight--;
   queue.onSubmittedWorkDone().then(complete,complete);
  }
 }
}
