import {RunBuffer,formatRun,patch} from './edits.mjs';
import {isRun} from './index.mjs';
import {caretAt} from './alignment.mjs';
import {rowAt,cursorX} from './reflow.mjs';
import {draftLayout} from './flow.mjs';
import {linesOf,lineAt} from './syntax.mjs';
import {joinRuns,paragraphSpan,mergeParagraphs} from './spans.mjs';
import {$} from './view.mjs';

const meta=(field,buffer,side)=>({
    path:buffer.path,start:buffer.offsets[field.selectionStart],
    end:buffer.raw?.(field.selectionEnd,field.selectionStart!==field.selectionEnd)??buffer.offsets[field.selectionEnd],
    backward:field.selectionDirection==='backward',side
});
const activeEnd=field=>field.selectionDirection==='backward'?field.selectionStart:field.selectionEnd;
function range(field,anchor,end) {
    field.setSelectionRange(Math.min(anchor,end),Math.max(anchor,end),end<anchor?'backward':'forward');
}
const noScroll={preventScroll:true};

export class EditingInput {
    constructor(desk) {
        this.desk=desk;
        this.view=desk.view;
        this.field=$('pdInput');
        this.source=$('pdSourceText');
        this.serial=0;
        this.field.hidden=true;
        this.field.value='';
        this.source.value='';
        const {signal}=desk;
        for (const field of [this.field,this.source]) {
            const text=field===this.field;
            const context=()=>text?this.active:this.raw;
            const listen=(type,fn)=>field.addEventListener(type,fn,{signal});
            listen('compositionstart',()=>{
                this.composing=field;
                this.hint={start:field.selectionStart,end:field.selectionEnd};
                desk.beginComposition();
            });
            listen('compositionend',()=>this.finishComposition(field));
            listen('beforeinput',e=>{
                if (e.isComposing || this.composing) return;
                if (/^history(?:Undo|Redo)$/.test(e.inputType)) {
                    e.preventDefault();desk.history(e.inputType.slice(7).toLowerCase());return;
                }
                if (text && this.active?.node.kind!=='text' && /^(insertParagraph|insertLineBreak)$/.test(e.inputType)) {
                    e.preventDefault();desk.notice('标题、图题与表格单元内请保持单段');return;
                }
                this.hint={start:field.selectionStart,end:field.selectionEnd,type:e.inputType};
            });
            listen('input',e=>{
                if (this.composing||e.isComposing) {
                    if (text) this.draw(true);
                    return;
                }
                this.write(field);
            });
            listen('select',()=>{
                if (!context()) return;
                if (text) this.draw();
                else this.sourcePosition();
            });
            listen('selectionchange',()=>{
                if (!context() || this.composing) return;
                if (text) this.draw(document.activeElement===field && this.dragStart==null);
                else this.sourcePosition();
            });
            if (text) {
                listen('keydown',e=>this.move(e));
                listen('focus',()=>this.draw());
                listen('blur',()=>this.draw());
            } else {
                listen('keydown',e=>{
                    if (e.key==='Tab' && !e.isComposing && this.raw) {
                        e.preventDefault();
                        this.hint={start:field.selectionStart,end:field.selectionEnd};
                        field.setRangeText('  ',field.selectionStart,field.selectionEnd,'end');
                        this.write(field);
                    }
                });
            }
        }
        $('pdSourceFile').addEventListener('change',e=>this.openSource(e.target.value),{signal});
        $('pdLocate').addEventListener('click',()=>desk.locate(this.sourceSelection()),{signal});
        $('pdGoSource').addEventListener('click',()=>desk.exit(this.sourceSelection()),{signal});
    }
    get anchor() {
        const a=this.active;
        return a?rowAt(a.rows||a.boxes,activeEnd(this.field)):null;
    }
    selection() {
        return this.active?meta(this.field,this.active.buffer,'text'):null;
    }
    sourceSelection() {
        return this.raw?meta(this.source,this.raw.buffer,'source'):null;
    }
    get current() {
        return this.desk.tab==='Source'?this.sourceSelection():this.selection();
    }
    sourcePosition() {
        if (!this.raw) return;
        const sel=this.sourceSelection();
        const line=lineAt(this.raw.lines,sel.start);
        $('pdSourcePos').textContent='第 '+line+' 行 · 第 '+(sel.start-this.raw.lines[line-1]+1)+' 列';
    }
    openSource(path,start=0,end=start,focus=true) {
        const file=this.desk.model.get(path);
        if (!file || file.kind!=='text') return;
        this.closeText();
        const buffer=new RunBuffer(file,0,file.text.length,true);
        this.raw={buffer,lines:linesOf(file.text),revision:this.desk.model.revision,group:'source:'+ ++this.serial};
        $('pdSourceFile').value=path;
        this.source.value=buffer.value;
        if (focus) this.source.focus(noScroll);
        this.source.setSelectionRange(buffer.visible(start),buffer.visible(end));
        this.sourcePosition();
        // A textarea wraps long source lines. A hidden mirror computes where the
        // requested span actually lands without changing any original newlines.
        const input=this.source;
        if (input.clientHeight) {
            const mirror=document.createElement('div');
            const copy=getComputedStyle(input);
            Object.assign(mirror.style,{position:'fixed',visibility:'hidden',top:'0',left:'0',whiteSpace:'pre-wrap',
                overflowWrap:'anywhere',font:copy.font,tabSize:copy.tabSize,padding:copy.padding,
                width:input.clientWidth+'px',lineHeight:copy.lineHeight,boxSizing:'border-box'});
            mirror.textContent=input.value.slice(0,input.selectionStart);
            const target=document.createElement('span');
            target.textContent='|';
            mirror.append(target);
            document.body.append(mirror);
            input.scrollTop=Math.max(0,target.offsetTop-input.clientHeight*0.34);
            mirror.remove();
        }
    }
    finishComposition(field=this.composing) {
        if (!field || this.composing!==field) return;
        this.composing=null;
        this.write(field);
        this.desk.endComposition();
    }
    write(field) {
        const text=field===this.field;
        const editing=text?this.active:this.raw;
        const hint=this.hint;
        this.hint=null;
        if (!editing) return;
        const {buffer,revision,group}=editing;
        const file=this.desk.model.get(buffer.path);
        try {
            if (!file || this.desk.model.revision!==revision) throw new Error('源码已变化，请重新选择');
            if (text && editing.node.kind!=='text' && /\n/.test(field.value)) throw new Error('该选区不支持多段输入，请在源码中修改');
            const result=buffer.change(file.text,field.value,hint);
            if (!result) {if (text) this.draw();return;}
            const {next}=result;
            const edits=result.changes||[result.change];
            const change=edits[0];
            if (!change) return;
            const side=text?'text':'source';
            const beforeSelection={path:buffer.path,start:buffer.offsets[hint?.start]??change.start,
                end:buffer.offsets[hint?.end]??change.end,side};
            const afterSelection=meta(field,next,side);
            this.desk.commit(edits,text?'编辑文字':'编辑源码',{group,beforeSelection,afterSelection,typing:true,revision});
            editing.buffer=next;
            editing.modified=true;
            editing.revision=this.desk.model.revision;
            if (text) {
                this.draw(true);
                this.desk.inspector.origin();
            } else {
                editing.lines=linesOf(this.desk.model.get(buffer.path).text);
                this.sourcePosition();
            }
        } catch (error) {
            field.value=buffer.value;
            field.setSelectionRange(hint?.start||0,hint?.end||0);
            if (text) this.draw();
            this.desk.notice(error.message);
        }
    }
    closeText() {
        this.finishComposition(this.field);
        this.active=null;
        this.field.hidden=true;
        this.field.value='';
        this.view.clear();
        this.desk.tools();
    }
    activate(node,boxes,offset,end=offset,focus=true) {
        if (!isRun(node) || !boxes?.length) return;
        const buffer=new RunBuffer(this.desk.model.get(node.path),node.start,node.end);
        this.active={buffer,boxes,node,revision:this.desk.model.revision,group:'direct:'+ ++this.serial};
        this.field.hidden=false;
        this.field.value=buffer.value;
        const start=offset??0;
        range(this.field,start,end??start);
        this.draw();
        if (focus) this.field.focus(noScroll);
        this.desk.tools();
    }
    expand(span,anchor,end) {
        if (!span || !this.active) return false;
        const field=this.field;
        Object.assign(this.active,{buffer:span.buffer,boxes:span.boxes,members:span.nodes,original:span.buffer.value});
        field.value=span.buffer.value;
        range(field,anchor,end);
        this.draw();
        this.desk.inspector.origin();
        return true;
    }
    refresh(paper,selection) {
        const active=this.active;
        if (!active || !selection || active.revision!==paper.revision) return false;
        const {start,end,path,backward}=selection;
        const current=paper.index.byId.get(active.node.id);
        if (active.members && start<end) {
            const first=paper.index.find(path,start),last=paper.index.find(path,end-1);
            const span=joinRuns(paper.index,paper.maps,first,last);
            if (span) {
                active.node=first;
                active.modified=false;active.virtual=false;
                this.desk.selected=first;
                return this.expand(span,span.buffer.visible(backward?end:start),span.buffer.visible(backward?start:end));
            }
        }
        const node=isRun(current)&&current.start<=start&&current.end>=end?current:paper.index.find(path,start);
        const boxes=paper.maps.byId.get(node?.id);
        if (!isRun(node) || !boxes?.length || start<node.start || start>node.end || end>node.end) {
            // There may be no glyph for an empty paragraph or trailing space.
            // Keep the native buffer only at a known whitespace insertion
            // point. Never paint unverified text over a finished PDF.
            if (active.boxes.some(b=>b.page>paper.pages.length)) return false;
            const field=this.field,at=field.selectionStart;
            const blank=!field.value.trim() || /\s/.test(field.value[at-1]||'') || /\s/.test(field.value[at]||'');
            if (start!==end || !blank || active.buffer.value!==field.value || active.buffer.path!==path ||
                start<active.buffer.start || end>active.buffer.end) {
                this.desk.notice('新排版中无法确认原选区，已保留源码。请重新定位');
                return false;
            }
            active.virtual=true;
            this.draw();
            return true;
        }
        const file=paper.index.files.get(path);
        const next=new RunBuffer(file,node.start,node.end);
        Object.assign(active,{boxes,node,buffer:next,virtual:false,members:null,original:null,modified:false});
        if (this.field.value!==next.value) this.field.value=next.value;
        this.field.setSelectionRange(next.visible(start),next.visible(end),backward?'backward':'forward');
        this.desk.selected=node;
        this.draw();
        return true;
    }
    draw(reveal=false) {
        const a=this.active,field=this.field;
        if (!a || this.desk.signal.aborted) return;
        const dirty=a.virtual || field.value!==(a.original??a.node.value);
        if (a.lastValue!==field.value || a.lastBoxes!==a.boxes || a.lastVirtual!==a.virtual) {
            const {rows:preview,flow}=dirty?draftLayout(field.value,a.boxes,this.desk.paper.maps,
                (c,b)=>this.view.measure(c,b)):{rows:a.boxes};
            a.flow=flow;
            a.rows=preview||a.boxes;
            if (!preview && !a.oversize) this.desk.notice('内容较长，完整文字将在编译后显示');
            a.oversize=!preview;
            a.lastBoxes=a.boxes;a.lastValue=field.value;a.lastVirtual=a.virtual;
        }
        const focus=document.activeElement===field;
        const rect=this.view.drawText({boxes:a.boxes,rows:a.rows,flow:a.flow,start:field.selectionStart,end:field.selectionEnd,
            caret:activeEnd(field),focus,composition:!!this.composing,preview:!this.desk.fresh || !!this.composing});
        if (reveal && focus && rect) this.view.go(rect.page,rect);
        this.desk.tools();
        this.desk.location();
    }
    pointer(phase,point,event) {
        if (phase==='end') {this.dragStart=null;this.dragOrigin=null;return;}
        const {box,x}=point;
        if (phase==='move') {
            if (this.dragStart==null || !this.active || point.page==null || !this.active.rows.length) return;
            const d=this.desk;
            if (box?.points && this.dragOrigin && d.fresh && !box.projected && box.id!==this.dragOrigin.node.id &&
                !this.active.members?.some(n=>n.id===box.id)) {
                const n=d.index.byId.get(box.id);
                const span=joinRuns(d.index,d.paper.maps,this.dragOrigin.node,n);
                if (span) {
                    const anchor=span.buffer.visible(this.dragOrigin.raw);
                    const target=span.boxes.find(b=>b.id===box.id && b.page===point.page && b.y===box.y);
                    if (target) {
                        this.dragStart=anchor;
                        this.expand(span,anchor,caretAt(target,x));
                        return;
                    }
                }
            }
            const rows=this.active.rows.filter(r=>r.page===point.page);
            if (!rows.length) return;
            const distance=b=>Math.abs(b.y-point.y)*10+Math.max(0,b.x-point.x,point.x-b.x-b.w);
            const line=rows.reduce((best,b)=>distance(b)<distance(best)?b:best);
            range(this.field,this.dragStart,caretAt(line,x));this.draw();return;
        }
        this.finishComposition();
        const at=box?.points?caretAt(box,x):null;
        if (box?.id && this.active && (box.projected || (this.active.node.id===box.id && this.active.node.path===box.path &&
            !this.active.members && !this.active.virtual && !this.active.oversize))) {
            this.dragStart=event.shiftKey?(this.field.selectionDirection==='backward'?this.field.selectionEnd:this.field.selectionStart):at;
            this.field.focus(noScroll);
            range(this.field,this.dragStart,at);
        } else {
            this.desk.pick(point,at);
            if (!box || !this.active || this.active.node.id!==box.id) return;
            this.dragStart=at;
        }
        this.dragOrigin={node:this.active.node,raw:this.active.buffer.offsets[this.dragStart]};
        const now=performance.now();
        const click=this.lastClick;
        const count=click && now-click.time<430 && box.id===click.id && Math.abs(click.x-x)<4?click.count+1:1;
        this.lastClick={time:now,count,x,id:box.id};
        if (count===2 && Intl.Segmenter) {
            const segment=new Intl.Segmenter(undefined,{granularity:'word'}).segment(this.field.value).containing(Math.min(at,this.field.value.length-1));
            if (segment) range(this.field,segment.index,segment.index+segment.segment.length);
        } else if (count>=3) this.field.select();
        this.draw();
    }
    move(e) {
        if (this.composing || e.isComposing || !this.active || e.altKey) return;
        const {field,active}=this;
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase()==='a' && this.desk.fresh) {
            const span=paragraphSpan(this.desk.index,this.desk.paper.maps,active.node);
            if (span) {
                e.preventDefault();this.expand(span,0,span.buffer.value.length);
            }
            return;
        }
        if (e.ctrlKey || e.metaKey) return;
        const pos=activeEnd(field),rows=active.rows;
        if (this.desk.fresh && !active.members && field.selectionStart===field.selectionEnd &&
            ((e.key==='Backspace' && pos===0)||(e.key==='Delete' && pos===field.value.length))) {
            const merge=mergeParagraphs(this.desk.index,active.node,e.key==='Backspace');
            if (merge) {
                e.preventDefault();
                this.desk.commit([merge],'合并段落',{beforeSelection:this.selection(),
                    afterSelection:{path:merge.path,start:merge.start,end:merge.start,side:'text'}});
                return;
            }
        }
        if ((e.key==='ArrowLeft' && pos===0 || e.key==='ArrowRight' && pos===field.value.length) &&
            field.selectionStart===field.selectionEnd && !e.shiftKey) {
            if (this.desk.adjacent(e.key==='ArrowLeft'?-1:1)) e.preventDefault();
            return;
        }
        if (!['Home','End','ArrowUp','ArrowDown'].includes(e.key)) return;
        const current=rowAt(rows,pos);
        if (!current) return;
        const next=rows[rows.indexOf(current)+(e.key==='ArrowDown'?1:-1)];
        const target=e.key==='Home'?current.from:e.key==='End'?current.to:next?caretAt(next,cursorX(current,pos)):null;
        if (target==null) {
            if (!e.shiftKey && this.desk.adjacent(e.key==='ArrowDown'?1:-1)) e.preventDefault();
            return;
        }
        e.preventDefault();
        const anchor=field.selectionDirection==='backward'?field.selectionEnd:field.selectionStart;
        range(field,e.shiftKey?anchor:target,target);
        this.draw(true);
    }
    format(name) {
        const a=this.active;
        if (!a || this.composing) return;
        const {buffer,node,revision}=a;
        const text=this.desk.model.get(buffer.path).text;
        const sel=this.selection();
        if (a.members) {
            if (a.modified || !this.desk.fresh) throw new Error('跨格式修改后请等待排版确认');
            const changes=buffer.format(text,this.field.selectionStart,this.field.selectionEnd,name);
            const first=changes[0];
            if (!first) return;
            const delta=first.replacement.startsWith('\\'+name+'{')?name.length+2:first.replacement.startsWith('{}')?2:0;
            const start=first.start+delta;
            this.desk.commit(changes,'设置跨格式选区',{revision,beforeSelection:sel,
                afterSelection:{path:sel.path,start,end:start,side:'text'}});
            return;
        }
        const styles=(node.styles||[]).map(style=>{
            const delta=buffer.end-node.end;
            return {...style,b:style.b+delta,end:style.end+delta};
        });
        const change=formatRun(text,buffer,this.field.selectionStart,this.field.selectionEnd,name,styles);
        const offset=change.selectionOffset??(change.start===sel.start?name.length+2:change.replacement.length-(sel.end-sel.start));
        const start=change.start+offset;
        this.desk.commit([change],'切换文字格式',{revision,beforeSelection:sel,
            afterSelection:{...sel,start,end:start+sel.end-sel.start}});
    }
    insert(replacement,title) {
        const a=this.active;
        if (!a) throw new Error('请先在 PDF 里定位文字光标');
        if (a.members) throw new Error('请先在单个格式范围内定位插入点');
        const sel=this.selection();
        const edit=patch(sel.path,this.desk.model.get(sel.path).text,sel.start,sel.end,replacement);
        this.desk.commit([edit],title,{revision:a.revision,beforeSelection:sel,
            afterSelection:{path:sel.path,start:sel.start,end:sel.start+replacement.length,side:'object'}});
    }
}
