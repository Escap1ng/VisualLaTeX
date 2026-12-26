import {hitAt} from './alignment.mjs';
import {locateLine} from './anchors.mjs';
import {raster,samePixels} from './paper.mjs';
import {rowAt,cursorX,selectionRects} from './reflow.mjs';

export const $=id=>document.getElementById(id);
const px=n=>n.toFixed(3)+'px';
const clamp=(n,a,b)=>Math.max(a,Math.min(n,b));
function place(el,box,scale) {
    Object.assign(el.style,{left:px(box.x*scale),top:px(box.top*scale),width:px(box.w*scale),height:px(box.h*scale)});
}
function el(tag,cls) {
    const item=document.createElement(tag);
    item.className=cls;
    return item;
}
export function fontFor(b,scale=1) {
    const weight=/Bold|Heavy/i.test(b.font)?'bold ':'';
    const style=/Ital|Oblique|Slant/i.test(b.font)?'italic ':'';
    return style+weight+px((b.em||11)*scale)+' "Times New Roman", SimSun, "Noto Serif CJK SC", serif';
}

export class PDFView {
    constructor({signal,onPointer,onResize,onDrag,notice}) {
        this.scroll=$('pdScroll');
        this.host=$('pdSheets');
        this.pages=[];
        this.scale=1;
        this.fit=true;
        this.active=1;
        this.onPointer=onPointer;
        this.onResize=onResize;
        this.onDrag=onDrag;
        this.notice=notice;
        this.signal=signal;
        this.frame=null;
        this.ticket=0;
        this.host.replaceChildren();
        $('pdPage').value='1';$('pdTotal').textContent='/ —';
        this.scroll.scrollTop=0; this.scroll.scrollLeft=0;
        this.canvas=document.createElement('canvas').getContext('2d');
        this.listen();
    }
    listen() {
        const {signal}=this;
        const event=(target,type,fn)=>target.addEventListener(type,fn,{signal});
        event(this.scroll,'scroll',()=>this.queue());
        const observer=new ResizeObserver(()=>{
            if (this.fit) this.zoom(null);
            this.queue();
        });
        observer.observe(this.scroll);
        signal.addEventListener('abort',()=>{
            observer.disconnect();this.cancelRender();
            cancelAnimationFrame(this.frame);this.frame=null;
            cancelAnimationFrame(this.dragFrame);
            this.host.replaceChildren();
        },{once:true});
        event($('pdPrev'),'click',()=>this.go(this.active-1));
        event($('pdNext'),'click',()=>this.go(this.active+1));
        event($('pdPage'),'change',e=>this.go(Number(e.target.value)));
        event($('pdPage'),'keydown',e=>{if (e.key==='Enter') {this.go(Number(e.target.value));this.scroll.focus();}});
        event($('pdFit'),'click',()=>this.zoom(null));
        event($('pdMinus'),'click',()=>this.zoom(this.scale/1.18));
        event($('pdPlus'),'click',()=>this.zoom(this.scale*1.18));
        event(this.host,'pointerdown',e=>this.down(e));
        event(this.host,'pointermove',e=>this.move(e));
        event(this.host,'pointerleave',()=>this.hover(null));
        event(this.host,'pointerup',e=>this.up(e));
        event(this.host,'pointercancel',e=>this.up(e,true));
        event(this.host,'lostpointercapture',e=>this.up(e,true));
    }
    currentPage() {
        const line=this.scroll.scrollTop+Math.min(180,this.scroll.clientHeight*0.37);
        return this.pages.findIndex(p=>this.host.offsetTop+p.el.offsetTop+p.el.offsetHeight>=line)+1 || this.pages.length || 1;
    }
    capture(anchor) {
        const page=this.pages[(anchor?.page||this.currentPage())-1];
        if (!page) return null;
        const offset=page.el.getBoundingClientRect().top-this.scroll.getBoundingClientRect().top;
        if (anchor && (offset+anchor.top*this.scale<0 || offset+anchor.top*this.scale>this.scroll.clientHeight)) return this.capture();
        return {n:page.n,point:anchor?anchor.top:-offset/this.scale,pixel:anchor?offset+anchor.top*this.scale:0,anchored:!!anchor};
    }
    restore(snap,anchor) {
        if (!snap) return;
        const target=snap.anchored&&anchor?anchor:null;
        const page=this.pages[clamp(target?.page||snap.n,1,this.pages.length)-1];
        if (!page) return;
        const offset=this.host.offsetTop+page.el.offsetTop;
        this.scroll.scrollTop=offset+(target?.top??snap.point)*this.scale-snap.pixel;
    }
    go(n,box=null,center=false) {
        const index=clamp(Math.round(n)||1,1,this.pages.length);
        const item=this.pages[index-1];
        if (!item) return;
        const top=this.host.offsetTop+item.el.offsetTop+(box?.top||0)*this.scale;
        const dy=top-this.scroll.scrollTop;
        if (!box || center || dy<18 || dy+box.h*this.scale>this.scroll.clientHeight-18)
            this.scroll.scrollTop=top-(box?this.scroll.clientHeight*0.32:15);
        if (box) {
            const x=item.el.offsetLeft+box.x*this.scale;
            const right=x+Math.min(box.w*this.scale,this.scroll.clientWidth*0.75);
            if (x<this.scroll.scrollLeft || right>this.scroll.scrollLeft+this.scroll.clientWidth)
                this.scroll.scrollLeft=Math.max(0,x-this.scroll.clientWidth*0.16);
        }
        $('pdPage').value=index;
        this.queue();
    }
    fitScale() {
        const full=Math.max(1,...this.pages.map(p=>p.data.trace.width));
        const margin=parseFloat(getComputedStyle(this.host).paddingLeft);
        return clamp((this.scroll.clientWidth-2*margin-3)/full,0.1,1.6);
    }
    zoom(value) {
        this.fit=value==null;
        if (!this.pages.length) return;
        const next=this.fit?this.fitScale():clamp(value,0.25,4);
        if (Math.abs(this.scale-next)<0.002) return;
        const snap=this.capture();
        const middle=(this.scroll.scrollLeft+this.scroll.clientWidth/2)/this.scale;
        this.scale=next;
        this.cancelRender();
        this.size();
        this.restore(snap);
        this.scroll.scrollLeft=middle*next-this.scroll.clientWidth/2;
        this.onResize();
        this.queue();
    }
    size() {
        for (const slot of this.pages) {
            slot.el.style.width=px(slot.data.trace.width*this.scale);
            slot.el.style.height=px(slot.data.trace.height*this.scale);
        }
        $('pdFit').textContent=Math.round(this.scale*75)+'%';
        $('pdTotal').textContent='/ '+this.pages.length;
        $('pdPage').max=this.pages.length;
    }
    install(paper,snap,anchor) {
        this.cancelRender();
        this.paper=paper;
        this.hover(null);
        this.drag=null;
        this.pointer=null;
        const slots=this.pages;
        this.pages=paper.pages.map((data,i)=>{
            const slot=slots[i];
            if (slot) {slot.data=data;slot.layer.replaceChildren();return slot;}
            const sheet=el('div','pd-sheet'),layer=el('div','pd-layer');
            sheet.dataset.page=String(i+1);
            sheet.setAttribute('aria-label','PDF 第 '+(i+1)+' 页');
            sheet.setAttribute('role','group');
            sheet.append(layer);
            this.host.append(sheet);
            return {el:sheet,n:i+1,layer,data};
        });
        for (const extra of slots.slice(this.pages.length)) extra.el.remove();
        $('pdBlank').hidden=true;
        if (this.fit) this.scale=this.fitScale();
        this.size();
        this.restore(snap,anchor);
        this.queue();
    }
    cancelRender() {
        this.ticket++;
        this.rendering?.abort();
        this.rendering=null;
    }
    queue() {
        if (this.frame!=null||this.signal.aborted) return;
        this.frame=requestAnimationFrame(()=>{
            this.frame=null;this.active=this.currentPage();
            if (document.activeElement!==$('pdPage')) $('pdPage').value=this.active;
            $('pdPrev').disabled=this.active<=1;
            $('pdNext').disabled=this.active>=this.pages.length;
            this.paintVisible();
        });
    }
    async paintVisible() {
        if (this.rendering || !this.pages.length || this.signal.aborted) return;
        const ticket=this.ticket,scale=this.scale;
        const ac=this.rendering=new AbortController();
        const y=this.scroll.scrollTop,h=this.scroll.clientHeight;
        const needs=slot=>slot.painted!==slot.data || slot.scale!==scale;
        const near=[];
        let pixels=0;
        for (const slot of this.pages) {
            const top=this.host.offsetTop+slot.el.offsetTop-y;
            const bottom=top+slot.el.offsetHeight;
            const visible=bottom>0&&top<h;
            slot.el.toggleAttribute('data-stale',Boolean(slot.canvas && needs(slot)));
            if (bottom>-h && top<h*2) {
                if (needs(slot) && slot.failed!==slot.data) near.push({slot,visible});
            } else if (slot.canvas) {
                pixels+=slot.canvas.width*slot.canvas.height;
                if (pixels>12000000 || Math.abs(slot.n-this.active)>5) {
                    slot.canvas.remove();slot.canvas=null;slot.painted=null;
                }
            }
        }
        try {
            near.sort((a,b)=>Number(b.visible)-Number(a.visible)||Math.abs(a.slot.n-this.active)-Math.abs(b.slot.n-this.active));
            for (const {slot} of near) {
                if (ticket!==this.ticket) break;
                const data=slot.data;
                let canvas;
                try {canvas=await raster(data,scale,ac.signal,clamp(devicePixelRatio||1,1.5,2.4));}
                catch(error) {
                    if (!ac.signal.aborted) {
                        slot.failed=data;
                        slot.canvas?.remove();slot.canvas=null;
                        this.notice('第 '+slot.n+' 页显示失败，'+error.message);
                    }
                    continue;
                }
                if (ticket!==this.ticket || data!==slot.data) break;
                if (!samePixels(slot.canvas,canvas)) {
                    if (slot.canvas) slot.canvas.replaceWith(canvas);else slot.el.prepend(canvas);
                    slot.canvas=canvas;
                }
                slot.painted=data;slot.scale=scale;
                slot.el.removeAttribute('data-stale');
                if (Math.abs(this.scroll.scrollTop-y)>h*0.45) break;
            }
        } finally {
            if (this.rendering===ac) {
                this.rendering=null;
                if (this.scroll.scrollTop!==y) this.queue();
            }
        }
    }
    location(e) {
        const sheet=(this.pointer?document.elementFromPoint(e.clientX,e.clientY):e.target)?.closest('.pd-sheet');
        const page=Number(sheet?.dataset.page);
        if (!page || !this.paper) return {};
        const slot=this.pages[page-1],map=this.paper.maps.pages[page-1];
        if (!map || slot?.painted!==slot?.data || !slot?.canvas) return {};
        const r=sheet.getBoundingClientRect();
        let x=(e.clientX-r.left)/this.scale,y=(e.clientY-r.top)/this.scale;
        const projected=this.rows?.find(b=>b.projected && b.page===page && y>=b.top-2 && y<=b.top+b.h+2 && x>=b.x-2 && x<=b.x+b.w+5);
        if (!projected && this.flow?.page===page) {
            const copy=this.flow.copies.findLast(c=>x>=c.toX && x<c.toX+c.w && y>=c.toY && y<c.toY+c.h);
            if (copy) {x+=copy.x-copy.toX;y+=copy.top-copy.toY;}
            else if (this.flow.clear.some(c=>x>=c.x && x<c.x+c.w && y>=c.top && y<c.top+c.h)) return {page,x,y};
        }
        const box=projected||hitAt(map,x,y);
        return {box,page,x,y,origin:box?null:locateLine(map,x,y)};
    }
    down(e) {
        if (e.button!==0 || this.pointer || !this.paper) return;
        const point=this.location(e);
        const handle=e.target.closest('.pd-grip');
        if (!point.page && !handle) return;
        if (handle) {
            e.preventDefault();
            this.drag={box:this.grip.box,factor:this.grip.factor,start:e.clientX};
        } else {
            if (e.pointerType!=='touch') e.preventDefault();
            if (e.pointerType!=='touch') this.onPointer('start',point,e);
        }
        this.hover(null);
        this.pointer={id:e.pointerId,x:e.clientX,y:e.clientY};
        this.host.setPointerCapture(e.pointerId);
    }
    move(e) {
        if (this.pointer && e.pointerId!==this.pointer.id) return;
        if (this.drag) {
            const {box,factor,start}=this.drag;
            const raw=factor*(1+(e.clientX-start)/(this.scale*box.w));
            this.drag.value=clamp(Math.round(raw*100)/100,0.02,3);
            this.previewWidth(box,this.drag.value,factor);
            this.onDrag(this.drag.value,false);
            return;
        }
        const point=this.location(e);
        if (this.pointer) {
            if (e.pointerType!=='touch') {
                this.onPointer('move',point,e);
                this.autoscroll(e);
            }
        } else {
            this.host.style.cursor=point.box?.points && ['text','cell','heading','caption'].includes(point.box.kind)?'text':point.box?'pointer':'default';
            this.hover(point.box);
        }
    }
    autoscroll(e) {
        cancelAnimationFrame(this.dragFrame);
        if (!this.pointer || !this.rows || this.drag || this.signal.aborted) return;
        const bounds=this.scroll.getBoundingClientRect();
        const edge=28;
        const dy=Math.min(0,e.clientY-bounds.top-edge)+Math.max(0,e.clientY-bounds.bottom+edge);
        if (!dy) return;
        this.dragFrame=requestAnimationFrame(()=>{
            if (!this.pointer || !this.rows || this.signal.aborted) return;
            const before=this.scroll.scrollTop;
            this.scroll.scrollTop+=clamp(dy*0.66,-26,26);
            if (before===this.scroll.scrollTop) return;
            const point=this.location({clientX:e.clientX,clientY:clamp(e.clientY,bounds.top+1,bounds.bottom-1)});
            this.onPointer('move',point,e);
            this.autoscroll(e);
        });
    }
    up(e,cancel=false) {
        if (!this.pointer || this.pointer.id!==e.pointerId) return;
        cancelAnimationFrame(this.dragFrame);
        const start=this.pointer,drag=this.drag;
        this.pointer=null;this.drag=null;
        if (drag) {
            this.onDrag(cancel?null:drag.value,true);
        } else if (!cancel && e.pointerType==='touch' && Math.hypot(e.clientX-start.x,e.clientY-start.y)<10) {
            const element=document.elementFromPoint(e.clientX,e.clientY);
            const point=this.location({target:element,clientX:e.clientX,clientY:e.clientY});
            if (point.page) this.onPointer('start',point,e);
        }
        this.onPointer('end',{},e);
    }
    hover(box) {
        if (this.hoverBox===box) return;
        this.hoverEl?.remove();
        this.hoverBox=box;
        if (box && !box.projected) this.hoverEl=this.marker(box,'pd-hover');
    }
    marker(box,cls) {
        const mark=el('span',cls);
        place(mark,box,this.scale);
        this.pages[box.page-1]?.layer.append(mark);
        return mark;
    }
    measure(text,base) {
        this.canvas.font=fontFor(base);
        return this.canvas.measureText(text).width;
    }
    clear() {
        this.hover(null);
        for (const p of this.pages) if (p.layer.childElementCount) p.layer.replaceChildren();
        this.rows=null;this.grip=null;this.flow=null;
    }
    pick(boxes,factor) {
        this.clear();
        if (!boxes?.length) return;
        for (const b of boxes) this.marker(b,'pd-picked');
        if (factor) this.handle(boxes[0],factor);
    }
    handle(box,factor) {
        const grip=el('button','pd-grip');
        grip.type='button';
        grip.setAttribute('aria-label','拖动调整图片宽度，方向键微调');
        grip.style.left=px((box.x+box.w)*this.scale);
        grip.style.top=px((box.top+box.h)*this.scale);
        grip.addEventListener('keydown',e=>{
            if (!/^Arrow/.test(e.key)) return;
            e.preventDefault();this.onDrag(clamp(factor+(/Right|Up/.test(e.key)?0.01:-0.01),0.02,3),true);
        });
        this.pages[box.page-1]?.layer.append(grip);
        this.grip={box,factor};
    }
    previewWidth(box,value,factor) {
        const slot=this.pages[box.page-1];
        if (!slot?.canvas) return;
        this.clear();
        const w=box.w*value/factor,h=box.h*value/factor;
        const x=box.x+(box.w-w)/2;
        const rect={...box,x,w,h};
        this.marker(box,'pd-mask');
        const ghost=el('canvas','pd-img-ghost'),source=slot.canvas;
        const ratio=source.width/slot.data.trace.width;
        if (box.w*box.h*ratio*ratio>10000000) return;
        ghost.width=Math.ceil(box.w*ratio);ghost.height=Math.ceil(box.h*ratio);
        ghost.getContext('2d').drawImage(source,box.x*ratio,box.top*ratio,ghost.width,ghost.height,0,0,ghost.width,ghost.height);
        place(ghost,rect,this.scale);
        slot.layer.append(ghost);
        this.marker(rect,'pd-picked');
        const label=this.marker({...rect,x:x+w,top:rect.top+h},'pd-grip-label');
        label.textContent=Math.round(value*100)+'%';
        label.style.width=label.style.height='auto';
    }
    continuation(flow) {
        const slot=this.pages[flow.page-1],source=slot?.canvas;
        if (!source || slot.painted!==slot.data) return;
        this.flow=flow;
        const rx=source.width/slot.data.trace.width,ry=source.height/slot.data.trace.height;
        for (const b of flow.clear) this.marker({...b,page:flow.page},'pd-mask');
        this.strips??=[];
        for (const [i,b] of flow.copies.entries()) {
            const w=Math.round(b.w*rx),h=Math.round(b.h*ry);
            if (w<1 || h<1) continue;
            const canvas=this.strips[i]??=el('canvas','pd-continuation');
            const sx=Math.round(b.x*rx),sy=Math.round(b.top*ry);
            const key=[this.ticket,flow.page,sx,sy,w,h].join(',');
            if (canvas.dataset.region!==key) {
                if (canvas.width!==w) canvas.width=w;
                if (canvas.height!==h) canvas.height=h;
                const ctx=canvas.getContext('2d',{alpha:false});
                ctx.fillStyle='white';ctx.fillRect(0,0,w,h);
                ctx.drawImage(source,sx,sy,w,h,0,0,w,h);
                canvas.dataset.region=key;
            }
            place(canvas,{x:b.toX,top:b.toY,w:w/rx,h:h/ry},this.scale);
            slot.layer.append(canvas);
        }
    }
    drawText({boxes,rows,flow,start,end,caret,focus,composition,preview=true}) {
        this.clear();this.rows=preview || !rows?.[0]?.projected?rows:null;
        if (!rows?.length) return;
        if (preview && rows[0].projected) {
            for (const b of boxes) this.marker(b,'pd-mask');
            if (flow) this.continuation(flow);
            for (const b of rows) {
                const line=this.marker(b,'pd-provisional'+(composition?' pd-composing':''));
                line.textContent=b.text||'\u200b';
                const natural=this.measure(b.text,b);
                line.style.font=fontFor(b,this.scale);
                line.style.lineHeight=px(b.h*this.scale);
                line.style.width=px((natural||b.w)*this.scale);
                if (natural>0) line.style.transform='scaleX('+b.w/natural+')';
            }
        }
        for (const rect of selectionRects(rows,start,end)) this.marker(rect,'pd-selection');
        const row=rowAt(rows,caret),x=cursorX(row,caret);
        const page=this.pages[row.page-1];
        if (!page) return;
        if (focus && start===end) this.marker({...row,x,w:1.6/this.scale},'pd-insert');
        Object.assign($('pdInput').style,{top:px(this.host.offsetTop+page.el.offsetTop+row.top*this.scale),
            left:px(this.host.offsetLeft+page.el.offsetLeft+x*this.scale),height:px(row.h*this.scale)});
        return {...row,x,w:1};
    }
}
