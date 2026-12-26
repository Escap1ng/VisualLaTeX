// A short-lived visual continuation for edited paragraphs. Reuse real pixels
// for the suffix (including bold and inline math) and move the material below
// it out of the way. No PDF or source edits are inferred from these pixels.
import {projectedRows} from './reflow.mjs';

function combined(boxes) {
    const lines=[];
    for (const b of boxes) {
        const last=lines.at(-1);
        if (!last || last.page!==b.page || Math.abs(last.y-b.y)>0.6 || b.x<last.x) {
            lines.push({...b,points:[...b.points]});
            continue;
        }
        const bottom=Math.max(last.top+last.h,b.top+b.h);
        last.w=Math.max(last.w,b.x+b.w-last.x);
        last.top=Math.min(last.top,b.top);last.h=bottom-last.top;
        last.to=b.to;
        for (const p of b.points) last.points.push(p);
    }
    return lines;
}
function paragraph(row,page) {
    if (!page?.glyphs || row.kind!=='text' || !row.em) return;
    const {em,y}=row;
    const valid=m=>m.type==='(' && m.h>0 && m.h<em*1.9 && m.x<=row.x+0.8 && m.x+m.w>=row.x+row.w-0.8;
    const box=page.nearby(y).filter(valid).sort((a,b)=>b.w-a.w)[0];
    if (!box || box.w<em*7 || box.x<1 || box.x+box.w>page.width+0.1) return;
    let gap=Infinity;
    for (const m of page.marks) {
        if (m.type!=='(' || m.w<box.w*0.75 || Math.abs(m.x-box.x)>1) continue;
        const space=Math.abs(m.y-y);
        if (space>=em*1.06 && space<=em*1.85) gap=Math.min(gap,space);
    }
    if (!Number.isFinite(gap)) gap=em*1.4;
    const left=box.x,right=box.x+box.w;
    const top=y-Math.max(em*0.84,box.up+0.45);
    const bottom=y+Math.max(em*0.24,box.down+0.35);
    const end=row.x+row.w;
    const tail=page.glyphs.filter(g=>g.x+g.w*0.5>end+0.1 && g.x+g.w*0.5<=right+0.6 &&
        Math.abs(g.y-y)<=em*0.45 && g.str.trim() && g.w>0).sort((a,b)=>a.x-b.x);
    const math=page.boxes.filter(b=>b.kind==='math' && Math.abs(b.y-y)<0.7 &&
        b.x>=end-0.2 && b.x+b.w<=right+0.6);
    return {page:row.page,left,right,top,bottom,y,gap,em,end,tail,math,box};
}
function rect(x,top,w,h,toX=x,toY=top) {return {x,top,w,h,toX,toY};}

// A short final line can absorb a spill without moving the next paragraph.
// Only join equal-width lines that share the exact outer SyncTeX tag.
function absorb(p,page,spill,clear,copies) {
    const {em,box,y,gap,left,right}=p;
    const next=page.nearby(y+gap).find(m=>m.type==='(' && m.path===box.path && m.line===box.line &&
        Math.abs(m.x-left)<0.5 && Math.abs(m.w-box.w)<0.5 && m.h<gap-0.3);
    if (!next) return false;
    const glyphs=page.glyphs.filter(g=>Math.abs(g.y-next.y)<em*0.40 && g.x>=left-0.6 && g.x<right && g.str.trim());
    if (!glyphs.length || glyphs.length>500) return false;
    const start=Math.min(...glyphs.map(g=>g.x)),last=Math.max(...glyphs.map(g=>g.x+g.w));
    const space=/[\u3000-\u9fff-]$/u.test(p.tail.at(-1).str)?0:em*0.33;
    const toX=left+spill+space;
    if (start-left>em*0.66 || toX+last-start>right+0.2) return false;
    const top=next.y-Math.max(em*0.84,next.up+0.45);
    const bottom=next.y+Math.max(em*0.24,next.down+0.35);
    if (top<p.bottom-0.5 || bottom-top>gap) return false;
    clear.push(rect(start-0.5,top,last-start+1,bottom-top));
    copies.push(rect(start-0.5,top,last-start+1,bottom-top,toX-0.5,top));
    return true;
}

function continuation(p,rows,page) {
    const {em,gap,left,right,top,bottom,end,tail,math,y}=p;
    const edited=rows.at(-1),h=bottom-top;
    let shift=edited.y-y;
    const clear=[],copies=[];
    if (tail.length) {
        const start=Math.max(end,Math.min(tail[0].x,...math.map(m=>m.x)));
        const last=Math.min(page.width,Math.max(right,tail.at(-1).x+tail.at(-1).w));
        // Whitespace and CJK boundaries allow a break. Preserve the entire
        // printed shape of an inline formula when relocating the suffix.
        const separation=Math.min(Math.max(0,start-end),em*1.2);
        const dest=edited.x+edited.w+separation;
        const available=right-dest;
        const ink=Math.max(tail.at(-1).x+tail.at(-1).w,...math.map(m=>m.x+m.w));
        const inside=x=>math.some(m=>x>m.x+0.04 && x<m.x+m.w-0.04);
        let cut=ink,resume=null;
        if (ink-start>available+0.35) {
            cut=resume=start;
            for (let i=1;i<tail.length;i++) {
                const l=tail[i-1],r=tail[i],after=l.x+l.w;
                if (after-start>available+0.1) break;
                if (inside((after+r.x)/2) || r.x<after-0.25) continue;
                if (r.x-after>em*0.15 || /[\u3000-\u9fff-]/u.test(l.str)) {
                    cut=after;resume=r.x;
                }
            }
        }
        clear.push(rect(Math.max(end,start-0.65),top,last-start+1.1,h));
        if (cut>start+0.1) copies.push(rect(start-0.45,top,cut-start+0.95,h,dest-0.45,top+shift));
        if (resume!==null) {
            shift+=gap;
            copies.push(rect(resume-0.45,top,ink-resume+0.95,h,left-0.45,top+shift));
            if (Math.abs(shift-gap)<0.5 && absorb(p,page,ink-resume,clear,copies)) shift=0;
        }
    }
    if (bottom+shift>page.height) return null;
    if (shift>0.6) {
        const w=Math.min(page.width,right+1)-left+1;
        const x=left-1;
        clear.push(rect(x,bottom,w,page.height-bottom));
        if (page.height>bottom+shift) copies.unshift(rect(x,bottom,w,page.height-bottom-shift,x,bottom+shift));
    }
    if (!clear.length) return;
    return {page:p.page,clear,copies};
}

export function draftLayout(value,boxes,maps,measure) {
    if (!boxes?.length || value.length>24000 || boxes.length>800) return {};
    const lines=combined(boxes),last=lines.at(-1),page=maps.pages[last.page-1];
    const p=paragraph(last,page);
    const rows=projectedRows(value,lines,maps,measure,p);
    if (!rows) return {};
    if (!p || rows.at(-1).page!==p.page) {
        // Keep a provisional single-line cell inside its own row. The real
        // table can grow to its natural column widths on the next compile.
        if (lines.length===1 && rows.length>1 && last.kind==='cell' && !value.includes('\n')) {
            const points=rows.flatMap(r=>r.points);
            const total=points.reduce((sum,pt)=>sum+pt.end-pt.x,0);
            const width=Math.min(total,last.w+3),ratio=width/Math.max(1,total);
            let x=last.x;
            for (const pt of points) {
                const w=(pt.end-pt.x)*ratio;pt.x=x;pt.end=x+=w;
            }
            return {rows:[{...last,w:width,projected:true,from:0,to:value.length,points,text:value}]};
        }
        return {rows};
    }
    const flow=continuation(p,rows,page);
    return flow===null?{}:{rows,flow};
}
