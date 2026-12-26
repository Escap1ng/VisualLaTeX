// Optional real-browser acceptance. Requires Node 22+, Playwright and a
// Chromium browser. Starts an isolated loopback service and never reuses a user
// profile. Project selection goes through the workspace's ZIP import dialog.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createWorkspaceServer} from '../server/server.mjs';
import {discoverEngines} from '../server/compiler.mjs';
import {example} from './pack-examples.mjs';
import '../src/js/project-archive.js';

const {chromium}=createRequire(import.meta.url)('playwright');
const evidence=process.argv.includes('--evidence');
const directory=path.resolve('test-results/pdf-browser');
const only=process.argv.find(arg=>arg.startsWith('--case='))?.slice(7);
const selected=name=>!only || only.split(',').includes(name);
const engines=await discoverEngines();
assert.equal(engines.latex.engine,'xelatex','Install XeLaTeX before running the direct editing scenarios');
const server=createWorkspaceServer();
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const url='http://127.0.0.1:'+server.address().port;
let browser,page,count=0;
const errors=[];
const click=label=>page.getByRole('button',{name:label,exact:true}).first().click();
const field=label=>page.getByLabel(label,{exact:true});
const text=async(file='main.tex')=>page.evaluate(file=>visualWorkspace.model.get(file).text,file);
const enter=async()=>{await page.click('#modePdf');await ready();};
async function shot(name) {
    if (!evidence) return;
    await page.screenshot({path:path.join(directory,name+'.png')});
}
async function ready(verified=true) {
    await page.waitForFunction(verified=>{
        const desk=globalThis.visualWorkspace?.pdfStudio;
        if (!desk || desk.error) return !!desk?.error;
        const view=desk.view.pages[desk.view.active-1];
        return desk.fresh && (!verified || desk.paper?.verified) && view?.painted===view?.data;
    },verified,{timeout:90000});
    const error=await page.evaluate(()=>visualWorkspace.pdfStudio.error);
    assert.equal(error,null,'Expected a successfully compiled revision');
}
function checkFiles(actual,expected) {
    assert.equal(actual.length,expected.length,'Unexpected project file count');
    const files=new Map(actual.map(item=>[item.path,item.bytes]));
    assert.equal(files.size,actual.length,'Duplicate project path');
    for (const {path,bytes} of expected) {
        assert.ok(files.has(path),'Missing '+path);
        assert.ok(Buffer.from(files.get(path)).equals(bytes),'Changed bytes in '+path);
    }
}
async function checkExport(expected) {
    await page.click('#pdReportTab');
    const pending=page.waitForEvent('download');
    await click('导出项目 ZIP');
    const bytes=await readFile(await (await pending).path());
    checkFiles(await ProjectArchive.readZip(new Uint8Array(bytes)),expected);
}
async function load(zip) {
    page.once('dialog',dialog=>dialog.accept());
    await page.setInputFiles('#importProject',{name:zip.id+'.zip',mimeType:'application/zip',buffer:Buffer.from(zip.blob)});
    await page.waitForFunction(name=>visualWorkspace.model.name===name,zip.name);
    const files=await page.evaluate(()=>visualWorkspace.exportEntries().map(({path,bytes})=>({
        path,bytes:bytes.toBase64?.()??Array.from(bytes)
    })));
    for (const file of files) if (typeof file.bytes==='string') file.bytes=Buffer.from(file.bytes,'base64');
    checkFiles(files,zip.files);
    await enter();
}
async function fromFiles(name,files) {
    const comment=JSON.stringify({format:'visual-workspace',version:1,name,activePath:'main.tex',mainPath:'main.tex'});
    await load({id:name,name,files,blob:ProjectArchive.writeZip(files,{comment})});
}
async function fromText(label,source) {
    const files=Object.entries(typeof source==='string'?{'main.tex':source}:source)
        .map(([path,data])=>({path,bytes:new TextEncoder().encode(data)}));
    await fromFiles(label,files);
}
async function location(kind,index,ratio=0.3,part=0) {
    const pos=await page.evaluate(({kind,index,ratio,part})=>{
        const d=visualWorkspace.pdfStudio;
        const node=d.paper.index.nodes.filter(n=>n.kind===kind&&!n.hidden).at(index);
        const b=d.paper.maps.byId.get(node?.id)?.[part];
        if (!b) throw new Error('Missing PDF hit area for '+kind+' '+index);
        d.view.go(b.page,b);
        const sheet=d.view.pages[b.page-1].el.getBoundingClientRect();
        return {x:sheet.x+d.view.scale*(b.x+b.w*ratio),y:sheet.y+d.view.scale*(b.top+b.h*0.5),page:b.page};
    },{kind,index,ratio,part});
    await page.waitForFunction(n=>{const s=visualWorkspace.pdfStudio.view.pages[n-1];return s.painted===s.data;},pos.page);
    return pos;
}
async function hit(...params) {
    const pos=await location(...params);
    await page.mouse.click(pos.x,pos.y);
}
// Select an occurrence by painted glyph order, never by its proposed source
// mapping. This catches a plausible-looking hit over the wrong token.
async function hitGlyph(value,occurrence,fraction=0.5) {
    const at=await page.evaluate(({value,occurrence,fraction})=>{
        const d=visualWorkspace.pdfStudio;
        const g=d.paper.pages[0].trace.glyphs.filter(x=>x.str===value)[occurrence];
        if (!g) throw new Error('Missing painted glyph '+value+' #'+occurrence);
        const r=d.view.pages[0].el.getBoundingClientRect();
        return {x:r.left+(g.x+g.w*fraction)*d.view.scale,y:r.top+(g.y-g.em*0.24)*d.view.scale};
    },{value,occurrence,fraction});
    await page.mouse.click(at.x,at.y);
}
async function coverage() {
    const c=await page.evaluate(()=>visualWorkspace.pdfStudio.paper.maps.coverage);
    assert.ok(c.glyphs>0);
    assert.equal(c.mapped,c.eligible,'All fixture objects must have actual coordinates');
}
async function undo() {
    await page.click('#pdUndo');await ready();
}
async function scenario(name,fn) {
    if (!selected(name)) return;
    if (page) await page.close();
    page=await browser.newPage({viewport:{width:1440,height:960},locale:'zh-CN',acceptDownloads:true});
    page.setDefaultTimeout(20000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if (m.type()==='error' && /Content Security Policy|Refused to/.test(m.text())) errors.push(m.text());});
    await page.route('**/*',request=>{
        const address=request.request().url();
        if (!address.startsWith(url+'/') && !/^(data|blob):/.test(address)) {
            errors.push('External request '+address);return request.abort();
        }
        return request.continue();
    });
    await page.goto(url);
    await page.waitForFunction(()=>globalThis.visualWorkspace?.compilation?.token);
    await fn();
    assert.deepEqual(errors,[]);
    console.log('PASS',name);
    count++;
}
const chapterOne='chapters/sampling.tex';
try {
    if (evidence) await mkdir(directory,{recursive:true});
    const channel=process.env.PDF_BROWSER || (process.platform==='win32'?'msedge':undefined);
    browser=await chromium.launch({channel,headless:true});
    await scenario('reuse',async()=>{
        let builds=0;
        page.on('request',req=>{if (req.method()==='POST'&&req.url()===url+'/api/compile') builds++;});
        const original=await text();
        await page.click('#btnCompile');
        await page.waitForFunction(()=>visualWorkspace.compilation.result && !visualWorkspace.compilation.busy);
        const first=await page.evaluate(()=>visualWorkspace.compilation.result.jobId);
        await page.click('#btnEditPreview');await ready();
        assert.equal(await page.evaluate(()=>visualWorkspace.pdfStudio.paper.job),first);
        assert.equal(builds,1);
        await hit('text',0,0);
        await page.keyboard.insertText('实测');
        await ready();
        assert.ok((await text()).includes('实测'));
        await page.click('#pdBack');
        assert.equal(await page.evaluate(()=>visualWorkspace.compilation.stale),true);
        await enter();
        assert.notEqual(await page.evaluate(()=>visualWorkspace.pdfStudio.paper.job),first);
        await page.click('#pdUndo');await ready();
        assert.equal(await text(),original);
        await page.click('#pdBack');
        assert.equal(await page.evaluate(()=>visualWorkspace.compilation.stale),false);
        const before=builds;
        await enter();
        assert.equal(await page.evaluate(()=>visualWorkspace.pdfStudio.paper.job),first);
        assert.equal(builds,before);
    });
    await scenario('typing',async()=>{
        const original=await text();
        await enter();await coverage();await shot('paper');
        await hit('text',0,0);
        const state=await page.evaluate(()=>visualWorkspace.model.revision);
        const cdp=await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition',{text:'hai',selectionStart:3,selectionEnd:3});
        await cdp.send('Input.imeSetComposition',{text:'海洋',selectionStart:2,selectionEnd:2});
        await page.waitForTimeout(800);
        assert.equal(await page.evaluate(()=>visualWorkspace.model.revision),state);
        await cdp.send('Input.insertText',{text:'海洋'});
        await page.keyboard.insertText(' %');
        await page.waitForFunction(()=>visualWorkspace.pdfStudio.task?.type==='build');
        await page.keyboard.insertText('！');
        await ready();await shot('typed');
        const expected=original.replace('直接在','海洋 \\%！直接在');
        assert.equal(await text(),expected);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'pdInput');
        await page.click('#pdSourceTab');
        const broken=expected.replace('直接在','\\ThisDoesNotExist 直接在');
        await page.fill('#pdSourceText',broken);
        await page.click('#pdBuild');
        await page.waitForFunction(()=>!!visualWorkspace.pdfStudio.error);
        assert.equal(await text(),broken);
        assert.ok(await page.locator('.pd-sheet canvas').count());
        await undo();assert.equal(await text(),expected);
        await page.click('#pdReportTab');
        await page.getByRole('button',{name:'恢复',exact:true}).last().click();
        await ready();assert.equal(await text(),original);
        await page.click('#pdBack');assert.equal(await text(),original);
    });
    await scenario('macros',async()=>{
        const source=await example('direct-paper');
        await load(source);await coverage();
        const a=await text(chapterOne),root=await text();
        await hit('macro',1);
        await shot('macro-origin');
        await field('显示内容').fill('94.1%');
        await click('仅改此处');await ready();
        assert.equal(await text(chapterOne),a.replace('\\summaryScore{}','{94.1\\%}'));
        assert.equal(await text(),root);
        await undo();assert.equal(await text(chapterOne),a);
        await hit('macro',1);
        await field('显示内容').fill('95%');
        await click('修改宏定义');await ready();
        assert.equal(await text(),root.replace('93.2\\%','95\\%'));
        assert.equal(await text(chapterOne),a);
        await undo();
        await hit('argument',0);
        await field('本次调用的参数').fill('A & B');
        await click('更新参数');await ready();
        assert.equal(await text(chapterOne),a.replace('近岸浮标','A \\& B'));
        await undo();
        await checkExport(source.files);
    });
    await scenario('roundtrip',async()=>{
        const sub='数据 记录/海温曲线.tex';
        const main='\ufeff\\documentclass{ctexart}\r\n\\begin{document}\r\n\\input{'+sub+'}\r\n\\end{document}\r\n';
        const body='% 保留  📄\r\n\\section{海温}\n目标词留在这里。  % 保留注释 \r\n\r\n第二句里面有 \\textbf{一处} 加粗。\\par\r\n';
        const files=[
            {path:'main.tex',bytes:Buffer.from(main)},
            {path:sub,bytes:Buffer.from(body)},
            {path:'图件/原稿.pdf',bytes:await readFile('examples/fit-to-page/timing.pdf')},
            {path:'文献/附录.bib',bytes:Buffer.from('% \xe9lan latin1\r\n','latin1')},
            {path:'说明/样本.bin',bytes:Buffer.from([10,0,0xfe,0xff,65,4,13])}
        ];
        await fromFiles('带空格的中文目录',files);
        await coverage();
        await hitGlyph('目',0,0.1);
        await page.keyboard.insertText('测试\u3000% & ');await ready();
        const revised=files.map(file=>file.path===sub
            ? {path:sub,bytes:Buffer.from(body.replace('目标词','测试\u3000\\% \\& 目标词'))} : file);
        await checkExport(revised);
        await undo();await checkExport(files);
        await page.click('#pdRedo');await ready();await checkExport(revised);
    });
    await scenario('layout',async()=>{
        await load(await example('fit-to-page'));await coverage();
        const before=await text('results.tex');
        await hit('image',0);
        await click('开始试排');
        await page.waitForSelector('text=应用试排');
        await page.waitForFunction(()=>document.querySelectorAll('.pd-comparison canvas').length===2);
        await shot('trial');
        assert.equal(await text('results.tex'),before);
        await click('应用试排');await ready();
        assert.equal(await text('results.tex'),before.replace('0.85','0.84'));
        assert.equal(await page.locator('.pd-sheet').count(),1);
        await page.keyboard.press('Control+z');await ready();
        assert.equal(await text('results.tex'),before);
        assert.equal(await page.locator('.pd-sheet').count(),2);
        await hit('image',0);
        const grip=await page.locator('.pd-grip').boundingBox();
        await page.mouse.move(grip.x+6,grip.y+6);await page.mouse.down();
        await page.mouse.move(grip.x-36,grip.y-20,{steps:6});await page.mouse.up();await ready();
        assert.notEqual(await text('results.tex'),before);
        await undo();assert.equal(await text('results.tex'),before);
        const pending=page.waitForEvent('download');
        await page.click('#pdExport');
        const pdf=await pending;
        assert.equal((await readFile(await pdf.path())).subarray(0,5).toString(),'%PDF-');
    });
    await scenario('source',async()=>{
        await load(await example('fit-to-page'));
        const before=await text('results.tex'),main=await text();
        await hit('math',3);
        await page.waitForSelector('#formulaModal.show');
        await shot('math');
        await page.click('#btnInsertFormula');
        assert.equal(await text('results.tex'),before);
        await hit('math',3);
        await page.click('.formula-advanced summary');
        const value=await page.inputValue('#formulaInput');
        await page.fill('#formulaInput',value.replace('g(k)','f(k)'));
        await page.click('#btnInsertFormula');await ready();
        assert.equal(await text('results.tex'),before.replace('g(k)','f(k)'));
        await undo();
        await hit('reference',0);
        await click('查看标签 fig:time');
        await field('标签名称').fill('fig:new');
        await click('同步重命名');await ready();
        assert.equal(await text('results.tex'),before.replace('fig:time','fig:new'));
        assert.equal(await text(),main.replace('fig:time','fig:new'));
        await undo();
        assert.equal(await text(),main);
        assert.equal(await text('results.tex'),before);
        await hit('text',-1,0,2);
        await page.keyboard.insertText('additional ');await ready();
        assert.equal(await text('results.tex'),before.replace('millisecond per','additional millisecond per'));
        const sel=await page.evaluate(()=>visualWorkspace.pdfStudio.input.selection());
        await page.click('#pdSourceTab');
        assert.equal((await page.evaluate(()=>visualWorkspace.pdfStudio.input.sourceSelection())).start,sel.start);
        await page.click('#pdLocate');
        await page.waitForSelector('.pd-sheet[data-page="2"] .pd-picked');
        await shot('cross-page');
    });
    await scenario('format',async()=>{
        const source='\\documentclass{article}\r\n\\begin{document}\r\nFirst  \\textit{second} third. % note\r\n\r\nNext phrase.\r\n\r\nLast paragraph.\r\n\\end{document}';
        await fromText('styles',source);
        const start=await location('text',0,0.01),end=await location('text',2,0.99);
        await page.mouse.move(start.x,start.y);await page.mouse.down();
        await page.mouse.move(end.x,end.y,{steps:16});await page.mouse.up();
        const selected=await page.locator('#pdInput').evaluate(f=>f.value.slice(f.selectionStart,f.selectionEnd));
        assert.equal(selected,'First second third.');
        await page.keyboard.insertText('New phrase.');await ready();
        assert.equal(await text(),source.replace('First  \\textit{second} third.','New phrase.\\textit{}'));
        await undo();assert.equal(await text(),source);
        await hit('text',4,0);await page.keyboard.press('Backspace');await ready();
        assert.equal(await text(),source.replace('phrase.\r\n\r\nLast','phrase.Last'));
        await undo();assert.equal(await text(),source);
        await hit('text',1);
        await page.keyboard.press('Control+a');await page.keyboard.press('Control+b');await ready();
        assert.equal(await text(),source.replace('First  \\textit{second} third.','\\textbf{First}  \\textit{\\textbf{second}} \\textbf{third.}'));
        await undo();assert.equal(await text(),source);
        await page.click('#pdBack');assert.equal(await text(),source);
    });
    await scenario('structures',async()=>{
        const source=String.raw`\documentclass{article}
\usepackage{amsmath,tikz}
\begin{document}
\section{Table}
\begin{tabular}{lc}
Name & Value\\
Alpha & 24\\
Beta & 26\\
\end{tabular}

\begin{tikzpicture}
\draw[thick,blue] (0,1) -- (2,2);
\draw (0,0) rectangle (2,1);
\end{tikzpicture}

\begin{align}
  a &= 1+b \label{a}\\
  b &= 2+c \label{b}
\end{align}
See \eqref{a} and \eqref{b}.
\end{document}`;
        await fromText('table',source);await coverage();
        await hit('cell',2);
        await page.keyboard.press('Control+a');await page.keyboard.insertText('Omega');await ready();
        assert.equal(await text(),source.replace('Alpha','Omega'));
        await click('下方加行');await ready();await shot('grid');
        assert.ok((await text()).includes('... & ...'));
        await undo();await undo();assert.equal(await text(),source);
        await hit('drawing',0);await field('横坐标').fill('0.5');
        await click('更新坐标');await ready();
        assert.equal(await text(),source.replace('(0,1)','(0.5,1)'));
        await hit('math',0);
        await page.waitForSelector('#formulaModal.show');
        await page.click('#btnInsertFormula');
        assert.equal(await text(),source.replace('(0,1)','(0.5,1)'));
    });
    await scenario('flow',async()=>{
        const source=String.raw`\documentclass{article}
\begin{document}
\section{Measurement}
We use \textbf{four intervals} to sample a sequence of observations. The signal is written as $x(t)$, where $t$ is the time.

Each observation requires an independent reading, separate from the first. Not every instrument is perfectly calibrated.

\section{Results}
The highest value is 65.
\end{document}`;
        await fromText('flow',source);await coverage();
        await page.uncheck('#pdAuto');
        await hit('text',0,1);await page.keyboard.insertText(' a simple method based on');
        assert.equal(await page.locator('.pd-provisional').count(),1);
        assert.ok(await page.locator('.pd-continuation').count()>=2);
        const current=source.replace('We use','We use a simple method based on');
        assert.equal(await text(),current);
        await shot('mixed-draft');
        const pending=page.waitForEvent('download');
        await page.click('#pdExport');
        const bytes=await readFile(await (await pending).path());
        await ready();
        assert.equal(await page.locator('.pd-mask,.pd-continuation,.pd-provisional').count(),0);
        const full=await page.evaluate(async()=>Array.from(new Uint8Array(await visualWorkspace.pdfStudio.full.blob.arrayBuffer())));
        assert.deepEqual(bytes,Buffer.from(full));
        await shot('mixed-final');
        await page.check('#pdAuto');
        await hit('text',1,0);
        for (let i=0;i<4;i++) await page.keyboard.press('Shift+ArrowRight');
        await page.keyboard.press('Control+b');await ready();
        assert.equal(await text(),current.replace('\\textbf{four intervals}','four\\textbf{ intervals}'));
        await undo();assert.equal(await text(),current);
        await undo();assert.equal(await text(),source);
    });
    await scenario('ownership',async()=>{
        const source=String.raw`\documentclass{article}
\usepackage{amsmath}
\begin{document}
\section{Test}\label{test}
A $A$ A \textbf{A}.

$x$ x $\frac{x}{x}$ x and more.

\ref{test} \textbf{1} $1$ plus 1.

\LaTeX\textbf{is} fun.
\end{document}`;
        await fromText('ownership',source);
        await hitGlyph('x',3);
        await page.waitForSelector('#formulaModal.show');
        assert.equal(await page.inputValue('#formulaInput'),'\\frac{x}{x}');
        await page.click('#formulaModalClose');
        await hitGlyph('A',1);
        await page.waitForSelector('#formulaModal.show');
        assert.equal(await page.inputValue('#formulaInput'),'A');
        await page.click('#formulaModalClose');
        await hitGlyph('1',1);
        assert.equal(await field('引用键').inputValue(),'test');
        await hitGlyph('x',1);
        await page.keyboard.press('Control+a');await page.keyboard.insertText('Q');
        await ready();assert.equal(await text(),source.replace('$x$ x','$x$ Q'));
        await undo();assert.equal(await text(),source);
    });
    await scenario('verification',async()=>{
        const source=String.raw`\documentclass{article}
\title{Data compression}
\author{Jade Wu}
\date{Winter}
\newcommand{\rate}{91\%}
\begin{document}
\maketitle
Before \rate{} with $x+1$.

One paragraph.
\end{document}`;
        await fromText('verification',source);await coverage();
        await hit('heading',0,0);
        await page.keyboard.insertText('Visual ');await ready();
        assert.equal(await text(),source.replace('{Data','{Visual Data'));
        await undo();
        await hit('text',-1,1);await page.keyboard.insertText(' ');await ready();
        assert.equal(await text(),source.replace('paragraph.','paragraph. '));
        assert.equal(await page.locator('.pd-provisional,.pd-mask').count(),0);
        assert.equal(await page.evaluate(()=>document.activeElement.id),'pdInput');
        await page.keyboard.insertText('New.');await ready();
        assert.equal(await text(),source.replace('paragraph.','paragraph. New.'));
        // Rebuild the identical revision while another draft is being edited.
        await hit('macro',0);await field('显示内容').fill('95%');
        assert.ok(await page.evaluate(()=>visualWorkspace.pdfStudio.build({full:true})));
        assert.equal(await field('显示内容').inputValue(),'95%');
        assert.ok(await field('显示内容').evaluate(el=>el===document.activeElement));
        await click('修改宏定义');await ready();
        assert.equal(await text(),source.replace('paragraph.','paragraph. New.').replace('91','95'));
        await hit('math',0);
        await page.waitForSelector('#formulaModal.show');
        await page.click('.formula-advanced summary');
        await page.fill('#formulaInput','z+2');
        assert.ok(await page.evaluate(()=>visualWorkspace.pdfStudio.build({full:true})));
        await page.click('#btnInsertFormula');await ready();
        assert.equal(await text(),source.replace('paragraph.','paragraph. New.').replace('91','95').replace('x+1','z+2'));
    });
    await scenario('chapters',async()=>{
        await fromText('chapters',{
            'main.tex':'\\documentclass{article}\n\\begin{document}\n\\include{one}\n\\include{two}\n\\end{document}',
            'one.tex':'\\section{First}\nAn independent chapter.\\label{sec:first}',
            'two.tex':'\\section{Next}\nAnother chapter. See Section~\\ref{sec:first}.'
        });
        await page.evaluate(()=>{window.firstCanvas=document.querySelector('.pd-sheet canvas');});
        const before=await text('two.tex');
        await hit('text',1,0);await page.keyboard.insertText('An update. ');
        await ready(false);
        const draft=await page.evaluate(()=>visualWorkspace.pdfStudio.paper.layout.build);
        assert.equal(draft.mode,'chapters');
        assert.equal(draft.prefix,1);
        assert.equal(await page.locator('.pd-sheet').count(),2);
        await ready();
        assert.equal(await text('two.tex'),before.replace('Another chapter','An update. Another chapter'));
        assert.ok(await page.evaluate(()=>window.firstCanvas===document.querySelector('.pd-sheet canvas')));
        for (const width of [375,320]) {
            await page.setViewportSize({width,height:700});
            await page.waitForFunction(()=>{
                const s=document.getElementById('pdScroll');
                return s.scrollWidth<=s.clientWidth+3;
            });
            const sizes=await page.evaluate(()=>['#pdfDesk','.pd-tools'].map(q=>{
                const e=document.querySelector(q);return e.scrollWidth-e.clientWidth;
            }));
            assert.ok(sizes.every(n=>n<=2));
            await shot('mobile-'+width);
            await page.click('#pdSide');await page.click('#pdDismiss');
        }
    });
    assert.ok(count>0,'No matching scenario');
    console.log('Verified',count,'browser scenarios.');
} catch (problem) {
    if (page) {
        await shot('failed').catch(()=>{});
        console.error(await page.evaluate(()=>document.getElementById('pdfDesk')?.innerText.slice(0,1200)).catch(()=>{}));
    }
    throw problem;
} finally {
    await browser?.close();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}
