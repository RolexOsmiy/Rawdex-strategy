'use strict';

// The map batches use interleaved positions and colours. Decode once before a
// campaign, including baking embedded base-colour textures into that layout.
globalThis.decodeModModel=async function(buffer,scale){
 const data=new DataView(buffer);
 const check=(valid,message='Неподдерживаемая модель GLB.')=>{if(!valid)throw new Error(message)};
 check(data.byteLength>=28&&data.getUint32(0,true)===0x46546c67&&
  data.getUint32(4,true)===2&&data.getUint32(8,true)===data.byteLength);
 const jsonLength=data.getUint32(12,true),binHeader=20+jsonLength;
 check(jsonLength<=256*1024&&binHeader+8<=data.byteLength&&data.getUint32(16,true)===0x4e4f534a);
 const gltf=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,jsonLength)));
 const binLength=data.getUint32(binHeader,true),binOffset=binHeader+8;
 check(data.getUint32(binHeader+4,true)===0x004e4942&&binOffset+binLength===data.byteLength&&
  gltf.buffers?.length===1&&gltf.buffers[0].uri===undefined&&gltf.buffers[0].byteLength<=binLength&&
  !gltf.extensionsRequired?.length&&!gltf.skins?.length);
 const {nodes=[],meshes=[],accessors=[],bufferViews=[],materials=[],textures=[],images=[],scenes=[]}=gltf;
 check(nodes.length<=128&&meshes.length<=128&&accessors.length<=512&&images.length<=8);
 const maxVertices=12000;
 const validInt=n=>Number.isSafeInteger(n)&&n>=0;
 function view(index){
  const v=bufferViews[index],offset=v?.byteOffset??0;
  check(v?.buffer===0&&validInt(offset)&&validInt(v.byteLength)&&offset+v.byteLength<=binLength);
  return {offset:binOffset+offset,length:v.byteLength,stride:v.byteStride};
 }
 function accessor(index,types,componentTypes){
  const a=accessors[index];
  check(a&&types.includes(a.type)&&componentTypes.includes(a.componentType)&&!a.sparse&&
   validInt(a.count)&&a.count>0&&a.count<=maxVertices);
  const components={SCALAR:1,VEC2:2,VEC3:3,VEC4:4}[a.type];
  const format={5121:['getUint8',1,255],5123:['getUint16',2,65535],
   5125:['getUint32',4,4294967295],5126:['getFloat32',4,1]}[a.componentType];
  const [method,bytes,divisor]=format,v=view(a.bufferView),start=a.byteOffset??0;
  const stride=v.stride??components*bytes;
  check(validInt(start)&&validInt(stride)&&stride>=components*bytes&&
   start+(a.count-1)*stride+components*bytes<=v.length);
  return {count:a.count,read(i){
   check(validInt(i)&&i<a.count);
   const offset=v.offset+start+i*stride;
   return Array.from({length:components},(_,component)=>
    data[method](offset+component*bytes,true)/(a.normalized?divisor:1));
  }};
 }
 const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
 function multiply(a,b){
  return b.map((_,i)=>{const row=i%4,col=i-row;
   return a[row]*b[col]+a[4+row]*b[col+1]+a[8+row]*b[col+2]+a[12+row]*b[col+3];
  });
 }
 function transform(node){
  if(node.matrix){check(node.matrix.length===16&&node.matrix.every(Number.isFinite));return node.matrix}
  const [x,y,z,w]=node.rotation??[0,0,0,1],[sx,sy,sz]=node.scale??[1,1,1];
  const [tx,ty,tz]=node.translation??[0,0,0];
  return [(1-2*(y*y+z*z))*sx,2*(x*y+w*z)*sx,2*(x*z-w*y)*sx,0,
   2*(x*y-w*z)*sy,(1-2*(x*x+z*z))*sy,2*(y*z+w*x)*sy,0,
   2*(x*z+w*y)*sz,2*(y*z-w*x)*sz,(1-2*(x*x+y*y))*sz,0,tx,ty,tz,1];
 }
 const primitives=[],visited=new Set();
 let vertexCount=0;
 function visit(index,parent){
  check(nodes[index]&&!visited.has(index));
  visited.add(index);
  const node=nodes[index],matrix=multiply(parent,transform(node));
  if(node.mesh!==undefined){
   const parts=meshes[node.mesh]?.primitives;
   check(Array.isArray(parts)&&parts.length<=64);
   for(const part of parts){
    check((part.mode??4)===4&&!part.targets);
    const attributes=part.attributes;
    const positions=accessor(attributes?.POSITION,['VEC3'],[5126]);
    const indices=part.indices===undefined?null:accessor(part.indices,['SCALAR'],[5121,5123,5125]);
    const colors=attributes.COLOR_0===undefined?null:accessor(attributes.COLOR_0,['VEC3','VEC4'],[5121,5123,5126]);
    const material=materials[part.material]?.pbrMetallicRoughness??{};
    const texture=material.baseColorTexture;
    check(!texture||(texture.texCoord??0)===0&&!texture.extensions?.KHR_texture_transform);
    const uv=texture?accessor(attributes.TEXCOORD_0,['VEC2'],[5121,5123,5126]):null;
    const count=indices?.count??positions.count;
    vertexCount+=count;
    check(count%3===0&&vertexCount<=maxVertices,'В модели больше 4 000 треугольников.');
    primitives.push({positions,indices,colors,uv,material,matrix,count});
   }
  }
  for(const child of node.children??[])visit(child,matrix);
 }
 for(const root of scenes[gltf.scene??0]?.nodes??[])visit(root,identity);
 check(vertexCount>0);
 const decodedImages=new Map();
 async function image(index){
  if(decodedImages.has(index))return decodedImages.get(index);
  const descriptor=images[index];
  check(descriptor?.mimeType==='image/png'&&descriptor.uri===undefined,'Для текстур используйте PNG внутри GLB.');
  const {offset,length}=view(descriptor.bufferView);
  check(length>=33&&data.getUint32(offset)===0x89504e47&&data.getUint32(offset+12)===0x49484452);
  const width=data.getUint32(offset+16),height=data.getUint32(offset+20);
  check(width>0&&height>0&&width<=1024&&height<=1024,'Размер текстуры превышает 1024 × 1024.');
  const bitmap=await createImageBitmap(new Blob([new Uint8Array(buffer,offset,length)],{type:'image/png'}));
  try{
   check(bitmap.width===width&&bitmap.height===height);
   const canvas=new OffscreenCanvas(width,height),ctx=canvas.getContext('2d');
   ctx.drawImage(bitmap,0,0);
   const pixels=ctx.getImageData(0,0,width,height).data;
   const decoded={pixels,width,height};
   decodedImages.set(index,decoded);return decoded;
  }finally{bitmap.close()}
 }
 const out=[];
 const clamp=value=>Math.min(1,Math.max(0,value));
 const middle=(a,b)=>a.map((v,i)=>(v+b[i])*.5);
 for(const {positions,indices,colors,uv,material,matrix:m,count} of primitives){
  const descriptor=textures[material.baseColorTexture?.index];
  const map=uv?await image(descriptor?.source):null;
  const sampler=gltf.samplers?.[descriptor?.sampler];
  const factor=material.baseColorFactor??[1,1,1,1];
  check(factor.length===4&&factor.every(Number.isFinite));
  const repeat=(n,mode)=>mode===33071?clamp(n):mode===33648?1-Math.abs(1-((n%2+2)%2)):n-Math.floor(n);
  function corner(i){
   const index=indices?indices.read(i)[0]:i,[x,y,z]=positions.read(index);
   const point=[m[0]*x+m[4]*y+m[8]*z+m[12],m[1]*x+m[5]*y+m[9]*z+m[13],m[2]*x+m[6]*y+m[10]*z+m[14]]
    .map(value=>value*scale);
   const color=colors?colors.read(index):[1,1,1];
   const coords=uv?uv.read(index):[0,0];
   check(point.every(value=>Number.isFinite(value)&&Math.abs(value)<=100)&&
    color.every(Number.isFinite)&&coords.every(Number.isFinite));
   return [...point,...color.slice(0,3),...coords];
  }
  function triangle(a,b,c,subdivide){
   if(subdivide){
    const ab=middle(a,b),bc=middle(b,c),ca=middle(c,a);
    triangle(a,ab,ca,subdivide-1);triangle(ab,b,bc,subdivide-1);
    triangle(ca,bc,c,subdivide-1);triangle(ab,bc,ca,subdivide-1);
    return;
   }
   let texel=null;
   if(map){
    const u=repeat((a[6]+b[6]+c[6])/3,sampler?.wrapS),v=repeat((a[7]+b[7]+c[7])/3,sampler?.wrapT);
    const offset=(Math.min(map.height-1,Math.floor(v*map.height))*map.width+
     Math.min(map.width-1,Math.floor(u*map.width)))*4;
    texel=map.pixels.subarray(offset,offset+3);
   }
   for(const vertex of [a,b,c])out.push(vertex[0],vertex[1],vertex[2],
    ...[0,1,2].map(i=>clamp(vertex[3+i]*factor[i]*(texel?texel[i]/255:1))));
  }
  const depth=map?(vertexCount*16<=maxVertices?2:vertexCount*4<=maxVertices?1:0):0;
  for(let i=0;i<count;i+=3)triangle(corner(i),corner(i+1),corner(i+2),depth);
 }
 return Float32Array.from(out);
};
