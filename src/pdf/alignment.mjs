import {isRun} from './index.mjs';
import {preparePages,matchStructures} from './anchors.mjs';

const key=(path,line)=>path+'\0'+line;
const textKind=n=>isRun(n)||['macro','argument','reference','citation'].includes(n.kind);
function canonical(character) {
    return character.normalize('NFKC').replace(/[\s\u00ad\u200b\ufeff]/gu,'')
        .replace(/[\u2018\u2019`]/gu,"'").replace(/[\u201c\u201d"]/gu,"''")
        .replace(/[\u2010\u2011]/gu,'-').replace(/\u2013/gu,'--').replace(/\u2014/gu,'---');
}
function encode(value) {
    let str='',offset=0;
    const offsets=[];
    for (const c of value) {
        const next=canonical(c);
        for (let k=0;k<next.length;k++) offsets.push({a:offset,b:offset+c.length});
        str+=next;
        offset+=c.length;
    }
    return {str,offsets};
}

// An equation or drawing may contain exactly the same letters as its
// neighbours. Treat these glyphs as barriers, including superscripts and
// denominators outside the prose baseline. Do not concatenate across them.
function protectedRegions(page) {
    const buckets=new Map();
    function reserve(b) {
        const start=Math.floor(Math.max(0,b.top-1)/12);
        const end=Math.floor(Math.min(page.height,b.top+b.h+1)/12);
        for (let key=start;key<=end;key++) {
            if (!buckets.has(key)) buckets.set(key,[]);
            buckets.get(key).push(b);
        }
    }
    for (const b of page.boxes) reserve(b);
    // A user macro may generate additional formula pairs on a line. Even if
    // the source index cannot map them to an editor, their ink is not prose.
    let open=null;
    for (const m of page.marks) if (m.type==='$') {
        if (!open) {open=m;continue;}
        if (open.path===m.path && Math.abs(open.y-m.y)<0.6 && m.x>open.x)
            reserve({x:open.x,top:m.y-9,w:m.x-open.x,h:12});
        open=null;
    }
    return g=>{
        const x=g.x+g.w*0.5,y=g.y-g.em*0.24;
        return buckets.get(Math.floor(y/12))?.some(b=>x>=b.x-0.05 && x<=b.x+b.w+0.05 && y>=b.top-0.4 && y<=b.top+b.h+0.4);
    };
}

// A line can carry marks from several files. Never pick the tag of the
// enclosing box alone (it can point to the next paragraph, or end{document}).
function documentStream(traces,maps) {
    const units=[],rows=new Map(),lines=[];
    let str='';
    for (let p=0;p<traces.length;p++) {
        const page=maps.pages[p];
        const reserved=protectedRegions(page);
        let row=null;
        const glyphs=traces[p].glyphs;
        for (let i=0;i<glyphs.length;i++) {
            const g=glyphs[i],next=glyphs[i+1];
            if (!row || Math.abs(row.y-g.y)>0.8 || g.x<row.x-1) {
                const marks=page.nearby(g.y);
                row={y:g.y,x:g.x,page:p+1,start:str.length,end:str.length,marks};
                lines.push(row);
                for (const mark of marks) {
                    const k=key(mark.path,mark.line);
                    if (!rows.has(k)) rows.set(k,new Set());
                    rows.get(k).add(row);
                }
            }
            // A page number/heading emitted by TeX must not break a paragraph
            // continued on the next page. Keep labels within the page body.
            if (row.ignore===undefined) {
                let terminal=/^\d+$/.test(g.str) && (g.y>page.height*0.86 || g.y<page.height*0.1);
                if (terminal) for (let j=i+1;j<glyphs.length && Math.abs(glyphs[j].y-g.y)<0.8;j++) {
                    if (!/^[\d\s]+$/.test(glyphs[j].str)) { terminal=false;break; }
                }
                row.ignore=terminal || !row.marks.length;
            }
            if (row.ignore) continue;
            const cleaned=reserved(g)?'\0':canonical(g.str);
            const wrap=cleaned==='-' && (!next || Math.abs(next.y-g.y)>2);
            const u={g,row,wrap};
            for (let j=0;j<cleaned.length;j++) units.push(u);
            str+=cleaned;
            row.end=str.length;
        }
    }
    return {str,units,rows,lines,budget:20_000_000};
}
function tryMatch(stream,at,pattern) {
    const {str,units}=stream;
    if (at>0 && units[at-1]===units[at]) return null;
    let pos=at,extra=null;
    if (str.startsWith(pattern,at)) pos+=pattern.length;
    else {
        for (let i=0;i<pattern.length;i++,pos++) {
            if (str[pos]===pattern[i]) continue;
            if (!units[pos]?.wrap || str[pos+1]!==pattern[i] || i===0) return null;
            (extra??=[]).push(pos++);
        }
    }
    if (units[pos] && units[pos]===units[pos-1]) return null;
    return {at,end:pos,extra};
}
function candidates(stream,n,pattern) {
    if (!pattern || pattern.length>120000 || stream.budget<=0) return [];
    const starts=new Set();
    for (let i=n.line;i<=Math.min(n.last+(n.exact?0:1),n.line+2048);i++) {
        const rows=stream.rows.get(key(n.path,i));
        if (rows) for (const r of rows) starts.add(r);
    }
    const result=[];
    for (const row of starts) {
        if (row.start===row.end) continue;
        stream.budget-=row.marks.length+(row.end-row.start);
        if (stream.budget<0) return [];
        const locals=row.marks.filter(m=>m.path===n.path && m.line>=n.line && m.line<=n.last);
        const certainty=locals.some(m=>m.type!=='(')?3:locals.length?2:1;
        if (certainty===1 && pattern.length<4) continue;
        for (let i=row.start;i<row.end;i++) {
            if (stream.str[i]!==pattern[0]) continue;
            stream.budget-=Math.min(pattern.length,4096);
            if (stream.budget<0) return [];
            const match=tryMatch(stream,i,pattern);
            if (!match) continue;
            if (certainty===1 && !row.marks.some(m=>m.path===n.path && m.line===n.last+1 && m.type==='(')) continue;
            result.push({...match,certainty});
            // Large sets of indistinguishable runs are navigation-only.
            if (result.length>80) return [];
        }
    }
    return result;
}
function putRun(stream,maps,entry,chosen) {
    const {node,code}=entry;
    const {at,end,extra}=chosen;
    let cur,box,offset=0,skip=0;
    const flush=()=>{if (box) maps.put(node,box);};
    for (let i=at;i<end;) {
        const unit=stream.units[i];
        const {g,row}=unit;
        const inserted=extra?.[skip]===i;
        if (inserted) skip++;
        const a=code.offsets[offset]?.a??node.value.length;
        do {i++;if (!inserted) offset++;} while (stream.units[i]===unit);
        const b=inserted?a:code.offsets[offset-1].b;
        if (row!==cur) {
            flush();
            cur=row;
            box={page:row.page,x:g.x,y:g.y,w:g.w,top:g.y-g.up,h:g.up+g.down,em:g.em,
                from:a,to:b,points:[],method:'glyph',font:g.font};
        }
        const bottom=Math.max(box.top+box.h,g.y+g.down);
        box.top=Math.min(box.top,g.y-g.up);
        box.h=bottom-box.top;
        box.w=Math.max(box.w,g.x+g.w-box.x);
        box.to=b;
        box.points.push({x:g.x,end:g.x+g.w,a,b,str:g.str});
    }
    flush();
}

// Rank candidates using exact source lines, whole tokens and already fixed
// neighbouring source ranges. Never resolve ties by taking the first result.
function assign(stream,index,maps) {
    const all=[], occupied=new Uint8Array(stream.units.length);
    for (const nodes of index.byPath.values()) {
        let previous=null;
        for (const n of nodes) {
            if (n.hidden || !textKind(n) || !n.value || n.value.length>120000 || stream.budget<=0) {
                if (!n.hidden) previous=null;
                continue;
            }
            const code=encode(n.value);
            const options=n.typesetAt===null?[]:candidates(stream,n.typesetAt||n,code.str);
            const entry={node:n,code,options};
            if (previous && previous.node.last===n.line) {
                previous.right=entry;
                entry.left=previous;
            }
            previous=entry;
            if (options.length) all.push(entry);
        }
    }
    const free=({at,end})=>{
        for (let j=at;j<end;j++) if (occupied[j]) return false;
        return true;
    };
    function choose(entry,match) {
        entry.chosen=match;
        occupied.fill(1,match.at,match.end);
        putRun(stream,maps,entry,match);
    }
    const length=e=>e.code.str.length;
    all.sort((a,b)=>length(b)-length(a));
    for (let pass=0;pass<6;pass++) {
        const offers=new Map();
        for (const entry of all) {
            if (entry.chosen) continue;
            const {left,right}=entry;
            const a=left?.chosen?.end,b=right?.chosen?.at;
            let best=[],score=-1;
            for (const opt of entry.options) {
                if (!free(opt) || (a!=null && opt.at<a) || (b!=null && opt.end>b)) continue;
                const rank=opt.certainty+(opt.at===a?6:0)+(opt.end===b?6:0);
                if (rank>score) {score=rank;best=[opt];}
                else if (rank===score) best.push(opt);
            }
            if (best.length!==1) continue;
            const match=best[0],id=match.at+':'+match.end;
            const rival=offers.get(id);
            if (!rival || rival.score<score) offers.set(id,{entry,match,score});
            else if (rival.score===score) rival.tied=true;
        }
        let changes=0;
        for (const {entry,match,tied} of offers.values()) {
            if (tied || !free(match)) continue;
            choose(entry,match);changes++;
        }
        if (!changes) break;
    }
    // Identical unadorned table cells or repeated macros in a single line.
    // Require a bijection, disjoint intervals and unchanged document order.
    const groups=new Map();
    for (const e of all) {
        if (e.chosen || e.node.line!==e.node.last) continue;
        const available=e.options.filter(o=>o.certainty>=2 && free(o)).sort((a,b)=>a.at-b.at);
        if (available.length<2 || available.some((o,i)=>i && o.at<available[i-1].end)) continue;
        const tag=key(e.node.path,e.node.line)+'#'+available.map(o=>o.at+'-'+o.end).join(',');
        if (!groups.has(tag)) groups.set(tag,{available,items:[]});
        groups.get(tag).items.push(e);
    }
    for (const {available,items} of groups.values()) {
        if (available.length!==items.length || !available.every(free)) continue;
        items.sort((a,b)=>a.node.start-b.node.start);
        if (items.some((e,i)=>(e.left?.chosen?.end??0)>available[i].at ||
            (e.right?.chosen?.at??Infinity)<available[i].end)) continue;
        for (let i=0;i<items.length;i++) choose(items[i],available[i]);
    }
}

export function align(index,layout,traces) {
    const maps=preparePages(traces,layout);
    matchStructures(index,maps);
    const stream=documentStream(traces,maps);
    assign(stream,index,maps);
    for (const page of maps.pages) page.boxes.sort((a,b)=>a.top-b.top || a.x-b.x);
    maps.coverage={mapped:maps.byId.size,eligible:index.nodes.filter(n=>!n.hidden &&
        (textKind(n) || ['math','image','drawing'].includes(n.kind))).length,
        glyphs:traces.reduce((s,p)=>s+p.glyphs.length,0)};
    return maps;
}

export function caretAt(box,x) {
    let best=box.from||0,dist=Infinity;
    for (const {x:left,end:right,a,b} of box.points||[]) {
        if (Math.abs(left-x)<dist) {best=a;dist=Math.abs(left-x);}
        if (Math.abs(right-x)<dist) {best=b;dist=Math.abs(right-x);}
    }
    return best;
}
export function hitAt(page,x,y) {
    let best=null,weight=Infinity;
    for (const b of page?.boxes||[]) {
        if (x<b.x-1 || x>b.x+b.w+1 || y<b.top-1 || y>b.top+b.h+1) continue;
        const score=(b.points?0:10)+Math.abs(b.y-y)/Math.max(b.h,1)+Math.log1p(b.w*b.h)*0.1;
        if (score<weight) {best=b;weight=score;}
    }
    return best;
}
