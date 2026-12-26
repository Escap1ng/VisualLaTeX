import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/js/project-model.js';
import '../src/js/visual-references.js';
import {buildIndex,scanFile} from '../src/pdf/index.mjs';
import {escapeText,decodeRun,latexPath,group} from '../src/pdf/syntax.mjs';
import {RunBuffer,formatRun,changeWidth,editMacro,renameLabel,editGrid,changePlacement,movePoint,changeReference,trialProject} from '../src/pdf/edits.mjs';

function fixture(body,others=[],preamble='') {
    const text='\ufeff\\documentclass{article}\r\n'+preamble+'\\begin{document}\r\n'+body+'\r\n\\end{document}\r\n% end';
    const model=new ProjectModel({files:[{path:'paper/main.tex',text},...others]});
    const index=buildIndex(model.list(),model.mainPath);
    const find=kind=>index.nodes.find(n=>n.kind===kind);
    const apply=(...changes)=>{model.applyEdits(changes,{revision:model.revision});return model.get().text;};
    return {text,index,find,model,apply};
}
test('a run round-trips all reserved characters, Unicode, nonbreaking spaces and mixed line endings',()=>{
    const value='a~b% #$&_{}^\\ 🪼';
    assert.equal(decodeRun(escapeText(value)).value,value);
    const {model,find,apply,text}=fixture('标题  93.2\\% 和 🌊\r\n保留   多余空格。% note');
    const node=find('text');
    const buffer=new RunBuffer(model.get(),node.a,node.b);
    const a=buffer.change(text,buffer.value.replace('93.2','94.1'));
    assert.equal(apply(a.change),text.replace('93.2','94.1'));
    const b=a.next.change(model.get().text,a.next.value.replace('🌊','水 & 🚢'));
    assert.equal(apply(b.change),text.replace('93.2','94.1').replace('🌊','水 \\& 🚢'));
    const c=b.next.change(model.get().text,b.next.value+'%\n第二段');
    assert.equal(apply(c.change),text.replace('93.2','94.1').replace('🌊','水 \\& 🚢').replace('。%','。\\%\r\n\r\n第二段%'));
    assert.equal(c.next.visible(c.next.end),c.next.value.length);
});
test('Unicode space characters pasted from a document advance and keep exact source offsets',()=>{
    for (const gap of ['\u3000','\u00a0','\u2002','\u202f','\u2009','\uFEFF','\u2003\u00A0']) {
        const body='前'+gap+'后 \t\r\n行';
        const {model,find,apply,text}=fixture(body);
        const node=find('text');
        const buffer=new RunBuffer(model.get(),node.a,node.b);
        assert.equal(buffer.value,'前'+gap+'后 行');
        assert.equal(buffer.offsets[1+gap.length],text.indexOf('后'));
        const edit=buffer.change(text,buffer.value.replace('后','新')).change;
        assert.equal(apply(edit),text.replace('后','新'));
        assert.equal(model.undo().text,text);
    }
});
test('source-mode textarea edits and an ambiguous backspace respect the user-selected side of CRLF',()=>{
    const file={path:'part.tex',text:'one\r\ntwo\nthree\r\n'};
    const b=new RunBuffer(file,0,file.text.length,true);
    assert.equal(b.change(file.text,b.value.replace('two','six')).change.original,'two');
    const run=new RunBuffer({...file,text:'a  a a'},0,6);
    assert.equal(run.change('a  a a','a a',{start:2,end:2,type:'deleteWordBackward'}).change.original,'a  ');
});
test('scoped edits to figure, caption and placement preserve all other bytes',()=>{
    const {text,apply,index,find}=fixture('\\begin{figure}[ht]\r\n\\caption{Above}\r\n% preserved\r\n\\includegraphics[ width = .84\\textwidth ]{a.pdf}\r\n\\end{figure}');
    const img=find('image');
    assert.equal(find('caption').value,'Above');
    assert.equal(img.parent,find('float').id);
    assert.equal(apply(changeWidth(index,img,.85),changePlacement(index,find('float'),'p')),text.replace('.84','.85').replace('[ht]','[p]'));
    const bare=fixture('\\includegraphics{test.png}');
    assert.match(bare.apply(changeWidth(bare.index,bare.find('image'),.6)),/\[width=0\.60\\linewidth\]/);
    const fixed=fixture('\\includegraphics[width=12cm,angle=34]{test.png}');
    assert.throws(()=>changeWidth(fixed.index,fixed.find('image'),.5));
});
test('macro calls retain provenance and changing one or all is explicit',()=>{
    const {index,find,model,apply,text}=fixture('Baseline: 93.2\\%\\qquad Model: \\score{}\\qquad Summary: \\score{}',[],
        '\\newcommand{\\score}{93.2\\%} % keep\r\n');
    assert.equal(index.calls.get('score').length,2);
    const one=find('macro');
    assert.equal(one.value,'93.2%');
    assert.equal(apply(editMacro(index,one,'94.1%',true)),text.replace('93.2','94.1'));
    model.undo();
    assert.equal(apply(editMacro(index,one,'94.1%',false)),text.replace('Model: \\score{}','Model: {94.1\\%}'));
});
test('custom computations and ambiguous definitions are source-only',()=>{
    for(const pre of ['\\newcommand{\\score}{\\bad{42}}','\\newcommand{\\score}[1]{#1!}',
        '\\newcommand{\\score}{old}\\renewcommand{\\score}{new}']) {
        const {find}=fixture('Testing \\score{}',[],pre);
        assert.equal(find('macro'),undefined);
        assert.ok(find('source'));
    }
});
test('hidden conditionals, aliases and unknown extra arguments never become editable runs',()=>{
    const pre='\\newif\\ifshow\\newcommand{\\score}{42}\r\n';
    const f=fixture('First. \\ifshow \\iffalse Dummy\\fi Alpha \\else Alpha\\fi End.\r\n'+
        '\\unknown{a}{b}% keep\r\n{c}\\other[1]{d}{e}\r\n'+
        '\\iftrue\\renewcommand{\\score}{Changed}\\fi\\score{}',[],pre);
    assert.deepEqual(f.index.nodes.filter(n=>n.kind==='text').map(n=>n.value),['First.','End.']);
    assert.equal(f.find('macro'),undefined);
    assert.ok(f.index.nodes.filter(n=>n.kind==='source').length>=5);
    const s=fixture('\\let\\score=\\different \\score{}',[],pre);
    assert.equal(s.find('macro'),undefined);
    assert.equal(s.index.definitions.get('score'),null);
    const t=fixture('\\ifdefined\\ifshow X\\fi Right.',[],pre);
    assert.deepEqual(t.index.nodes.filter(n=>n.kind==='text').map(n=>n.value),['Right.']);
    const u=fixture('\\input{part}',[{path:'paper/part.tex',text:'\\ifshow X\\else Y\\fi Visible.'}],pre);
    assert.deepEqual(u.index.nodes.filter(n=>n.kind==='text').map(n=>n.value),['Visible.']);
});
test('CR-only source comments and verbatim spans stop at the correct physical line',()=>{
    const parsed=scanFile({path:'one.tex',text:'First% test\r\\verb|\\ref{x}|Last.\r'},true);
    assert.deepEqual(parsed.nodes.map(n=>[n.kind,n.line,n.value||'']),[['text',1,'First'],['source',2,''],['text',2,'Last.']]);
});
test('single argument macros patch only the literal argument and preserve surrounding styling',()=>{
    const {index,find,apply,text}=fixture('\\metric {A\\&B}',[],'\\newcommand{\\metric}[1]{\\textbf{Model #1!}}\r\n');
    const item=find('argument');
    assert.equal(item.value,'Model A&B!');
    assert.equal(item.argValue,'A&B');
    assert.throws(()=>editMacro(index,item,'New',true));
    assert.equal(apply(editMacro(index,item,'C & D',false)),text.replace('A\\&B','C \\& D'));
    for (const def of ['\\newcommand{\\m}[1]{#1 and #1}','\\newcommand{\\m}[1][A]{#1}',
        '\\newcommand{\\m}[1]{\\ifnum #1=1 Y\\else N\\fi}','\\def\\m#1#2{#1}']) {
        const f=fixture('\\m{test}',[],def+'\n');
        assert.equal(f.find('argument'),undefined);
    }
});
test('macro aliases preserve transparent wrappers, share a definition and reject recursive or shadowed paths',()=>{
    const {index,find,apply,text,model}=fixture('\\alias{} then \\source{}',[],
        '\\newcommand{\\source}{\\textit{93\\%}} % important\r\n\\newcommand{\\alias}{\\source{}}\r\n');
    const n=find('macro');
    assert.deepEqual(n.chain.map(e=>e.name),['alias','source']);
    assert.equal(index.calls.get('source').length,2);
    assert.equal(apply(editMacro(index,n,'99%',true)),text.replace('93\\%','99\\%'));
    model.undo();
    assert.equal(apply(editMacro(index,n,'95%',false)),text.replace('\\alias{} then','{\\textit{95\\%}} then'));
    const cycle=fixture('\\src{}',[],'\\newcommand{\\src}{\\alt}\\newcommand{\\alt}{\\src}\n');
    assert.equal(cycle.find('macro'),undefined);
    assert.ok(cycle.find('source'));
});
test('label references across chapters support a single atomic rename and undo, preserving notes and ignored material',()=>{
    const {index,model,apply,text}=fixture('See \\cref{a, b,  eq:loss } \\ref{eq:loss}. \\input{parts/results}\n% \\label{eq:loss}\n\\verb|\\label{eq:loss}|',[
        {path:'paper/parts/results.tex',text:'\\begin{align}a&=b\\\\\r\nc&=d\\label{eq:loss}\\end{align}\r\n\\input{main}'},
        {path:'paper/unused.tex',text:'\\label{eq:loss}'}]);
    const before=model.serialize();
    assert.equal(index.active.size,2);
    const changes=renameLabel(index,'eq:loss','eq:cost');
    assert.equal(changes.length,3);
    assert.equal(apply(...changes),text.replace('eq:loss','eq:cost').replace('ref{eq:loss}','ref{eq:cost}'));
    model.restoreHistory('undo',true);
    assert.equal(model.serialize(),before);
});
test('citation editing leaves optional notes untouched and formatting can unwrap exact selections',()=>{
    const {index,find,model,apply,text}=fixture('See \\cite[see][pp. 4--5]{alpha}. \\textbf {a  b}');
    assert.equal(apply(changeReference(index,find('citation'),'beta')),text.replace('alpha','beta'));
    model.undo();
    const bold=index.nodes.find(n=>n.styles);
    const run=new RunBuffer(model.get(),bold.a,bold.b);
    assert.equal(apply(formatRun(text,run,0,run.value.length,'textbf',bold.styles)),text.replace('\\textbf {a  b}','a  b'));
});
test('rectangular tables protect escaped ampersands and math, support row/column operations, reject spanning grids',()=>{
    const {index,find,model,apply}=fixture('\\begin{tabular}{l|r}\\hline\r\nA\\&B & $x$ \\\\ \\hline\r\nC & 2 \\\\ \\hline\\end{tabular}');
    const table=find('table');
    assert.equal(table.grid.rows.length,2);
    assert.equal(table.grid.simple,true);
    assert.equal(find('cell').value,'A&B');
    assert.equal(find('math').row,0);
    for(const [op,r,c] of [['row+',3,2],['column+',2,3],['row-',1,2],['column-',2,1]]) {
        apply(...editGrid(index,table,op,0,0));
        const grid=buildIndex(model.list(),model.mainPath).nodes.find(n=>n.kind==='table').grid;
        assert.equal(grid.rows.length,r);
        assert.equal(grid.columns.length,c);
        assert.ok(grid.simple,op);
        model.undo();
    }
    const complex=fixture('\\begin{tabular}{lr}\\multicolumn{2}{c}{Title}\\\\\\end{tabular}');
    assert.throws(()=>editGrid(complex.index,complex.find('table'),'row+',0,0));
});
test('numeric TikZ coordinates are patched in place without touching labels or comments',()=>{
    const {apply,index,find,text}=fixture('\\begin{tikzpicture}\n\\draw (0,0) -- ( 1.5 , -2 ) node {X (1,1)}; % (2,2)\n\\end{tikzpicture}');
    assert.equal(find('drawing').points.length,2);
    assert.equal(apply(...movePoint(index,find('drawing'),1,'2','3')),text.replace('1.5 , -2','2 , 3'));
});
test('parsing has bounded fallback, extracts raw spans and rejects escapes in include names',()=>{
    assert.equal(latexPath('docs/main.tex','../x'),'x.tex');
    assert.equal(latexPath('docs/main.tex','../../bad'),null);
    assert.equal(group('{\\verb|}|}',0).end,10);
    const partial=scanFile({path:'file.tex',text:'\\begin{document}\nunclosed \\begin{align}x=y'});
    assert.equal(partial.nodes[0].kind,'source');
    const {index,model,find}=fixture('a $x$ and \\[b\\].\\begin{verbatim}\\label{aaa}\\end{verbatim}\\includegraphics{a.pdf}');
    assert.equal(index.nodes.filter(n=>n.kind==='math').length,2);
    assert.equal(find('label'),undefined);
    const original=model.serialize();
    const preview=trialProject(JSON.parse(original),[changeWidth(index,find('image'),.9)]);
    assert.notEqual(JSON.stringify(preview),original);
    assert.equal(model.serialize(),original);
});
