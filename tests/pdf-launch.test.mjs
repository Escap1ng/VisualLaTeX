import test from 'node:test';
import assert from 'node:assert/strict';
import {start} from '../scripts/launch.mjs';
import {example} from '../scripts/pack-examples.mjs';

test('desktop entry owns its loopback URL even if its preferred port is already occupied',async t=>{
    await assert.rejects(start(70000),RangeError);
    const first=await start(0);
    const shutdown=({server})=>()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    t.after(shutdown(first));
    const next=await start(first.server.address().port);
    t.after(shutdown(next));
    assert.equal(first.changed,false);
    assert.equal(next.changed,true);
    assert.notEqual(next.url,first.url);
    assert.match(next.url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
    const response=await fetch(next.url);
    assert.equal(response.status,200);
    assert.match(await response.text(),/id="modePdf"/);
    assert.equal((await fetch(next.url+'scripts/launch.mjs')).status,404);
});
test('sample project archives keep every input byte and include a usable main file',async()=>{
    for (const name of ['direct-paper','fit-to-page']) {
        const {files,blob}=await example(name);
        assert.ok(blob.length>500);
        assert.ok(files.some(f=>f.path==='main.tex'));
        assert.deepEqual((await example(name)).blob,blob);
    }
    await assert.rejects(example('../'),/Unknown example/);
});
