import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/js/project-model.js';
import {RunBuffer,editMacro,formatRun} from '../src/pdf/edits.mjs';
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
