import {$} from './view.mjs';
import {isRun} from './index.mjs';
import {RunBuffer,changeHeading,changeWidth,changePlacement,changeReference,renameLabel,
    editMacro,editGrid,movePoint} from './edits.mjs';
import {compare} from './report.mjs';
import {raster} from './paper.mjs';

const names={heading:'标题',caption:'图表题',text:'正文',math:'公式',image:'图片',reference:'交叉引用',
    citation:'文献引用',label:'标签',macro:'宏调用',argument:'宏参数',definition:'宏定义',table:'表格',cell:'单元格',
    float:'浮动体',drawing:'TikZ 图形',source:'源码',include:'子文件'};
export const kindLabel=node=>names[node.kind]||'源码';
const short=(s,n=260)=>s.length>n?s.slice(0,n)+'…':s;
function create(tag,cls='',...children) {
    const e=document.createElement(tag);
    if (cls) e.className=cls;
    e.append(...children);
    return e;
}
const text=(value,cls='')=>create('p',cls,value);
const row=(...children)=>create('div','pd-row',...children);
const group=(...children)=>create('section','',...children);
const sub=title=>create('h3','',title);
const title=value=>create('h2','',value);
const field=(caption,input)=>create('label','',caption,input);
const code=(raw,cls='')=>create('pre',cls,raw);
const option=(label,value)=>new Option(label,String(value));
function dropdown(options,value='') {
    const select=create('select');
    for (const entry of options) select.add(typeof entry==='string'?option(entry,entry):option(entry[0],entry[1]));
    if (value!=='' || options.includes('')) select.value=String(value);
    return select;
}
function input(value,type='text') {
    const control=create('input');
    control.type=type;
    control.value=value;
    control.spellcheck=false;
    return control;
}
function numeric(value,min,max,step=1) {
    const field=input(value,'number');
    Object.assign(field,{min,max,step});
    return field;
}
function paragraph(value) {
    const field=create('textarea');
    field.value=value;
    field.rows=3;field.spellcheck=false;
    return field;
}
function details(caption,...items) {
    return create('details','',create('summary','',caption),...items);
}
const asNumber=item=>item?(item.number||'未编号')+(item.page?' · 第 '+item.page+' 页':''):'无';
const byKey=(index,key)=>index.nodes.find(n=>n.kind==='label'&&n.keys.some(k=>k.key===key));

// A draft and the verified PDF use different object instances. Preserve
// temporary form values by control identity, never by a positional index.
function panelControls() {
    const controls=new Map();
    for (const el of $('pdEdit').querySelectorAll('input,select,textarea')) {
        const label=el.closest('label');
        const name=el.id || el.getAttribute('aria-label') || (label && Array.from(label.childNodes)
            .filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent).join('').trim());
        if (name) controls.set(el.type+' '+name,el);
    }
    return controls;
}
export class Inspector {
    constructor(desk) {
        this.d=desk;
        const root=$('pdEdit'),options={signal:desk.signal};
        root.addEventListener('compositionstart',e=>{this.ime=e.target;},options);
        const clear=()=>{this.ime=null;};
        root.addEventListener('compositionend',clear,options);
        root.addEventListener('focusout',clear,options);
    }
    async release(signal) {
        // Finishing a background build must not interrupt a native IME
        // composition or discard the last pointer event of a drag.
        while (this.ime?.isConnected || this.d.view.pointer) {
            signal.throwIfAborted();
            await new Promise(resolve=>setTimeout(resolve,40));
        }
    }
    saveFields() {
        const root=$('pdEdit'),fields=[];
        for (const [key,el] of panelControls()) fields.push({
            key,value:el.value,checked:el.checked,focus:el===document.activeElement,
            from:el.selectionStart,to:el.selectionEnd,top:el.scrollTop
        });
        return {fields,top:root.scrollTop,all:this.showAll,insert:this.inserting};
    }
    restoreFields(state) {
        if (state.insert && this.d.input.active) this.insertReference(false);
        if (state.all) this.expandList?.();
        const controls=panelControls();
        for (const s of state.fields) {
            const el=controls.get(s.key);
            if (!el) continue;
            if (el.type==='checkbox') el.checked=s.checked;
            else if (el.value!==s.value) {
                if (el.tagName==='SELECT' && !Array.from(el.options).some(o=>o.value===s.value)) continue;
                el.value=s.value;
                if (el.tagName==='SELECT') el.dispatchEvent(new Event('change'));
                else if (el.type==='search' || el.id==='pdImageWidth') el.dispatchEvent(new Event('input'));
            }
            if (s.focus) el.focus({preventScroll:true});
            if (Number.isInteger(s.from)) el.setSelectionRange(s.from,s.to);
            el.scrollTop=s.top;
        }
        $('pdEdit').scrollTop=state.top;
    }
    button(caption,fn,cls='') {
        const control=create('button',cls,caption);
        control.type='button';
        control.addEventListener('click',()=>this.d.run(fn));
        return control;
    }
    main(label,fn) {return this.button(label,fn,'primary');}
    heading(node) {
        const levels=['part','chapter','section','subsection','subsubsection','paragraph','subparagraph'];
        if (!levels.includes(node.heading)) return;
        const select=dropdown(levels,node.heading);
        const apply=this.button('更新层级',()=>this.d.change(node,[changeHeading(this.d.index,node,select.value)],'更改标题层级'));
        select.setAttribute('aria-label','标题层级');
        this.card.append(row(select,apply));
    }
    edit() {
        const d=this.d,n=d.selected;
        const root=$('pdEdit');
        this.showAll=false;this.inserting=false;this.expandList=null;
        root.replaceChildren();
        root.scrollTop=0;
        this.card=group();
        this.current=null;
        if (!n) {
            this.card.append(title('在纸面上编辑'),text('点正文输入，拖选文字调整格式。点公式、引用或图片，修改对应的 LaTeX 内容。'));
            if (d.paper && !d.paper.maps.coverage.mapped)
                this.card.append(text('这份 PDF 缺少可确认的字形映射。请从下方文档结构或源码定位。','pd-warn'));
            if (!d.paper) this.card.append(this.button('查看主文件',()=>d.showTab('Source')));
        } else {
            const id=kindLabel(n)+(n.kind==='math'?' · '+(n.name|| (n.display?'行间':'行内')):'');
            const head=row(title(id),this.button('查看源码',()=>d.source(n)));
            this.current=code('');
            this.current.id='pdOrigin';
            const box=d.paper?.maps.byId.get(n.id)?.[0];
            this.card.append(head,text(n.path+' · 第 '+n.line+' 行'+(box?' · 第 '+box.page+' 页':'')),this.current);
            this.origin();
            if (d.index.byId.get(n.id)===n) {
                if (isRun(n)) {
                    if (d.input.active) {
                        this.card.append(text('在纸面继续输入。选中后按 Ctrl + B 或 Ctrl + I 设置格式。'));
                    } else this.plain(n);
                    if (n.kind==='heading') this.heading(n);
                }
                if (n.kind==='macro'||n.kind==='argument') this.macro(n);
                if (n.kind==='math') this.card.append(this.main('编辑公式',()=>d.formula(n)));
                if (n.kind==='label') this.label(n);
                if (n.kind==='reference'||n.kind==='citation') this.reference(n);
                if (n.kind==='image') this.image(n);
                if (n.kind==='table'||n.table) this.table(n);
                if (n.kind==='drawing') this.drawing(n);
                const parent=n.kind==='float'?n:d.index.byId.get(n.parent);
                if (parent) this.float(parent);
                const labels=d.index.nodes.filter(l=>l.kind==='label' && l.path===n.path && l!==n &&
                    ((parent && l.start>parent.start && l.end<parent.end) || (l.line>=n.line && l.line<=n.last)));
                if (labels.length) {
                    const related=create('div','pd-chips');
                    for (const label of labels) related.append(this.button('标签 '+label.keys[0]?.key,()=>d.choose(label)));
                    this.card.append(related);
                }
            }
        }
        root.append(this.card);
        if (d.error) root.prepend(group(text(d.error,'pd-bad'),this.button('查看日志',()=>d.showTab('Report'))));
        this.outline(root);
    }
    origin() {
        const d=this.d,n=d.selected;
        if (!this.current || !n || !this.current.isConnected && !this.card.contains(this.current)) return;
        const file=d.model.get(n.path);
        const b=d.input.active?.buffer;
        if (!file) return;
        this.current.textContent=short(file.text.slice(b?.start??n.start,b?.end??n.end),700);
    }
    plain(n) {
        const d=this.d,file=d.model.get(n.path);
        const buffer=new RunBuffer(file,n.start,n.end);
        const body=paragraph(buffer.value);
        this.card.append(field('文字内容',body),this.main('更新文字',()=>{
            if (n.kind!=='text' && /\n/.test(body.value)) throw new Error('请保留单段内容');
            d.change(n,[buffer.change(file.text,body.value)?.change],'编辑'+kindLabel(n));
        }));
    }
    outline(root) {
        const d=this.d,index=d.index;
        const complete=index.nodes.filter(n=>!n.hidden || n.kind==='label' || n.kind==='definition');
        if (!complete.length) return;
        const filter=input('','search');
        filter.placeholder='查找正文、公式、标签…';
        filter.setAttribute('aria-label','查找文档对象');filter.className='pd-find';
        const list=create('div','pd-list');
        const rendered=complete.map(n=>{
            const name=n.kind==='macro'||n.kind==='argument'||n.kind==='definition'?'\\'+n.name+' '+n.value:
                n.keys?.map(k=>k.key).join(', ') || n.image?.file?.value || n.value ||
                (n.kind==='cell'?'空单元格':n.kind==='math'?index.files.get(n.path).text.slice(n.a,n.b).trim():n.name);
            return {n,name:name||kindLabel(n)};
        });
        function main(n){return ['heading','macro','argument','math','image','table','drawing','label','reference','citation'].includes(n.kind);}
        let all=false,limit=50;
        this.expandList=()=>{this.showAll=all=!all;limit=50;toggle.textContent=all?'重点':'全部';paint();};
        const toggle=this.button('全部',this.expandList);
        const paint=()=>{
            const query=filter.value.trim().toLowerCase();
            list.replaceChildren();
            const filtered=rendered.filter(({n,name})=>query?(name+' '+kindLabel(n)+' '+n.path).toLowerCase().includes(query):all||main(n));
            if (!filtered.length) list.append(text(query?'没有匹配的对象':'点“全部”可查看正文和源码对象。'));
            for (const {n,name} of filtered.slice(0,limit)) {
                const page=d.paper?.maps.byId.get(n.id)?.[0]?.page;
                const item=this.button('',()=>{
                    if (this.d.index!==index) {this.edit();d.notice('索引已更新，请重新选择');return;}
                    d.choose(n,{scroll:true});
                });
                item.title=n.path+' · 第 '+n.line+' 行';
                item.setAttribute('aria-current',String(n===d.selected));
                item.append(create('small','',kindLabel(n)),create('span','',short(name,100)),create('small','',page?'P'+page:'L'+n.line));
                list.append(item);
            }
            if (filtered.length>limit) list.append(this.button('继续显示',()=>{limit+=50;paint();}));
        };
        filter.addEventListener('input',()=>{limit=50;paint();});
        paint();
        root.append(group(row(sub('文档结构'),toggle),filter,list));
    }
    macro(node) {
        const d=this.d,index=d.index,def=node.definition;
        const calls=index.calls.get(def.name)||[];
        const value=input(node.argValue??node.value);
        const links=create('div','pd-chips');
        for (const [i,item] of calls.slice(0,20).entries()) links.append(this.button('第 '+(i+1)+' 处',()=>d.choose(item,{scroll:true})));
        const apply=shared=>d.change(node,[editMacro(index,node,value.value,shared)],shared?'更新宏定义':'替换本次宏调用');
        this.card.append(sub(node.chain.map(n=>'\\'+n.name).join(' → ')),
            text(def.path+' 第 '+def.line+' 行 · 索引到 '+calls.length+' 处调用'),
            ...node.chain.map(n=>code(index.files.get(n.path).text.slice(n.start,n.end))),links);
        if (node.kind==='argument') {
            this.card.append(field('本次调用的参数',value),this.main('更新参数',()=>apply(false)),
                text('只改参数中的文字，保留宏定义和其他调用。'),this.button('定位宏定义',()=>d.source(def)));
            return;
        }
        this.card.append(field('显示内容',value),row(this.main('仅改此处',()=>apply(false)),this.button('修改宏定义',()=>apply(true))),
            text('仅改此处会将此调用替换为带分组的文字。修改定义会影响引用它的全部位置，动态调用也可能受影响。'),
            this.button('定位宏定义',()=>d.source(def)));
    }
    reference(node) {
        const d=this.d,index=d.index;
        const cite=node.kind==='citation';
        const keys=node.keys.map(k=>k.key);
        const value=input(keys.join(', '));
        const options=this.keys(cite);
        const select=dropdown([['选择已有的键',''],...options.map(key=>[key,key])]);
        select.addEventListener('change',()=>{if (select.value) value.value=select.value;});
        this.card.append(text('当前排版 '+(node.value||'编号由编译器生成')),field('引用目标',select),field('引用键',value),
            this.main('更新引用',()=>d.change(node,[changeReference(index,node,value.value)],'更新引用')));
        for (const key of keys.slice(0,10)) {
            const label=byKey(index,key);
            const bib=d.model.references().bibliography.find(b=>b.key===key);
            if (cite && bib) this.card.append(this.button('查看文献 '+key,()=>d.showTab('Source',{path:bib.path,start:bib.offset,end:bib.offset})));
            if (!cite && label) this.card.append(this.button('查看标签 '+key,()=>d.choose(label,{scroll:true})));
        }
    }
    keys(cite) {
        const d=this.d;
        return [...new Set(cite?d.model.references().bibliography.map(item=>item.key):
            d.index.nodes.filter(n=>n.kind==='label').flatMap(n=>n.keys.map(k=>k.key)))];
    }
    insertReference(focus=true) {
        const d=this.d;
        this.inserting=true;
        const type=dropdown([['交叉引用','ref'],['公式编号','eqref'],['页码','pageref'],['文献','cite']]);
        const value=input('');
        const select=dropdown([]);
        const refresh=()=>{
            const keys=this.keys(type.value==='cite');
            select.replaceChildren(option('选择已有的键',''),...keys.map(k=>option(k,k)));
            value.value='';
        };
        type.addEventListener('change',refresh);refresh();
        select.addEventListener('change',()=>{value.value=select.value;});
        this.card.append(field('插入类型',type),field('已有目标',select),field('引用键',value),
            this.main('插入引用',()=>{
                if (!/^[^\s,\\{}\[\]%#$&^~\u0000-\u001f]+$/u.test(value.value)) throw new Error('请输入有效的引用键');
                d.input.insert('\\'+type.value+'{'+value.value+'}','插入引用');
            }));
        if (focus) type.focus();
    }
    label(node) {
        const d=this.d,index=d.index;
        const key=node.keys[0]?.key;
        if (!key) {this.card.append(text('无法读取标签，请检查源码'));return;}
        const refs=index.nodes.filter(n=>n.kind==='reference'&&n.keys.some(k=>k.key===key));
        const replacement=input(key);
        this.card.append(text(asNumber(index.labels.get(key))+' · '+refs.length+' 处显式引用'),
            field('标签名称',replacement),this.main('同步重命名',()=>d.change(node,renameLabel(index,key,replacement.value),'同步重命名标签')),
            text('同步修改已识别的标签和字面引用。宏生成的引用请另行核对。'));
        for (const n of refs.slice(0,12)) this.card.append(this.button(n.path+' · 第 '+n.line+' 行',()=>d.choose(n,{scroll:true})));
    }
    image(node) {
        const d=this.d,index=d.index;
        const {width,canInsert,file}=node.image;
        this.card.append(sub(file.value));
        if (!width && !canInsert) {
            this.card.append(text('当前尺寸含组合参数或变换，可在源码中调整。'));return;
        }
        const percent=Math.round((width?.value||1)*10000)/100;
        const amount=numeric(percent,2,300,0.1);
        const slider=input(percent,'range');
        Object.assign(slider,{min:2,max:Math.max(120,percent),step:1,id:'pdImageRange'});
        amount.id='pdImageWidth';
        amount.setAttribute('aria-label','图宽百分比');
        const apply=()=>this.width(node,amount.valueAsNumber/100);
        const preview=()=>{
            const box=d.paper?.maps.byId.get(node.id)?.[0];
            if (box && width && Number.isFinite(amount.valueAsNumber) && amount.valueAsNumber>=2 && amount.valueAsNumber<=300)
                d.view.previewWidth(box,amount.valueAsNumber/100,width.value);
        };
        slider.addEventListener('input',()=>{amount.value=slider.value;preview();});
        amount.addEventListener('input',()=>{slider.value=amount.value;preview();});
        this.card.append(field('图片宽度 · 相对 \\'+(width?.unit||'linewidth'),slider),
            row(amount,create('span','','%'),this.main('应用宽度',apply)),this.button('恢复预览',()=>{amount.value=slider.value=percent;d.draw();}));
        if (width) {
            this.card.append(text('拖动纸面右下角手柄，松开后写入图宽。'));
            if (d.fresh && d.paper.verified && d.paper.layout.pageCount>1 && width.value>=0.03) {
                const minimum=numeric(Math.max(2,Math.floor(percent)-10),2,percent,1);
                const target=numeric(d.paper.pages.length-1,1,d.paper.pages.length-1);
                const placements=input('1','checkbox');
                this.trialButton=this.main('开始试排',()=>d.search(node,{
                    target:target.valueAsNumber,minimum:minimum.valueAsNumber/100,tryPlacement:placements.checked
                }));
                this.trialStatus=text('每个候选都在独立副本上完整编译。最多试 16 个，采用前请检查版面。');
                const area=details('试排并减少页数',field('目标页数',target),field('最小图宽（%）',minimum));
                if (index.byId.get(node.parent)?.kind==='float') area.append(create('label','',placements,'先尝试调整浮动位置'));
                area.append(this.trialButton,this.trialStatus);
                area.open=true;
                this.card.append(area);
            } else if (!d.fresh || !d.paper.verified) this.card.append(text('完整编译后可试排不同的图片宽度。'));
        }
    }
    width(n,value) {
        this.d.change(n,[changeWidth(this.d.index,n,value)],'调整图片宽度');
    }
    drag(value,finish) {
        const d=this.d;
        const n=d.selected;
        if (n?.kind!=='image') return;
        if (finish) {
            if (value!=null && value!==n.image?.width?.value) this.width(n,value);
            else d.draw();
        } else if ($('pdImageWidth')) $('pdImageWidth').value=$('pdImageRange').value=Math.round(value*100);
    }
    progress(option,i,n) {
        const message='试排 '+i+' / '+n+' · '+option.name;
        if (this.trialButton) this.trialButton.disabled=true;
        if (this.trialStatus) this.trialStatus.textContent=message;
        this.d.status('busy',message);
    }
    endProgress() {
        if (this.trialButton) this.trialButton.disabled=false;
        if (this.trialStatus) this.trialStatus.textContent='试排结束，原稿保持不变。';
    }
    float(node) {
        const d=this.d;
        const current=node.placement?.value||'';
        const options=[...new Set(['','htbp','!htbp','ht','t','b','p','tbp',current])];
        const select=dropdown(options.map(value=>[value||'模板默认',value]),current);
        this.card.append(field('浮动位置',select),
            this.button('应用位置',()=>d.change(node,[changePlacement(d.index,node,select.value)],'调整浮动位置')),
            text('h 原处 · t 页首 · b 页底 · p 浮动页。最终位置由 LaTeX 决定。'));
    }
    table(node) {
        const d=this.d,index=d.index;
        const table=node.table?index.byId.get(node.table):node;
        if (!table?.grid) return;
        const {rows,columns,simple}=table.grid;
        const file=index.files.get(node.path);
        const grid=create('table');
        const children=index.nodes.filter(n=>n.table===table.id);
        const content=new Map();
        for (const child of children) {
            const key=child.row+','+child.col;
            if (!content.has(key)) content.set(key,child);
        }
        for (const [y,r] of rows.slice(0,50).entries()) {
            const tr=create('tr');
            for (const [x,cell] of r.cells.slice(0,32).entries()) {
                const child=content.get(y+','+x);
                const value=file.text.slice(cell.start,cell.end);
                const btn=this.button(value||'空',()=>{
                    if (child) d.choose(child,{scroll:true,formula:child.kind==='math'});
                    else d.showTab('Source',{path:file.path,start:cell.start,end:cell.end});
                });
                btn.title=value||'空单元格';
                btn.setAttribute('aria-current',String(child===node));
                btn.setAttribute('aria-label','第 '+(y+1)+' 行第 '+(x+1)+' 列 '+short(value,50));
                tr.append(create('td','',btn));
            }
            grid.append(tr);
        }
        this.card.append(sub('表格 · '+rows.length+' 行，'+(simple?columns.length+' 列':'复杂列格式')),
            create('div','pd-gridwrap',grid));
        if (rows.length>50 || rows.some(r=>r.cells.length>32)) this.card.append(text('网格预览前 50 行、32 列，其他单元格可通过文档结构定位。'));
        if (!simple) this.card.append(text('含合并单元格或特殊分隔。请在源码中调整行列。'));
        else if (node.table) {
            const tools=create('div','pd-chips');
            for (const [verb,name] of [['row+','下方加行'],['row-','删除此行'],['column+','右侧加列'],['column-','删除此列']]) {
                const button=this.button(name,()=>{
                    const edits=editGrid(index,table,verb,node.row,node.col);
                    d.change(table,edits,name);
                });
                button.disabled=verb==='row-'&&rows.length===1 || verb==='column-'&&columns.length===1;
                tools.append(button);
            }
            this.card.append(tools);
        }
    }
    drawing(node) {
        const d=this.d,index=d.index;
        if (!node.points.length) {
            this.card.append(text('当前图形没有可直接调整的数值坐标。'));return;
        }
        const select=dropdown(node.points.map((p,i)=>[(i+1)+' · ('+p.x.value+', '+p.y.value+')',i]));
        const x=input(''),y=input('');
        const update=()=>{const p=node.points[+select.value];x.value=p.x.value;y.value=p.y.value;};
        select.addEventListener('change',update);update();
        this.card.append(field('路径坐标',select),row(field('横坐标',x),field('纵坐标',y)),
            this.main('更新坐标',()=>d.change(node,movePoint(index,node,+select.value,x.value,y.value),'调整 TikZ 坐标')),
            text('仅修改显式数值坐标，保留变换、单位与绘图命令。'));
    }
    impact(diff,section) {
        const {before,after,added,removed,changedKeys,changes}=diff;
        if (before.pages) section.append(text('页数 '+before.pages+' → '+after.pages+'　警告 '+before.warnings+' → '+after.warnings));
        if (added.length) section.append(text('新增 '+added.length+' 条警告','pd-warn'));
        if (removed.length) section.append(text('消除 '+removed.length+' 条警告','pd-good'));
        for (const item of changedKeys.slice(0,25))
            section.append(text(item.kind+' '+item.key+'　'+asNumber(item.from)+' → '+asNumber(item.to)));
        if (changedKeys.length>25) section.append(text('另有 '+(changedKeys.length-25)+' 个编号变化'));
        for (const change of changes.slice(0,25)) {
            section.append(sub(change.path+' · 第 '+change.line+' 行'));
            if (change.original) section.append(code('− '+short(change.original,400),'pd-del'));
            if (change.replacement) section.append(code('+ '+short(change.replacement,400),'pd-add'));
        }
        if (!changes.length && !changedKeys.length && !added.length && !removed.length && before.pages===after.pages)
            section.append(text('没有检测到内容、编号或警告变化。'));
    }
    renderTrial(t) {
        const d=this.d;
        const section=group(title('试排结果'));
        if (t.chosen) {
            section.append(sub(t.chosen.name+' · '+t.impact.before.pages+' 页 → '+t.impact.after.pages+' 页'),
                text('当前源码尚未改动。请核对缩放、清晰度与图表位置。'));
            const compare=create('div','pd-comparison');
            const sourcePage=t.base.maps.byId.get(t.image.id)?.[0]?.page||1;
            for (const [name,paper] of [['当前',t.base],['候选',t.paper]]) {
                const equivalent=paper.index.nodes.find(n=>n.path===t.image.path && n.kind==='image' && n.start===t.image.start);
                const page=paper.maps.byId.get(equivalent?.id)?.[0]?.page||Math.min(sourcePage,paper.pages.length);
                const figure=create('figure','',create('figcaption','',name+' · 第 '+page+' 页'));
                compare.append(figure);
                const data=paper.pages[page-1];
                raster(data,260/data.trace.width,d.signal).then(canvas=>{
                    if (d.trial===t && figure.isConnected) figure.prepend(canvas);
                }).catch(()=>{});
            }
            section.append(compare,code('− '+t.chosen.change.original+'\n+ '+t.chosen.change.replacement),
                row(this.main('应用试排',()=>d.acceptTrial()),this.button('放弃',()=>{d.discardTrial();this.report();})));
            if (t.impact.changedKeys.length) section.append(text('有 '+t.impact.changedKeys.length+' 个标签的页码变化。'));
        } else {
            section.append(text('已检查 '+t.results.length+' 个候选，没有同时满足页数、编号和警告条件的方案。原稿保持不变。'),
                this.button('调整条件',()=>{d.discardTrial();d.choose(t.image,{scroll:true});}));
        }
        const rows=t.results.map(r=>text(r.name+' · '+(r.error||r.impact.after.pages+' 页 · '+r.impact.after.warnings+' 条警告')));
        section.append(details('全部候选 · '+rows.length,...rows));
        return section;
    }
    report() {
        const d=this.d,p=d.paper;
        const root=$('pdReport');
        root.replaceChildren();
        if (d.trial) {root.append(this.renderTrial(d.trial));root.scrollTop=0;}
        if (d.error) {
            root.append(group(title('编译未通过'),text(d.error,'pd-bad'),
                text(p?'纸面保留上次成功排版，源码修改仍在。':'可在源码视图修正后重新编译。'),
                code(d.log.slice(-2300)),row(this.button('打开源码',()=>d.showTab('Source')),this.button('重试',()=>d.build({full:true})))));
        }
        const info=group(title('排版检查'));
        if (p) {
            const layout=p.layout,stats=p.summary,b=layout.build;
            const mode=b.mode==='chapters'?'章节增量':b.mode==='incremental'?'辅助文件复用':'完整编译';
            const state=!d.fresh?'源码有新修改':p.verified?'已完整编译':'增量预览待校验';
            info.append(sub(p.pages.length+' 页 · '+state),
                text(p.engine+' · '+mode+' · '+b.passes+' 遍 · '+(b.elapsedMs/1000).toFixed(2)+' 秒'));
            if (b.restored) info.append(text('复用 '+b.restored+' 个辅助文件'+(b.reusedBib?'和文献表':'')+(b.prefix?'，沿用前 '+b.prefix+' 页':'')));
            if (d.lastDraft && p.verified && d.lastDraft.revision===p.revision)
                info.append(text('本次增量预览 '+(d.lastDraft.elapsedMs/1000).toFixed(2)+' 秒 · '+d.lastDraft.passes+' 遍'+
                    (d.lastDraft.prefix?' · 跳过 '+d.lastDraft.skipped+' 章':'')));
            if (stats.lastRows && stats.pages>1 && stats.lastRows<=3) info.append(text('末页仅检测到 '+stats.lastRows+' 条排版基线，含可能的页码。可选择图片试排。','pd-warn'));
            info.append(text(stats.overflow+' 处溢出 · '+stats.unresolved+' 条引用或字符警告',stats.overflow+stats.unresolved?'pd-warn':'pd-good'));
            if (layout.warnings.length) info.append(details('查看警告 · '+layout.warnings.length,...layout.warnings.map(item=>code(item.message))));
            if (p.limited) info.append(text('部分页面或源文件超过映射限制，请通过源码面板继续编辑。','pd-warn'));
            const coverage=p.maps.coverage;
            info.append(text('字形 '+coverage.glyphs+' 个 · 已定位 '+coverage.mapped+' / '+coverage.eligible+' 个对象。未确认的内容保留源码入口。'));
        } else info.append(text('尚无成功排版结果'));
        info.append(row(this.button('导出项目 ZIP',()=>d.app.exportProject()),this.button('查看源码',()=>d.showTab('Source'))));
        root.append(info);
        const snaps=d.snapshots;
        if (p && snaps.length) {
            const idx=snaps[0].revision===p.revision && d.fresh?1:0;
            if (snaps[idx]) {
                const base=snaps[idx];
                const section=group(title('改动与影响'),text('对比 '+new Date(base.time).toLocaleTimeString()+' · '+base.title));
                this.impact(compare(base,d.fresh?p:{layout:p.layout,summary:p.summary,project:d.project()}),section);
                if (!d.fresh) section.append(text('源码差异已更新，页数与警告等待重排。','pd-warn'));
                root.append(section);
            }
            const stack=group(sub('本次编辑的排版快照'),text('关闭直编后清空。恢复会写回对应源码，支持撤销。'));
            for (const snap of snaps) {
                const current=snap.revision===d.model.revision;
                const action=this.button(current?'当前':'恢复',()=>d.revert(snap));
                action.disabled=current;
                stack.append(row(create('span','pd-note',new Date(snap.time).toLocaleTimeString()+'　'+snap.title+' · '+snap.summary.pages+' 页'),action));
            }
            root.append(stack);
        }
        if (d.log) root.append(details('完整编译日志',code(d.log)));
    }
}
