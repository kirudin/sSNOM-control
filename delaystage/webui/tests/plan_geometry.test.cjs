const { test } = require('node:test');
const assert = require('node:assert/strict');
const G = require('../plan_geometry.js');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} != ${b}`);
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
