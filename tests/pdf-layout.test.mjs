import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {writeFile} from 'node:fs/promises';
import {readSyncMap, readLabels, diagnostics, isProjectAux} from '../server/sync-map.mjs';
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
test('SyncTeX matches UTF-8 and Windows code page filenames only to a unique project path',()=>{
    const name='数据 记录/海温曲线.tex';
    const gb=Buffer.from('cafdbedd20bcc7c2bc2fbaa3cec2c7facfdf2e746578','hex');
    const metadata={files:[file('paper/'+name)],cwd,sourceDirectory};
    const map=(bytes,meta=metadata)=>readSyncMap(Buffer.concat([
        Buffer.from('Input:8:"./'),bytes,Buffer.from('"\r\n{1\r\ng8,4:0,0\r\n}1')
    ]),meta);
    for (const encoded of [gb,Buffer.from(name)]) {
        const parsed=map(encoded);
        assert.deepEqual(parsed.pages[1][0].slice(0,3),['g',0,4]);
        assert.deepEqual(parsed.paths,['paper/'+name]);
    }
    const collision=file('paper/'+new TextDecoder('windows-1252').decode(gb));
    assert.equal(map(gb,{...metadata,files:[...metadata.files,collision]}).count,0);
    assert.equal(map(Buffer.concat([Buffer.from('../'),gb])).count,0);
    assert.equal(map(Buffer.from('海温曲线.tex')).count,0);
    assert.equal(map(Buffer.from([0xfe,0xff])).count,0);
});
test('Unicode auxiliary paths remain relative and exclude traversal and unsafe components',()=>{
    for (const rel of ['章节/样本.aux','Annex 2/A.1.aux','données/été.aux','한글.aux']) assert.ok(isProjectAux(rel),rel);
    for (const rel of ['../名.aux','/绝对.aux','a/./a.aux','a\\..\\b.aux','a//b.aux','bad../a.aux',
        'x:/a.aux','a/../b.aux','文件.tex','\nname.aux']) assert.equal(isProjectAux(rel),false,rel);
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
