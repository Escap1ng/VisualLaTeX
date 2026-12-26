import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/js/project-model.js';
import {RunBuffer,editMacro,formatRun,formulaPatch} from '../src/pdf/edits.mjs';
import {buildIndex} from '../src/pdf/index.mjs';
import {restoreChanges} from '../src/pdf/report.mjs';

function fixture(body,pre='') {
    const text='\\documentclass{article}\r\n'+pre+'\\begin{document}\r\n'+body+'\r\n\\end{document}';
    const model=new ProjectModel({files:[{path:'main.tex',text}]});
    const file=model.get(),index=buildIndex(model.list(),model.mainPath);
    const apply=edit=>{model.applyEdits([edit],{revision:model.revision});return model.get().text;};
    return {apply,model,file,index};
}
test('deleting a symbol, replacing a digit or inserting before punctuation never extends a control word',()=>{
    for (const [old,next] of [['\\%sample','sample'],['2','test'],['!','word!']]) {
        const {file,index,apply}=fixture('\\LaTeX'+old);
        const n=index.nodes.find(n=>n.kind==='text');
        const run=new RunBuffer(file,n.start,n.end);
        const edit=run.change(file.text,next);
        const actual=apply(edit.change);
        assert.equal(actual,file.text.replace('\\LaTeX'+old,'\\LaTeX{}'+next));
        assert.equal(actual.slice(edit.next.start,edit.next.end),next);
        assert.equal(apply(edit.next.change(actual,'New').change),file.text.replace('\\LaTeX'+old,'\\LaTeX{}New'));
    }
    const f=fixture('\\\\ABC2');
    const n=f.index.nodes.find(n=>n.kind==='text');
    const b=new RunBuffer(f.file,n.start,n.end);
    assert.equal(f.apply(b.change(f.file.text,'ABCnew').change),f.file.text.replace('ABC2','ABCnew'));
});
test('removing a format at a control word boundary keeps a TeX separator',()=>{
    const {file,index,apply}=fixture('\\LaTeX\\textbf{is} fun.');
    const n=index.nodes.find(n=>n.styles),run=new RunBuffer(file,n.start,n.end);
    assert.equal(apply(formatRun(file.text,run,0,2,'textbf',n.styles)),file.text.replace('\\textbf{is}','{}is'));
});
test('turning off a literal subrange splits the existing wrapper while preserving surrounding bytes',()=>{
    const body='\\LaTeX\\textbf {abcde}. % note';
    for (const [a,b,expected] of [[0,2,'{}ab\\textbf {cde}'],[1,3,'\\textbf {a}bc\\textbf {de}'],[3,5,'\\textbf {abc}de']]) {
        const {file,index,apply}=fixture(body);
        const n=index.nodes.find(n=>n.styles),run=new RunBuffer(file,n.start,n.end);
        const edit=formatRun(file.text,run,a,b,'textbf',n.styles);
        const actual=apply(edit);
        assert.equal(actual,file.text.replace('\\textbf {abcde}',expected));
        assert.equal(actual.slice(edit.start+edit.selectionOffset,edit.start+edit.selectionOffset+b-a),'abcde'.slice(a,b));
    }
    const {file,index}=fixture('\\textbf{before \\textit{inside} after}');
    const n=index.nodes.find(n=>n.value==='inside');
    assert.throws(()=>formatRun(file.text,new RunBuffer(file,n.start,n.end),0,3,'textbf',n.styles),/嵌套/);
});
test('mixed line endings in untouched equation rows survive both confirmation and a local formula edit',()=>{
    const body='\\begin{align}\r\nx &= 3 \\\\ % keep\n  y &= 2 \\label{a}\r\n\\end{align}';
    const {file,index,apply}=fixture(body);
    const n=index.nodes.find(n=>n.kind==='math');
    const visible=file.text.slice(n.a,n.b).replace(/\r\n/g,'\n');
    assert.equal(formulaPatch(index,n,visible),null);
    const edit=formulaPatch(index,n,visible.replace('2','7'));
    assert.equal(edit.original,'2');
    assert.equal(apply(edit),file.text.replace('2','7'));
});
test('inlining bare macros preserves their line endings, indentation and ignored space semantics',()=>{
    for(const gap of [' ',' \t ','\r\n  ','\n\n']) {
        const {file,index,apply}=fixture('X \\score'+gap+'followed by text.','\\newcommand{\\score}{Alpha}\r\n');
        const n=index.nodes.find(n=>n.kind==='macro');
        const after=apply(editMacro(index,n,'Beta',false));
        assert.equal(after,file.text.replace('X \\score','X {Beta}\\ignorespaces'));
    }
});
test('restoring mixed line endings and Unicode keeps both patch boundaries complete',()=>{
    for (const [text,target] of [['a\r\nb','a\nb'],['\n','\r\n'],['A\r\nB','A\r\n\r\nB'],['\r\n','\r'],
        ['A\r\n1\r2','A\r1\r2'],['🎶\r\nα','🎵\r\nα'],['𐀀','𐐀']]) {
        const model=new ProjectModel({files:[{path:'main.tex',text}]});
        const edits=restoreChanges(JSON.parse(model.serialize()),{files:[{path:'main.tex',kind:'text',text:target}]});
        model.applyEdits(edits,{revision:model.revision});
        assert.equal(model.get().text,target);
        assert.equal(model.undo().text,text);
    }
});
