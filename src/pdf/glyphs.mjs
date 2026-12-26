// Trace the text displacement operators used by PDF.js. All coordinates are in
// viewport units at scale 1. Keep the actual glyph (including ligatures), not
// evenly spaced rectangles inferred from a line's extracted string.
const identity=[1,0,0,1,0,0];
function product(a,b) {
    return [
        a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],
        a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],
        a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]
    ];
}
function point(m,x,y) {return [m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]];}
const safeNumber=n=>Number.isFinite(n)&&Math.abs(n)<1e6;
function bounds(matrix,[x0,y0,x1,y1]) {
    const corners=[point(matrix,x0,y0),point(matrix,x0,y1),point(matrix,x1,y0),point(matrix,x1,y1)];
    const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
    const x=Math.min(...xs),top=Math.min(...ys);
    return {x,top,w:Math.max(...xs)-x,h:Math.max(...ys)-top};
}

export function traceOperators(ops,OPS,viewport,lookupFont=()=>null,limit=80000) {
    const page={width:viewport.width,height:viewport.height,glyphs:[],images:[],skipped:0,truncated:false};
    const stack=[];
    let s={ctm:viewport.transform,tm:identity,x:0,y:0,lineX:0,lineY:0,rise:0,leading:0,
        space:0,char:0,size:0,scale:1,font:null,render:0,form:0};
    function save() {stack.push({...s});}
    function restore() {s=stack.pop()||s;}
    function move(x,y) {s.x=s.lineX+=x;s.y=s.lineY+=y;}
    function image(box,type) {
        if (!box || s.form>0) return;
        const rect=bounds(s.ctm,box);
        if (Object.values(rect).every(safeNumber) && rect.h>2 && rect.w>2 && page.images.length<4096)
            page.images.push({...rect,type});
    }
    function font(id,size) {
        s.size=size;
        s.font=lookupFont(id)||{};
        s.name=(s.font.name||'').replace(/^[A-Z]{6}\+/,'');
    }
    function show(glyphs) {
        if (!s.font || !s.size || !glyphs) return;
        const m=product(s.ctm,s.tm);
        const em=Math.abs(s.size);
        const advance=em*(s.font.fontMatrix?.[0]??0.001);
        const sign=Math.sign(s.size);
        const fs=Math.hypot(m[2],m[3])*em;
        // Unsupported directions and text inside placed PDF illustrations are
        // not editable. They must never steal an occurrence from body text.
        const horizontal=Math.abs(m[1])<0.001 && Math.abs(m[2])<0.001 && m[0]*s.scale*sign>0 && m[3]*sign<0;
        const visible=!s.form && (s.render&3)!==3;
        const trace=visible && horizontal && !s.font.vertical && !s.font.isType3Font && fs>0 && fs<1000;
        for (const glyph of glyphs) {
            if (typeof glyph==='number') {s.x-=glyph*s.size*s.scale/1000;continue;}
            if (!glyph) continue;
            const step=(glyph.width*advance+sign*(s.char+(glyph.isSpace?s.space:0)))*s.scale*sign;
            if (trace && glyph.unicode) {
                const [x,y]=point(m,s.x,s.y+s.rise);
                const w=m[0]*glyph.width*advance*s.scale*sign;
                if ([x,y,w].every(safeNumber) && w>=0) {
                    if (page.glyphs.length>=limit) {page.truncated=true;return;}
                    page.glyphs.push({x,y,w,em:fs,str:glyph.unicode,font:s.name,
                        up:fs*Math.min(1.3,Math.max(0.7,s.font.ascent||0.85)),
                        down:fs*Math.min(0.55,Math.max(0.16,-s.font.descent||0.22))});
                }
            } else if (visible) page.skipped++;
            s.x+=step;
        }
    }
    for (let i=0;i<ops.fnArray.length&&!page.truncated;i++) {
        const a=ops.argsArray[i]||[];
        switch (ops.fnArray[i]) {
            case OPS.save: save();break;
            case OPS.restore: restore();break;
            case OPS.transform: s.ctm=product(s.ctm,a);break;
            case OPS.paintFormXObjectBegin:
                save();
                if (a[0]) s.ctm=product(s.ctm,a[0]);
                image(a[1],'form');s.form++;break;
            case OPS.paintFormXObjectEnd: restore();break;
            case OPS.paintImageXObject:
            case OPS.paintInlineImageXObject:
            case OPS.paintImageMaskXObject: image([0,0,1,1],'raster');break;
            case OPS.beginText:
                s.tm=identity;s.x=s.y=s.lineX=s.lineY=0;break;
            case OPS.setTextMatrix:
                s.tm=a[0]?.length===6?a[0]:a;
                s.x=s.y=s.lineX=s.lineY=0;break;
            case OPS.setFont: font(a[0],a[1]);break;
            case OPS.setGState:
                for (const [key,value] of a[0]||[]) if (key==='Font') font(value[0],value[1]);
                break;
            case OPS.moveText: move(a[0],a[1]);break;
            case OPS.setLeadingMoveText: s.leading=-a[1];move(a[0],a[1]);break;
            case OPS.setLeading: s.leading=a[0];break;
            case OPS.nextLine: move(0,-s.leading);break;
            case OPS.setWordSpacing: s.space=a[0];break;
            case OPS.setCharSpacing: s.char=a[0];break;
            case OPS.setHScale: s.scale=a[0]/100;break;
            case OPS.setTextRise: s.rise=a[0];break;
            case OPS.setTextRenderingMode: s.render=a[0];break;
            case OPS.showText:
            case OPS.showSpacedText: show(a[0]);break;
            case OPS.nextLineShowText: move(0,-s.leading);show(a[0]);break;
            case OPS.nextLineSetSpacingShowText:
                s.space=a[0];s.char=a[1];move(0,-s.leading);show(a[2]);break;
        }
    }
    return page;
}
export async function tracePage(page,OPS,limit) {
    const vp=page.getViewport({scale:1});
    if (vp.rotation) return {width:vp.width,height:vp.height,glyphs:[],images:[],skipped:1,rotated:true};
    const ops=await page.getOperatorList();
    const trace=traceOperators(ops,OPS,vp,id=>page.commonObjs.has(id)?page.commonObjs.get(id):null,limit);
    return trace;
}
