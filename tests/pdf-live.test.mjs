import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/js/project-model.js';
import {CompileClient} from '../src/pdf/client.mjs';
import {spliceLayout} from '../src/pdf/paper.mjs';
import {cursorX,projectedRows,rowAt,selectionRects} from '../src/pdf/reflow.mjs';
import {makeSnapshot,remember,restoreChanges,optimize,proposals,compare,summary} from '../src/pdf/report.mjs';
import {buildIndex} from '../src/pdf/index.mjs';
import {changeHeading,trialProject} from '../src/pdf/edits.mjs';

const input=String.raw`\documentclass{article}
\begin{document}
\section* {A long heading}
\begin{figure}[htbp]
  \includegraphics[width=0.85\textwidth]{result.pdf} % keep
\end{figure}
\end{document}`;
const model=new ProjectModel({files:[{path:'main.tex',kind:'text',text:input}]});
const project=JSON.parse(model.serialize());
const index=buildIndex(project.files,'main.tex');
const image=index.nodes.find(n=>n.kind==='image');
const options={minimum:0.80,target:1};
const signal=new AbortController().signal;
function layout(pages=1,extra={}) {
    return {paths:['main.tex'],pageCount:pages,pages:{1:[['(',0,3,20,20,100,8,1]]},labels:[{key:'one',number:'1',page:'1'}],
        build:{verified:true},warnings:[],...extra};
}
const base={index,project,verified:true,revision:7,layout:layout(2)};
test('trial edits preserve serialized shape, BOM and binaries without sharing mutable records',()=>{
    const sample=new ProjectModel({files:[
        {path:'main.tex',kind:'text',text:'\ufeffA\r\nB\n'},
        {path:'data.bib',kind:'text',text:'% é',encoding:'latin1'},
        {path:'figure.pdf',kind:'binary',base64:'AP9BQgo='}
    ],mainPath:'main.tex',activePath:'data.bib'});
    const before=sample.serialize(),initial=JSON.parse(before);
    const candidate=trialProject(initial,[{path:'main.tex',start:1,end:2,original:'A',replacement:'C'}]);
    assert.equal(JSON.stringify(candidate),before.replace('\ufeffA','\ufeffC'));
    candidate.files[1].text='other';
    candidate.files[2].base64='';
    candidate.files.reverse();
    assert.equal(JSON.stringify(initial),before);
    assert.equal(sample.serialize(),before);
});
test('unbounded or off-page provisional text is never stamped onto the verified sheet',()=>{
    const b={x:10,y:90,top:82,w:20,h:10,em:10,page:1};
    const maps={pages:[{width:100,height:100,boxes:[],nearby:()=>[]}]};
    assert.equal(projectedRows('a'.repeat(30000),[b],maps,()=>5),null);
    assert.equal(projectedRows('A\nB\nC',[b],maps,()=>5),null);
    assert.equal(projectedRows('AB',[b],maps,()=>5)[0].text,'AB');
});
test('heading hierarchy leaves the star, spacing, optional title, body and comments intact',()=>{
    const node=index.nodes.find(n=>n.kind==='heading');
    const change=changeHeading(index,node,'subsection');
    assert.equal(change.original,'\\section');
    assert.equal(change.replacement,'\\subsection');
    assert.throws(()=>changeHeading(index,node,'bad'));
    const copy=ProjectModel.deserialize(project);
    copy.applyEdits([change],{revision:copy.revision});
    assert.equal(copy.get().text,input.replace('\\section','\\subsection'));
});
test('a source boundary after a label belongs to the next visible run',()=>{
    const text='\\begin{document}See \\ref{a}and more text\\end{document}';
    const file={path:'main.tex',kind:'text',text};
    assert.equal(buildIndex([file],file.path).find(file.path,text.indexOf('and more')).value,'and more text');
});
test('draft overlay preserves graphemes and respects PDF glyph widths, wrapping and caret movement',()=>{
    const box={page:1,x:5,y:21,em:10,w:35,h:10,top:13,kind:'text',points:[{x:5,end:15,str:'A'}]};
    const maps={pages:[{nearby:()=>[],width:420,boxes:[]}]};
    const rows=projectedRows('Aabc 👨‍👦中\n',[box],maps,()=>5);
    assert.deepEqual(rows.map(r=>r.text),['Aabc ','👨‍👦中','']);
    assert.equal(cursorX(rows[0],1),15);
    assert.equal(rowAt(rows,5),rows[1]);
    assert.equal(rows[1].points[0].b,10);
    assert.equal(selectionRects(rows,1,11).length,2);
    assert.equal(cursorX(rows.at(-1),12),5);
    assert.equal(projectedRows('',[box],maps,()=>5).length,1);
});
test('chapter splice retains original page positions and rejects mismatched inventories and unverified parents',()=>{
    const parent=layout(2),draft=layout(1,{build:{verified:false,prefix:1}});
    const assembled=spliceLayout(parent,draft);
    assert.equal(assembled.pageCount,2);
    assert.equal(assembled.pages[1],parent.pages[1]);
    assert.equal(assembled.pages[2],draft.pages[1]);
    assert.equal(assembled.build.verified,false);
    assert.throws(()=>spliceLayout(draft,draft));
    assert.throws(()=>spliceLayout({...parent,paths:['different']},draft));
    assert.throws(()=>spliceLayout(parent,{...draft,build:{prefix:4}}));
});
test('orphan-page hints count only distinct final-page baselines in the accepted size range',()=>{
    const record=(y,width=12,height=7)=>['(',0,1,10,y,width,height,1];
    const rows={1:[record(10),record(20),record(30)],3:[record(10),record(10.1),record(33),record(60,4),record(100,90,60)]};
    assert.equal(summary(layout(3,{pages:rows})).lastRows,2);
    assert.equal(summary(layout(2,{pages:rows})).lastRows,0);
    assert.equal(summary({}).lastRows,0);
});
test('warning comparison pairs exact lines before moved duplicates in either direction',()=>{
    const warn=n=>({type:'overflow',message:'Overfull at lines '+n+'--'+n});
    const a={layout:layout(2,{warnings:[warn(3),warn(7),warn(11)]})};
    const b={layout:layout(2,{warnings:[warn(5),warn(3)]})};
    const forward=compare(a,b),reverse=compare(b,a);
    assert.deepEqual(forward.removed,[warn(11)]);
    assert.deepEqual(forward.added,[]);
    assert.deepEqual(reverse.added,forward.removed);
    assert.deepEqual(reverse.removed,forward.added);
});
test('isolated width trials skip unsafe alternatives and return a real candidate without writing the project',async()=>{
    const values=[];
    const final=await optimize(base,image,options,async p=>{
        const width=p.files[0].text.match(/width=([\d.]+)/)[1];
        values.push(width);
        const settings=values.length===1?{warnings:[{type:'overflow',message:'new overfull'}]}:
            values.length===2?{labels:[{key:'one',number:'2',page:'1'}]}:{};
        return {layout:layout(1,settings)};
    },null,signal);
    assert.deepEqual(values,['0.84','0.83','0.82']);
    assert.equal(final.chosen.change.replacement,'0.82');
    assert.equal(final.impact.after.pages,1);
    assert.equal(project.files[0].text,input);
    assert.equal(model.get().text,input);
    assert.equal(final.project.files[0].text,input.replace('0.85','0.82'));
    assert.equal(proposals(index,image,{minimum:.02}).length,16);
    assert.equal(proposals(index,image,{minimum:.02,tryPlacement:true})[0].name,'位置 [!htbp]');
    assert.throws(()=>proposals(index,image,{minimum:1}));
});
test('unverified trials, invalid goals and aborts do not become recommendations',async()=>{
    await assert.rejects(optimize(base,image,options,async()=>({layout:layout(1,{build:{verified:false}})}),null,signal));
    await assert.rejects(optimize(base,image,{...options,target:0},()=>assert.fail(),null,signal));
    const controller=new AbortController();
    await assert.rejects(optimize(base,image,options,async()=>{
        controller.abort();return {layout:layout()};
    },null,controller.signal),{name:'AbortError'});
    const none=await optimize(base,image,options,async()=>({layout:layout(2)}),null,signal);
    assert.equal(none.chosen,null);
    assert.equal(none.results.length,5);
});
test('trials account for repeated overflows and never shrink a figure when the target is already met',async()=>{
    const warn=line=>({type:'overflow',message:'Overfull \\hbox (5pt too wide) in paragraph at lines '+line+'--'+(line+1),line});
    const paper={...base,layout:layout(2,{warnings:[warn(5)]})};
    const diff=compare(paper,{layout:layout(1,{warnings:[warn(12),warn(5)]})});
    assert.deepEqual(diff.added,[warn(12)]);
    assert.equal(diff.removed.length,0);
    assert.equal(compare(paper,{layout:layout(1,{warnings:[warn(8)]})}).added.length,0);
    const trial=await optimize(paper,image,options,async()=>({layout:layout(1,{warnings:[warn(5),warn(10)]})}),null,signal);
    assert.equal(trial.chosen,null);
    await assert.rejects(optimize(paper,image,{...options,target:2},()=>assert.fail(),null,signal),/已符合目标/);
    assert.equal(proposals(index,image,{minimum:.02,limit:22}).length,16);
    assert.equal(proposals(index,image,{minimum:.02,limit:1,tryPlacement:true}).length,1);
});
test('only verified revisions enter bounded snapshots and a restore patches the changed interval',()=>{
    const after=structuredClone(project);
    after.files[0].text=input.replace('0.85','0.84');
    const before=makeSnapshot(base,'Start');
    const diff=compare(before,{layout:layout(),project:after});
    assert.equal(diff.before.pages,2);assert.equal(diff.after.pages,1);
    assert.equal(diff.changes[0].original,'5');assert.equal(diff.changes[0].replacement,'4');
    const copy=ProjectModel.deserialize(after);
    copy.applyEdits(restoreChanges(after,project),{revision:copy.revision});
    assert.equal(copy.get().text,input);
    copy.restoreHistory('undo',true);
    assert.equal(copy.get().text,after.files[0].text);
    assert.throws(()=>makeSnapshot({...base,verified:false}));
    let list=[];
    for (let i=0;i<17;i++) list=remember(list,{...before,revision:i});
    assert.equal(remember(list,list[0]),list);
    assert.equal(list.length,12);
});
const ok=data=>Promise.resolve(Response.json(data));
test('a superseded submission is explicitly cancelled before starting its successor',async()=>{
    const calls=[];
    let giveId,announce;
    const received=new Promise(r=>{announce=r;});
    const client=new CompileClient('secret',async (path,opts)=>{
        assert.equal(opts.headers['X-VisualLaTeX-Token'],'secret');
        calls.push([opts.method||'GET',path]);
        if (calls.length===1) return new Promise(r=>{giveId=()=>r(Response.json({id:'old'}));announce();});
        if (opts.method==='DELETE') return ok({});
        if (opts.method==='POST') return ok({id:'new'});
        if (path.endsWith('/pdf')) return new Response('%PDF-1.5');
        if (path.endsWith('/layout')) return ok(layout());
        return ok({state:'succeeded',pdfUrl:'/api/jobs/new/pdf'});
    },1);
    const old=new AbortController();
    const first=client.compile(project,'main.tex',{signal:old.signal});
    await received;
    old.abort();
    const next=client.compile(project,'main.tex');
    giveId();
    await assert.rejects(first,{name:'AbortError'});
    assert.equal((await next).job,'new');
    assert.deepEqual(calls.slice(0,3),[['POST','/api/compile'],['DELETE','/api/jobs/old'],['POST','/api/compile']]);
});
test('the preview client rejects server-provided foreign URLs and mislabeled drafts',async()=>{
    for (const status of [{pdfUrl:'https://other.invalid/api/jobs/1/pdf'},{draftUrl:'/api/jobs/1/draft'}]) {
        const client=new CompileClient('secret',async(path,opts)=>{
            if (opts.method==='POST') return ok({id:'1'});
            assert.equal(path,'/api/jobs/1');
            return ok({state:'succeeded',...status});
        });
        await assert.rejects(client.compile(project,'main.tex'),/类型/);
    }
});
