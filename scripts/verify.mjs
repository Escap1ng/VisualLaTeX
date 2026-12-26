// One portable entry point for local checks, CI, releases and Pages.
import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function check(...args) {
    const result = spawnSync(process.execPath, args, {cwd: root, stdio: 'inherit', windowsHide: true});
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const dir of ['src/js', 'src/pdf', 'server', 'scripts', 'tests']) {
    for (const name of readdirSync(path.join(root, dir), {recursive: true}).sort()) {
        if (/\.m?js$/.test(name)) check('--check', path.join(dir, name));
    }
}
check('--check', 'vendor/mathlive/mathlive.min.js');
check('tests/smoke.mjs');
check('--test');
check('scripts/check-pdf-preservation.mjs');
