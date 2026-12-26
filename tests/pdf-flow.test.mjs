import test from 'node:test';
import assert from 'node:assert/strict';
import {draftLayout} from '../src/pdf/flow.mjs';

const measure=()=>5;
const unit=(x,y,str='A')=>({x,y,str,w:5,em:10});
function sample(related=true) {
    const marks=[40,52,64].map((y,i)=>({type:'(',x:20,y,w:120,h:9,up:7,down:2,
        path:'main.tex',line:i===0 || (i===1 && related)?4:6}));
    const a={page:1,kind:'text',y:40,x:20,top:32,w:15,h:10,em:10,id:'a',points:[]};
    const b={...a,x:40,w:90,id:'b'};
    const c={...a,x:20,y:52,top:44,w:25,id:'c'};
    const glyphs=[20,25,30,40,45,50,60,65,70,80,85,90,100,105,110,120,125].map(x=>unit(x,40));
    for (const x of [20,25,30,35,40]) glyphs.push(unit(x,52));
    const p={page:1,width:175,height:280,nearby:y=>marks.filter(m=>Math.abs(m.y-y)<0.8),marks,boxes:[a,b,c],glyphs};
    return {a,b,c,maps:{pages:[p]}};
}
test('provisional insertions use a paragraph line, moving printed styles without masking the next paragraph',()=>{
    const {a,maps}=sample();
    const original=JSON.stringify(maps);
    const {rows,flow}=draftLayout('abcdefghijklm',[a],maps,measure);
    assert.equal(rows.length,1);
    assert.equal(rows[0].w,65);
    assert.equal(flow.page,1);
    const [first,wrapped,following]=flow.copies;
    assert.ok(first.toX>=a.x+rows[0].w);
    assert.equal(wrapped.toY-wrapped.top,12);
    assert.ok(following.toX>wrapped.toX+wrapped.w);
    assert.equal(following.toY,following.top);
    assert.ok(flow.clear.every(b=>b.top+b.h<60));
    assert.equal(JSON.stringify(maps),original);
});
test('the next paragraph only moves as an intact copy and a math box remains unbroken',()=>{
    const {a,b,maps}=sample(false);
    maps.pages[0].boxes.push({...b,x:75,w:22,kind:'math'});
    const {flow}=draftLayout('abcdefghijklm',[a],maps,measure);
    const [lower,first,second]=flow.copies;
    assert.equal(lower.toY,lower.top+12);
    assert.ok(first.x+first.w<75.6);
    assert.ok(second.x<=80);
    assert.ok(lower.top+lower.h+12<=maps.pages[0].height+0.1);
});
test('mixed styles sharing a baseline compose one dirty row and cell projections stay inside their own row',()=>{
    const {a,b,maps}=sample();
    const joined=draftLayout('a new string',[a,b],maps,measure);
    assert.equal(joined.rows.length,1);
    const value='long cell';
    const cell=draftLayout(value,[{...a,kind:'cell'}],maps,measure);
    assert.equal(cell.rows.length,1);
    assert.equal(cell.rows[0].text,value);
    assert.ok(cell.rows[0].w<=a.w+3);
    assert.equal(cell.rows[0].points.at(-1).b,value.length);
    assert.equal(cell.flow,undefined);
});
