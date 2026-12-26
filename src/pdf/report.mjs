import {minimalChange,patch,changeWidth,changePlacement,trialProject} from './edits.mjs';
import {linesOf,lineAt} from './syntax.mjs';

export function changesBetween(before,after) {
    const prior=new Map(before.files.map(f=>[f.path,f]));
    const result=[];
    for (const file of after.files) {
        const old=prior.get(file.path);
        if (file.kind!=='text' || old?.kind!=='text' || file.text===old.text) continue;
        const change=minimalChange(old.text,file.text);
        const original=old.text.slice(change.start,change.end);
        const line=lineAt(linesOf(old.text),change.start);
        result.push({path:file.path,line,original,replacement:change.value,start:change.start,end:change.end});
    }
    return result;
}
export function restoreChanges(current,snapshot) {
    const files=new Map(current.files.map(f=>[f.path,f.text]));
    return changesBetween(current,snapshot).map(d=>patch(d.path,files.get(d.path),d.start,d.end,d.replacement));
}
const warningKey=item=>item.type+' '+item.message.replace(/(?:on input line |at lines? )\d+(?:--\d+)?\.?/gi,'').trim();
function unmatched(items=[],reference=[]) {
    // Match exact messages first, then allow a warning to move lines. Each
    // baseline occurrence can cover only one occurrence in the candidate.
    function subtract(a,b,key) {
        const pool=new Map();
        for (const w of b) pool.set(key(w),(pool.get(key(w))||0)+1);
        return a.filter(w=>{
            const id=key(w),count=pool.get(id);
            if (!count) return true;
            pool.set(id,count-1);
            return false;
        });
    }
    const exact=w=>w.type+' '+w.message;
    return subtract(subtract(items,reference,exact),subtract(reference,items,exact),warningKey);
}
export function compare(before,after) {
    const old=before?.layout||{},next=after.layout;
    const added=unmatched(next.warnings,old.warnings);
    const removed=unmatched(old.warnings,next.warnings);
    const changedKeys=[];
    for (const [prop,kind] of [['labels','标签'],['bibliography','文献']]) {
        const a=new Map((old[prop]||[]).map(l=>[l.key,l]));
        const b=new Map((next[prop]||[]).map(l=>[l.key,l]));
        for (const key of new Set([...a.keys(),...b.keys()])) {
            const from=a.get(key),to=b.get(key);
            if (from?.number!==to?.number || from?.page!==to?.page || from?.duplicate!==to?.duplicate)
                changedKeys.push({key,kind,from,to});
        }
    }
    const changes=before?.project && after.project?changesBetween(before.project,after.project):[];
    return {changes,added,removed,changedKeys,before:summary(old),after:summary(next)};
}
export function summary(layout) {
    const counts=[];
    for (let i=1;i<=layout.pageCount;i++) {
        const rows=new Map();
        for (const [type,,line,x,y,w,h,d] of layout.pages?.[i]||[]) {
            if (type!=='(' || w<10 || h+d<3 || h+d>60) continue;
            const id=Math.round(y);
            rows.set(id,(rows.get(id)||0)+1);
        }
        counts.push(rows.size);
    }
    const pages=layout.pageCount||0, warnings=layout.warnings||[];
    // Count distinct baselines, not semantic paragraphs. A folio can contribute
    // a line. This estimate never decides whether a target page count was met.
    return {pages,lastRows:counts.at(-1)||0,counts,overflow:warnings.filter(w=>w.type==='overflow').length,
        unresolved:warnings.filter(w=>w.type==='reference').length,warnings:warnings.length};
}
export function makeSnapshot(paper,title='完整排版') {
    if (!paper.verified) throw new Error('快照需要完整排版');
    const {revision,project,layout}=paper;
    const data={labels:layout.labels,bibliography:layout.bibliography,pageCount:layout.pageCount,
        warnings:layout.warnings,build:layout.build};
    return {title,revision,project,layout:data,summary:summary(layout),time:Date.now()};
}
export function remember(snapshots,next) {
    if (snapshots[0]?.revision===next.revision) return snapshots;
    const kept=[];
    let bytes=0;
    for (const it of [next,...snapshots]) {
        bytes+=it.project.files.reduce((n,f)=>n+(f.text?.length||f.base64?.length||0)*2,0);
        if (kept.length && (bytes>28*1024*1024 || kept.length>=12)) break;
        kept.push(it);
    }
    return kept;
}
export function proposals(index,image,{minimum,tryPlacement=false,limit=16}) {
    limit=Number.isSafeInteger(limit)?Math.max(0,Math.min(limit,16)):16;
    const width=image.image.width;
    if (!width || !Number.isFinite(minimum) || minimum<0.02 || minimum>width.value)
        throw new Error('请选择有效的图片最小宽度');
    const result=[];
    const parent=index.byId.get(image.parent);
    if (tryPlacement && parent?.kind==='float') {
        for (const value of ['htbp','!htbp','tbp','ht']) if (value!==parent.placement?.value && result.length<limit)
            result.push({change:changePlacement(index,parent,value),name:'位置 ['+value+']',factor:width.value});
    }
    const start=Math.min(300,Math.ceil(width.value*100-1e-7)-1);
    const end=Math.ceil(minimum*100-1e-7);
    const slots=Math.max(0,limit-result.length);
    const length=Math.min(slots,Math.max(0,start-end+1));
    for (let i=0;i<length;i++) {
        const step=length<2?start:Math.round(start-(start-end)*(i/(length-1)));
        result.push({change:changeWidth(index,image,step/100),name:'图宽 '+step+'%',factor:step/100});
    }
    return result;
}

export async function optimize(base,image,settings,compile,onProgress,signal) {
    if (!base.verified || !base.layout.pageCount || base.layout.truncated) throw new Error('请先获得完整的 PDF 页码与映射');
    if (!Number.isSafeInteger(settings.target) || settings.target<1 || settings.target>base.layout.pageCount)
        throw new Error('请输入有效的目标页数');
    if (settings.target===base.layout.pageCount) throw new Error('当前文档已符合目标页数，无需缩小图片');
    const trials=proposals(base.index,image,settings);
    if (!trials.length) throw new Error('请调低最小图宽，或勾选尝试浮动位置');
    const results=[];
    for (let i=0;i<trials.length;i++) {
        signal.throwIfAborted();
        const trial=trials[i];
        const project=trialProject(base.project,[trial.change]);
        onProgress?.(trial,i+1,trials.length);
        let output;
        try {output=await compile(project,signal);}
        catch (error) {
            signal.throwIfAborted();
            if (error.code!=='COMPILE_FAILED') throw error;
            results.push({...trial,error:error.message});continue;
        }
        signal.throwIfAborted();
        if (!output.layout.build?.verified || !output.layout.pageCount || output.layout.truncated)
            throw new Error('本次试排缺少完整页数');
        const impact=compare(base,{...output,project});
        const feasible=impact.after.pages<=settings.target &&
            !impact.added.some(w=>w.type==='reference' || w.type==='overflow') &&
            !impact.changedKeys.some(l=>!l.to || l.to.duplicate || l.from?.number!==l.to?.number);
        results.push({...trial,impact,feasible});
        if (feasible) return {chosen:trial,results,output,project,impact};
    }
    return {chosen:null,results};
}
