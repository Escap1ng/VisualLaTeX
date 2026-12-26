// Conservative LaTeX scanner. Positions refer to the untouched JS string,
// including comments, CRLFs, escapes and the BOM, in UTF-16 code units.
const COMMAND = /\\([A-Za-z@]+\*?|[^\r\n])/y;
const SPACE = /[ \t\r\n]+/y;
const LITERAL = new Set(['verbatim','verbatim*','Verbatim','lstlisting','minted','comment','filecontents','filecontents*','alltt']);
export const FORMULAS = /^(?:equation|align|alignat|flalign|gather|multline|displaymath|math|eqnarray)\*?$/;
export const LABEL = /^(?:label|ref|Ref|eqref|autoref|pageref|nameref|cref|Cref|vref|vpageref|cpageref|Cpageref)$/;
export const CITE = /^(?:cite|citep|citet|citealt|citealp|citeyear|citeauthor|autocite|parencite|textcite|supercite|footcite|smartcite|fullcite|nocite)$/i;
export function skipSpace(text,i) {
    SPACE.lastIndex=i;
    return SPACE.test(text) ? SPACE.lastIndex : i;
}
export function skipComment(text,i) {
    const breakAt=/\r\n?|\n/g;
    breakAt.lastIndex=i;
    return breakAt.exec(text) ? breakAt.lastIndex : text.length;
}
export function group(text,at,open='{',close='}') {
    if (text[at]!==open) return null;
    let depth=1, braces=0;
    for (let i=at+1;i<text.length;i++) {
        const c=text[i];
        if (c==='\\') {
            if (text.startsWith('\\verb',i) || text.startsWith('\\lstinline',i)) {
                const cmd=command(text,i);
                if (cmd?.literal) {i=cmd.end-1; continue;}
            }
            i++; continue;
        }
        if (c==='%') {i=skipComment(text,i)-1; continue;}
        if (open!=='{') {
            if (c==='{') braces++;
            if (c==='}') braces--;
            if (braces>0) continue;
        }
        if (c===open) depth++;
        if (c===close && --depth===0) return {open,start:at,end:i+1,a:at+1,b:i,value:text.slice(at+1,i)};
    }
    return null;
}
export function command(text,start) {
    COMMAND.lastIndex=start;
    const m=COMMAND.exec(text);
    if (!m) return null;
    const name=m[1], head=COMMAND.lastIndex;
    if (/^(verb|lstinline)\*?$/.test(name)) {
        let a=head;
        if (name.startsWith('lstinline') && text[a]==='[') a=group(text,a,'[',']')?.end || a;
        const delim=text[a], nl=skipComment(text,a);
        const end=delim && !/\s/.test(delim) ? text.indexOf(delim,a+1) : -1;
        return {name,start,head,end:end>=a && end<nl ? end+1:nl,literal:true};
    }
    return {name,start,head,end:head};
}
// Never let a command consume the next independent group.
export function args(text,cmd,n=1,optional=true) {
    const required=[],options=[];
    let end=cmd.head;
    while (required.length<n && required.length+options.length<16) {
        const at=skipSpace(text,end);
        if (text[at] === '[' && optional && !required.length) {
            const opt=group(text,at,'[',']');
            if (!opt) break;
            end=opt.end; options.push(opt);
        } else {
            const param=group(text,at);
            if (!param) break;
            end=param.end; required.push(param);
        }
    }
    return {...cmd,end,required,options,arg:required[0]};
}
// Only known controls have a known arity. Keep an unknown argument sequence
// opaque, including groups after %-continued lines. A second argument is not
// an independent piece of editable prose.
export function unknownArguments(text,cmd,limit) {
    const call=args(text,cmd);
    if (call.end>limit) return {...cmd,end:limit,opaque:true};
    let end=call.end;
    while (end<limit) {
        let i=skipSpace(text,end);
        while (text[i]==='%' && i<limit) i=skipSpace(text,skipComment(text,i));
        if (i>=limit || (text[i]!=='{' && text[i]!=='[')) break;
        if (/\n[ \t]*\n/.test(text.slice(end,i).replace(/\r\n?/g,'\n'))) break;
        const next=text[i]==='{'?group(text,i):group(text,i,'[',']');
        if (!next || next.end>limit) return {...cmd,end:limit,opaque:true};
        end=next.end;
    }
    return {...call,end,opaque:end!==call.end};
}

const conditional=/^if(?:case|cat|csname|defined|dim|eof|false|fontchar|hbox|hmode|inner|mathchar|mmode|num|odd|primitive|true|vbox|vmode|void|x|pdf|pdftex|xetex|luatex|[A-Za-z@]*draft)?$/;
export const isConditional=(name,flags)=>conditional.test(name)||flags.has(name);
// Skip the entire branch, regardless of which condition TeX ultimately chose.
// A false branch can have exactly the same text and line as the chosen one.
export function conditionalEnd(text,head,limit,flags) {
    let depth=1;
    for (let i=head;i<limit;) {
        if (text[i]==='%') {i=skipComment(text,i);continue;}
        if (text[i]!=='\\') {i++;continue;}
        const cmd=command(text,i);
        if (!cmd) {i++;continue;}
        i=cmd.end;
        if (cmd.name==='fi' && --depth===0) return i;
        if (isConditional(cmd.name,flags)) depth++;
        if (/^(?:ifdefined|newif|string|noexpand)$/.test(cmd.name))
            i=command(text,skipSpace(text,i))?.end||i;
    }
    return limit;
}
export function environment(text,cmd) {
    const open=args(text,cmd,1,false);
    const name=open.arg?.value;
    if (!name || !/^[a-zA-Z@*0-9_-]+$/.test(name)) return null;
    const literal=LITERAL.has(name);
    let depth=1;
    for (let i=open.end;i<text.length;) {
        if (!literal && text[i]==='%') {i=skipComment(text,i); continue;}
        if (text[i]!=='\\') {i++; continue;}
        const next=command(text,i);
        i=next?.end || i+1;
        if (!next || (next.name!=='begin' && next.name!=='end')) continue;
        const delimiter=args(text,next,1,false);
        i=delimiter.end;
        if (!literal && delimiter.name==='begin' && LITERAL.has(delimiter.arg?.value)) {
            const sub=environment(text,next);
            i=sub?.end || text.length;
            continue;
        }
        if (delimiter.arg?.value!==name) continue;
        if (next.name==='begin') { if (!literal) depth++; continue; }
        if (--depth===0) return {name,start:cmd.start,a:open.end,b:next.start,end:i,literal};
    }
    return null;
}
export function math(text,start,limit=text.length) {
    const open=text[start]==='$' ? (text[start+1]==='$' ? '$$':'$') : text.slice(start,start+2);
    const close=open==='\\('?'\\)':open==='\\['?'\\]':open;
    const a=start+open.length;
    for (let i=a;i<limit;i++) {
        if (text.startsWith(close,i)) return {start,a,b:i,end:i+close.length,open,display:open==='$$'||open==='\\['};
        if (text[i]==='\\') i++;
        else if (text[i]==='%') i=skipComment(text,i)-1;
    }
    return null;
}
export function linesOf(text) {
    const lines=[0];
    for (const m of text.matchAll(/\r\n?|\n/g)) lines.push(m.index+m[0].length);
    return lines;
}
export function lineAt(starts,offset) {
    let lo=0,hi=starts.length;
    while(lo<hi) {
        const mid=(lo+hi)>>>1;
        if (starts[mid]<=offset) lo=mid+1; else hi=mid;
    }
    return Math.max(1,lo);
}
export function trim(text,start,end) {
    while(start<end && /\s/.test(text[start])) start++;
    while(end>start && /\s/.test(text[end-1])) end--;
    return {start,end};
}
const escapes = {'\\':'\\textbackslash{}','^':'\\textasciicircum{}','~':'\\textasciitilde{}'};
export function escapeText(value,newline='\n') {
    return value.replace(/[\\%#$&_{}^~]/gu,c=>escapes[c]||'\\'+c).replace(/\r\n?|\n/g,newline+newline);
}
const symbols = new Map([['\\textbackslash{}','\\'],['\\textasciicircum{}','^'],['\\textasciitilde{}','~'],
    ['\\%','%'],['\\_','_'],['\\#','#'],['\\&','&'],['\\$','$'],['\\{','{'],['\\}','}'],['\\ ',' '],['~','\u00a0']]);
export function escaped(text,at) {
    if (text[at]==='~') return {value:'\u00a0',end:at+1};
    if (text[at]!=='\\') return null;
    if (!'t%_#&{}$ '.includes(text[at+1]||'!')) return null;
    for (const [source,value] of symbols) if (text.startsWith(source,at)) return {value,end:at+source.length};
    return null;
}
// Indexing needs only the string. Collect source offsets for active edits.
export function decodeText(text,start,end,offsets) {
    let value='';
    for (let i=start;i<end;) {
        const esc=escaped(text,i);
        if (esc && esc.end<=end) {
            value+=esc.value;
            i=esc.end;
        } else {
            // Collapse only whitespace consumed by the TeX scanner. Unicode
            // spaces such as U+3000 are ordinary input and must advance too.
            const next=skipSpace(text,i);
            if (next===i) value+=text[i++];
            else {i=Math.min(end,next);value+=' ';}
        }
        offsets?.push(i);
    }
    return value;
}
export function decodeRun(text,start=0,end=text.length) {
    const offsets=[start];
    return {value:decodeText(text,start,end,offsets),offsets};
}
export function newlineOf(text) {return /\r\n|\r|\n/.exec(text)?.[0] || '\n';}
export function latexPath(mainPath,target,extension='tex') {
    if (/^[\\/]|[\\{}$#%:\0]/.test(target)) return null;
    const parts=mainPath.split('/').slice(0,-1);
    for (const bit of target.trim().split('/')) {
        if (!bit || bit==='.') continue;
        if (bit==='..') {
            if (!parts.length) return null;
            parts.pop();
        } else parts.push(bit);
    }
    const name=parts.join('/');
    if (!name) return null;
    return extension && !name.toLowerCase().endsWith('.'+extension) ? name+'.'+extension : name;
}
export function splitKeys(text,arg) {
    const list=[];
    for (const m of text.slice(arg.a,arg.b).matchAll(/[^,]+/g)) {
        const {start,end}=trim(text,arg.a+m.index,arg.a+m.index+m[0].length);
        if (end>start) list.push({start,end,key:text.slice(start,end)});
    }
    return list;
}
