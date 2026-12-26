/* Semantic reference labels and lossless edits. All output is plain text, never HTML. */
(function (global) {
    'use strict';

    const {group, parse, index} = global.ProjectModel.referenceSyntax;
    const byKey = new WeakMap();

    // The index swaps its frozen arrays on edits. Keep all duplicates so the
    // editor can flag ambiguous references instead of picking the first one.
    function matches(entries, keys) {
        let groups = byKey.get(entries);
        if (!groups) {
            groups = new Map();
            for (const entry of entries) {
                if (!groups.has(entry.key)) groups.set(entry.key, []);
                groups.get(entry.key).push(entry);
            }
            byKey.set(entries, groups);
        }
        return keys.map(key => groups.get(key) || []);
    }

    function bibLabel(entry) {
        return [entry.author, entry.title].filter(Boolean).join(' — ') || entry.key;
    }

    function describe(source, model) {
        const token = parse(source);
        if (!token) return null;
        const entries = index(model);
        const result = {kind: token.kind, command: token.command, cmd: token.command, key: token.key, keys: token.keys,
            options: token.options.map(option => option.content), label: '', detail: '', editable: !!token.argument};
        if (token.kind === 'citation') {
            const found = matches(entries.bibliography, token.keys);
            result.label = token.name === 'nocite' && token.key === '*' ? '收录全部参考文献' : token.keys.map((key, i) => found[i].length === 1 ? bibLabel(found[i][0]) : found[i].length > 1 ? '文献键重复：' + key : '文献：' + key).join('；');
            result.detail = token.keys.map((key, i) => found[i].length === 1 ? [key, found[i][0].year || found[i][0].date, found[i][0].path].filter(Boolean).join(' · ') : key === '*' && token.name === 'nocite' ? '将文献库中全部条目加入参考文献列表' : (found[i].length ? '存在重复文献键：' : '未找到文献：') + key).join('；');
            if (token.name === 'nocite' && token.key !== '*') result.label = '收录文献：' + result.label;
        } else if (token.kind === 'reference' || token.kind === 'label') {
            const found = matches(entries.labels, token.keys);
            const titles = token.keys.map((key, i) => found[i].length === 1 ? found[i][0].equation ? '公式：' + key : found[i][0].title || key : key);
            if (token.kind === 'label') result.label = '标签：' + token.key;
            else if (['pageref', 'vpageref'].includes(token.name)) result.label = titles.join('、') + ' · 页码待编译';
            else if (token.name === 'eqref') result.label = '公式：' + token.keys.join('、');
            else result.label = titles.join('、') || '未设置引用';
            result.detail = token.keys.map((key, i) => found[i].length === 1 ? [key, found[i][0].title, found[i][0].path].filter(Boolean).join(' · ') : (found[i].length ? '存在重复标签：' : '未找到标签：') + key).join('；');
        } else if (token.kind === 'include') {
            result.label = '引入文件：' + token.key;
            result.detail = token.name === 'include' ? '独立章节文件，编译时前后分页' : '在当前位置插入文件内容';
        } else if (token.kind === 'bibliography') {
            result.label = token.name === 'printbibliography' ? '参考文献列表' : '文献库：' + token.keys.join('、');
            result.detail = token.name === 'printbibliography' ? '编译后显示文献列表' : '用于解析正文引用的参考文献文件';
        } else {
            result.label = '文献样式：' + token.key;
            result.detail = '控制参考文献的排序与显示格式';
        }
        return result;
    }

    function getChoices(kind, model) {
        const entries = index(model);
        if (kind === 'citation') return entries.bibliography.map(entry => ({value: entry.key, label: bibLabel(entry), detail: [entry.key, entry.year || entry.date, entry.path].filter(Boolean).join(' · '), path: entry.path}));
        if (kind === 'reference' || kind === 'label') return entries.labels.map(entry => ({value: entry.key, label: entry.equation ? '公式：' + entry.key : entry.title || entry.key, detail: [entry.key, entry.title, entry.path].filter(Boolean).join(' · '), path: entry.path}));
        if (kind === 'include' || kind === 'bibliography') return entries.files.filter(file => kind === 'include' ? /\.(?:tex|latex|ltx)$/i.test(file.path) : /\.bib$/i.test(file.path)).map(file => ({value: file.path, label: file.path, detail: kind === 'include' ? '项目章节文件' : '项目文献库', path: file.path}));
        if (kind === 'style') return ['plain', 'unsrt', 'alpha', 'abbrv'].map(value => ({value, label: value, detail: 'BibTeX 文献样式'}));
        return [];
    }

    function validateKeys(values, token) {
        if (!values.length || values.some(value => typeof value !== 'string' || !value.trim())) throw new Error('引用键不能为空');
        if (!token.multi && values.length !== 1) throw new Error('此命令只接受一个键');
        return values.map(value => {
            const key = value.trim();
            if (/[\\{}\[\],%#$&^~\u0000-\u001f\u007f]/.test(key) || (['citation', 'reference', 'label', 'style'].includes(token.kind) && /\s/.test(key))) throw new Error('引用键不能包含空白、括号、反斜杠或 LaTeX 控制字符');
            if (key.includes('*') && !(token.name === 'nocite' && key === '*')) throw new Error('此命令不支持通配符');
            return key;
        });
    }

    function rewrite(source, changes = {}) {
        const token = parse(source);
        if (!token || !token.argument) throw new Error('此命令不能通过引用编辑器修改');
        const patches = [];
        const changedKey = Object.prototype.hasOwnProperty.call(changes, 'keys') || Object.prototype.hasOwnProperty.call(changes, 'key');
        if (changedKey) {
            const supplied = Object.prototype.hasOwnProperty.call(changes, 'keys') ? changes.keys : changes.key;
            if (!Array.isArray(supplied) && typeof supplied !== 'string') throw new Error('引用键必须是文本');
            const values = validateKeys(Array.isArray(supplied) ? supplied : token.multi ? supplied.split(',') : [supplied], token);
            if (values.length !== token.keys.length || values.some((value, i) => value !== token.keys[i])) {
                const content = token.argument.content;
                patches.push({start: token.argument.start + 1, end: token.argument.end - 1, value: /^\s*/.exec(content)[0] + values.join(', ') + /\s*$/.exec(content)[0]});
            }
        }
        if (Object.prototype.hasOwnProperty.call(changes, 'options')) {
            if (!Array.isArray(changes.options)) throw new Error('可选注必须是文本数组');
            for (const option of changes.options) {
                if (typeof option !== 'string') throw new Error('可选注必须是文本');
                const parsed = group('[' + option + ']', 0, '[', ']');
                if (!parsed || parsed.end !== option.length + 2) throw new Error('可选注包含不匹配的括号');
            }
            const shared = Math.min(changes.options.length, token.options.length);
            for (let i = 0; i < shared; i++) if (changes.options[i] !== token.options[i].content) patches.push({start: token.options[i].start + 1, end: token.options[i].end - 1, value: changes.options[i]});
            for (let i = shared; i < token.options.length; i++) patches.push({start: token.options[i].start, end: token.options[i].end, value: ''});
            if (changes.options.length > shared) patches.push({start: token.argument.start, end: token.argument.start, value: changes.options.slice(shared).map(option => '[' + option + ']').join('')});
        }
        let result = source;
        for (const patch of patches.sort((a, b) => b.start - a.start)) result = result.slice(0, patch.start) + patch.value + result.slice(patch.end);
        return result;
    }

    global.VisualReferences = Object.freeze({describe, getChoices, rewrite});
})(globalThis);
