import {buildIndex} from './index.mjs';
import {align} from './alignment.mjs';
import {tracePage} from './glyphs.mjs';
import {summary} from './report.mjs';

export function spliceLayout(base,suffix) {
    const prefix=suffix.build?.prefix||0;
    if (!prefix) return suffix;
    if (!base || base.build?.verified!==true || prefix>=base.pageCount ||
        prefix<1 || !Number.isSafeInteger(prefix) || JSON.stringify(base.paths)!==JSON.stringify(suffix.paths))
        throw new Error('章节与原稿版本不匹配，需重新排版');
    const pages={};
    let count=0;
    for (let page=1;page<=prefix+suffix.pageCount;page++) {
        const marks=page<=prefix ? base.pages[page] : suffix.pages[page-prefix];
        pages[page]=marks||[];
        count+=pages[page].length;
    }
    return {...suffix,pages,count,pageCount:prefix+suffix.pageCount,truncated:base.truncated||suffix.truncated};
}
const libUrl=new URL('../../vendor/pdfjs/',import.meta.url);
export async function pdfLibrary() {
    const lib=await import('../../vendor/pdfjs/build/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc=new URL('build/pdf.worker.min.mjs',libUrl).href;
    return lib;
}
export async function openPaper(result,{project,mainPath,revision,base,signal,cache,onProgress}) {
    const lib=await pdfLibrary();
    const layout=spliceLayout(base?.layout,result.layout);
    const data=new Uint8Array(await result.blob.arrayBuffer());
    signal.throwIfAborted();
    const task=lib.getDocument({data,isEvalSupported:false,cMapPacked:true,
        cMapUrl:new URL('cmaps/',libUrl).href,standardFontDataUrl:new URL('standard_fonts/',libUrl).href,
        wasmUrl:new URL('wasm/',libUrl).href,enableXfa:false,maxImageSize:48000000});
    let released=false;
    function dispose(){
        if (released) return;
        released=true;
        task.destroy().catch(()=>{});
    }
    signal.addEventListener('abort',dispose,{once:true});
    try {
        const doc=await task.promise;
        signal.throwIfAborted();
        const prefix=layout.build?.prefix||0;
        const pages=prefix?base.pages.slice(0,prefix):[];
        if (prefix && (pages.length!==prefix || layout.pageCount!==pages.length+doc.numPages))
            throw new Error('章节分页与预览不一致');
        const total=doc.numPages+prefix;
        if (total>2000) throw new Error('文件超过直编视图可载入的 2000 页，请返回工作台分章编辑');
        const traces=pages.map(p=>p.trace);
        let remaining=500000;
        for (const trace of traces) remaining-=trace.glyphs.length;
        for (let i=1;i<=doc.numPages;i++) {
            signal.throwIfAborted();
            const pdf=await doc.getPage(i);
            const vp=pdf.getViewport({scale:1});
            if (!Number.isFinite(vp.width+vp.height)||Math.min(vp.width,vp.height)<1 || Math.max(vp.width,vp.height)>32000)
                throw new Error('无法显示此 PDF 纸张大小');
            let trace;
            if (remaining>0 && layout.pages?.[prefix+i]?.length) {
                try { trace=await tracePage(pdf,lib.OPS,Math.min(remaining,80000)); }
                catch (error) {signal.throwIfAborted();}
            }
            trace||={width:vp.width,height:vp.height,glyphs:[],images:[],skipped:1};
            remaining-=trace.glyphs.length;
            traces.push(trace);
            pages.push({pdf,trace});
            if (i%6===0) {
                onProgress?.(prefix+i,total);
                await new Promise(resolve=>setTimeout(resolve,0));
            }
        }
        signal.throwIfAborted();
        const index=buildIndex(project.files,mainPath,layout,cache);
        const maps=align(index,layout,traces);
        const limited=layout.truncated || traces.some(t=>t.truncated) || remaining<=0 ||
            Array.from(index.active.values()).some(f=>f.truncated);
        const verified=layout.build?.verified===true;
        return {...result,layout,summary:summary(layout),verified,index,maps,project,mainPath,revision,pages,limited,dispose};
    } catch (e) {
        dispose();
        throw e;
    } finally {
        signal.removeEventListener('abort',dispose);
    }
}

// Use the actual PDF renderer for previews, optimization trials and export
// comparisons. Bound backing-store size even for unusually large sheets.
export async function raster(page,scale,signal,quality=1) {
    signal.throwIfAborted();
    const {width,height}=page.trace;
    const ratio=Math.min(scale*quality,Math.sqrt(10000000/(width*height)),7500/Math.max(width,height));
    const viewport=page.pdf.getViewport({scale:ratio});
    const canvas=document.createElement('canvas');
    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
    const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
    const render=page.pdf.render({canvasContext:ctx,viewport,background:'white'});
    function abort(){render.cancel();}
    signal.addEventListener('abort',abort,{once:true});
    try {await render.promise;signal.throwIfAborted();return canvas;}
    finally {signal.removeEventListener('abort',abort);}
}
export function samePixels(a,b) {
    if (!a || !b || a.width!==b.width || a.height!==b.height) return false;
    const first=a.getContext('2d'),second=b.getContext('2d');
    for(let y=0;y<a.height;y+=128) {
        const h=Math.min(128,a.height-y);
        const p=new Uint32Array(first.getImageData(0,y,a.width,h).data.buffer);
        const q=new Uint32Array(second.getImageData(0,y,a.width,h).data.buffer);
        for (let j=0;j<p.length;j++) if (p[j]!==q[j]) return false;
    }
    return true;
}
