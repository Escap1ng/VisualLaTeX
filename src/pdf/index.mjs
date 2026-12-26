// A lossless, non-executing index. Unrecognised or computed material gets a
// source anchor, never an invented editable string. Offsets are end-exclusive.
import {command,args,group,skipComment,skipSpace,math,environment,trim,escaped,unknownArguments,isConditional,conditionalEnd,
    linesOf,lineAt,decodeRun,latexPath,splitKeys,FORMULAS,LABEL,CITE} from './syntax.mjs';
import {imageOptions,figureInfo,tabular,drawingPoints} from './structures.mjs';
import {relation,expandCall} from './macros.mjs';

const TITLE=/^(?:section|subsection|subsubsection|chapter|part|paragraph|subparagraph|title|author|date|caption|subcaption|frametitle)$/;
const STYLE=/^(?:textbf|textit|emph|textsc|texttt|textnormal|textrm|textsf|underline|mbox|footnote|textsuperscript|textsubscript|thanks)$/;
const SPACING=/^(?:noindent|par|newpage|pagebreak|clearpage|cleardoublepage|smallskip|medskip|bigskip|maketitle|tableofcontents|centering|raggedright|raggedleft|bfseries|itshape|normalfont|large|Large|LARGE|Huge|huge|footnotesize|small|normalsize|tiny|qquad|quad|hfill|vfill|listoffigures|listoftables|appendix|ldots|dots|newline|linebreak|relax|protect|hline|midrule|toprule|bottomrule|today|TeX|LaTeX)$/;
const SKIP=/^(?:documentclass|usepackage|RequirePackage|bibliography|bibliographystyle|addbibresource|printbibliography|vspace|hspace|url|pagestyle|thispagestyle|pagenumbering|color|index|includeonly|rule|addcontentsline|setcounter|setlength|graphicspath|inputminted|typeout|hypertarget|tag)$/;
const BODY_ENV=/^(?:document|abstract|center|flushleft|flushright|quote|quotation|verse|itemize|enumerate|description|theorem|definition|example|proof|lemma|proposition|remark|corollary|titlepage|landscape|frame|block|solution|problem|exercise|appendices|multicols|minipage|figure\*?|table\*?|subfigure|subtable|wrapfigure|wraptable)$/;
const DEFINITION=/^(?:newcommand|renewcommand|providecommand|DeclareRobustCommand|def|gdef|edef|xdef)$/;
export const isRun = node => ['text','heading','caption','cell'].includes(node?.kind);

function definition(text,cmd) {
    const at=skipSpace(text,cmd.end);
    const nameGroup=group(text,at);
    const control=nameGroup ? null : command(text,at);
    if (!nameGroup && !control) return null;
    const name=(nameGroup?.value || text.slice(at,control?.end)).trim();
    let i=skipSpace(text,nameGroup?.end||control.end);
    let arity=['newcommand','newcommand*','DeclareRobustCommand','def'].includes(cmd.name)?0:-1;
    if (text[i]==='#') {
        const first=i;
        while (/[\d#]/.test(text[i]||'')) i++;
        arity=arity===0 && cmd.name==='def' && text.slice(first,i)==='#1'?1:-1;
    }
    for (let n=0;n<2 && text[i]==='[';n++) {
        const option=group(text,i,'[',']');
        if (!option) return null;
        arity=!n && arity===0 && /^[01]$/.test(option.value)?Number(option.value):-1;
        i=skipSpace(text,option.end);
    }
    const body=group(text,i);
    if (!body || !/^\\[A-Za-z@]+$/.test(name)) return null;
    const transform=relation(text,body,arity);
    return {name:name.slice(1),start:cmd.start,end:body.end,a:body.a,b:body.b,
        relation:transform,simple:transform?.type==='literal'};
}

export function scanFile({path,text},fragment=false,knownFlags=[]) {
    const starts=linesOf(text), nodes=[], definitions=[], tokens=[], includes=[], packages=[];
    const titleSites=[],metadata=[],flags=new Set(knownFlags),shadowed=new Set();
    let count=0, scopeCounter=0, complete=false, truncated=false;
    const line=offset=>lineAt(starts,offset);
    const push=(kind,span,other={})=>{
        if (nodes.length>60000) {truncated=true;return null;}
        const node={kind,path,start:span.start,end:span.end,a:span.a??span.start,b:span.b??span.end,
            line:line(span.start),last:line(Math.max(span.start,span.end-1)),...other};
        node.id=path+'#'+node.start+':'+kind;
        nodes.push(node);
        return node;
    };
    const plain=(start,end,ctx)=>{
        if (ctx.hidden || start>=end) return;
        const span=trim(text,start,end);
        if (span.start===span.end) return;
        const {value}=decodeRun(text,span.start,span.end);
        if (value) push(ctx.role || 'text',span,{...ctx,value});
    };
    function token(cmd,hidden) {
        const ref=args(text,cmd);
        if (!ref.arg) return cmd.end;
        const name=cmd.name.replace(/\*$/,'');
        const kind=name==='label'?'label':CITE.test(name)?'citation':'reference';
        const keys=splitKeys(text,ref.arg);
        const item=push(kind,{start:cmd.start,end:ref.end,a:ref.arg.a,b:ref.arg.b},{
            name,keys,options:ref.options,hidden:hidden || name==='label' || name==='nocite'});
        if (item) tokens.push(item);
        return ref.end;
    }
    function nestedLabels(a,b) {
        for (let i=a;i<b;) {
            if (text[i]==='%') { i=skipComment(text,i);continue; }
            if (text[i]!=='\\') {i++;continue;}
            const cmd=command(text,i);
            if (!cmd) {i++;continue;}
            const name=cmd.name.replace(/\*$/,'');
            if (LABEL.test(name) || CITE.test(name)) i=token(cmd,true);
            else i=cmd.end;
        }
    }
    function formula(span,ctx) {
        push('math',span,{...ctx,name:span.name || '',delimiter:span.open || '',
            display:span.name ? span.name!=='math' : span.display});
        nestedLabels(span.a,span.b);
    }
    function scan(a,b,ctx,depth=0) {
        if (depth>42) {truncated=true;return;}
        let segment=a;
        let scope=ctx;
        const emit=to=>plain(segment,to,scope);
        for (let i=a;i<b;) {
            if (++count>6_000_000 || truncated) {truncated=true;return;}
            const c=text[i];
            if (c==='\n' || c==='\r') {
                const end=Math.min(b,skipSpace(text,i));
                if (/(\r\n|\r|\n)[\t ]*(?:\r\n|\n|\r)/.test(text.slice(i,end).replace(/\r\n/g,'\n'))) {
                    emit(i); segment=end;
                }
                i=end;continue;
            }
            if (c==='%') {
                emit(i); i=segment=skipComment(text,i);continue;
            }
            const esc=escaped(text,i);
            if (esc) {i=esc.end;continue;}
            if (c==='$' || text.startsWith('\\(',i) || text.startsWith('\\[',i)) {
                emit(i);
                const expression=math(text,i,b);
                if (!expression) {push('source',{start:i,end:b},{name:'未闭合公式'});return;}
                if (!scope.hidden) formula(expression,scope);
                i=segment=expression.end;continue;
            }
            if (c==='{') {
                emit(i);
                const sub=group(text,i);
                if (!sub || sub.end>b) return;
                scan(sub.a,sub.b,scope,depth+1);
                i=segment=sub.end;continue;
            }
            if (c==='}' || c==='&' || c==='#' || c==='_' || c==='^') {
                emit(i);segment=++i;continue;
            }
            if (c!=='\\') {i++;continue;}
            emit(i);
            const cmd=command(text,i);
            if (!cmd) {segment=++i;continue;}
            const name=cmd.name.replace(/\*$/,'');
            let end=cmd.end;
            if (cmd.literal) {
                if (!scope.hidden) push('source',cmd,{name});
            } else if (name==='begin') {
                const env=environment(text,cmd);
                if (!env || env.end>b) {push('source',{start:i,end:b},{name:'环境不完整'});return;}
                end=env.end;
                if (env.name==='document') {
                    complete=true;
                    scan(env.a,env.b,{hidden:false},depth+1);
                    return;
                } else if (env.literal || scope.hidden) {
                    if (!scope.hidden) push('source',env,{name:env.name});
                } else if (FORMULAS.test(env.name)) {
                    formula(env,scope);
                } else if (env.name==='tabular') {
                    const tab=tabular(text,env);
                    const owner=push(tab?'table':'source',env,{name:env.name,grid:tab,parent:scope.parent});
                    if (tab && owner) for (const cell of tab.cells) {
                        const next={...scope,role:'cell',table:owner.id,row:cell.row,col:cell.col};
                        if (cell.start===cell.end) push('cell',cell,{...next,value:''});
                        else scan(cell.start,cell.end,next,depth+1);
                    }
                } else if (env.name==='tikzpicture') {
                    push('drawing',env,{name:env.name,points:drawingPoints(text,env),parent:scope.parent});
                } else if (BODY_ENV.test(env.name)) {
                    const info=figureInfo(text,env);
                    let inner=info.content, next={...scope};
                    if (/^(?:figure|table)\*?$/.test(env.name)) {
                        const owner=push('float',env,{name:env.name,placement:info.placement,openEnd:env.a});
                        next.parent=owner?.id;
                    } else if (/^(?:minipage|subfigure|subtable|multicols|wrapfigure|wraptable|block)$/.test(env.name)) {
                        inner=group(text,skipSpace(text,inner))?.end||inner;
                        if (/^wrap/.test(env.name)) inner=group(text,skipSpace(text,inner))?.end||inner;
                    }
                    scan(inner,env.b,next,depth+1);
                } else {
                    push('source',env,{name:env.name});
                }
            } else if (name==='newif') {
                const flag=command(text,skipSpace(text,end));
                if (flag?.name.startsWith('if')) {flags.add(flag.name);end=flag.end;}
            } else if (isConditional(name,flags)) {
                const operand=name==='ifdefined'?command(text,skipSpace(text,cmd.end)):null;
                end=conditionalEnd(text,operand?.end||cmd.end,b,flags);
                const concealed=text.slice(i,end);
                for (const m of concealed.matchAll(/\\(?:[egx]?def|let|renewcommand|newcommand|providecommand|DeclareRobustCommand)\*?\s*\{?\s*\\([A-Za-z@]+)/g))
                    shadowed.add(m[1]);
                if (!scope.hidden) push('source',{start:i,end},{name});
            } else if (name==='let' || name==='futurelet') {
                const lhs=command(text,skipSpace(text,end));
                if (lhs) {
                    shadowed.add(lhs.name);
                    let j=skipSpace(text,lhs.end);
                    if (text[j]==='=') j=skipSpace(text,j+1);
                    end=Math.min(b,command(text,j)?.end||j+1);
                    if (!scope.hidden) push('source',{start:i,end},{name});
                }
            } else if (DEFINITION.test(name)) {
                const def=definition(text,cmd);
                if (def) {
                    end=def.end;
                    const item=push('definition',def,{name:def.name,simple:def.simple && depth===0,hidden:true,
                        relation:depth===0?def.relation:null,value:def.relation?.value||''});
                    if (item) definitions.push(item);
                }
            } else if (name==='input' || name==='include') {
                const include=args(text,cmd,1,false);
                if (include.arg) {
                    end=include.end;
                    const item=push('include',include,{name,value:include.arg.value,a:include.arg.a,b:include.arg.b,hidden:scope.hidden});
                    if (item) includes.push(item);
                }
            } else if (name==='usepackage' || name==='documentclass' || name==='RequirePackage') {
                const entry=args(text,cmd);
                if (entry.arg) {
                    end=entry.end;
                    for (const lib of entry.arg.value.split(',')) packages.push({name:lib.trim(),extension:name==='documentclass'?'cls':'sty'});
                }
            } else if (TITLE.test(name) || STYLE.test(name) || name==='textcolor' || name==='href') {
                const multi=name==='textcolor'||name==='href';
                const wrapper=args(text,cmd,multi?2:1);
                const argument=wrapper.required[multi?1:0];
                end=wrapper.end;
                if (argument) {
                    const next={...scope};
                    if (TITLE.test(name)) {
                        next.hidden=scope.hidden && !['title','author','date'].includes(name);
                        next.role=/caption/.test(name)?'caption':'heading';
                        next.heading=name;
                        next.headingCommand={name,start:cmd.start,end:cmd.start+1+name.length};
                        if (['title','author','date'].includes(name))
                            metadata.push({path,name,start:cmd.start});
                        next.container=++scopeCounter;
                    }
                    if (STYLE.test(name)) {
                        next.styles=[...(scope.styles || []),{name,start:i,end,a:argument.a,b:argument.b}];
                    }
                    scan(argument.a,argument.b,next,depth+1);
                }
            } else if (scope.hidden) {
                end=args(text,cmd).end;
            } else if (name==='includegraphics') {
                const image=imageOptions(text,cmd);
                if (image) {
                    push('image',image,{...scope,image,name});
                    end=image.end;
                }
            } else if (LABEL.test(name) || CITE.test(name)) {
                end=token(cmd,false);
            } else if (name==='item' || name==='\\') {
                end=group(text,skipSpace(text,end),'[',']')?.end||end;
            } else if (SPACING.test(name) || name==='ignorespaces') {
                if (name==='maketitle') titleSites.push({path,line:line(i),last:line(i),exact:true});
                if (name==='bfseries'||name==='itshape'||name==='normalfont') scope={...scope,style:name};
            } else if (SKIP.test(name)) {
                const param=args(text,cmd,/^(?:rule|setcounter|setlength|hypertarget)$/.test(name)?2:name==='addcontentsline'?3:1);
                end=param.end;
                if (name==='url') push('source',param,{name});
            } else if (/^[a-zA-Z@]+$/.test(name)) {
                const call=unknownArguments(text,cmd,b);
                end=call.end;
                const simple=!call.opaque && !call.options.length && (!call.arg || call.arg.start===cmd.end || /^[\t ]*$/.test(text.slice(cmd.end,call.arg.start)));
                const parameter=call.arg?.value?call.arg:null;
                push(simple?'call':'source',call,{...scope,name,bare:!call.arg,parameter});
            }
            i=segment=Math.max(i+1,end);
        }
        emit(b);
    }
    if (text.length>5_000_000) truncated=true;
    else scan(0,text.length,{hidden:!fragment});
    return {path,text,starts,nodes,tokens,definitions,includes,packages,titleSites,metadata,shadowed,complete,truncated};
}

function expected(node,labels,bibliography) {
    const values=[];
    for (const {key} of node.keys) {
        const item=(node.kind==='citation'?bibliography:labels).get(key);
        if (!item || item.duplicate) return '';
        const value=/pageref/i.test(node.name)?item.page:item.number;
        if (!value || /[\\{}]/.test(value)) return '';
        values.push(value);
    }
    const result=values.join(', ');
    if (node.kind==='citation') return '['+result+']';
    return node.name==='eqref'?'('+result+')':result;
}

// Parsed files can be reused across compiles. Resolution is per main file;
// each occurrence refers back to a single canonical source file.
export function buildIndex(files,mainPath,layout={},cache=new Map()) {
    const source=new Map(files.filter(f=>f.kind==='text').map(f=>[f.path,f]));
    // A custom \newif can be declared in a class and used in a child chapter.
    // An extra flag only makes indexing more conservative.
    const flags=new Set();
    for (const file of source.values()) if (file.text.includes('\\newif'))
        for (const m of file.text.matchAll(/\\newif\s*\\(if[A-Za-z@]+)/g)) flags.add(m[1]);
    const flagKey=Array.from(flags).sort().join(' ');
    const active=new Map(), links=[], unresolved=[], definitions=new Map(), seenDefs=new Set();
    const queue=[{path:mainPath,fragment:false}];
    const labels=new Map((layout.labels||[]).map(label=>[label.key,label]));
    const bibliography=new Map((layout.bibliography||[]).map(label=>[label.key,label]));
    for (const step of queue) {
        const file=source.get(step.path);
        if (!file || active.has(step.path)) continue;
        const key=step.path+'|'+step.fragment;
        let parsed=cache.get(key);
        if (parsed?.text!==file.text || parsed.flagKey!==flagKey) {
            parsed=scanFile(file,step.fragment,flags);
            parsed.flagKey=flagKey;
            cache.set(key,parsed);
        }
        active.set(file.path,parsed);
        for (const item of parsed.definitions) {
            definitions.set(item.name,seenDefs.has(item.name) || !item.relation ? null:item);
            seenDefs.add(item.name);
        }
        for (const item of parsed.includes) {
            const direct=latexPath(mainPath,item.value,'');
            const target=source.has(direct)?direct:latexPath(mainPath,item.value);
            if (target && source.has(target)) {
                links.push({from:file.path,to:target,item});
                queue.push({path:target,fragment:!item.hidden});
            } else unresolved.push(item);
        }
        for (const lib of parsed.packages) {
            const target=latexPath(mainPath,lib.name,lib.extension);
            if (target && source.has(target)) queue.push({path:target,fragment:false});
        }
    }
    const sites=[],meta=new Map();
    for (const parsed of active.values()) {
        sites.push(...parsed.titleSites);
        for (const item of parsed.metadata) meta.set(item.name,meta.has(item.name)?null:item);
        for (const name of parsed.shadowed) definitions.set(name,null);
    }
    const byId=new Map(), byPath=new Map(), nodes=[], calls=new Map(), byLine=new Map();
    for (const parsed of active.values()) {
        const list=[], lines=new Map();
        for (const original of parsed.nodes) {
            let node=original;
            if (meta.has(node.heading)) {
                // Stock LaTeX emits metadata on the line of \maketitle. Keep
                // its editing range at the original declaration in the preamble.
                const decl=meta.get(node.heading);
                const unique=sites.length===1 && decl && decl.path===node.path && decl.start===node.headingCommand.start;
                node={...node,typesetAt:unique?sites[0]:null};
            }
            if (node.kind==='call') {
                const expansion=expandCall(node,definitions,parsed);
                node=expansion||{...node,kind:'source'};
                if (expansion) {
                    for (const link of node.chain) {
                        if (!calls.has(link.name)) calls.set(link.name,[]);
                        calls.get(link.name).push(node);
                    }
                }
            } else if (node.kind==='reference' || node.kind==='citation') {
                node={...node,value:expected(node,labels,bibliography)};
            }
            list.push(node);nodes.push(node);byId.set(node.id,node);
            if (!node.hidden) {
                for (let n=node.line;n<=Math.min(node.last,node.line+2048);n++) {
                    if (!lines.has(n)) lines.set(n,[]);
                    lines.get(n).push(node);
                }
            }
        }
        byPath.set(parsed.path,list);
        byLine.set(parsed.path,lines);
    }
    const find=(path,offset)=> {
        const list=byPath.get(path)||[];
        let best=null, distance=Infinity;
        for (const node of list) {
            const d=node.end===offset && node.start<offset ? 0.5:Math.max(node.start-offset,offset-node.end,0);
            if (d<distance || (d===distance && node.end-node.start<best.end-best.start)) {distance=d;best=node;}
        }
        return best;
    };
    return {mainPath,active,files:source,links,unresolved,definitions,calls,nodes,byId,byPath,byLine,find,labels,bibliography};
}
