import { strict as assert } from 'node:assert';
import { finish, placement } from '../js/finish.js';
for (const layer of ['frame','duct','module','ssc','jb']) assert.ok(finish(layer).metalness < 0.3 && finish(layer).roughness > 0.5, layer + ' is matt');
assert.equal(finish('conn_dc').metalness, 0.02);
assert.deepEqual(placement({x0:100,x1:600,y0:50,y1:250,z0:-400,z1:20},500),[.35,.15,-.19,.5,.2,.42]);
assert.deepEqual(placement({x0:0,x1:500,y0:0,y1:200},500),[.25,.1,-.25,.5,.2,.5]);
console.log('Surface and placement checks passed');
