import assert from 'node:assert/strict';
import test from 'node:test';
import '../src/js/project-model.js';
import {buildIndex,isRun} from '../src/pdf/index.mjs';
import {joinRuns,paragraphSpan,mergeParagraphs} from '../src/pdf/spans.mjs';

function fixture(body) {
    const original='\\documentclass{article}\r\n\\begin{document}\r\n'+body+'\r\n\\end{document}';
    const model=new ProjectModel({files:[{path:'main.tex',text:original}]});
    const index=buildIndex(model.list(),model.mainPath);
    const ns=index.nodes.filter(isRun);
    const maps={byId:new Map(ns.map(n=>[n.id,[{id:n.id,from:0,to:n.value.length,points:[{a:0,b:1}]}]]))};
    const apply=edits=>{model.applyEdits(edits,{revision:model.revision});return model.get().text;};
    return {model,index,ns,maps,original,apply,join:(first=ns[0],last=ns.at(-1))=>joinRuns(index,maps,first,last)};
}
test('consecutive style wrappers stay balanced when only their displayed letters are replaced',()=>{
    const f=fixture('First  \\textit{second} third. % retained');
    const {buffer,boxes}=f.join();
    assert.equal(buffer.value,'First second third.');
    assert.deepEqual(boxes.map(b=>b.from),[0,6,13]);
    const {next,changes}=buffer.change(f.original,'F++rd.');
    assert.equal(f.apply(changes),f.original.replace('First  \\textit{second} third.','F++\\textit{}rd.'));
    assert.equal(next.value,'F++rd.');
    const second=next.change(f.model.get().text,'F++r!d.');
    assert.equal(f.apply(second.changes),f.original.replace('First  \\textit{second} third.','F++\\textit{}r!d.'));
    f.model.undo();f.model.undo();
    assert.equal(f.model.get().text,f.original);
});
test('style selection across nested wrappers adds only balanced command pairs and preserves original whitespace',()=>{
    const body='Hello\t\\emph{big \\textsf{blue}} world!';
    const f=fixture(body);
    const {buffer}=paragraphSpan(f.index,f.maps,f.ns[1]);
    assert.equal(buffer.value,'Hello big blue world!');
    const changes=buffer.format(f.original,1,buffer.value.length-1,'textbf');
    const styled='H\\textbf{ello}\t\\emph{\\textbf{big} \\textsf{\\textbf{blue}}} \\textbf{world}!';
    assert.equal(f.apply(changes),f.original.replace(body,styled));
    f.model.restoreHistory('undo',true);
    assert.equal(f.model.get().text,f.original);
});
test('selection does not cross unknown commands, comments, math, inline notes or table column boundaries',()=>{
    for (const body of ['A % note\r\nB','A \\mystery{X} B','A $x$ B','A \\footnote{B} C',
        '\\begin{tabular}{ll} A & B \\\\ \\end{tabular}','A \\textit% note\r\n{B}']) {
        const f=fixture(body);
        assert.equal(f.join(),null,body);
    }
});
test('plain paragraphs join only when the entire intervening source is whitespace',()=>{
    const f=fixture('Left\r\n  \r\nRight');
    assert.equal(f.join().buffer.value,'Left\nRight');
    assert.equal(paragraphSpan(f.index,f.maps,f.ns[0]),null);
    const merge=mergeParagraphs(f.index,f.ns[1],true);
    assert.equal(f.apply([merge]),f.original.replace('Left\r\n  \r\nRight','LeftRight'));
    const guarded=fixture('Left% annotation\r\n\r\nRight');
    assert.equal(mergeParagraphs(guarded.index,guarded.ns[0],false),null);
});
test('right and left affinity map to the appropriate side of braces and escapes',()=>{
    const f=fixture('A\\textit{B\\%}C');
    const {buffer}=f.join();
    assert.equal(f.original.slice(buffer.raw(1),buffer.raw(3,true)),'B\\%');
    assert.equal(f.original.slice(buffer.raw(3)).at(0),'C');
    assert.equal(buffer.visible(buffer.raw(2)),2);
    const result=buffer.change(f.original,'AB%🌊C',{start:3,end:3});
    assert.equal(f.apply(result.changes),f.original.replace('}C','}🌊C'));
});
