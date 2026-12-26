import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/js/project-model.js';

const sample = () => new ProjectModel({files:[
    {path:'main.tex',text:'\ufeff甲🌊\r\n% note  \n\\ref{x}'},
    {path:'a.tex',text:'\\label{x} café',encoding:'latin1'},
    {path:'chart.png',kind:'binary',base64:'QQ=='}
]});
function rename(model, target='chapter') {
    return ['main.tex','a.tex'].map(path => {
        const start = model.get(path).text.indexOf('{x}') + 1;
        return {path,start,end:start+1,original:'x',replacement:target};
    });
}
test('a project transaction keeps binary data, encodings, mixed newlines, BOM and linked undo/redo',()=>{
    const model = sample(), before = model.serialize(), revision = model.revision;
    const tx = model.applyEdits(rename(model), {revision, beforeSelection:{path:'main.tex',start:2}});
    const after = model.serialize();
    assert.equal(tx.changes.length,2);
    assert.equal(after,before.replaceAll('{x}','{chapter}'));
    assert.equal(model.totalBytes,ProjectModel.deserialize(after).totalBytes);
    model.undo();
    assert.equal(model.serialize(),before);
    model.select('a.tex');
    model.redo();
    model.select('main.tex');
    assert.equal(model.serialize(),after);
    assert.throws(()=>model.applyEdits(rename(sample()),{revision}),/已变化/);
});
test('all preconditions are checked before touching history, including splitting a character, CRLF, overlapping anchors and failed encoding',()=>{
    const model = sample(), {revision} = model, state=model.serialize();
    const [a,b]=rename(model);
    for (const edits of [[a,{...b,replacement:'汉'}], [a,{...b,original:'bad'}], [a,a],
        [a,{...b,path:'chart.png'}], [a,{...b,start:-1}], [a,{...b,path:'missing'}],
        ...[3,5].map(offset=>[{...a,start:offset,end:offset,original:''}])]) {
        assert.throws(()=>model.applyEdits(edits,{revision}));
        assert.equal(model.serialize(),state);
        assert.equal(model.revision,revision);
        assert.equal(model.canUndo(),false);
    }
});
test('a linked undo waits for the last local change and stays coherent after file rename and redo branching',()=>{
    const model=sample();
    model.applyEdits(rename(model),{revision:model.revision});
    model.select('a.tex');
    model.update('new');
    model.select('main.tex');
    assert.equal(model.undo(),null);
    assert.equal(model.restoreHistory('undo',true).changes[0].path,'a.tex');
    model.rename('a.tex','renamed.tex');
    model.undo();
    assert.equal(model.get('renamed.tex').text,'\\label{x} café');
    model.update('a separate branch');
    model.select('renamed.tex');
    assert.equal(model.canRedo(),false);
    assert.equal(model.canUndo(),false);
});
test('a deleted transaction peer cannot later be restored over an unrelated file',()=>{
    const model=sample();
    model.update('original \\ref{x}');
    model.applyEdits(rename(model),{revision:model.revision});
    model.update('new');
    model.remove('a.tex');
    model.add({path:'a.tex',text:'another file'});
    assert.equal(model.undo().text,'original \\ref{chapter}');
    assert.equal(model.undo(),null);
    assert.equal(model.get('a.tex').text,'another file');
});
test('typing groups are scoped to the same addressable object',()=>{
    const m=sample();
    const change = (original,replacement,group) => m.applyEdits([{path:'main.tex',start:1,end:2,original,replacement}],{revision:m.revision,group});
    change('甲','乙','node1');
    change('乙','丙','node1');
    change('丙','丁','node2');
    assert.equal(m.undo().text[1],'丙');
    assert.equal(m.undo().text[1],'甲');
    assert.equal(m.canUndo(),false);
});
