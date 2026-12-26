import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {writeFile} from 'node:fs/promises';
import {readSyncMap, readLabels, diagnostics} from '../server/sync-map.mjs';
import {compileProject, discoverEngines} from '../server/compiler.mjs';

const file=(path,text='')=>({path,text,kind:'text'});
const project=files=>({format:'visual-workspace',version:1,files,mainPath:files[0].path});
const sourceDirectory=path.resolve('test-project');
const cwd=path.join(sourceDirectory,'paper');
const files=[file('paper/main.tex'),file('paper/results.tex')];
const data = ['SyncTeX Version:1','Input:1:./main.tex','Input:2:/usr/texmf/local/private.sty','Unit:1','Magnification:1000',
    'Content:','{1','(1,4:65536,131072:65536,32768,0','k2,7:32768,65536:0',
    'Input:12:'+path.resolve(cwd,'results.tex'),'g12,8:131072,=','x12,8,15:0,65536','}1',
    '{2','g12,8:65536,65536','g32,8:65536,65536','}2','Postamble:'].join('\n');
test('SyncTeX retains project-relative positions, repeated Y and optional columns, drops external files and enforces bounds',()=>{
    const map=readSyncMap(data,{files,sourceDirectory,cwd});
    assert.equal(map.pageCount,2);
    assert.deepEqual(map.paths,['paper/main.tex','paper/results.tex']);
    assert.equal(map.count,4);
    assert.deepEqual(map.pages[1][0],['(',0,4,0.996,1.993,0.996,0.498,0]);
    assert.equal(map.pages[1][1][4],0.996);
    assert.equal(map.pages[1][2].at(-1),15);
    assert.equal(map.pages[2][0][1],1);
    assert.doesNotMatch(JSON.stringify(map),/private|test-project/);
    const truncated=readSyncMap(data,{files,sourceDirectory,cwd},2);
    assert.equal(truncated.truncated,true);
    assert.equal(truncated.count,2);
});
test('aux data distinguishes roman page strings, nested fields, repeated keys and bibliography entries',()=>{
    const result=readLabels(['\\newlabel{energy}{{3.2}{iv}{A {nested} label}{eq.1}{}}',
        '\\bibcite{book}{{7}{2026}{Author}{}}','\\newlabel{energy}{{1}{2}}','\\bibcite{second}{2}',
        '\\newlabel{unclosed}{{','\\newlabel{energy@cref}{{ref}{page}}'].join('\n'));
    assert.deepEqual(result.labels,[{key:'energy',number:'3.2',page:'iv',duplicate:true},{key:'energy',number:'1',page:'2',duplicate:true}]);
    assert.deepEqual(result.bibliography,[{key:'book',number:'7'},{key:'second',number:'2'}]);
    assert.equal(diagnostics("Overfull \\hbox (2pt too wide) in paragraph at lines 9--10")[0].line,9);
});
test('only the final pass supplies numbering/undefined warnings, no auxiliary files escape the temporary project',async()=>{
    let passes=0;
    const engines={latex:{available:true,engine:'xelatex',executable:'/test/xelatex'}};
    const result=await compileProject(project(files),{kind:'latex',engines,runner:async(_,args,{outputDirectory})=>{
        passes++;
        assert.ok(args.includes('-synctex=1'));
        const base=path.join(outputDirectory,'visual-workspace');
        await writeFile(base+'.pdf','%PDF-1.5\n');
        await writeFile(base+'.synctex.gz',gzipSync(data));
        await writeFile(base+'.aux','\\newlabel{eq}{{'+passes+'}{1}}\n');
        return {code:0,log:passes<3?'LaTeX Warning: Undefined references.':'Overfull \\hbox (3 pt too wide)'};
    }});
    assert.equal(result.layout.labels[0].number,'3');
    assert.equal(result.layout.warnings.length,1);
    assert.equal(result.layout.warnings[0].type,'overflow');
    assert.equal(result.layout.count,1);
});
test('missing and malformed Tectonic sidecars never discard an otherwise valid PDF',async()=>{
    const engines={latex:{available:true,engine:'tectonic',executable:'/test/tectonic'}};
    for (const broken of [false,true]) {
        const result=await compileProject(project(files),{kind:'latex',engines,runner:async(_,args,{outputDirectory})=>{
            assert.ok(args.includes('--synctex'));
            await writeFile(path.join(outputDirectory,'main.pdf'),'%PDF-1.5\n');
            if(broken) await writeFile(path.join(outputDirectory,'main.synctex.gz'),'not gzip');
            return {code:0};
        }});
        assert.equal(result.layout.count,0);
        assert.ok(result.pdf.length);
    }
});
test('real XeLaTeX emits an authenticated map for included chapters and numbered formulas',async t=>{
    const engines=await discoverEngines();
    if (engines.latex.engine!=='xelatex') return t.skip('Requires XeLaTeX');
    const result=await compileProject(project([
        file('paper/main.tex','\\documentclass{article}\n\\begin{document}\n\\include{parts/result}\nSee \\ref{eq:test}.\n\\end{document}'),
        file('paper/parts/result.tex','An independent experiment.\n\\begin{equation}\\label{eq:test}a=b\\end{equation}\n')
    ]),{kind:'latex',engines});
    assert.ok(result.layout.pages[1].some(row=>row[1]===1 && row[2]===1));
    assert.equal(result.layout.labels.find(l=>l.key==='eq:test').number,'1');
    assert.ok(result.layout.pageCount>=2);
});
