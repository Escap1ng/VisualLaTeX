// Serialise jobs, including cancellation of a POST which has not returned its
// ID yet. A late completion never gets to replace a newer editor revision.
function paused(ms,signal) {
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
        const stop=()=>{clearTimeout(timer);reject(signal.reason);};
        const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
        signal.addEventListener('abort',stop,{once:true});
    });
}
async function checked(response) {
    if (response.ok) return response;
    const detail=await response.json().catch(()=>({}));
    throw Object.assign(new Error(detail.error||'本机服务请求失败（'+response.status+'）'),{code:detail.code});
}
export class CompileClient {
    constructor(token,request=globalThis.fetch.bind(globalThis),poll=110) {
        this.request=request;
        this.token=token;
        this.poll=poll;
        this.tail=Promise.resolve();
    }
    fetch(url,options={}) {
        return this.request(url,{cache:'no-store',credentials:'same-origin',...options,
            headers:{'X-VisualLaTeX-Token':this.token,...options.headers}}).then(checked);
    }
    async existing(result,signal) {
        const url='/api/jobs/'+encodeURIComponent(result.jobId)+'/layout';
        const layout=await (await this.fetch(url,{signal})).json();
        return {layout,blob:result.blob,job:result.jobId,engine:result.engine,log:''};
    }
    compile(project,mainPath,options={}) {
        const task=this.tail.then(()=>this.execute(project,mainPath,options));
        this.tail=task.catch(()=>{});
        return task;
    }
    async execute(project,mainPath,{baseJob,signal=new AbortController().signal,interactive=true,allowChapters=true}) {
        signal.throwIfAborted();
        const upload=JSON.stringify({kind:'latex',project,mainPath,interactive,baseJob,allowChapters});
        const timeout=AbortSignal.timeout(30000);
        const accepted=await this.fetch('/api/compile',{method:'POST',body:upload,signal:timeout,
            headers:{'Content-Type':'application/json'}});
        const {id}=await accepted.json();
        if (typeof id!=='string'||!/^[a-z0-9-]+$/i.test(id)) throw new Error('无法读取排版任务');
        const path='/api/jobs/'+id;
        let finished=false;
        const started=Date.now();
        try {
            for (;;) {
                signal.throwIfAborted();
                const status=await (await this.fetch(path,{signal})).json();
                if (status.state==='failed') {
                    finished=true;
                    throw Object.assign(new Error(status.error||'编译失败'),{log:status.log,code:status.code});
                }
                if (status.state==='succeeded') {
                    finished=true;
                    const draft=Boolean(status.draftUrl);
                    const suffix=draft?'/draft':'/pdf';
                    if ((status.draftUrl||status.pdfUrl)!==path+suffix || (draft && !baseJob))
                        throw new Error('编译返回的文档类型与请求不匹配');
                    const [blob,layout]=await Promise.all([
                        this.fetch(path+suffix,{signal}).then(r=>r.blob()),
                        this.fetch(path+'/layout',{signal}).then(r=>r.json())
                    ]);
                    signal.throwIfAborted();
                    if (!blob.size || draft!==(layout.build?.verified===false)) throw new Error('返回的文档与坐标版本不一致');
                    return {job:id,engine:status.engine,log:status.log,blob,layout};
                }
                if (status.state!=='running') throw new Error('排版任务已取消');
                if (Date.now()-started>600000) throw new Error('排版超时');
                await paused(this.poll,signal);
            }
        } finally {
            if (!finished) await this.fetch(path,{method:'DELETE',signal:AbortSignal.timeout(12000)}).catch(()=>{});
        }
    }
}
