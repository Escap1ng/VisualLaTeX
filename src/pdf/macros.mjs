// A deliberately small, non-executing relation for literal macros. Only a
// single editable slot and transparent wrappers can participate in a write.
import {command,args,escaped,decodeRun} from './syntax.mjs';

const wrapper=/^(?:textbf|textit|textsf|texttt|textrm|emph|underline|textnormal|mbox)$/;
export function literal(text,a,b) {
    if (a>=b || b-a>4096) return false;
    for (let j=a;j<b;) {
        const esc=escaped(text,j);
        if (esc && esc.end<=b) j=esc.end;
        else if (/[\\$%{}#&^_\r\n]/.test(text[j])) return false;
        else j++;
    }
    return true;
}
export function relation(text,body,arity) {
    if (body.b-body.a>4096 || ![0,1].includes(arity)) return null;
    let {a,b}=body;
    for (let i=0;i<12 && text[a]==='\\';i++) {
        const cmd=command(text,a);
        if (!cmd || !wrapper.test(cmd.name)) break;
        const group=args(text,cmd,1,false).arg;
        if (!group || group.end!==b || !/^[ \t]*$/.test(text.slice(cmd.end,group.start))) break;
        a=group.a;b=group.b;
    }
    const open=text.slice(body.a,a),close=text.slice(b,body.b);
    if (arity===0) {
        if (literal(text,a,b)) return {type:'literal',a,b,open,close,value:decodeRun(text,a,b).value};
        const alias=/^\\([a-zA-Z@]+)(?:\{\})?$/.exec(text.slice(a,b));
        if (alias) return {type:'alias',target:alias[1],open,close};
    } else {
        const slot=text.indexOf('#1',a);
        if (slot>=a && slot+2<=b && (slot===a||literal(text,a,slot)) && (b===slot+2||literal(text,slot+2,b)))
            return {type:'parameter',open,close,before:decodeRun(text,a,slot).value,after:decodeRun(text,slot+2,b).value};
    }
    return null;
}
export function expandCall(node,definitions,file) {
    let def=definitions.get(node.name),open='',close='';
    const chain=[];
    while (def && chain.length<12 && !chain.includes(def)) {
        const part=def.relation;
        if (!part) return null;
        chain.push(def);
        open+=part.open;
        close=part.close+close;
        if (part.type==='alias') {
            if (node.parameter) return null;
            def=definitions.get(part.target);
            continue;
        }
        if (part.type==='literal' && !node.parameter)
            return {...node,kind:'macro',definition:def,chain,open,close,value:part.value};
        const arg=node.parameter;
        if (part.type==='parameter' && arg && chain.length===1 && literal(file.text,arg.a,arg.b)) {
            const value=decodeRun(file.text,arg.a,arg.b).value;
            return {...node,kind:'argument',definition:def,chain,argValue:value,value:part.before+value+part.after};
        }
        return null;
    }
    return null;
}
