// Independent deterministic checks for the editing model and the table parser.
// The expected results come from a list of visible tokens and ordinary JS
// arrays, rather than from LaTeX serialization.
import assert from 'node:assert/strict';
import '../src/js/project-model.js';
import {RunBuffer,editGrid} from '../src/pdf/edits.mjs';
import {buildIndex} from '../src/pdf/index.mjs';

function test(name,body) {
    body();
    console.log('PASS',name);
}
let seed=9384195;
function rand(n) {
    seed=(Math.imul(1664525,seed)+1013904223)>>>0;
    return Math.floor(seed*n/4294967296);
}
const pick=a=>a[rand(a.length)];
const path1='paper.tex';
function fixture(body,pre='') {
    const file={kind:'text',path:path1,text:'\\documentclass{article}\r\n'+pre+'\\begin{document}\r\n'+body+'\r\n\\end{document}\r\n'};
    const index=buildIndex([file],path1);
    const get=k=>index.nodes.find(n=>n.kind===k);
    const apply=(...edits)=>{
        const m=new ProjectModel({files:[file]});
        m.applyEdits(edits,{revision:m.revision});
        return m.get().text;
    };
    return {file,index,get,apply};
}
test('12000 source replacements with alternate TeX spellings, mixed endings, astral codepoints',()=>{
    const values=[['a','a'],['乙','乙'],['🏔','🏔'],['\\&','&'],['\\#','#'],['\\%','%'],['\\$','$'],
    ['\\{','{'],['\\}','}'],['\\_','_'],['\\textbackslash{}','\\'],['\\textasciicircum{}','^'],['\\textasciitilde{}','~'],['~','\u00a0']];
    const extra=[['  \t',' '],['\r\n ',' '],['\n',' '],['\\ ',' ']];
    for(let trial=0;trial<12000;trial++){
        const chars=Array.from({length:2+rand(22)},(_,i)=>pick(i%3?[...values]:extra));
        const part=(i,a,b)=>chars.slice(a,b).map(pair=>pair[i]).join('');
        const bytes=part(0),display=part(1);
        const file={text:'% comment\r\nBEGIN.'+bytes+'.END% '+trial,path:path1};
        const left=file.text.indexOf('BEGIN.')+6;
        const run=new RunBuffer(file,left,left+bytes.length);
        assert.equal(run.value,display);
        let a=rand(chars.length+1),b=rand(chars.length+1);if(a>b) [a,b]=[b,a];
        const v=pick(values.slice(0,-1));
        const after=part(1,0,a)+v[1]+part(1,b);
        if(after===display) {trial--;continue;}
        const hint={start:part(1,0,a).length,end:part(1,0,b).length};
        const {change:c,next}=run.change(file.text,after,hint);
        assert.equal(c.original,part(0,a,b));
        assert.equal(c.start,left+part(0,0,a).length);
        assert.equal(c.replacement,v[0]);
        assert.equal(next.value,after);
        assert.equal(next.end,file.text.length-('.END% '+trial).length+v[0].length-c.original.length);
    }
});
test('4000 mixed multi-file transactions, per-file undo, redo, renames, pruning and branches',()=>{
    const m=new ProjectModel({files:Array.from({length:9},(_,i)=>({path:i+'.tex',text:'initial '+i}))});
    let n=0;
    for(let step=0;step<4000;step++){
        const names=m.list().map(f=>f.path);
        const file=pick(names);m.select(file);
        const mode=rand(20);
        if(mode===0) m.rename(file,'test'+step+'.tex');
        else if(mode<9) {
            const entries=Array.from(new Set([file,pick(names),pick(names)])).slice(0,rand(3)+1);
            m.applyEdits(entries.map(name=>({path:name,start:0,end:0,original:'',replacement:'['+step+']'})),{revision:m.revision});
        } else {
           const verb=mode<16?'undo':'redo',project=!!rand(2),tx=m.historyEntry(verb,project);
           if(tx) {
               for(const c of tx.changes)assert.equal(m.get(c.path).text,verb==='undo'?c.after:c.before,'mismatched version @'+step);
               n++;
           }
           assert.equal(m.restoreHistory(verb,project),tx);
           if(tx)for(const c of tx.changes)assert.equal(m.get(c.path).text,verb==='undo'?c.before:c.after);
        }
        assert.equal(m.totalBytes,m.list().reduce((sum,f)=>sum+Buffer.byteLength(f.text),0));
    }
    assert.ok(n>500,'fewer steps '+n);
});
test('300 rectangular tabular mutations with whitespace and optional last separator',()=>{
    for(let k=0;k<300;k++){
        const rows=2+rand(5),cols=2+rand(4),ri=rand(rows),ci=rand(cols);
        const grid=Array.from({length:rows},(_,r)=>Array.from({length:cols},(_,c)=>'R'+r+'C'+c));
        const tab='\\begin{tabular}{'+'l'.repeat(cols)+'}\r\n'+grid.map(row=>row.join(' & ')).join(' \\\\\r\n')+(k%2?' \\\\':'')+'\r\n\\end{tabular}';
        const f=fixture(tab);
        const op=pick(['row-','row+','column-','column+']);
        const updated=f.apply(...editGrid(f.index,f.get('table'),op,ri,ci));
        const idx=buildIndex([{path:path1,kind:'text',text:updated}],path1);
        const cells=idx.nodes.find(n=>n.kind==='table').grid.rows.map(row=>row.cells.map(c=>updated.slice(c.start,c.end)));
        if(op==='row+')grid.splice(ri+1,0,Array(cols).fill('...'));
        if(op==='row-')grid.splice(ri,1);
        if(op==='column+')for(const row of grid)row.splice(ci+1,0,'...');
        if(op==='column-')for(const row of grid)row.splice(ci,1);
        assert.deepEqual(cells,grid);
    }
});
