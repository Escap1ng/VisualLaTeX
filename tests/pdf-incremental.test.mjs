import test from 'node:test';
import assert from 'node:assert/strict';
import {saveCheckpoint,resumePlan,restoreAux,converged,reuseBibliography} from '../server/incremental.mjs';
import {compileProject,discoverEngines} from '../server/compiler.mjs';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const f=(path,text)=>({kind:'text',path,text});
const engine={engine:'xelatex',executable:'/bin/xelatex'};
const files=[
    f('main.tex','\\documentclass{article}\n\\begin{document}\n\\include{a}\n\\include{b}\n\\end{document}'),
    f('a.tex','\\section{First}\nFirst part.\\label{f}'),
    f('b.tex','\\section{Next}\nSecond part. See \\ref{f}.'),
    f('refs.bib','% metadata')
];
const aux=new Map([
    ['visual-workspace.aux',Buffer.from('\\@input{a.aux}\n\\@input{b.aux}\n')],
    ['a.aux',Buffer.from('\\@setckpt{a}{\n\\setcounter{page}{2}\n}')],
    ['b.aux',Buffer.from('\\@setckpt{b}{\n\\setcounter{page}{3}\n}')]
]);
const project={files,engine,mainPath:'main.tex'};
const checkpoint=saveCheckpoint({...project,aux,layout:{pageCount:2}});
const changed=(i,text,options={})=>resumePlan({...project,files:files.map((file,k)=>k===i?{...file,text}:file),prior:checkpoint,...options});
test('cache compatibility checks engine, preamble, all dependencies, encodings and the main entry',()=>{
    assert.equal(changed(0,'% changed\\n'+files[0].text),null);
    assert.equal(changed(1,'Test',{engine:{engine:'xelatex',executable:'/different'}}),null);
    assert.equal(changed(2,'Test',{mainPath:'a.tex'}),null);
    assert.equal(changed(3,'changed bibliography'),null);
    assert.equal(changed(1,'Test',{files:files.map(file=>({...file,encoding:'latin1'}))}),null);
    assert.equal(changed(2,'Test',{files:files.slice(0,3)}),null);
    assert.equal(saveCheckpoint({...project,aux:new Map([...aux,['visual-workspace.bcf',Buffer.from('bcf')]]),layout:{}}),null);
});
test('includeonly is confined to simple chapter spines, keeps line numbers and never changes source files',()=>{
    const plan=changed(2,'new chapter two');
    assert.equal(plan.chapters.prefix,1);
    assert.equal(plan.chapters.skipped,1);
    assert.deepEqual(plan.changed,['b.tex']);
    assert.equal(plan.chapters.staged.replace('\\includeonly{b}',''),files[0].text);
    assert.equal(changed(1,'new chapter one').chapters,null);
    assert.equal(changed(2,'new chapter two',{allowChapters:false}).chapters,null);
    assert.equal(changed(0,files[0].text.replace('\\include{a}','\\input{a}')).chapters,null);
    const off={...checkpoint,pages:20};
    assert.equal(changed(2,'test',{prior:off}).chapters,null);
    assert.doesNotMatch(files[0].text,/includeonly/);
});
test('only known outputs can be staged, even if the checkpoint is malformed',async t=>{
    const dir=await mkdtemp(path.join(os.tmpdir(),'vl-aux-test-'));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const pool=new Map([...aux,['../../untrusted.aux',Buffer.from('x')],['code.tex',Buffer.from('y')],['other.aux',Buffer.from('z')]]);
    assert.equal(await restoreAux({aux:pool},dir,['a.aux','../../untrusted.aux','code.tex']),2);
    assert.deepEqual((await readdir(dir)).sort(),['a.aux','visual-workspace.aux']);
});
test('reference passes stop only at convergence; the bibliography invalidates on citation changes in chapters',()=>{
    const pool=new Map([...aux,['visual-workspace.bbl',Buffer.from('text')]]);
    assert.ok(converged(pool,new Map(pool),'done'));
    assert.ok(!converged(pool,new Map(pool),'Label(s) may have changed. Rerun to get cross-references right.'));
    assert.ok(!converged(pool,aux,''));
    assert.ok(reuseBibliography(pool,new Map(quiet(pool,'\\newlabel{eq}{{1}{1}}'))));
    assert.ok(!reuseBibliography(pool,new Map(quiet(pool,'\\citation{new}\n'))));
    function quiet(p,content){return [...p,['a.aux',Buffer.from(content)]];}
});
test('Unicode chapter paths retain SyncTeX records, cross-file labels and checkpoints in XeLaTeX',async t=>{
    const engines=await discoverEngines();
    if (engines.latex.engine!=='xelatex') return t.skip('Requires XeLaTeX');
    const p={format:'visual-workspace',version:1,mainPath:'main.tex',files:[
        f('main.tex',files[0].text.replace('{a}','{章节/方法}').replace('{b}','{章节/结果}')),
        f('章节/方法.tex',files[1].text), f('章节/结果.tex',files[2].text)
    ]};
    const opts={kind:'latex',engines,interactive:true};
    const base=await compileProject(p,opts);
    assert.deepEqual(base.layout.labels,[{key:'f',number:'1',page:'1'}]);
    assert.ok(base.layout.pages[1].some(r=>r[1]===1 && r[2]===2));
    assert.ok(base.layout.pages[2].some(r=>r[1]===2 && r[2]===2));
    p.files[2].text+=' Changed.';
    const draft=await compileProject(p,{...opts,checkpoint:base.checkpoint});
    assert.equal(draft.layout.build.mode,'chapters');
    assert.equal(draft.layout.build.prefix,1);
    assert.equal(draft.layout.build.verified,false);
    assert.deepEqual(draft.layout.labels,base.layout.labels);
    assert.ok(draft.layout.pages[1].some(r=>r[1]===2 && r[2]===2));
});
test('real engine can resume a chapter and preserve earlier numbering; a clean export includes both chapters',async t=>{
    const engines=await discoverEngines();
    if (engines.latex.engine!=='xelatex') return t.skip('Requires XeLaTeX');
    const p={format:'visual-workspace',version:1,files:structuredClone(files),mainPath:'main.tex'};
    const opts={kind:'latex',engines,interactive:true};
    const base=await compileProject(p,opts);
    assert.equal(base.layout.pageCount,2);
    assert.ok(base.layout.build.verified);
    p.files[2].text+=' An update.';
    const draft=await compileProject(p,{...opts,checkpoint:base.checkpoint});
    assert.equal(draft.layout.build.mode,'chapters');
    assert.equal(draft.layout.pageCount,1);
    assert.equal(draft.layout.build.prefix,1);
    assert.equal(draft.layout.build.verified,false);
    assert.deepEqual(draft.layout.labels,base.layout.labels);
    assert.equal(draft.checkpoint,undefined);
    const final=await compileProject(p,{...opts,interactive:false,checkpoint:base.checkpoint});
    assert.ok(final.layout.build.verified);
    assert.equal(final.layout.pageCount,2);
    assert.equal(final.layout.build.restored,0);
    assert.deepEqual(final.layout.labels,base.layout.labels);
    assert.ok(final.layout.pages[2].some(r=>r[1]===2 && r[2]===2));
});
