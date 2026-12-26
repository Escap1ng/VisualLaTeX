import {CompileClient} from './client.mjs';
import {openPaper} from './paper.mjs';
import {PDFView,$} from './view.mjs';
import {EditingInput} from './input.mjs';
import {Inspector,kindLabel} from './inspector.mjs';
import {makeSnapshot,remember,restoreChanges,optimize} from './report.mjs';
import {buildIndex,isRun} from './index.mjs';
import {nodePatch,minimalChange,RunBuffer} from './edits.mjs';
import {rowAt,cursorX,selectionRects} from './reflow.mjs';
import {joinRuns} from './spans.mjs';
import {linesOf} from './syntax.mjs';

const delay=520;
const pageFor=(paper,node)=>paper?.maps.byId.get(node?.id);
function locateRange(paper,node,target) {
    const boxes=pageFor(paper,node);
    if (!boxes?.length) return null;
    if (!target || !isRun(node) || target.start<node.start || target.start>node.end || target.path!==node.path)
        return {anchor:boxes[0],marks:boxes};
    const run=new RunBuffer(paper.index.files.get(node.path),node.start,node.end);
    const start=run.visible(target.start),end=run.visible(target.end);
    const offset=target.backward?start:end;
    const row=rowAt(boxes,offset);
    const point={...row,x:cursorX(row,offset),w:1};
    return {anchor:point,marks:start===end?[point]:selectionRects(boxes,start,end)};
}
function sourceAnchor(n) {return n?{path:n.path,start:n.start,end:n.end,side:'object'}:null;}
function saveBlob(blob,name) {
    const url=URL.createObjectURL(blob);
    const link=document.createElement('a');
    link.href=url;link.download=name;
    document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
}
function moved(offset,edits,path) {
    let delta=0;
    for (const e of edits) if (e.path===path) {
        if (e.end<=offset) delta+=e.replacement.length-(e.end-e.start);
        else if (e.start<=offset) return e.start+delta;
    }
    return offset+delta;
}

export class PDFStudio {
    constructor(app,controller,request) {
        this.app=app;this.model=app.model;
        this.controller=controller;
        this.mainPath=request.mainPath;
        this.client=new CompileClient(controller.token);
        this.life=new AbortController();
        this.signal=this.life.signal;
        this.cache=new Map();
        this.snapshots=[];
        this.tab='Edit';
        this.log='';
        this.saveText='';
        this.lastTitle='首次排版';
        this.view=new PDFView({signal:this.signal,notice:text=>this.notice(text),
            onPointer:(...args)=>this.run(()=>this.input.pointer(...args)),
            onResize:()=>this.draw(),
            onDrag:(value,finish)=>this.run(()=>this.inspector.drag(value,finish))});
        this.input=new EditingInput(this);
        this.inspector=new Inspector(this);
        this.connect();
    }
    get fresh() {
        return !!this.paper && this.model===this.app.model && this.paper.revision===this.model.revision;
    }
    get auto() {return $('pdAuto').checked;}
    get mobile() {return matchMedia('(max-width:760px)').matches;}
    get index() {
        if (this.fresh) return this.paper.index;
        if (this.dirtyRevision!==this.model.revision) {
            this.dirtyIndex=buildIndex(this.model.list(),this.mainPath,this.paper?.layout,this.cache);
            this.dirtyRevision=this.model.revision;
        }
        return this.dirtyIndex;
    }
    project() {return JSON.parse(this.model.serialize());}
    run(action) {
        try {
            const promise=action();
            promise?.catch?.(problem=>{if (!this.signal.aborted) this.notice(problem.message);});
        } catch (problem) {this.notice(problem.message);}
    }
    connect() {
        const {signal}=this;
        const on=(target,event,fn)=>target.addEventListener(event,e=>this.run(()=>fn(e)),{signal});
        const click=(id,fn)=>on($(id),'click',fn);
        const format={pdBold:'textbf',pdItalic:'textit',pdUnderline:'underline'};
        for (const [id,name] of Object.entries(format)) {
            on($(id),'pointerdown',e=>e.preventDefault());
            click(id,()=>this.input.format(name));
        }
        for (const tab of ['Edit','Source','Report']) click('pd'+tab+'Tab',()=>this.showTab(tab));
        click('pdBuild',()=>this.build({full:true}));
        click('pdStop',()=>this.stop());
        click('pdExport',()=>this.export());
        click('pdBack',()=>this.exit());
        click('pdSide',()=>this.side(!$('pdAside').hidden?false:true));
        click('pdDismiss',()=>this.side(false));
        click('pdUndo',()=>this.history('undo'));
        click('pdRedo',()=>this.history('redo'));
        click('pdFormula',()=>this.formula());
        click('pdRef',()=>{this.showTab('Edit');this.inspector.insertReference();});
        on($('pdAuto'),'change',()=>{
            if (this.auto && (!this.fresh || !this.paper.verified)) this.queue(0);
            if (!this.auto) clearTimeout(this.timer);
            this.tools();
        });
        on(document,'keydown',e=>{
            if ($('formulaModal')?.classList.contains('show')) return;
            if (e.target===document.body || $('pdfDesk').contains(e.target)) this.shortcuts(e);
        });
        on(window,'pagehide',e=>{
            if (e.persisted) this.stop();
            this.input.finishComposition();
            this.save();
            if (!e.persisted) this.dispose();
        });
        on(document,'visibilitychange',()=>{if (document.hidden && !this.input.composing) this.save();});
        const mq=matchMedia('(max-width:760px)');
        on(mq,'change',()=>this.side(!mq.matches));
    }
    init(request) {
        $('pdTitle').textContent=this.model.name;
        $('pdFile').textContent=this.mainPath;
        $('pdSave').textContent=this.app.recoveryBlocked?'恢复保护中':'当前项目';
        $('pdNotice').hidden=true;
        $('pdCoverage').textContent='';
        $('pdBlank').hidden=false;
        $('pdBlank').querySelector('strong').textContent='正在排版';
        $('pdBlank').querySelector('p').textContent='第一次打开会完整编译当前项目。';
        $('pdAuto').checked=true;
        $('pdSourceFile').replaceChildren();
        for (const file of this.model.list()) if (file.kind==='text') $('pdSourceFile').add(new Option(file.path,file.path));
        $('pdEdit').replaceChildren();$('pdReport').replaceChildren();
        this.side(!this.mobile);
        this.showTab('Edit',null,false);
        this.tools();this.location();
        $('pdScroll').focus({preventScroll:true});
        const reuse=this.controller.result?.blob && this.controller.fresh(request)?this.controller.result:null;
        this.build({full:true,reuse});
    }
    shortcuts(e) {
        if (e.defaultPrevented || e.isComposing || this.input.composing) return;
        const key=e.key.toLowerCase();
        if (e.key==='Escape') {
            if (this.mobile && !$('pdAside').hidden) this.side(false);
            else {this.selected=null;this.input.closeText();this.showTab('Edit',null,false);$('pdScroll').focus({preventScroll:true});}
            return;
        }
        if (!e.ctrlKey && !e.metaKey) return;
        if (e.key==='Enter') {e.preventDefault();this.build({full:true});return;}
        if (key==='s') {e.preventDefault();this.save();return;}
        if (e.target.matches('input,textarea,select') && ![this.input.field,this.input.source].includes(e.target)) return;
        if (key==='z'||key==='y') {
            e.preventDefault();
            this.history(key==='y'||e.shiftKey?'redo':'undo');
        } else if (this.input.active && ['b','i','u'].includes(key)) {
            e.preventDefault();
            this.input.format({b:'textbf',i:'textit',u:'underline'}[key]);
        }
    }
    side(show) {
        $('pdAside').hidden=!show;
        $('pdSide').setAttribute('aria-expanded',String(show));
        if (show && this.tab==='Source' && !this.input.raw) this.input.openSource(this.mainPath,0,0,false);
    }
    showTab(tab,sel,open=true) {
        const previous=this.tab;
        if (tab!==previous) this.input.finishComposition();
        const target=tab==='Source' && (sel||this.input.selection()||sourceAnchor(this.selected)||this.input.sourceSelection()||
            {path:this.mainPath,start:0,end:0});
        this.tab=tab;
        for (const name of ['Edit','Source','Report']) {
            $('pd'+name).hidden=name!==tab;
            $('pd'+name+'Tab').setAttribute('aria-pressed',String(name===tab));
        }
        if (open) this.side(true);
        if (tab==='Source') {
            this.input.openSource(target.path,target.start,target.end);
            this.draw();
        } else if (tab==='Edit') this.inspector.edit();
        else this.inspector.report();
        this.tools();this.location();
    }
    source(node) {
        const target=node===this.selected && this.input.selection() || sourceAnchor(node);
        this.showTab('Source',target);
    }
    locate(sel) {
        if (!sel) return;
        if (!this.fresh) {
            this.pending={...sel,side:'object',locate:true};
            this.build({full:true});return;
        }
        const node=this.paper.index.find(sel.path,sel.start);
        if (!node) {this.notice('该位置没有对应的 PDF 内容');return;}
        const range=locateRange(this.paper,node,sel);
        const b=range?.anchor||this.paper.maps.marks(node,1).find(m=>m.type==='(');
        if (!b) {this.notice('该段源码没有可见的排版位置');return;}
        this.selected=node;
        this.view.pick(range?.marks||[b]);
        this.view.go(b.page,b,true);
        if (this.mobile) this.side(false);
        this.location();
    }
    pick(point,at) {
        if (!point.box) {
            const origin=point.origin;
            if (!origin) {this.selected=null;this.input.closeText();this.showTab('Edit',null,false);return;}
            if (!this.fresh) {this.notice('等待最新排版后再定位');return;}
            const file=this.paper.index.files.get(origin.path);
            if (!file) return;
            const starts=linesOf(file.text);
            const start=starts[origin.line-1]??file.text.length;
            this.showTab('Source',{path:file.path,start,end:starts[origin.line]??file.text.length});
            this.notice('此处没有唯一的文字映射，已定位到附近源码');
            return;
        }
        const node=this.paper.index.byId.get(point.box.id);
        if (!node) return;
        if (!this.fresh) {
            // A stale page is only a navigation hint. Recheck the target after
            // the next compile, even if other letters on that page still match.
            const old=this.paper.index.files.get(node.path);
            const cur=this.model.get(node.path);
            const diff=minimalChange(old.text,cur.text);
            const delta=diff.end<=node.start?cur.text.length-old.text.length:0;
            const first=node.start+delta;
            if (cur.text.slice(first,node.end+delta)===old.text.slice(node.start,node.end)) {
                const pos=isRun(node)?new RunBuffer(old,node.start,node.end).offsets[at]+delta:first;
                this.pending={path:node.path,start:pos,end:pos,side:isRun(node)?'text':'object'};
                this.input.closeText();
                this.build();return;
            }
            this.notice('这段内容正在重排，稍后请重新定位');return;
        }
        this.choose(node,{at,formula:node.kind==='math',point:true});
    }
    choose(node,{at=0,end=at,focus=true,scroll=false,formula=false,point=false,open=true}={}) {
        if (!node) return;
        if (this.index.byId.get(node.id)!==node) {
            this.notice('源码已变化，请重新选择');return;
        }
        if (node.kind==='source' || node.kind==='include' || node.kind==='definition') {
            this.source(node);return;
        }
        const boxes=this.fresh?pageFor(this.paper,node):null;
        this.selected=node;
        if (isRun(node) && boxes?.length && !this.input.composing) {
            this.input.activate(node,boxes,at,end,focus);
            this.showTab('Edit',null,open && !this.mobile && (!point || !$('pdAside').hidden));
            if (this.mobile) this.side(false);
        } else {
            this.input.closeText();
            this.view.pick(boxes,node.image?.width?.value);
            this.showTab('Edit',null,open);
        }
        if (scroll && boxes?.length) this.view.go(boxes[0].page,boxes[0],true);
        if (formula) this.formula(node);
        this.location();
    }
    adjacent(delta) {
        if (!this.fresh) return false;
        const nodes=this.paper.index.nodes.filter(n=>isRun(n) && this.paper.maps.byId.has(n.id));
        const next=nodes[nodes.indexOf(this.selected)+delta];
        if (!next) return false;
        this.choose(next,{at:delta===1?0:next.value.length,scroll:false});
        this.input.draw(true);
        return true;
    }
    formula(node=null) {
        const revision=this.model.revision;
        const source=node?this.model.get(node.path).text.slice(node.a,node.b):'';
        const last=document.activeElement;
        globalThis.openPdfFormula({source,environment:node?.name,display:node?.display,insert:!node,
            apply:(value,mode)=>{
                if (this.signal.aborted || this.app.model!==this.model || this.model.revision!==revision)
                    throw new Error('公式打开期间文档已变化，请重新选择');
                if (node) {
                    if (value===source) return;
                    // A full verification can replace the temporary index
                    // without changing the source while MathLive is open.
                    const current=this.index.byId.get(node.id);
                    if (current?.kind!=='math' || current.a!==node.a || current.b!==node.b ||
                        this.index.files.get(current.path).text.slice(current.a,current.b)!==source)
                        throw new Error('未能确认原公式，请重新选择');
                    const diff=minimalChange(source,value.replace(/\r?\n/g,source.includes('\r\n')?'\r\n':'\n'));
                    this.change(current,[nodePatch(this.index,current,diff.value,current.a+diff.start,current.a+diff.end)],'编辑公式');
                } else this.input.insert(mode==='block'?'\\['+value+'\\]':'$'+value+'$','插入公式');
            },
            restore:()=>{(last?.isConnected && last!==document.body?last:$('pdScroll')).focus({preventScroll:true});}
        });
    }
    draw() {
        if (!this.input || this.signal.aborted) return;
        if (this.input.active) this.input.draw();
        else if (this.fresh && this.tab==='Source' && this.selected)
            this.view.pick(locateRange(this.paper,this.selected,this.input.sourceSelection())?.marks);
        else this.view.pick(this.fresh?pageFor(this.paper,this.selected):null,this.selected?.image?.width?.value);
    }
    tools() {
        if (!this.input || this.signal.aborted) return;
        const a=this.input.active;
        const valid=a && !this.input.composing && a.revision===this.model.revision;
        const selected=valid && this.input.field.selectionStart!==this.input.field.selectionEnd;
        for (const [id,name] of [['pdBold','textbf'],['pdItalic','textit'],['pdUnderline','underline']]) {
            $(id).disabled=!selected;
            $(id).setAttribute('aria-pressed',String(!!a?.node.styles?.some(s=>s.name===name)));
        }
        $('pdFormula').disabled=$('pdRef').disabled=!valid;
        for (const direction of ['undo','redo']) {
            const entry=this.model.historyEntry(direction,true);
            const button=$(direction==='undo'?'pdUndo':'pdRedo');
            button.disabled=!entry || !!this.input.composing;
            button.title=(direction==='undo'?'撤销':'重做')+(entry?' · '+entry.title:'');
        }
        $('pdBuild').hidden=!!this.task;
        $('pdStop').hidden=!this.task;
        $('pdExport').disabled=!!this.input.composing || this.task?.type==='trial' || !!this.exporting;
        $('pdBuild').disabled=!!this.input.composing;
    }
    location() {
        if (!this.input) return;
        const node=this.selected;
        const pos=this.input.selection();
        $('pdLocation').textContent=node ? (kindLabel(node)+' · '+node.path+' 第 '+node.line+' 行'+
            (pos?.end>pos?.start?' · 选中 '+(this.input.field.selectionEnd-this.input.field.selectionStart)+' 个字符':'')):
            '点击正文输入 · 双击选词 · 拖动选择';
    }
    status(state,text) {
        $('pdfDesk').dataset.state=state;
        $('pdStatus').textContent=text;
        $('pdStatus').title=text;
        this.tools();
    }
    notice(text) {
        if (this.signal.aborted) return;
        clearTimeout(this.noticeTimer);
        $('pdNotice').textContent=text;
        $('pdNotice').hidden=false;
        this.noticeTimer=setTimeout(()=>$('pdNotice').hidden=true,3600);
    }
    save() {
        clearTimeout(this.saveTimer);
        const ok=this.app.persist();
        $('pdSave').textContent=ok?'已保存到本机':'保存失败 · 请导出项目';
        if (!ok) this.notice('无法写入本机草稿，请导出项目 ZIP 备份');
        return ok;
    }
    saveSoon() {
        clearTimeout(this.saveTimer);
        $('pdSave').textContent='待保存';
        this.saveTimer=setTimeout(()=>this.save(),340);
    }
    beginComposition() {
        this.cancel();this.status('dirty','正在输入');
    }
    endComposition() {
        if (this.fresh && this.paper.verified) this.ready();
        else if (this.auto) this.queue();
        this.tools();
    }
    change(node,edits,title,afterSelection=null) {
        if (!node || this.index.byId.get(node.id)!==node) throw new Error('选区已过期，请重新选择');
        edits=edits.filter(Boolean);
        const target=moved(node.start,edits,node.path);
        this.commit(edits,title,{beforeSelection:sourceAnchor(node),
            afterSelection:afterSelection||{path:node.path,start:target,end:target,side:'object'}});
    }
    commit(edits,title,options={}) {
        if (this.app.model!==this.model) throw new Error('工作台项目已切换，请重新打开直编');
        if (this.input.composing) throw new Error('请先完成当前输入');
        const tx=this.model.applyEdits(edits,{title,revision:this.model.revision,...options});
        if (!tx) return null;
        this.changed(tx.title,tx.afterSelection,options.typing);
        return tx;
    }
    history(direction) {
        if (this.input.composing) return;
        const tx=this.model.restoreHistory(direction,true);
        if (!tx) return;
        const target=direction==='undo'?tx.beforeSelection:tx.afterSelection;
        const prefix=direction==='undo'?'撤销':'重做';
        this.changed(prefix+' · '+tx.title,target||{path:tx.changes[0].path,start:0,end:0,side:'source'});
    }
    changed(title,target,typing=false) {
        this.cancel();this.discardTrial();
        this.error=null;
        this.lastTitle=title;
        this.pending=typing?null:target;
        if (!typing) {
            this.selected=null;this.input.closeText();
            if (target?.side==='source') this.showTab('Source',target);
            else if (this.tab==='Source') this.input.openSource(this.input.raw?.buffer.path||this.mainPath,0,0,false);
            else if (this.tab==='Edit') this.inspector.edit();
        } else if (target?.side==='source') {this.selected=null;this.view.clear();}
        this.saveSoon();
        this.status('dirty',this.auto?'等待重排':'源码已更改 · 待编译');
        if (this.tab==='Report') this.inspector.report();
        this.location();
        if (this.auto) this.queue(typing?delay:90);
    }
    queue(ms=delay,full=false) {
        clearTimeout(this.timer);
        if (this.signal.aborted || this.input.composing) return;
        this.timer=setTimeout(()=>this.build({full}),ms);
    }
    cancel() {
        clearTimeout(this.timer);
        this.task?.ac.abort();
        this.task=null;
    }
    stop() {
        this.cancel();
        if (this.fresh && this.paper.verified) this.ready();
        else this.status('dirty','已取消 · 当前源码待编译');
        if (!this.paper) {
            $('pdBlank').querySelector('strong').textContent='已取消排版';
            $('pdBlank').querySelector('p').textContent='点击“完整编译”可以继续。';
        }
        this.inspector.endProgress();
    }
    ready() {
        const {verified,engine,pages,layout}=this.paper;
        this.status(verified?'ready':'dirty',verified?engine+' · '+pages.length+' 页 · 已完整编译':
            (layout.build.prefix?'复用前 '+layout.build.prefix+' 页':'增量预览')+' · 待完整校验');
    }
    async build({full=false,reuse=null}={}) {
        if (this.signal.aborted || this.input.composing) return false;
        this.cancel();
        const project=this.project(),revision=this.model.revision;
        const ac=new AbortController(),signal=ac.signal;
        const task=this.task={ac,type:'build'};
        const base=!full && this.full;
        this.status('busy',base?'正在增量排版…':this.fresh?'正在完整校验…':'正在完整编译…');
        try {
            let result;
            if (reuse) result=await this.client.existing(reuse,signal).catch(()=>null);
            signal.throwIfAborted();
            if (!result) result=await this.client.compile(project,this.mainPath,{baseJob:base?.job,signal});
            signal.throwIfAborted();
            this.status('busy','正在更新页面…');
            const next=await openPaper(result,{project,mainPath:this.mainPath,revision,base,signal,cache:this.cache,
                onProgress:(page,total)=>{if (!signal.aborted) this.status('busy','正在定位第 '+page+' / '+total+' 页');}});
            try {await this.inspector.release(signal);}
            catch (problem) {next.dispose();throw problem;}
            if (signal.aborted || this.model.revision!==revision || this.model!==this.app.model || this.signal.aborted) {
                next.dispose();return false;
            }
            this.install(next);
            if (!next.verified && this.auto) this.queue(1450,true);
            return next.verified;
        } catch (error) {
            if (signal.aborted || this.signal.aborted || revision!==this.model.revision) return false;
            if (base && !['COMPILER_BUSY','INVALID_TOKEN'].includes(error.code)) {
                this.status('busy','改用完整编译…');this.queue(0,true);return false;
            }
            this.error=error.message;
            this.log=error.log||'';
            this.status('error','编译失败 · 查看排版');
            if (!this.paper) {
                $('pdBlank').querySelector('strong').textContent='暂时无法排版';
                $('pdBlank').querySelector('p').textContent=error.message;
            }
            if (this.tab!=='Source' && !this.input.active) this.showTab('Report');
            else this.notice(error.message+' · 详见排版面板');
            if (this.tab==='Report') this.inspector.report();
            return false;
        } finally {
            if (this.task===task) {this.task=null;this.tools();}
        }
    }
    install(next) {
        const previous=this.paper,full=this.full;
        const selection=this.input.selection();
        const target=this.pending;
        const selected=this.selected;
        const preserve=this.tab==='Edit' && !target && previous?.revision===next.revision;
        const inspector=preserve?this.inspector.saveFields():null;
        const priorBox=this.input.anchor || pageFor(previous,selected)?.[0];
        const snap=this.view.capture(priorBox);
        this.paper=next;this.pending=null;this.error=null;this.log=next.log;
        this.dirtyIndex=null;this.dirtyRevision=null;
        if (!next.verified) this.lastDraft={...next.layout.build,revision:next.revision};
        if (next.verified) {
            this.full=next;
            this.snapshots=remember(this.snapshots,makeSnapshot(next,this.lastTitle));
        }
        const original=next.index.byId.get(selected?.id);
        const same=!target && original && (previous?.revision===next.revision ||
            (selection && isRun(original) && original.start<=selection.start && original.end>=selection.end));
        const node=same?original:next.index.find(target?.path||selection?.path||selected?.path,target?.start??selection?.start??selected?.start??0);
        const anchor=locateRange(next,node,target||selection)?.anchor;
        this.view.install(next,snap,anchor);
        if (previous && previous!==full && previous!==next) previous.dispose();
        if (next.verified && full && full!==next) full.dispose();
        const c=next.maps.coverage;
        $('pdCoverage').textContent=c.mapped+' / '+c.eligible+' 处已定位'+(next.limited?' · 部分映射':'');
        $('pdCoverage').title=c.glyphs+' 个字形 · '+next.layout.count+' 条 SyncTeX 记录';
        if (this.input.active && this.input.refresh(next,selection)) {
            this.inspector.origin();
        } else {
            if (this.input.active) this.input.closeText();
            this.selected=node||null;
            if (target?.locate) this.locate(target);
            else if (target?.side==='text' && isRun(node) && anchor) {
                const run=new RunBuffer(next.index.files.get(node.path),node.start,node.end);
                this.choose(node,{at:run.visible(target.start),end:run.visible(target.end),open:false});
                if (target.end>node.end) {
                    const last=next.index.find(target.path,target.end-1);
                    const span=joinRuns(next.index,next.maps,node,last);
                    if (span) {
                        const from=span.buffer.visible(target.start),to=span.buffer.visible(target.end);
                        this.input.expand(span,target.backward?to:from,target.backward?from:to);
                    }
                }
                this.input.draw(true);
            } else if (target?.side==='object' && node && this.tab!=='Source') {
                this.draw();
                if (anchor) this.view.go(anchor.page,anchor);
            } else this.draw();
        }
        if (this.tab==='Edit') {
            this.inspector.edit();
            if (inspector && this.selected?.id===selected?.id) this.inspector.restoreFields(inspector);
        }
        if (this.tab==='Report') this.inspector.report();
        this.ready();this.location();
    }
    async export() {
        if (this.exporting) return;
        this.input.finishComposition();
        this.exporting=true;this.tools();
        try {
            if (!this.fresh || !this.paper.verified) await this.build({full:true});
            if (this.fresh && this.paper.verified && !this.signal.aborted)
                saveBlob(this.paper.blob,this.mainPath.split('/').at(-1).replace(/\.[^.]+$/,'')+'.pdf');
        } finally {this.exporting=false;this.tools();}
    }
    zip() {
        const entries=this.app.exportEntries();
        const data=globalThis.ProjectArchive.writeZip(entries,{comment:this.app.exportComment(entries)});
        saveBlob(new Blob([data],{type:'application/zip'}),(this.model.name||'project').replace(/[\\/:*?"<>|]/g,'_')+'.zip');
    }
    revert(snapshot) {
        this.commit(restoreChanges(this.project(),snapshot.project),'恢复快照',{beforeSelection:this.input.current});
    }
    discardTrial() {
        this.trial?.paper?.dispose();
        this.trial=null;
    }
    async search(image,settings) {
        if (!this.fresh || !this.paper.verified || this.index.byId.get(image.id)!==image) throw new Error('请先完整编译当前文档');
        this.cancel();this.discardTrial();
        const base=this.paper,ac=new AbortController(),signal=ac.signal;
        const task=this.task={ac,type:'trial'};
        this.status('busy','正在试排…');
        try {
            const trial=await optimize(base,image,settings,
                (p,signal)=>this.client.compile(p,this.mainPath,{interactive:false,signal}),
                (option,i,n)=>this.inspector.progress(option,i,n),signal);
            if (trial.chosen) {
                trial.paper=await openPaper(trial.output,{project:trial.project,mainPath:this.mainPath,
                    revision:base.revision,signal,cache:new Map()});
            }
            if (signal.aborted || this.signal.aborted || !this.fresh || this.paper!==base) {
                trial.paper?.dispose();return;
            }
            this.trial={...trial,base,image};
            this.showTab('Report');
        } catch (error) {
            if (!signal.aborted) this.notice('试排中止，'+error.message);
        } finally {
            if (this.task===task) {this.task=null;this.inspector.endProgress();this.ready();}
        }
    }
    acceptTrial() {
        const t=this.trial;
        if (!t?.chosen || this.paper!==t.base || !this.fresh || !t.paper?.verified) throw new Error('文档已变化，请重新试排');
        this.trial=null;
        const tx=this.commit([t.chosen.change],'应用试排 · '+t.chosen.name,
            {revision:t.base.revision,afterSelection:sourceAnchor(t.image)});
        this.cancel();
        if (!tx || JSON.stringify(this.project().files)!==JSON.stringify(t.project.files)) {
            t.paper.dispose();this.queue(0,true);return;
        }
        t.paper.revision=this.model.revision;
        this.install(t.paper);
        this.notice('试排已应用，可用 Ctrl + Z 撤销');
    }
    dispose() {
        if (this.signal.aborted) return;
        this.cancel();this.life.abort();this.discardTrial();
        clearTimeout(this.saveTimer);clearTimeout(this.noticeTimer);
        if (this.paper!==this.full) this.paper?.dispose();
        this.full?.dispose();
        this.cache.clear();
    }
    exit(sel) {
        this.input.finishComposition();this.save();
        this.dispose();
        $('pdfDesk').hidden=true;
        this.app.pdfStudio=null;
        this.app.show();
        this.app.pdfActive=false;
        this.app.onChange();
        if (sel) this.app.jumpToSource(sel.path,sel.start,sel.end-sel.start);
        else $('modePdf').focus();
    }
}

export function startStudio(app,controller,request) {
    if (app.pdfActive) return;
    app.pdfActive=true;
    $('pdfDesk').hidden=false;
    try {
        app.pdfStudio=new PDFStudio(app,controller,request);
        app.pdfStudio.init(request);
    } catch (error) {
        app.pdfStudio?.dispose();
        app.pdfActive=false;
        $('pdfDesk').hidden=true;
        throw error;
    }
}
