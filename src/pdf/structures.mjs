import {command,args,group,skipComment,skipSpace,math,environment,trim,newlineOf} from './syntax.mjs';

export function imageOptions(text,cmd) {
    const image=args(text,cmd);
    if (!image.arg) return null;
    const opt=image.options[0];
    const result={start:image.start,end:image.end,name:cmd.name,file:image.arg,option:opt,
        a:image.arg.a,b:image.arg.b,width:null};
    if (!opt) { result.canInsert=true; return result; }
    if (image.options.length>1 || /[{}%]|(?:^|,)\s*(?:height|totalheight|scale|angle|viewport|trim|origin|clip)\b/.test(opt.value)) return result;
    const matches=[...opt.value.matchAll(/(?:^|,)\s*width\s*=\s*((?:\d+(?:\.\d*)?|\.\d+)?)\s*\\(textwidth|linewidth|columnwidth|hsize)\s*(?=,|$)/g)];
    if (matches.length===1 && (opt.value.match(/(?:^|,)\s*width\s*=/g)||[]).length===1) {
        const m=matches[0];
        const start=opt.a+m.index+m[0].indexOf('=')+1;
        const a=skipSpace(text,start);
        const value=Number(m[1]||1);
        if (Number.isFinite(value) && value>0) result.width={a,b:a+m[1].length,value,unit:m[2]};
    }
    return result;
}
export function figureInfo(text,env) {
    const at=skipSpace(text,env.a);
    const placement=group(text,at,'[',']');
    return {...env,placement,content:placement?.end||env.a};
}
export function fractionText(value,previous='') {
    if (!Number.isFinite(value) || value<0.02 || value>3) throw new Error('请输入 2% 到 300% 之间的宽度');
    const digits=Math.max(2,Math.min(5,previous.split('.')[1]?.length||0));
    let out=value.toFixed(Math.max(digits,4));
    while(out.endsWith('0') && out.length-out.indexOf('.')-1>digits) out=out.slice(0,-1);
    return out.replace(/^0\./,previous.startsWith('.')?'.':'0.');
}

const rules=new Set(['hline','toprule','midrule','bottomrule','addlinespace','cline','cmidrule']);
export function tabular(text,env) {
    let at=skipSpace(text,env.a);
    const align=group(text,at,'[',']');
    if (align) at=skipSpace(text,align.end);
    const spec=group(text,at);
    if (!spec || spec.end>=env.b) return null;
    const cells=[], rows=[], columns=[];
    for (const m of spec.value.matchAll(/[lcr]/g)) columns.push(spec.a+m.index);
    let simple=columns.length>0 && columns.length<=64 && /^[lcr| \t]+$/.test(spec.value);
    let cursor=spec.end, row=[], rowStart=cursor;
    function closeCell(end) {
        const span=trim(text,cursor,end);
        const cell={...span,left:cursor,right:end,row:rows.length,col:row.length};
        if (/\\(?:multirow|multicolumn|span|omit|noalign)\b/.test(text.slice(cursor,end))) simple=false;
        row.push(cell);
        cells.push(cell);
    }
    function finish(i,after) {
        closeCell(i);
        if (row.length!==columns.length) simple=false;
        rows.push({start:rowStart,end:after,separator:i,cells:row});
        row=[];
        rowStart=cursor=after;
    }
    for (let i=cursor;i<env.b;) {
        const c=text[i];
        if (c==='%') {simple=false; i=skipComment(text,i);continue;}
        if (c==='{') {
            const g=group(text,i);
            if (!g || g.end>env.b) return null;
            i=g.end; continue;
        }
        if (c==='$' || text.startsWith('\\(',i)) {
            const m=math(text,i,env.b);
            if (!m) return null;
            i=m.end; continue;
        }
        if (c==='&') {closeCell(i);cursor=++i;continue;}
        if (c!=='\\') {i++;continue;}
        const cmd=command(text,i);
        if (!cmd) return null;
        if (cmd.name==='begin') {
            simple=false;
            const nested=environment(text,cmd);
            if (!nested || nested.end>env.b) return null;
            i=nested.end;continue;
        }
        if (cmd.name==='\\' || cmd.name==='tabularnewline') {
            let end=cmd.end+(text[cmd.end]==='*'?1:0);
            const sep=group(text,skipSpace(text,end),'[',']');
            if (sep) {end=sep.end; simple=false;}
            finish(i,end);
            i=end; continue;
        }
        if (!row.length && rules.has(cmd.name) && !text.slice(cursor,i).trim()) {
            if (/cline|cmidrule/.test(cmd.name)) {
                simple=false; i=args(text,cmd).end;
            } else i=group(text,skipSpace(text,cmd.end),'[',']')?.end || cmd.end;
            rowStart=cursor=i;
            continue;
        }
        i=cmd.end;
    }
    if (row.length || text.slice(cursor,env.b).trim()) finish(env.b,env.b);
    if (!rows.length) return null;
    return {spec,columns,rows,cells,simple};
}

// Row/column edits touch separators and alignment tokens only. Complex tables
// still support cell edits, but never infer a rectangular grid in a span.
export function tableChanges(text,table,operation,rowIndex,colIndex) {
    const {rows,columns,simple}=table;
    const row=rows[rowIndex];
    if (!simple || !row || !row.cells[colIndex]) throw new Error('仅支持规则表格的行列调整');
    const patches=[];
    const insert=(at,replacement)=>patches.push({start:at,end:at,replacement});
    const remove=(start,end)=>patches.push({start,end,replacement:''});
    switch (operation) {
        case 'row+': {
            const indent=/[ \t]*$/.exec(text.slice(row.start,row.cells[0].start))[0];
            const gap=newlineOf(text)+indent;
            const blank=Array(columns.length).fill('...').join(' & ');
            if (row.separator===row.end) insert(row.cells.at(-1).end,' \\\\'+gap+blank);
            else insert(row.end,gap+blank+' \\\\');
            break;
        }
        case 'row-':
            if (rows.length<=1) throw new Error('至少保留一行');
            remove(row.start,row.end); break;
        case 'column+':
            insert(columns[colIndex]+1,text[columns[colIndex]]);
            for (const r of rows) insert(r.cells[colIndex].end,' & ...');
            break;
        case 'column-':
            if (columns.length<=1) throw new Error('至少保留一列');
            remove(columns[colIndex],columns[colIndex]+1);
            for (const r of rows) {
                const c=r.cells[colIndex];
                if (colIndex===0) remove(c.start,r.cells[1].start);
                else remove(r.cells[colIndex-1].end,c.end);
            }
            break;
        default: throw new Error('未知表格操作');
    }
    return patches;
}

// Only plain numeric TikZ coordinates in literal path commands. Skip comments,
// options, inline labels, macros and calculations.
export function drawingPoints(text,env) {
    const points=[];
    let drawing=false;
    for (let i=env.a;i<env.b;) {
        if (text[i]==='%') {i=skipComment(text,i);continue;}
        if (text[i]==='\\') {
            const cmd=command(text,i);
            drawing=Boolean(cmd && /^(?:draw|fill|filldraw|node|coordinate|path|clip|shade)$/.test(cmd.name));
            i=cmd?.end || i+1; continue;
        }
        if (text[i]===';') drawing=false;
        if (text[i]==='{' || text[i]==='[') {
            const g=text[i]==='{'?group(text,i):group(text,i,'[',']');
            i=g?.end||env.b; continue;
        }
        if (drawing && text[i]==='(') {
            const m=/^\(\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*,\s*([-+]?(?:\d+\.?\d*|\.\d+))\s*\)/.exec(text.slice(i,i+100));
            if (m) {
                const x=i+m[0].indexOf(m[1]), y=i+m[0].indexOf(m[2],m[0].indexOf(',')+1);
                points.push({x:{start:x,end:x+m[1].length,value:m[1]},y:{start:y,end:y+m[2].length,value:m[2]}});
                i+=m[0].length; continue;
            }
        }
        i++;
    }
    return points;
}
