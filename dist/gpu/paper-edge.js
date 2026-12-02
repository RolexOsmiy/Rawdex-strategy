'use strict';

const PAPER_SHADER=`
struct View { values: array<vec4<f32>, 12>, }
@group(0) @binding(0) var<uniform> view: View;

fn project(p: vec3<f32>) -> vec2<f32> {
    let size = view.values[0].zw;
    let camera = view.values[1];
    let d = p.xz - view.values[0].xy;
    let across = dot(d, vec2(camera.x, -camera.y));
    let down = dot(d, vec2(camera.y, camera.x));
    let lift = p.y * (1.0 - view.values[2].x);
    return vec2(across * size.y / size.x, (lift - down * camera.w) * inverseSqrt(1.0 + camera.w * camera.w)) * camera.z;
}
@vertex fn mark(@location(0) p: vec3<f32>) -> @builtin(position) vec4<f32> {
    return vec4(project(p), 0.0, 1.0);
}
@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
    var p = array<vec2<f32>,3>(vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));
    return vec4(p[i], 0.0, 1.0);
}
@fragment fn transparent() -> @location(0) vec4<f32> { return vec4(0.0); }

struct Edge {
    @builtin(position) position: vec4<f32>,
    @location(0) side: f32,
}
@vertex fn outline(@location(0) p: vec3<f32>, @location(1) d: vec3<f32>, @location(2) side: f32) -> Edge {
    let size = view.values[0].zw;
    let start = project(p);
    let tangent = (project(p + d) - start) * size;
    let normal = vec2(-tangent.y,tangent.x) / max(length(tangent),0.00001);
    let width = 8.0 * view.values[2].y;
    let offset = normal * (side * width * 2.0) / size;
    return Edge(vec4(start + offset, 0.0, 1.0), side);
}
@fragment fn ink(edge: Edge) -> @location(0) vec4<f32> {
    let d = abs(edge.side);
    let rim = 1.0 - smoothstep(0.085, 0.20, d);
    let shadow = (1.0 - smoothstep(0.06, 1.0, d)) * 0.40;
    return vec4(mix(vec3(0.080,0.041,0.024), vec3(0.784,0.663,0.467), rim),
        max(rim, shadow) * (1.0 - view.values[2].x));
}
`;

function campaignPaperMeshes(gl,ring){
 const points=ring.map(point=>[...point,Math.max(-1,backgroundHeight(...point))]);
 const [fill,edge]=[[],[]];
 const write=(out,p)=>out.push(p[0],p[2],p[1]);
 for(const tri of triangulatePolygon(points))for(const p of tri)write(fill,p);
 const tangent=(a,b)=>[b[0]-a[0],b[2]-a[2],b[1]-a[1]];
 function ribbon(p,direction,side){
  write(edge,p);
  edge.push(...direction,side);
 }
 for(let i=0;i<points.length;i++){
  const p=points[i],q=points[(i+1)%points.length],r=points[(i+points.length-1)%points.length];
  const across=tangent(p,q),previous=tangent(r,p);
  // Both ends of a ribbon must use the same tangent. Bevel the corner between them.
  for(const [point,side] of [[p,-1],[p,1],[q,1],[p,-1],[q,1],[q,-1]])ribbon(point,across,side);
  for(const side of [-1,1]){
   ribbon(p,across,0);ribbon(p,previous,side);ribbon(p,across,side);
  }
 }
 const mesh=(vertices,stride)=>{
  const buffer=gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.STATIC_DRAW);
  return {buffer,count:vertices.length/stride};
 };
 return {fill:mesh(fill,3),edge:mesh(edge,7)};
}
