// A multi-style selection is a concatenation of editable slices. Formatting
// syntax stays in the gaps. The UI cannot replace half of a command or brace.
import {isRun} from './index.mjs';
import {RunBuffer,minimalChange,patch,formatRun} from './edits.mjs';

const plainStyle=/^(?:textbf|textit|textsf|texttt|textrm|textnormal|textsc|emph|underline)$/;
const paragraph=/\n[\t ]*\n/;
const normalize=text=>text.replace(/\r\n?/g,'\n');
function between(file,left,right,allowParagraphs) {
    if (!isRun(left) || !isRun(right) || left.path!==right.path || left.end>right.start ||
        left.kind!==right.kind || left.table!==right.table || left.row!==right.row || left.col!==right.col ||
        left.parent!==right.parent || left.container!==right.container || left.hidden || right.hidden) return null;
    const syntax=[];
    for (const s of left.styles||[]) if (s.b>=left.end && s.end<=right.start) {
        if (!plainStyle.test(s.name) || file.text.slice(s.b,s.end)!=='}') return null;
        syntax.push([s.b,s.end]);
    }
    for (const s of right.styles||[]) if (s.start>=left.end && s.a<=right.start) {
        const prefix=file.text.slice(s.start,s.a);
        if (!plainStyle.test(s.name) || !/^\\[a-zA-Z]+[ \t\r\n]*\{$/.test(prefix) || paragraph.test(normalize(prefix))) return null;
        syntax.push([s.start,s.a]);
    }
    let start=left.end;
    const spaces=[];
    for (const [end,next] of [...syntax.sort((a,b)=>a[0]-b[0]),[right.start,right.start]]) {
        if (end<start) return null;
        const raw=file.text.slice(start,end);
        if (raw && !/^[\t \r\n]+$/.test(raw)) return null;
        if (raw) {
            const hard=paragraph.test(normalize(raw));
            if (hard && (!allowParagraphs || left.kind!=='text' || syntax.length)) return null;
            const buffer=new RunBuffer(file,start,end);
            if (hard) buffer.value='\n';
            spaces.push({buffer,gap:true});
        }
        start=next;
    }
    return spaces;
}
function shifted(buffer,delta) {
    if (!delta) return buffer;
    return Object.assign(Object.create(RunBuffer.prototype),buffer,{offsets:buffer.offsets.map(p=>p+delta)});
}
export class SpanBuffer {
    constructor(pieces) {
        this.pieces=[];
        this.path=pieces[0].buffer.path;
        this.value='';
        this.offsets=[];
        for (const part of pieces) {
            const {buffer}=part;
            const from=this.value.length;
            this.value+=buffer.value;
            this.pieces.push({...part,from,to:this.value.length});
            if (buffer.value.length) {
                this.offsets.length=from;
                for (const offset of buffer.offsets) this.offsets.push(offset);
            }
        }
        if (!this.offsets.length) this.offsets=[pieces[0].buffer.start];
    }
    get start() {return this.pieces[0].buffer.start;}
    get end() {return this.pieces.at(-1).buffer.end;}
    visible(pos) {
        for (const p of this.pieces) if (pos<=p.buffer.end) return p.from+p.buffer.visible(pos);
        return this.value.length;
    }
    raw(pos,left=false) {
        if (left && pos>0) {
            const p=this.pieces.find(p=>p.from<pos&&pos<=p.to);
            if (p) return p.buffer.offsets[pos-p.from];
        }
        return this.offsets[pos];
    }
    change(text,value,hint) {
        if (this.value===value) return null;
        const diff=minimalChange(this.value,value,hint);
        const pieces=[],edits=[];
        let delta=0,inserted=false;
        const insertion=diff.start===diff.end;
        for (const p of this.pieces) {
            let buffer=p.buffer;
            const incoming=delta;
            const a=Math.max(diff.start,p.from),b=Math.min(p.to,diff.end);
            if (a<b || (insertion&&!inserted&&a===b&&(b<p.to || b===this.value.length))) {
                const left=a-p.from,right=b-p.from;
                const add=inserted?'':diff.value;
                const target=buffer.value.slice(0,left)+add+buffer.value.slice(right);
                const change=buffer.change(text,target,{start:left,end:right});
                if (change) {
                    const item=change.change;
                    edits.push(item);
                    delta+=item.replacement.length-item.original.length;
                    buffer=change.next;
                }
                inserted=true;
            }
            pieces.push({...p,buffer:shifted(buffer,incoming)});
        }
        const next=new SpanBuffer(pieces);
        if (next.value!==value) throw new Error('无法安全替换跨格式内容，请在源码中编辑');
        return {changes:edits,next};
    }
    format(text,start,end,name) {
        if (start===end) throw new Error('请先选中文字');
        const edits=[];
        const selected=this.pieces.filter(p=>!p.gap && start<p.to && end>p.from && p.buffer.value);
        const styled=p=>p.node.styles?.find(s=>s.name===name);
        if (selected.length && selected.every(styled)) {
            const removed=new Set();
            for (const p of selected) {
                const s=styled(p);
                if (removed.has(s.start)) continue;
                if (this.raw(start)>s.a || this.raw(end,true)<s.b) throw new Error('请完整选中需要取消格式的内容');
                edits.push(patch(this.path,text,s.start,s.end,text.slice(s.a,s.b)));
                removed.add(s.start);
            }
        } else {
            for (const p of selected) if (!styled(p))
                edits.push(formatRun(text,p.buffer,Math.max(0,start-p.from),Math.min(p.buffer.value.length,end-p.from),name));
        }
        return edits;
    }
}
function span(index,maps,nodes,allowParagraphs) {
    const file=index.files.get(nodes[0].path);
    const pieces=[],boxes=[];
    let offset=0;
    for (const [i,node] of nodes.entries()) {
        const source=maps.byId.get(node.id);
        if (!source?.length || !isRun(node)) return null;
        if (i) {
            const gap=between(file,nodes[i-1],node,allowParagraphs);
            if (!gap) return null;
            for (const p of gap) {pieces.push(p);offset+=p.buffer.value.length;}
        }
        const buffer=new RunBuffer(file,node.start,node.end);
        pieces.push({buffer,node});
        for (const b of source) {
            boxes.push({...b,from:b.from+offset,to:b.to+offset,
                points:b.points.map(p=>({...p,a:p.a+offset,b:p.b+offset}))});
        }
        offset+=buffer.value.length;
        if (offset>100000) return null;
    }
    return {nodes,buffer:new SpanBuffer(pieces),boxes};
}

export function joinRuns(index,maps,first,last) {
    if (!first || !last || first.path!==last.path) return null;
    const list=index.byPath.get(first.path);
    const a=list.indexOf(first),b=list.indexOf(last);
    if (a<0 || b<0 || a===b || Math.abs(b-a)>150) return null;
    return span(index,maps,list.slice(Math.min(a,b),Math.max(a,b)+1),true);
}
export function paragraphSpan(index,maps,node) {
    const list=index.byPath.get(node.path);
    let a=list.indexOf(node),b=a;
    if (a<0) return null;
    const file=index.files.get(node.path);
    const safe=(l,r)=>maps.byId.has(l.id)&&maps.byId.has(r.id)&&between(file,l,r,false);
    while(a>0 && b-a<150 && safe(list[a-1],list[a])) a--;
    while(b+1<list.length && b-a<150 && safe(list[b],list[b+1])) b++;
    return a===b?null:span(index,maps,list.slice(a,b+1),false);
}
export function mergeParagraphs(index,current,backward) {
    if (current?.kind!=='text') return null;
    const list=index.byPath.get(current.path),i=list.indexOf(current);
    if (i<0) return null;
    const left=backward?list[i-1]:current,right=backward?current:list[i+1];
    if (left?.kind!=='text'||right?.kind!=='text'||left.parent!==right.parent) return null;
    const file=index.files.get(current.path),gap=file.text.slice(left.end,right.start);
    if (!/^[\r\n\t ]+$/.test(gap)||!paragraph.test(normalize(gap))) return null;
    return patch(file.path,file.text,left.end,right.start,'');
}
