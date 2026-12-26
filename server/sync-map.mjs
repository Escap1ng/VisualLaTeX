// Compact SyncTeX v1 page records. Coordinates are PDF points measured from
// the top left of the unrotated paper. Nothing in the map is a readable path:
// unknown tags (distribution files, generated auxiliaries, etc.) are discarded.
import path from 'node:path';
import {gunzip} from 'node:zlib';
import {promisify} from 'node:util';
import {lstat, readFile} from 'node:fs/promises';

const inflate = promisify(gunzip);
const SP = 72 / (72.27 * 65536);
const MAX_RECORDS = 180_000;
const MAX_AUX = 4 * 1024 * 1024;
const rounded = value => Math.round(value * 1000) / 1000;
const canonical = file => process.platform === 'win32' ? file.toLowerCase() : file;
const record = /^([(\[hvkxgr$])(\d+),(\d+)(?:,(-?\d+))?:(-?\d+),(-?\d+|=)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?$/;
const inputs = /^Input:(\d+):(.+)$/;

// XeTeX may write filenames in the system ANSI code page on Windows, even
// when both the .tex source and .aux contents are UTF-8. Never guess based on
// the basename or read these paths. Require exactly one project file across
// all supported decodings. A collision leaves the tag unmapped.
const pathDecoders = ['utf-8','gb18030','big5','shift_jis','euc-kr','windows-1251','windows-1252'].flatMap(label=>{
    try { return [new TextDecoder(label,{fatal:true,ignoreBOM:true})]; }
    catch { return []; } // Node builds with a reduced ICU data set
});
function inputIndex(raw,binary,cwd,lookup) {
    if (raw.length>8192) return;
    const find=name=>lookup.get(canonical(path.resolve(cwd,name.replace(/^"|"$/g,''))));
    if (!binary || !/[^\x00-\x7f]/.test(raw)) return find(raw);
    const bytes=Buffer.from(raw,'latin1');
    let match;
    for (const decoder of pathDecoders) {
        let name;
        try { name=decoder.decode(bytes); } catch { continue; }
        const i=find(name);
        if (i===undefined) continue;
        if (match!==undefined && match!==i) return;
        match=i;
    }
    return match;
}

export function readSyncMap(text, {files, cwd, sourceDirectory}, limit = MAX_RECORDS) {
    // Record syntax is ASCII. Keep each filename byte intact until the Input
    // line is resolved. String callers already supplied decoded Unicode.
    const binary=Buffer.isBuffer(text);
    if (binary) text=text.toString('latin1');
    const paths = files.filter(file => file.kind === 'text').map(file => file.path);
    const lookup = new Map(paths.map((file,i) => [canonical(path.resolve(sourceDirectory, file)),i]));
    const sources = new Map();
    let unit = 1, mag = 1000, dx = 0, dy = 0;
    let page = 0, count = 0, lastY = 0, pageCount = 0;
    const pages = Object.create(null);
    // Input lines can occur in the middle of the records of a multi-file job.
    // Stream the string instead of allocating an array for every line.
    for (const row of text.matchAll(/[^\r\n]+/g)) {
        const line = row[0];
        if (line.startsWith('Input:')) {
            const m = inputs.exec(line);
            if (!m) continue;
            const i=inputIndex(m[2],binary,cwd,lookup);
            if (i!==undefined) sources.set(m[1],i);
            else sources.delete(m[1]);
            continue;
        }
        if (line[0] === '{') {
            page = Number(line.slice(1));
            if (!Number.isSafeInteger(page) || page <= 0 || page > 100_000) page = 0;
            if (page) pageCount = Math.max(pageCount,page);
            continue;
        }
        if (line[0] === '}') { page = 0; continue; }
        if (!page) {
            const setting = /^(Unit|Magnification|X Offset|Y Offset):\s*(-?\d+)$/.exec(line);
            if (setting && Number.isSafeInteger(+setting[2])) {
                const n = +setting[2];
                if (setting[1] === 'Unit' && n > 0) unit = n;
                if (setting[1] === 'Magnification' && n > 0) mag = n;
                if (setting[1] === 'X Offset') dx = n;
                if (setting[1] === 'Y Offset') dy = n;
            }
            continue;
        }
        const m = record.exec(line);
        if (!m) continue;
        const [,type,tag,rawLine,column,x,y,width,height,depth] = m;
        if (y !== '=') lastY = +y;
        if (!sources.has(tag) || !Number.isSafeInteger(+rawLine) || +rawLine < 1) continue;
        if (count >= limit) return {paths, pages, pageCount, count, truncated:true};
        const factor = unit * SP * mag / 1000;
        const values = [(+x * unit + dx) * SP * mag/1000, (lastY * unit + dy) * SP * mag/1000,
            (Number(width)||0)*factor, (Number(height)||0)*factor, (Number(depth)||0)*factor];
        if (values.some(n => !Number.isFinite(n) || Math.abs(n) > 1e6)) continue;
        const stored = [type,sources.get(tag),+rawLine,...values.map(rounded)];
        if (column && Number.isSafeInteger(+column) && +column > 0) stored.push(+column);
        (pages[page] ||= []).push(stored);
        count++;
    }
    return {paths,pages,pageCount,count,truncated:false};
}

function braced(input, offset) {
    if (input[offset] !== '{') return;
    let depth = 1;
    for (let i = offset+1; i < input.length; i++) {
        if (input[i] === '\\') { i++; continue; }
        if (input[i] === '{') depth++;
        if (input[i] === '}' && --depth === 0) return {value:input.slice(offset+1,i), end:i+1};
    }
}

// Read common LaTeX labels as data, never execute macros or follow an arbitrary
// filename in an aux file. A printed page number is not a PDF page index.
export function readLabels(contents) {
    const labels = [], bibliography = [], seen = new Map();
    for (const match of contents.matchAll(/^\\(newlabel|bibcite)\{([^{}\r\n]{1,500})\}\s*(\{[^\r\n]{0,16384})/gm)) {
        const [,kind,key,body] = match;
        const group = braced(body,0);
        if (!group || key.endsWith('@cref')) continue;
        const num = braced(group.value,0);
        const pg = num && braced(group.value,num.end);
        const number = (num?.value ?? group.value).slice(0,160);
        const entry = {key, number};
        if (kind === 'newlabel') {
            if (!pg) continue;
            entry.page = pg.value.slice(0,80);
            labels.push(entry);
        } else bibliography.push(entry);
        const id = kind + ':' + key;
        if (seen.has(id)) seen.get(id).duplicate = entry.duplicate = true;
        seen.set(id,entry);
        if (labels.length + bibliography.length >= 20000) break;
    }
    return {labels,bibliography};
}

export function diagnostics(log) {
    const warnings = [], seen = new Set();
    for (const row of log.matchAll(/^(?:(?:LaTeX(?: Font)?|Package [\w.-]+|Class [\w.-]+) Warning:|(?:Overfull|Underfull) \\[hv]box|Missing character:|Warning--)[^\r\n]*/gmi)) {
        const message = row[0].trim().slice(0,500);
        if (seen.has(message)) continue;
        seen.add(message);
        const type = /undefined|multiply defined|multiply-defined|Missing character|Warning--/i.test(message)
            ? 'reference' : /^Overfull/.test(message) ? 'overflow' : /^Underfull/.test(message) ? 'loose' : 'other';
        const line = Number(/(?:input line|lines?) (\d+)/i.exec(message)?.[1] || 0);
        warnings.push({type,message,line});
        if (warnings.length === 500) break;
    }
    return warnings;
}

async function plainRead(file, max) {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > max) throw new Error('Invalid sidecar file');
    return readFile(file);
}

export function isProjectAux(rel) {
    return /^[\p{L}\p{M}\p{N}_ ./-]+\.aux$/u.test(rel) &&
        rel.split('/').every(part=>part && !/[. ]$/.test(part));
}

// Only read job output files that are direct children of known directories.
// Nested .aux files are enumerated independently of untrusted \@input commands.
export async function sidecars(directory, basename, dirs = []) {
    const pool = new Map();
    let left = MAX_AUX;
    for (const ext of ['aux','toc','out','lof','lot','bbl','bcf','nav','snm']) {
        const key = basename + '.' + ext;
        const bytes = await plainRead(path.join(directory,key),left).catch(()=>null);
        if (bytes) { pool.set(key,bytes); left -= bytes.length; }
    }
    for (const rel of dirs) {
        if (pool.has(rel) || left <= 0 || !isProjectAux(rel)) continue;
        const parts = rel.split('/');
        let parent = directory;
        let valid = true;
        for (const part of parts.slice(0,-1)) {
            parent = path.join(parent,part);
            const info = await lstat(parent).catch(()=>null);
            if (!info?.isDirectory() || info.isSymbolicLink()) {valid = false; break;}
        }
        if (!valid) continue;
        const bytes = await plainRead(path.join(directory,rel),left).catch(()=>null);
        if (bytes) {pool.set(rel,bytes); left -= bytes.length;}
    }
    return pool;
}

export async function collectLayout({directory, basename, cwd, sourceDirectory, files, aux, log}) {
    let map;
    const base = path.join(directory,basename+'.synctex');
    try {
        const bytes = await plainRead(base+'.gz',12*1024*1024).then(
            gzip=>inflate(gzip,{maxOutputLength:32*1024*1024}),()=>plainRead(base,32*1024*1024));
        map = readSyncMap(bytes, {cwd,sourceDirectory,files});
    } catch {
        // Keep the actual PDF and diagnostics usable on engines without SyncTeX.
        map = {paths:[],pages:{},count:0,pageCount:0,truncated:false};
    }
    const labelText = Array.from(aux).filter(([file]) => file.endsWith('.aux')).map(([,bytes]) => bytes.toString('utf8')).join('\n');
    const warnings = diagnostics(log);
    return {...map, ...readLabels(labelText), warnings};
}
