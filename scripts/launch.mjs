// Windows double-click entry. Do not send a browser to an occupied port.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createWorkspaceServer} from '../server/server.mjs';

function bind(server,port) {
    return new Promise((resolve,reject)=>{
        function done(error) {
            server.off('error',failed).off('listening',ready);
            if (error) reject(error);
            else resolve('http://127.0.0.1:'+server.address().port+'/');
        }
        const ready=()=>done();
        const failed=error=>done(error);
        server.once('error',failed).once('listening',ready);
        server.listen(port,'127.0.0.1');
    });
}
export async function start(port=4173) {
    if (!Number.isInteger(port) || port<0 || port>65535) throw new RangeError('端口应在 0–65535 之间');
    const server=createWorkspaceServer();
    try {
        return {server,url:await bind(server,port),changed:false};
    } catch (error) {
        if (error.code!=='EADDRINUSE') throw error;
        return {server,url:await bind(server,0),changed:true};
    }
}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    try {
        if (Number(process.versions.node.split('.')[0])<22) throw new Error('请安装 Node.js 22 或更新版本');
        const {server,url,changed}=await start(Number(process.env.VISUALLATEX_PORT||4173));
        console.log('VisualLaTeX Studio    '+url);
        if (changed) console.warn('原端口已占用，本次使用临时端口。各端口的浏览器草稿相互独立，关闭前请导出 ZIP。');
        console.log('打开上方地址，选择「PDF 直编」。请保留此窗口，按 Ctrl+C 退出。');
        for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>server.close());
        if (process.platform==='win32' && process.argv.includes('--open')) {
            const opener=path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe');
            const child=spawn(opener,[url],{windowsHide:true,stdio:'ignore'});
            child.on('error',()=>console.warn('请手动打开上方地址。'));
            child.unref();
        }
    } catch (error) {
        console.error('启动失败，'+error.message);
        process.exitCode=1;
    }
}
