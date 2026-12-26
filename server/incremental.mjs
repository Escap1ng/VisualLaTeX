// The browser may name a prior job, never supply its auxiliary files. Checkpoints
// are short-lived server memory owned by the same job as the full PDF.
import {createHash} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {isProjectAux} from './sync-map.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const name='visual-workspace';
const generated=new Set(['aux','toc','out','lof','lot','nav','snm','bbl'].map(ext=>name+'.'+ext));
const DOC=/^[\t ]*\\begin\s*\{document\}/m;
function signature(files,mainPath,engine) {
    const main=files.find(f=>f.path===mainPath);
    const open=DOC.exec(main.text);
    if (!open || engine.engine!=='xelatex') return null;
    const before=main.text.slice(0,open.index);
    const preamble=digest(before);
    const inventory=files.map(f=>[f.path,f.kind,f.encoding||'',digest(f.kind==='text'?f.text:f.base64)]);
    return {mainPath,driver:engine.executable,preamble,inventory};
}
function differences(previous,next) {
    if (!previous || !next || next.preamble!==previous.preamble || previous.driver!==next.driver ||
        previous.mainPath!==next.mainPath || previous.inventory.length!==next.inventory.length) return null;
    const changed=[];
    for (const [i,item] of previous.inventory.entries()) {
        const [filename,type,encoding,hash]=next.inventory[i];
        if (filename!==item[0] || type!==item[1] || encoding!==item[2]) return null;
        if (hash===item[3]) continue;
        if (type!=='text' || !/\.(tex|latex|ltx)$/i.test(filename)) return null;
        changed.push(filename);
    }
    return changed;
}

// Restrict chapter checkpoints to an unambiguous spine of literal \include
// statements with monotonically increasing page counters, without front matter.
function chapterPlan(files,mainPath,changed,prior) {
    if (!changed.length || changed.includes(mainPath) || !prior.pages) return null;
    const source=files.find(f=>f.path===mainPath).text;
    if (/\\(?:includeonly|frontmatter|pagenumbering|setcounter\s*\{page\}|bibliography|addbibresource)\b/.test(source)) return null;
    const start=DOC.exec(source);
    const body=source.slice(start.index+start[0].length).replace(/%[^\r\n]*/g,'').trim();
    const tail=body.match(/\\end\s*\{document\}\s*$/);
    if (!tail) return null;
    const chapters=[];
    const rest=body.slice(0,tail.index).replace(/\\include\s*\{((?:[\p{L}\p{M}\p{N}_-]+\/)*[\p{L}\p{M}\p{N}_-]+)\}/gu,(_,id)=>{
        chapters.push(id);
        return '';
    });
    if (rest.trim() || chapters.length<2 || new Set(chapters).size!==chapters.length) return null;
    const mainDir=mainPath.slice(0,mainPath.lastIndexOf('/')+1);
    const order=chapters.map(id=>mainDir+id+'.tex');
    const indices=changed.map(f=>order.indexOf(f));
    const first=Math.min(...indices);
    if (first<=0) return null;
    let page=1;
    const ends=[];
    for (const id of chapters) {
        const aux=prior.aux.get(id+'.aux')?.toString('utf8');
        if (!aux || !aux.includes('\\@setckpt{'+id+'}{')) return null;
        const next=Number(/\\setcounter\{page\}\{(\d+)\}/.exec(aux)?.[1]);
        if (!Number.isSafeInteger(next) || next<=page) return null;
        page=next;
        ends.push(next-1);
    }
    if (ends.at(-1)!==prior.pages) return null;
    // Inject in the temporary copy on the SAME line to keep SyncTeX line IDs.
    const staged=source.slice(0,start.index)+'\\includeonly{'+chapters.slice(first).join(',')+'}'+source.slice(start.index);
    return {prefix:ends[first-1],skipped:first,staged};
}
export function saveCheckpoint({files,mainPath,engine,aux,layout}) {
    if (!aux.has(name+'.aux') || aux.has(name+'.bcf')) return null;
    const sig=signature(files,mainPath,engine);
    return sig?{sig,aux,pages:layout.pageCount}:null;
}
export function resumePlan({files,mainPath,engine,prior,allowChapters=true}) {
    if (!prior?.sig || !(prior.aux instanceof Map)) return null;
    const changed=differences(prior.sig,signature(files,mainPath,engine));
    if (!changed || !prior.aux.has(name+'.aux') || prior.aux.has(name+'.bcf')) return null;
    const chapters=allowChapters?chapterPlan(files,mainPath,changed,prior):null;
    return {changed,aux:prior.aux,chapters};
}
export async function restoreAux(plan,out,paths) {
    if (!plan) return 0;
    const available=new Set(paths);
    let restored=0;
    for (const [rel,bytes] of plan.aux) {
        if (!generated.has(rel) && !(available.has(rel) && isProjectAux(rel))) continue;
        const dest=path.resolve(out,rel);
        if (!dest.startsWith(out+path.sep) || !Buffer.isBuffer(bytes)) continue;
        await writeFile(dest,bytes,{flag:'wx'});
        restored++;
    }
    return restored;
}
function citations(pool) {
    const lines=[];
    for (const [key,bytes] of pool) if (key.endsWith('.aux')) {
        const text=bytes.toString('utf8');
        for (const match of text.matchAll(/^\\(?:citation|bibdata|bibstyle|@input)\{[^\r\n]*$/gm))
            lines.push(key+'\0'+match[0]);
    }
    return lines.join('\n');
}
export function reuseBibliography(prior,now) {
    return !!prior?.get(name+'.bbl')?.length && citations(prior)===citations(now);
}
export function converged(before,after,log) {
    if (!after?.has(name+'.aux') || before?.size!==after.size) return false;
    if (/Rerun to get|Please \(re\)run|Label\(s\) may have changed|rerunfilecheck Warning/i.test(log)) return false;
    for (const [key,bytes] of after) if (!before.get(key)?.equals(bytes)) return false;
    return true;
}
