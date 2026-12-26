import {decodeRun,escapeText,newlineOf} from './syntax.mjs';
import {fractionText,tableChanges} from './structures.mjs';

export function patch(path,source,start,end,replacement) {
    if (!Number.isSafeInteger(start) || start<0 || !Number.isSafeInteger(end) || end<start || end>source.length)
        throw new Error('找不到原始源码区间');
    return {path,start,end,original:source.slice(start,end),replacement};
}
function insidePair(text,pos) {
    return pos>0 && (/[\udc00-\udfff]/.test(text[pos]||'') ||
        (text[pos-1]==='\r' && text[pos]==='\n'));
}
// Replacing "2" in \LaTeX2 by a letter must not create a different
// command. An even number of backslashes (e.g. a line break) is literal.
function delimiter(text,at,next) {
    if (!/^[\p{L}@*\[\s]/u.test(next)) return '';
    let left=at;
    while (left && /[a-zA-Z@]/.test(text[left-1])) left--;
    if (left===at) return '';
    let slashes=0;
    while (left && text[left-1]==='\\') {slashes++;left--;}
    return slashes%2?'{}':'';
}
export function minimalChange(before,after,hint=null) {
    let start=0,end=before.length,stop=after.length;
    // If the user deleted the first of two identical strings, keep the second
    // one even if the first has a different LaTeX representation.
    if (hint && Number.isInteger(hint.start) && Number.isInteger(hint.end) && hint.start>=0 && hint.start<=hint.end && hint.end<=end) {
        const delta=before.length-after.length;
        let a=hint.start,b=hint.end;
        if (a===b && delta>0) {
            if (/Backward/.test(hint.type)) a-=delta;
            else b+=delta;
        }
        if (a>=0 && b<=end && b-delta>=a && after.startsWith(before.slice(0,a)) && after.endsWith(before.slice(b))
            && !insidePair(before,a) && !insidePair(before,b) && !insidePair(after,a) && !insidePair(after,b-delta)) {
            return {start:a,end:b,value:after.slice(a,b-delta)};
        }
    }
    while (start<end && start<stop && before[start]===after[start]) start++;
    if (insidePair(before,start) || insidePair(after,start)) start--;
    while (end>start && stop>start && before[end-1]===after[stop-1]) {end--;stop--;}
    if (insidePair(before,end) || insidePair(after,stop)) {end++;stop++;}
    return {start,end,value:after.slice(start,stop)};
}
export function sourceRun(text) {
    const offsets=[0];
    let value='';
    for(let i=0;i<text.length;) {
        const c=text[i++];
        if (c==='\r' && text[i]==='\n') i++;
        value+=c==='\r'?'\n':c;
        offsets.push(i);
    }
    return {value,offsets};
}

export class RunBuffer {
    constructor(file,start=0,end=file.text.length,source=false) {
        this.path=file.path;
        this.source=source;
        this.newline=newlineOf(file.text);
        const run=source ? sourceRun(file.text.slice(start,end)) : decodeRun(file.text,start,end);
        this.value=run.value;
        this.offsets=source && start ? run.offsets.map(o=>o+start) : run.offsets;
    }
    get start(){return this.offsets[0];}
    get end(){return this.offsets.at(-1);}
    visible(offset) {
        let a=0,b=this.offsets.length-1;
        while (a<b) {
            const m=(a+b)>>>1;
            if (this.offsets[m]<offset) a=m+1; else b=m;
        }
        return a;
    }
    change(text,value,hint) {
        if (this.value===value) return null;
        const diff=minimalChange(this.value,value,hint);
        let encoded='';
        const mid=[];
        const start=this.offsets[diff.start],end=this.offsets[diff.end];
        for(let i=0;i<diff.value.length;i++) {
            const c=diff.value[i];
            encoded+=this.source ? (c==='\n'?this.newline:c) : escapeText(c,this.newline);
            mid.push(start+encoded.length);
        }
        const guard=this.source || diff.start?'':delimiter(text,start,encoded||text.slice(end,end+2));
        encoded=guard+encoded;
        const change=patch(this.path,text,start,end,encoded);
        const delta=encoded.length-(end-start);
        // Leave the old buffer intact until the model accepts every patch.
        const prefix=this.offsets.slice(0,diff.start+1);
        if (guard) {
            prefix[0]+=guard.length;
            for (let i=0;i<mid.length;i++) mid[i]+=guard.length;
        }
        const next=Object.assign(Object.create(RunBuffer.prototype),this,{
            value,offsets:prefix.concat(mid,this.offsets.slice(diff.end+1).map(p=>p+delta))
        });
        return {change,next};
    }
}

export function unwrapStyle(path,text,style) {
    const value=text.slice(style.a,style.b);
    const guard=delimiter(text,style.start,value||text.slice(style.end,style.end+2));
    return patch(path,text,style.start,style.end,guard+value);
}
export function formatRun(text,buffer,start,end,name,styles=[]) {
    if (!['textit','textbf','underline','emph','texttt'].includes(name)) throw new Error('不支持该格式');
    if (start===end) throw new Error('请先选中一段文字');
    const a=buffer.offsets[start], b=buffer.offsets[end];
    const style=styles.findLast(entry=>entry.name===name && entry.a<=a && entry.b>=b);
    if (style) {
        if (style.a===a && style.b===b) return unwrapStyle(buffer.path,text,style);
        // Split only a transparent wrapper around this literal run. Splitting
        // an outer command through another group's braces changes its meaning.
        if (style.a!==buffer.start || style.b!==buffer.end || /[\r\n%]/.test(text.slice(style.start,style.a)))
            throw new Error('嵌套格式需要完整选中，或在源码中调整');
        const value=text.slice(a,b),first=a===style.a,last=b===style.b;
        const left=first?delimiter(text,style.start,value):'}';
        const right=last?'':text.slice(style.start,style.a);
        return {...patch(buffer.path,text,first?style.start:a,last?style.end:b,left+value+right),selectionOffset:left.length};
    }
    return patch(buffer.path,text,a,b,'\\'+name+'{'+text.slice(a,b)+'}');
}
export function formulaPatch(index,node,value) {
    if (node?.kind!=='math' || index.byId.get(node.id)!==node) throw new Error('公式已变化，请重新选择');
    const file=index.files.get(node.path);
    // Native textareas use LF. Diff the visible form, then map only the
    // changed range to the original bytes, even in a mixed CRLF/LF formula.
    const run=new RunBuffer(file,node.a,node.b,true);
    return run.change(file.text,value.replace(/\r\n?/g,'\n'))?.change||null;
}
export function nodePatch(index,node,value,start=node.a,end=node.b) {
    const file=index.files.get(node.path);
    if (!file || index.byId.get(node.id)!==node) throw new Error('选区已过期，请重新定位');
    return patch(node.path,file.text,start,end,value);
}
export function changeWidth(index,node,fraction) {
    const {width,canInsert,file}=node.image;
    if (width) return nodePatch(index,node,fractionText(fraction,index.files.get(node.path).text.slice(width.a,width.b)),width.a,width.b);
    if (canInsert) return nodePatch(index,node,'[width='+fractionText(fraction)+'\\linewidth]',file.start,file.start);
    throw new Error('图片使用了组合尺寸或变换，请在源码中调整');
}
const levels=['part','chapter','section','subsection','subsubsection','paragraph','subparagraph'];
export function changeHeading(index,node,level) {
    const current=node.headingCommand;
    if (!levels.includes(level)||!current||!levels.includes(current.name)) throw new Error('该标题不支持切换层级');
    return nodePatch(index,node,'\\'+level,current.start,current.end);
}
export function changePlacement(index,node,value) {
    if (!/^(?:!?[htbp]+!?|H|)$/.test(value)) throw new Error('无效的浮动位置');
    const p=node.placement;
    if (p && value) return nodePatch(index,node,value,p.a,p.b);
    return nodePatch(index,node,value?'['+value+']':'',p?.start??node.openEnd,p?.end??node.openEnd);
}
export function editMacro(index,node,value,shared) {
    if (index.byId.get(node.id)!==node) throw new Error('宏调用已过期，请重新选择');
    if (node.kind==='argument' && node.parameter && !shared) {
        if (!value || /[\r\n]/.test(value)) throw new Error('宏参数需要非空的单行文字');
        const file=index.files.get(node.path);
        const buffer=new RunBuffer(file,node.parameter.a,node.parameter.b);
        return buffer.change(file.text,value)?.change || null;
    }
    if (node.kind!=='macro' || !node.definition?.simple) throw new Error('请检查宏定义');
    if (/[\r\n]/.test(value)) throw new Error('简单宏只支持单行文本');
    if (!value.length) throw new Error('请输入非空的宏值');
    const definition=node.definition;
    if (shared) {
        const file=index.files.get(definition.path);
        const buffer=new RunBuffer(file,definition.relation.a,definition.relation.b);
        return buffer.change(file.text,value)?.change || null;
    }
    // An unbraced control word consumes following spaces. Preserve this rule
    // even when the selected occurrence becomes literal text.
    const source=index.files.get(node.path).text;
    const suffix=node.bare && /[ \t\r\n]/.test(source[node.end]||'')?'\\ignorespaces':'';
    return nodePatch(index,node,'{'+node.open+escapeText(value)+node.close+'}'+suffix,node.start,node.end);
}
const KEY=/^[^\s,\\{}\[\]%#$&^~\u0000-\u001f]+$/u;
export function changeReference(index,node,keys) {
    const values=keys.split(',').map(s=>s.trim());
    if (!['reference','citation'].includes(node.kind) || values.some(s=>!KEY.test(s))) throw new Error('引用键无效');
    if (values.length>1 && node.kind==='reference' && !/^(?:cref|cpageref)$/i.test(node.name)) throw new Error('此命令只支持一个引用键');
    const original=index.files.get(node.path).text.slice(node.start,node.end);
    if (globalThis.VisualReferences?.rewrite) {
        const next=globalThis.VisualReferences.rewrite(original,{keys:values});
        const diff=minimalChange(original,next);
        return nodePatch(index,node,diff.value,node.start+diff.start,node.start+diff.end);
    }
    return nodePatch(index,node,values.join(', '));
}
export function renameLabel(index,from,to) {
    if (!KEY.test(to) || !KEY.test(from)) throw new Error('标签键不能包含空格、逗号或 LaTeX 控制字符');
    const labels=index.nodes.filter(n=>n.kind==='label');
    if (labels.filter(n=>n.keys.some(k=>k.key===from)).length!==1) throw new Error('标签不存在或有重名，请先定位唯一的定义');
    if (from===to) return [];
    if (labels.some(n=>n.keys.some(k=>k.key===to))) throw new Error('已有同名标签');
    const changes=[];
    for (const n of index.nodes) if (n.kind==='reference' || n.kind==='label') {
        for (const key of n.keys) if (key.key===from) changes.push(nodePatch(index,n,to,key.start,key.end));
    }
    return changes;
}
export function editGrid(index,node,operation,row,col) {
    const text=index.files.get(node.path).text;
    return tableChanges(text,node.grid,operation,row,col).map(edit=>nodePatch(index,node,edit.replacement,edit.start,edit.end));
}
export function movePoint(index,node,point,x,y) {
    const p=node.points[point];
    if (!p) throw new Error('无法读取 TikZ 坐标');
    return [[p.x,x],[p.y,y]].flatMap(([coord,value])=>{
        if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(value) || !Number.isFinite(+value) || Math.abs(+value)>10000)
            throw new Error('坐标必须为有效数字');
        return value===coord.value ? []:[nodePatch(index,node,value,coord.start,coord.end)];
    });
}

export function trialProject(project,changes) {
    const copy=globalThis.ProjectModel.deserialize(project);
    copy.applyEdits(changes,{revision:copy.revision});
    return JSON.parse(copy.serialize());
}
