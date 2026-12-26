// Copy the browser-only build from a local unpacked pdfjs-dist. No installs
// or lifecycle scripts are run. The app uses precisely this checked-in subset.
import {readFile,writeFile,readdir,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const source = process.argv[2];
if (!source) throw new Error('Usage: node scripts/vendor-pdfjs.mjs /path/to/pdfjs-dist');
const output = fileURLToPath(new URL('../vendor/pdfjs/',import.meta.url));
const {version,name,license} = JSON.parse(await readFile(path.join(source,'package.json'),'utf8'));
if (name !== 'pdfjs-dist' || version !== '5.6.205' || license !== 'Apache-2.0') throw new Error('Expected pdfjs-dist 5.6.205');
const manifest = {name,version,license,source:'https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-'+version+'.tgz',files:[]};
const include = ['LICENSE','build/pdf.min.mjs','build/pdf.worker.min.mjs'];
for (const dir of ['cmaps','standard_fonts','wasm']) {
    for (const file of (await readdir(path.join(source,dir))).sort()) {
        if (/^(?:LICENSE[\w-]*|[\w-]+\.(?:bcmap|pfb|ttf|wasm)|openjpeg_nowasm_fallback\.js)$/.test(file)) include.push(dir+'/'+file);
    }
}
for (const file of include) {
    const bytes = await readFile(path.join(source,file));
    const dest = path.join(output,file);
    await mkdir(path.dirname(dest),{recursive:true});
    await writeFile(dest,bytes);
    manifest.files.push({path:file,sha256:createHash('sha256').update(bytes).digest('hex')});
}
await writeFile(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
