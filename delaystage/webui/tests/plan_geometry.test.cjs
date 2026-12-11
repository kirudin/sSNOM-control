const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../plan_geometry.js');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);

test('256-square grids and 500-point lines survive import and random-access ordering', () => {
  const scan={geometry:{x_range_um:8,y_range_um:4,x_center_um:0,y_center_um:0,angle_deg:30}};
  const shape={type:'grid',a:{u:0,v:0},b:{u:1,v:1},nx:256,ny:256};
  const definition={format:'delaylim-plan',version:1,scan,shapes:[shape],repeat:{mode:'point',count:100}};
  assert.equal(G.pointCount(G.loadDefinition(definition,scan).shapes[0]),65536);
  const all=G.points(shape);
  for(const i of [0,255,256,511,65000,65535]) assert.deepEqual(G.pointAt(shape,i),all[i]);
  assert.deepEqual(G.pointAt(shape,65535),{u:0,v:1});
  assert.throws(()=>G.pointAt(shape,65536));
  const line={type:'line',a:shape.a,b:shape.b,count:500};
  assert.equal(G.loadDefinition({...definition,shapes:[line]},scan).shapes[0].count,500);
  assert.throws(()=>G.loadDefinition({...definition,shapes:[shape,{type:'point',a:shape.a}]},scan));
  assert.throws(()=>G.loadDefinition({...definition,shapes:[{...shape,nx:257}]},scan));
  assert.equal(G.editDimension(scan.geometry,shape,'spacingX',8/255).nx,256);
  assert.equal(G.editDimension(scan.geometry,line,'spacing',Math.hypot(8,4)/499).count,500);
});

test('dense grid preview samples uniform rows and columns within its marker budget', () => {
  for(const [nx,ny] of [[256,256],[256,2],[2,256]]) {
    const s={type:'grid',a:{u:0,v:0},b:{u:1,v:1},nx,ny};
    for(const budget of [1,2,4,16,2000]) {
      const indices=G.previewIndices(s,budget),pts=indices.map(i=>G.pointAt(s,i));
      assert.ok(indices.length<=budget);
      assert.equal(new Set(indices).size,indices.length);
      if(budget>=4) {
        const xs=new Set(pts.map(p=>p.u)),ys=new Set(pts.map(p=>p.v));
        assert.equal(xs.size*ys.size,pts.length);
        assert.ok(xs.has(0)&&xs.has(1)&&ys.has(0)&&ys.has(1));
      }
    }
  }
});

test('um line length preserves first point, direction and count on rotated non-square images', () => {
  const g={x_range_um:8,y_range_um:4,x_center_um:10,y_center_um:20,angle_deg:156};
  for (const s of [{type:'line',a:{u:.2,v:.2},b:{u:.7,v:.7},count:12},
    {type:'line',a:{u:.8,v:.8},b:{u:.3,v:.3},count:12},
    {type:'line',a:{u:.5,v:.2},b:{u:.5,v:.7},count:12}]) {
    const original=structuredClone(s), next=G.editDimension(g,s,'length',1.25);
    near(G.dimensions(g,next).length,1.25);
    assert.deepEqual(next.a,s.a); assert.equal(next.count,12); assert.deepEqual(s,original);
    near((next.b.u-s.a.u)*(s.b.v-s.a.v),(next.b.v-s.a.v)*(s.b.u-s.a.u));
    const a=G.scannerPosition(g,next.a.u,next.a.v),b=G.scannerPosition(g,next.b.u,next.b.v);
    near(Math.hypot(b.x-a.x,b.y-a.y),1.25);
  }
});

test('spacing changes nearest count while preserving endpoints and exposes actual spacing', () => {
  const g={x_range_um:8,y_range_um:4};
  const line={type:'line',a:{u:.2,v:.2},b:{u:.7,v:.2},count:12};
  const next=G.editDimension(g,line,'spacing',.6);
  assert.equal(next.count,8); near(G.dimensions(g,next).spacing,4/7);
  assert.deepEqual(next.a,line.a); assert.deepEqual(next.b,line.b);
  assert.equal(G.editDimension(g,line,'spacing',4).count,2);
  const grid={type:'grid',a:{u:.8,v:.8},b:{u:.3,v:.3},nx:5,ny:5};
  const x=G.editDimension(g,grid,'spacingX',1);
  const y=G.editDimension(g,x,'spacingY',.4);
  assert.equal(y.nx,5); assert.equal(y.ny,6);
  assert.deepEqual(y.b,grid.b); near(G.dimensions(g,y).spacingY,.4);
});

test('grid physical sizes preserve signs, anchor, other dimension and point counts', () => {
  const g={x_range_um:8,y_range_um:4};
  const s={type:'grid',a:{u:.8,v:.8},b:{u:.3,v:.3},nx:5,ny:7};
  const x=G.editDimension(g,s,'width',2),y=G.editDimension(g,x,'height',1);
  near(x.b.u,.55); near(x.b.v,.3); near(y.b.v,.55);
  assert.deepEqual(y.a,s.a); assert.equal(y.nx,5); assert.equal(y.ny,7);
  near(G.dimensions(g,y).width,2); near(G.dimensions(g,y).height,1);
});

test('invalid um edits and image/count limit violations fail without mutating shapes', () => {
  const g={x_range_um:8,y_range_um:4};
  const s={type:'line',a:{u:.25,v:.5},b:{u:.75,v:.5},count:12},original=structuredClone(s);
  for (const value of [0,-1,NaN,Infinity,7]) assert.throws(()=>G.editDimension(g,s,'length',value));
  for (const value of [.001,5]) assert.throws(()=>G.editDimension(g,s,'spacing',value));
  assert.throws(()=>G.editDimension(g,s,'width',1));
  const grid={type:'grid',a:{u:.2,v:.2},b:{u:.7,v:.7},nx:5,ny:5};
  assert.throws(()=>G.editDimension(g,grid,'spacingX',.001));
  assert.throws(()=>G.editDimension(g,grid,'height',4));
  assert.deepEqual(s,original);
  near(G.editDimension(g,s,'length',6).b.u,1);
  near(G.dimensions(g,G.editDimension(g,s,'length',1e-6)).length,1e-6);
});

test('saved Plan import validates geometry, scanner, shape bounds and repeats without restoring settings', () => {
  const scan={id:'new',scanner:'AFM',scanner_calibration:'cal1',geometry:{x_center_um:2,y_center_um:3,x_range_um:8,y_range_um:4,angle_deg:30}};
  const data={format:'delaylim-plan',version:1,scan:{...scan,id:'old'},
    shapes:[{type:'line',a:{u:.1,v:.2},b:{u:.8,v:.6},count:12}],repeat:{mode:'plan',count:3},settings:{a:99999}};
  const loaded=G.loadDefinition(data,scan);
  assert.deepEqual(loaded,{shapes:data.shapes,repeat:data.repeat});
  assert.notEqual(loaded.shapes,data.shapes);
  for(const mutate of [d=>{d.version=2;},d=>{d.scan.scanner='other';},d=>{d.scan.scanner_calibration='other';},
    d=>{d.scan.geometry.angle_deg+=1;},d=>{d.scan.geometry.x_range_um=9;},d=>{d.shapes[0].a.u=-.1;},
    d=>{d.shapes[0].count=501;},d=>{d.shapes[0].b=d.shapes[0].a;},d=>{d.repeat.count=0;},d=>{d.repeat.mode='other';}]) {
    const bad=structuredClone(data); mutate(bad); assert.throws(()=>G.loadDefinition(bad,scan));
  }
  assert.throws(()=>G.validateRepeat({mode:'point',count:1},65537));
  assert.deepEqual(G.validateRepeat({mode:'plan',count:100},65536),{mode:'plan',count:100});
  assert.throws(()=>G.validateRepeat({mode:'point',count:1.5},1));
  assert.throws(()=>G.loadDefinition({...data,shapes:Array.from({length:132},()=>({...data.shapes[0],count:500}))},scan));
});
test('Shift line snaps to scan-image axes using physical distances', () => {
  const g={x_range_um:8,y_range_um:4,angle_deg:156};
  const a={u:.5,v:.5};
  assert.deepEqual(G.constrainedEndpoint(g,'line',a,{u:.7,v:.8}),{u:.7,v:.5});
  assert.deepEqual(G.constrainedEndpoint(g,'line',a,{u:.55,v:.1}),{u:.5,v:.1});
  assert.deepEqual(a,{u:.5,v:.5});
});
test('Shift grid stays physically square in every direction and at boundaries', () => {
  const g={x_range_um:15,y_range_um:8,angle_deg:336};
  for(const a of [{u:.5,v:.5},{u:.05,v:.95}]) {
    for(const p of [{u:0,v:0},{u:1,v:0},{u:0,v:1},{u:1,v:1}]) {
      const b=G.constrainedEndpoint(g,'grid',a,p);
      const d=G.dimensions(g,{type:'grid',a,b,nx:3,ny:7});
      near(d.width,d.height);
      assert.ok(b.u>=0&&b.u<=1&&b.v>=0&&b.v<=1);
    }
  }
});
test('allocation-free point counts match generated points up to the plan limit', () => {
  const a={u:.1,v:.2}, b={u:.8,v:.9};
  const shapes=[{type:'point',a},{type:'line',a,b,count:2},{type:'line',a,b,count:5000},
    {type:'grid',a,b,nx:2,ny:2},{type:'grid',a,b,nx:100,ny:50}];
  for(const shape of shapes) assert.equal(G.pointCount(shape),G.points(shape).length);
  const withoutCoordinates={type:'grid',nx:100,ny:50,get a(){throw new Error('Counting must not read coordinates');}};
  assert.equal(G.pointCount(withoutCoordinates),5000);
});
test('physical dimensions and spacing use scan ranges, both endpoints and rotated coordinates', () => {
  const g = {x_center_um:10, y_center_um:20, x_range_um:6, y_range_um:8, angle_deg:156};
  const line = {type:'line',a:{u:.75,v:.75},b:{u:.25,v:.25},count:6};
  const d = G.dimensions(g,line);
  near(d.length,5); near(d.spacing,1);
  const pts = G.points(line).map(p => G.scannerPosition(g,p.u,p.v));
  for (let i=1;i<pts.length;i++) near(Math.hypot(pts[i].x-pts[i-1].x,pts[i].y-pts[i-1].y),d.spacing);
  const grid = {...line,type:'grid',nx:4,ny:3};
  assert.deepEqual(G.dimensions(g,grid),{width:3,height:4,spacingX:1,spacingY:2});
  near(G.dimensions(g,{...line,count:2}).spacing,5);
  near(G.dimensions(g,{...line,b:line.a}).length,0);
  assert.equal(G.dimensions(g,{type:'point',a:line.a}),null);
});
test('plan retention follows physical frame, not filename, ID or pixel resolution', () => {
  const a = {id:'old',width:200,scanner:'S',scanner_calibration:'C',geometry:{x_center_um:1,y_center_um:2,x_range_um:15,y_range_um:8,angle_deg:156}};
  const b = {...a,id:'new',width:400,geometry:{...a.geometry,angle_deg:516}};
  assert.equal(G.sameScanFrame(a,b),true);
  for (const key of ['x_center_um','y_center_um','x_range_um','y_range_um','angle_deg']) {
    assert.equal(G.sameScanFrame(a,{...b,geometry:{...b.geometry,[key]:b.geometry[key]+.01}}),false);
  }
  assert.equal(G.sameScanFrame(a,{...b,scanner:'other'}),false);
  assert.equal(G.sameScanFrame(a,{...b,scanner_calibration:'changed'}),false);
  const position=G.scannerPosition(a.geometry,.25,.75);
  const uv=G.imagePosition(a.geometry,position.x,position.y);
  near(uv.u,.25); near(uv.v,.75);
});
test('scanner coordinates use independent ranges, center, angle and inverted image Y', () => {
  const g = { x_center_um: 10, y_center_um: -3, x_range_um: 8, y_range_um: 4, angle_deg: 90 };
  assert.deepEqual(G.scannerPosition(g, .5, .5), { x: 10, y: -3 });
  const topRight = G.scannerPosition(g, 1, 0);
  near(topRight.x, 8); near(topRight.y, 1);
  g.angle_deg = 156;
  const p = G.scannerPosition(g, 1, .5);
  near(p.x, 10 + 4 * Math.cos(156 * Math.PI / 180));
  near(p.y, -3 + 4 * Math.sin(156 * Math.PI / 180));
});
test('line includes exactly N points with both endpoints', () => {
  const s = { type: 'line', a: { u: .8, v: .2 }, b: { u: .2, v: .8 }, count: 12 };
  const p = G.points(s);
  assert.equal(p.length, 12); assert.deepEqual(p[0], s.a);
  near(p[11].u, s.b.u); near(p[11].v, s.b.v);
});
test('grid has Nx times Ny points in serpentine order, including reversed drags', () => {
  const p = G.points({ type: 'grid', a: { u: 1, v: 1 }, b: { u: 0, v: 0 }, nx: 3, ny: 2 });
  assert.deepEqual(p, [{u:1,v:1},{u:.5,v:1},{u:0,v:1},{u:0,v:0},{u:.5,v:0},{u:1,v:0}]);
});
test('translation clamps the whole shape without changing size or mutating original', () => {
  const s = { type: 'line', a: { u: .2, v: .3 }, b: { u: .8, v: .6 }, count: 2 };
  const moved = G.translate(s, 5, -5);
  near(moved.a.u, .4); near(moved.b.u, 1); near(moved.a.v, 0); near(moved.b.v, .3);
  assert.deepEqual(s.a, {u:.2,v:.3});
});
