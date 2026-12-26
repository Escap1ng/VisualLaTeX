// Fast feedback while XeTeX is working. The returned geometry exists only in
// the editor. It is never exported, used to rewrite source, or called final.
const parts=typeof Intl.Segmenter==='function'?new Intl.Segmenter(undefined,{granularity:'grapheme'}):null;

function limits(row,maps) {
    const page=maps.pages[row.page-1];
    const options=page.nearby(row.y).filter(m=>m.type==='('&&m.h<row.em*3&&m.x<=row.x+1&&m.x+m.w>=row.x+row.w-1);
    const line=options.sort((a,b)=>b.w-a.w)[0];
    let right=line?line.x+line.w:row.x+row.w;
    let left=line?.x??row.x;
    for (const other of page.boxes) {
        if (other.id===row.id || Math.abs(other.y-row.y)>row.em*0.45) continue;
        if (other.x>=row.x+row.w-1) right=Math.min(right,other.x-1);
    }
    if (row.kind==='cell') {left=row.x;right=Math.min(right,row.x+row.w+4);}
    return {right:Math.min(page.width-1,Math.max(right,row.x+row.w)),left};
}
export function projectedRows(value,boxes,maps,measure,continuation=null) {
    if (!boxes?.length) return [];
    // Very large pastes still write the complete source. Avoid materialising
    // a grapheme list and thousands of masks on top of the old PDF.
    if (value.length>24000 || boxes.length>800) return null;
    const widths=new Map();
    const boundaries=new Map();
    let lineGap=continuation?.gap || boxes[0].em*1.42;
    for (let i=1;i<boxes.length;i++) {
        const gap=boxes[i].y-boxes[i-1].y;
        if (gap>boxes[i].em && gap<boxes[i].em*2.4) {lineGap=gap;break;}
    }
    const rows=[];
    let offset=0,forceLast=true;
    // Use the original PDF width of familiar glyphs where possible.
    for (const b of boxes) for (const point of b.points||[]) {
        if (point.str && point.str.length===1 && point.end>point.x) widths.set(point.str,point.end-point.x);
    }
    const chars=[];
    if (parts) {
        for (const part of parts.segment(value)) chars.push({c:part.segment,a:part.index,b:part.index+part.segment.length});
    } else {
        let a=0;
        for (const c of value) { chars.push({c,a,b:a+c.length});a+=c.length; }
    }
    for (let line=0;line<=chars.length && (offset<chars.length||forceLast);line++) {
        if (line>=boxes.length+12) return null;
        const base=boxes[Math.min(line,boxes.length-1)];
        if (!boundaries.has(base)) boundaries.set(base,continuation && base===boxes.at(-1)?continuation:limits(base,maps));
        const {right,left}=boundaries.get(base);
        const dy=Math.max(0,line+1-boxes.length)*lineGap;
        if (dy && base.top+dy+base.h>maps.pages[base.page-1].height) return null;
        const x=dy>0?left:base.x;
        const capacity=Math.max(right-x,base.em);
        let w=0,stop=offset,breakAt=offset;
        const points=[];
        while (stop<chars.length) {
            const {a,b,c}=chars[stop];
            if (c==='\n') break;
            const width=widths.get(c)??measure(c,base);
            if (w+width>capacity+0.5 && stop>offset) {
                if (breakAt>offset) {
                    stop=breakAt;
                    points.length=stop-offset;
                    w=points.at(-1).end-x;
                }
                break;
            }
            points.push({a,b,x:x+w,end:x+w+width,str:c});
            w+=width;
            stop++;
            if (/[\s\-\u3000-\u9fff]/u.test(c)) breakAt=stop;
        }
        const from=chars[offset]?.a??value.length,to=chars[stop]?.a??value.length;
        const newline=chars[stop]?.c==='\n';
        rows.push({...base,from,to,x,w:Math.max(w,1),y:base.y+dy,top:base.top+dy,points,
            projected:true,text:value.slice(from,to)});
        forceLast=newline;
        offset=stop+(newline?1:0);
    }
    return rows;
}
export function rowAt(rows,offset) {
    if (!rows?.length) return null;
    return rows.find((row,i)=>offset<=row.to && (offset<row.to || rows[i+1]?.from!==offset))||rows.at(-1);
}
export function cursorX(row,offset) {
    if (!row?.points?.length || offset<=row.from) return row?.x||0;
    if (offset>=row.to) return row.x+row.w;
    let previous=null;
    for (const point of row.points) {
        if (point.a===offset) return point.x;
        if (point.a>offset) {
            if (previous && offset>=previous.b) {
                const factor=(offset-previous.b)/(point.a-previous.b||1);
                return previous.end+(point.x-previous.end)*factor;
            }
            return point.x;
        }
        if (point.b>=offset) return point.x+(point.end-point.x)*(offset-point.a)/(point.b-point.a||1);
        previous=point;
    }
    return row.x+row.w;
}
export function selectionRects(rows,start,end) {
    if (start>=end) return [];
    const rects=[];
    for (const row of rows) {
        if (start>=row.to || end<=row.from) continue;
        const x=cursorX(row,start);
        rects.push({...row,x,w:Math.max(1,cursorX(row,end)-x)});
    }
    return rects;
}
