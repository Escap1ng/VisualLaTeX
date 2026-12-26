// Reproducible, flat ZIP projects for "Open project". No build tools required.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import '../src/js/project-archive.js';

const examples=[
    {id:'direct-paper',name:'海温观测的采样间隔',paths:['main.tex','chapters/sampling.tex','chapters/results.tex']},
    {id:'fit-to-page',name:'A small experiment in caching',paths:['main.tex','results.tex','timing.pdf']}
];
export async function example(id) {
    const item=examples.find(e=>e.id===id);
    if (!item) throw new Error('Unknown example');
    const files=await Promise.all(item.paths.map(async file=>({
        path:file,bytes:new Uint8Array(await readFile(new URL('../examples/'+id+'/'+file,import.meta.url)))
    })));
    const meta={format:'visual-workspace',version:1,name:item.name,activePath:'main.tex',mainPath:'main.tex'};
    const blob=ProjectArchive.writeZip(files,{comment:JSON.stringify(meta)});
    const roundTrip=await ProjectArchive.readZip(blob,{includeComment:true});
    if (JSON.stringify(JSON.parse(roundTrip.comment))!==JSON.stringify(meta) || roundTrip.files.length!==files.length ||
        files.some((file,i)=>roundTrip.files[i].path!==file.path || !Buffer.from(file.bytes).equals(roundTrip.files[i].bytes)))
        throw new Error('ZIP validation failed');
    return {id,name:item.name,files,blob};
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const out=path.resolve(process.argv[2]||'test-results/examples');
    await mkdir(out,{recursive:true});
    for (const {id} of examples) {
        const {blob}=await example(id);
        const file=path.join(out,id+'.zip');
        await writeFile(file,blob);
        console.log(file);
    }
}
