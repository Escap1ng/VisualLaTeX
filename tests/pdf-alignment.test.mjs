import test from 'node:test';
import assert from 'node:assert/strict';
import {buildIndex} from '../src/pdf/index.mjs';
import {align,hitAt,caretAt} from '../src/pdf/alignment.mjs';
import {locateLine} from '../src/pdf/anchors.mjs';
import {traceOperators} from '../src/pdf/glyphs.mjs';

const OPS=Object.fromEntries(['save','restore','transform','beginText','setTextMatrix','setFont','moveText',
    'showText','setHScale','setTextRise','paintFormXObjectBegin','paintFormXObjectEnd','paintImageXObject','setTextRenderingMode'].map((k,i)=>[k,i]));
const viewport={width:600,height:800,transform:[1,0,0,-1,0,800]};
const draw=(...calls)=>traceOperators({fnArray:calls.map(c=>OPS[c[0]]),argsArray:calls.map(c=>c.slice(1))},OPS,viewport,()=>({name:'AAAAAA+Roman',ascent:0.8,descent:-0.2}));
const glyph=(unicode,width=500)=>({unicode,width});
const row=(str,y=100,x=10)=>Array.from(str,(c,i)=>({str:c,x:x+i*5,y,em:10,w:5,up:8,down:2}));
function fixture(body,lines,preamble='',flags={}) {
    const text=preamble+'\\begin{document}\n'+body+'\n\\end{document}';
    const index=buildIndex([{kind:'text',path:'main.tex',text}],'main.tex',flags);
    const layout={paths:['main.tex'],pages:{}}, traces=[];
    for (const [i,page] of lines.entries()) {
        layout.pages[i+1]=page.flatMap(([s,n,y,more])=>[['g',0,n,10,y,0,0,0],...more||[]]);
        traces.push({width:600,height:800,glyphs:page.flatMap(([s,n,y])=>row(s,y))});
    }
    const mapped=align(index,layout,traces);
    const hit=(x,y=100,p=1)=>hitAt(mapped.pages[p-1],x,y);
    return {index,layout,traces,mapped,hit};
}

test('text matrix, kerning, font metrics and rendering mode match horizontal PDF painting operations',()=>{
    const p=draw(['transform',1,0,0,1,72,728],['beginText'],['setFont','abc',10],['moveText',30,-30],
        ['showText',[glyph('a'),-250,glyph('ﬀ',800)]],['setHScale',50],['setTextRise',2],['showText',[glyph('b')]],
        ['setTextMatrix',new Float32Array([1,0,0,1,20,-10])],['showText',[glyph('c')]],['setTextRenderingMode',3],['showText',[glyph('x')]]);
    assert.deepEqual(p.glyphs.map(g=>[g.str,g.x,g.y,g.w,g.font]),[
        ['a',102,102,5,'Roman'],['ﬀ',109.5,102,8,'Roman'],['b',117.5,100,2.5,'Roman'],['c',92,80,2.5,'Roman']
    ]);
});
test('text in a placed PDF is not mistaken for document prose and images use transformed bounds',()=>{
    const p=draw(['save'],['transform',1.5,0,0,1.5,10,100],['paintFormXObjectBegin',[1,0,0,1,0,0],[0,0,100,80]],
        ['beginText'],['setFont','id',9],['showText',[glyph('x')]],['paintFormXObjectEnd'],['restore'],
        ['transform',10,0,0,12,15,700],['paintImageXObject','png']);
    assert.equal(p.glyphs.length,0);
    assert.deepEqual(p.images,[{x:10,top:580,w:150,h:120,type:'form'},{x:15,top:88,w:10,h:12,type:'raster'}]);
});
test('three identical scores retain one literal and two separate macro invocations',()=>{
    const f=fixture('Baseline: 93.2\\%\\qquad Model: \\score{}\\qquad Summary: \\score{}',
        [[['Baseline: 93.2% Model: 93.2% Summary: 93.2%',2,100]]],'\\newcommand{\\score}{93.2\\%}');
    const entries=f.mapped.pages[0].boxes;
    assert.equal(f.mapped.coverage.mapped,5);
    const macros=entries.filter(b=>b.kind==='macro');
    assert.equal(macros.length,2);
    assert.notEqual(macros[0].id,macros[1].id);
    assert.equal(f.hit(65).kind,'text');
    assert.equal(f.hit(macros[1].x+3).id,macros[1].id);
    assert.equal(caretAt(macros[1],macros[1].x+20),4);
});
test('multi-page paragraphs skip folios, auto hyphen and map ligatures to source offsets',()=>{
    const f=fixture('efficient flexible crosspage test',[
        [['eﬃcient flexible cross-',2,100],['1',3,760]],
        [['page test',2,100],['2',3,760]]]);
    const first=f.hit(18),last=f.hit(20,100,2);
    assert.equal(first.id,last.id);
    assert.equal(first.points[1].b,4);
    assert.equal(first.points.at(-1).a,first.points.at(-1).b);
    assert.equal(first.to,last.from);
    assert.equal(last.to,'efficient flexible crosspage test'.length);
    assert.equal(f.hit(11,760),null);
});
test('a tie and missing marks resolve to navigation only, no arbitrary first occurrence',()=>{
    const f=fixture('Repeated',[[['Repeated Repeated',2,100],['Repeated',6,120]]]);
    assert.equal(f.mapped.byId.size,0);
    assert.equal(locateLine(f.mapped.pages[0],11,100).line,2);
    assert.equal(locateLine(f.mapped.pages[0],11,640),null);
    assert.equal(align(f.index,{},f.traces).byId.size,0);
});
test('title glyphs map through maketitle to the original unique preamble declarations',()=>{
    const pre='\\title{Data compression}\n\\author{Jade Wu}\n\\date{Winter}\n';
    const pages=[[['Data compression',5,100],['Jade Wu',5,125],['Winter',5,140],['Winter',6,165]]];
    const f=fixture('\\maketitle\nWinter',pages,pre);
    for (const [y,line] of [[100,1],[125,2],[140,3],[165,6]]) {
        const n=f.index.byId.get(f.hit(14,y).id);
        assert.equal(n.line,line);
        assert.equal(f.index.files.get(n.path).text.slice(n.start,n.end),n.value);
    }
    assert.equal(fixture('\\maketitle\\maketitle',pages,pre).hit(14,100),null);
    assert.equal(fixture('\\maketitle',pages,pre+'\\author{Someone}').hit(14,125),null);
});
test('different lines with identical text and an embedded reference use the correct local origin',()=>{
    const f=fixture('Same\n\nSame\n\nAt~\\ref{ok} today',[[['Same',2,100],['Same',4,130],['At 1 today',6,150]]],'',{labels:[{key:'ok',number:'1'}]});
    assert.notEqual(f.hit(14,100).id,f.hit(14,130).id);
    assert.equal(f.hit(27,150).kind,'reference');
});
test('source offsets stay on code point boundaries across Chinese punctuation and astral characters',()=>{
    const f=fixture('点击这里：🌊！',[[['点击这里:🌊!',2,100]]]);
    const b=f.hit(37);
    assert.equal(b.points[5].a,5);
    assert.equal(b.points[5].b,7);
    assert.equal(caretAt(b,39.9),7);
});
test('inline math requires paired marks and display equation uses inner box excluding the number',()=>{
    const f=fixture('a $x$ b\n\\begin{equation}z\\end{equation}',[
        [['a x b',2,100,[['$',0,2,20,100,0,0,0],['$',0,2,25,100,0,0,0]]],
            ['z',3,130,[['(',0,3,110,130,300,12,6],['(',0,3,110,130,50,12,6]]]]]);
    assert.equal(f.hit(22).kind,'math');
    assert.equal(f.hit(128,130).w,50);
    assert.equal(f.hit(390,130),null);
    f.layout.pages[1].splice(1,1);
    assert.equal(align(f.index,f.layout,f.traces).pages[0].boxes.filter(b=>b.kind==='math').length,1);
});
test('a math glyph cannot be assigned to a neighbouring literal, style or reference on the same row',()=>{
    const hello=fixture('A $A$ A \\textbf{A}.',[[['A A A A.',2,100,[['$',0,2,20,100,0,0,0],['$',0,2,25,100,0,0,0]]]]]);
    const first=hello.hit(12),math=hello.hit(22),third=hello.hit(32),bold=hello.hit(42);
    assert.equal(first.kind,'text');
    assert.equal(math.kind,'math');
    assert.equal(hello.index.byId.get(first.id).start,hello.index.files.get('main.tex').text.indexOf('A'));
    assert.notEqual(first.id,third.id);
    assert.equal(hello.index.byId.get(bold.id).styles[0].name,'textbf');
    const ref=fixture('\\ref{x} \\textbf{1} $1$ plus 1.',
        [[['1 1 1 plus 1.',2,100,[['$',0,2,30,100,0,0,0],['$',0,2,35,100,0,0,0]]]]],'',{labels:[{key:'x',number:'1'}]});
    assert.equal(ref.hit(12).kind,'reference');
    assert.equal(ref.index.byId.get(ref.hit(22).id).styles[0].name,'textbf');
    assert.equal(ref.hit(32).kind,'math');
});
test('opaque macro output cannot turn a following punctuation mark into proof of adjacency',()=>{
    const f=fixture('\\textbf{Beta} \\twice{Beta}.',[[['Beta Beta Beta.',2,100]]]);
    assert.equal(f.hit(63),null);
    assert.equal(f.hit(78),null);
});
test('an unowned, macro-generated inline expression is never clickable as a prose occurrence',()=>{
    const f=fixture('X \\generated{} $z$ X.',[[['X X z X.',2,100,[
        ['$',0,2,20,100,0,0,0],['$',0,2,25,100,0,0,0],
        ['$',0,2,30,100,0,0,0],['$',0,2,35,100,0,0,0]
    ]]]],'\\newcommand{\\generated}{$X$}');
    assert.equal(f.hit(22),null);
    assert.equal(f.hit(32),null);
    assert.equal(f.hit(12).kind,'text');
    assert.equal(f.hit(42).kind,'text');
});
