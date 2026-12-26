// Match non-text material to the engine's boxes. A broad box is useful
// for navigation, but never authorises a text substitution by itself.
const tag=(path,line)=>path+'\0'+line;
export function preparePages(traces,layout) {
    const lines=new Map();
    const pages=traces.map(({width,height,images,glyphs,rotated},i)=>{
        const page=i+1, rows=new Map(),marks=[],boxes=[];
        if (!rotated) for (const record of layout.pages?.[page]||[]) {
            const [type,file,line,x,y,w,up,down,column]=record;
            const path=layout.paths[file];
            if (!path || type==='[' || type==='v') continue;
            const mark={page,type,path,line,x,y,w,up,down,top:y-up,h:up+down,column};
            marks.push(mark);
            const key=tag(path,line), row=Math.round(y);
            if (!lines.has(key)) lines.set(key,[]);
            lines.get(key).push(mark);
            if (!rows.has(row)) rows.set(row,[]);
            rows.get(row).push(mark);
        }
        function nearby(y) {
            const r=Math.round(y);
            return [r-1,r,r+1].flatMap(n=>rows.get(n)||[]).filter(m=>Math.abs(m.y-y)<0.85);
        }
        return {page,width,height,marks,images:images||[],glyphs,nearby,boxes};
    });
    function marks(node,extra=0) {
        const out=[];
        for (let i=node.line;i<=Math.min(node.last+extra,node.line+2048);i++) {
            for (const m of lines.get(tag(node.path,i))||[]) out.push(m);
        }
        return out;
    }
    const byId=new Map();
    function put(node,box) {
        if (!box || !pages[box.page-1] || !(box.h>0 && box.w>0)) return;
        const hit={id:node.id,kind:node.kind,path:node.path,line:node.line,...box};
        pages[hit.page-1].boxes.push(hit);
        if (!byId.has(node.id)) byId.set(node.id,[]);
        byId.get(node.id).push(hit);
    }
    return {pages,byId,marks,put};
}

const boxOf=({x,y,w,h,top,page})=>({x,y,w,h,top,page,method:'box'});
function imageBox(maps,node) {
    const options=maps.marks(node).filter(m=>m.type==='(' && m.h>=3 && m.w>=3);
    let best=null,error=Infinity;
    for (const mark of options) for (const img of maps.pages[mark.page-1].images) {
        const score=Math.abs(mark.x-img.x)+Math.abs(mark.top-img.top)+
            Math.abs(mark.h-img.h)+Math.abs(mark.w-img.w);
        if (score<error && score<=Math.max(4,img.w*0.05)) {
            error=score;
            best={...img,y:img.top+img.h,page:mark.page,method:'image'};
        }
    }
    if (best) return best;
    const usable=options.filter(m=>m.h>=14 && m.w>=14);
    if (usable.length && usable.every(m=>m.page===usable[0].page && Math.abs(m.x-usable[0].x)<1))
        return boxOf(usable[0]);
    return null;
}

function mathInLine(maps,nodes) {
    const marks=maps.marks(nodes[0]).filter(m=>m.type==='$');
    if (marks.length!==nodes.length*2) return;
    for (let i=0;i<nodes.length;i++) {
        const l=marks[2*i],r=marks[2*i+1];
        if (l.page!==r.page || Math.abs(l.y-r.y)>0.5 || r.x<=l.x) continue;
        const inner=maps.pages[l.page-1].nearby(l.y).filter(m=>m.type==='('&&m.x<=l.x+0.5&&m.x+m.w>=r.x-0.5);
        const up=Math.max(9,...inner.map(m=>Math.min(32,m.up))),down=Math.max(3,...inner.map(m=>Math.min(18,m.down)));
        maps.put(nodes[i],{page:l.page,x:l.x,y:l.y,w:r.x-l.x,top:l.y-up,h:up+down,method:'math'});
    }
}
function displayMath(maps,node) {
    const multiple=/^(?:align|flalign|eqnarray|gather|multline)/.test(node.name);
    const groups=new Map();
    for (const m of maps.marks(node)) {
        if (m.type!=='(' || m.w<=0 || m.h<5) continue;
        if (!groups.has(m.page)) groups.set(m.page,[]);
        groups.get(m.page).push(m);
    }
    for (const records of groups.values()) {
        const roots=records.filter(m=>m.line===node.last);
        const pool=roots.length?roots:records;
        if (!multiple) {
            // XeTeX can wrap the equation and its number in an outer hbox.
            // Select the formula itself when there is a narrower inner box.
            const outer=pool.reduce((a,b)=>a.h>b.h+0.2 || (Math.abs(a.h-b.h)<0.2&&a.w>=b.w)?a:b);
            const numbered=pool.some(m=>m!==outer && Math.abs(m.y-outer.y)<0.2 &&
                m.x>outer.x+outer.w*0.6 && Math.abs(m.x+m.w-outer.x-outer.w)<0.3);
            const inner=pool.find(m=>m!==outer && Math.abs(m.x-outer.x)<0.2 &&
                Math.abs(m.y-outer.y)<0.2 && m.h>=outer.h*(numbered?0.45:0.72) && m.w<outer.w*0.95);
            maps.put(node,boxOf(inner||outer));
        } else {
            const broad=pool.filter(m=>m.w>25);
            if (!broad.length) continue;
            const left=Math.min(...broad.map(m=>m.x)), right=Math.max(...broad.map(m=>m.x+m.w));
            const top=Math.min(...broad.map(m=>m.top)), y=Math.max(...broad.map(m=>m.y+m.down));
            maps.put(node,{page:pool[0].page,x:left,y,top,w:right-left,h:y-top,method:'math'});
        }
    }
}
export function matchStructures(index,maps) {
    const equations=new Map(),art=new Map();
    for (const n of index.nodes) {
        if (n.hidden) continue;
        const key=tag(n.path,n.line);
        if (n.kind==='image'||n.kind==='drawing') {
            if (!art.has(key)) art.set(key,[]);
            art.get(key).push(n);
        } else if (n.kind==='math') {
            if (!equations.has(key)) equations.set(key,[]);
            equations.get(key).push(n);
        }
    }
    for (const nodes of equations.values()) {
        const inline=nodes.filter(n=>!n.display);
        if (inline.length) mathInLine(maps,inline);
        const display=nodes.filter(n=>n.display);
        if (display.length===1) displayMath(maps,display[0]);
    }
    for (const nodes of art.values()) {
        if (nodes.length!==1) continue;
        const n=nodes[0];
        if (n.kind==='image') maps.put(n,imageBox(maps,n));
        else {
            const boxes=maps.marks(n).filter(m=>m.type==='(' && m.h>12 && m.w>12);
            if (boxes.length) maps.put(n,boxOf(boxes.reduce((a,b)=>a.w*a.h>=b.w*b.h?a:b)));
        }
    }
}

// Used on generated or ambiguous content, for a source jump only.
export function locateLine(page,x,y) {
    if (!page) return null;
    let lowest=Infinity,choice=null;
    for (const mark of page.marks) {
        const dy=Math.max(mark.top-y,y-mark.y-mark.down,0);
        const dx=Math.max(mark.x-x,x-(mark.x+Math.max(0,mark.w)),0);
        const score=dy*5+Math.min(dx,150)+(mark.type==='('?9:0)+0.04*mark.h;
        if (score<lowest) {lowest=score;choice=mark;}
    }
    return lowest<85?choice:null;
}
