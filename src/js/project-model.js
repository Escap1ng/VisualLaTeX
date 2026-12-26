/* Canonical files, revision-checked edits and linked per-file undo stacks. */
(function (global) {
    'use strict';

    const MAX_FILES = 500;
    const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
    const HISTORY_LIMIT = 100;
    const HISTORY_BYTES = 8 * 1024 * 1024;
    const encoder = new TextEncoder();

    function validatePath(value) {
        if (typeof value !== 'string' || !value || value.length > 1024) throw new Error('文件路径不能为空且不能超过 1024 字符');
        const path = value.replace(/\\/g, '/');
        if (path.startsWith('/') || /[:\u0000-\u001f\u007f]/.test(path)) throw new Error('文件路径必须是项目内的相对路径');
        if (path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('文件路径不能包含空目录、. 或 ..');
        return path;
    }

    function language(path) {
        const extension = String(path).split('.').pop().toLowerCase();
        if (['tex', 'latex', 'ltx', 'sty', 'cls'].includes(extension)) return 'latex';
        if (extension === 'bib') return 'bibtex';
        if (extension === 'ps' || extension === 'eps') return 'postscript';
        return 'text';
    }

    const pathKey = path => path.normalize('NFC').toLowerCase();

    function reserveFilePath(path, names) {
        const key = pathKey(path);
        if (names.has(key)) throw new Error('文件已存在：' + path);
        for (const name of names) {
            if (key.startsWith(name + '/') || name.startsWith(key + '/')) {
                throw new Error('文件与目录路径冲突：' + path);
            }
        }
        names.add(key);
    }

    function checkText(text, encoding) {
        if (typeof text !== 'string') throw new Error('文本文件必须提供字符串内容');
        if (encoding === 'latin1') {
            for (let i = 0; i < text.length; i++) {
                if (text.charCodeAt(i) > 255) throw new Error('Latin-1 文件不能保存此字符；请先转换为 UTF-8 编码');
            }
            return text.length;
        }
        for (let i = 0; i < text.length; i++) {
            const code = text.charCodeAt(i);
            if (code >= 0xd800 && code <= 0xdbff) {
                const next = text.charCodeAt(++i);
                if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error('文本包含不完整的 Unicode 字符');
            } else if (code >= 0xdc00 && code <= 0xdfff) throw new Error('文本包含不完整的 Unicode 字符');
        }
        return encoder.encode(text).length;
    }

    function normalizeFile(input) {
        if (!input || typeof input !== 'object') throw new Error('文件记录无效');
        const path = validatePath(input.path);
        if (input.kind === 'binary') {
            const base64 = input.base64;
            // A repeated four-character group can exhaust V8's regexp stack
            // on a valid figure. Check its length and alphabet independently.
            if (typeof base64 !== 'string' || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
                throw new Error('二进制文件的 Base64 内容无效：' + path);
            }
            const size = base64.length / 4 * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
            return {file: {path, kind: 'binary', base64}, size};
        }
        if (input.kind !== undefined && input.kind !== 'text') throw new Error('未知文件类型：' + path);
        const encoding = input.encoding || 'utf-8';
        if (encoding !== 'utf-8' && encoding !== 'latin1') throw new Error('不支持的文本编码：' + encoding);
        const size = checkText(input.text, encoding);
        return {file: {path, kind: 'text', text: input.text, encoding}, size};
    }

    const citations = new Set(['cite', 'citep', 'citet', 'citealp', 'citealt', 'citeauthor', 'citeyear', 'citeyearpar',
        'autocite', 'parencite', 'textcite', 'nocite', 'footcite', 'footcitetext', 'smartcite', 'supercite', 'fullcite']);
    const references = new Set(['ref', 'eqref', 'autoref', 'pageref', 'nameref', 'cref', 'vref', 'vpageref']);
    const headings = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']);
    const verbatim = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment']);
    const referenceCache = new WeakMap();
    const fileReferences = new WeakMap();

    function skipTrivia(text, start) {
        let i = start;
        while (i < text.length) {
            if (/\s/.test(text[i])) { i++; continue; }
            if (text[i] === '%') { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end + 1; continue; }
            break;
        }
        return i;
    }

    function group(text, start, open = '{', close = '}') {
        if (text[start] !== open) return null;
        let depth = 1;
        let braces = 0;
        for (let i = start + 1; i < text.length; i++) {
            if (text[i] === '\\') { i++; continue; }
            if (text[i] === '%') { const end = text.indexOf('\n', i); if (end < 0) return null; i = end; continue; }
            if (open === '[') {
                if (text[i] === '{') { braces++; continue; }
                if (text[i] === '}') { if (--braces < 0) return null; continue; }
                if (braces) continue;
            }
            if (text[i] === open) depth++;
            else if (text[i] === close && --depth === 0) return {start, end: i + 1, content: text.slice(start + 1, i)};
        }
        return null;
    }

    function commandAt(text, start) {
        if (text[start] !== '\\') return null;
        const match = /^\\([A-Za-z@]+\*?|[^\r\n])/.exec(text.slice(start));
        return match ? {command: match[1], name: match[1].replace(/\*$/, '').toLowerCase(), end: start + match[0].length} : null;
    }

    function kindOf(name) {
        if (citations.has(name)) return 'citation';
        if (references.has(name)) return 'reference';
        if (name === 'label') return 'label';
        if (name === 'input' || name === 'include') return 'include';
        if (['bibliography', 'addbibresource', 'printbibliography'].includes(name)) return 'bibliography';
        if (name === 'bibliographystyle') return 'style';
        return null;
    }

    function afterOptions(text, start, options) {
        let i = skipTrivia(text, start);
        while (text[i] === '[') {
            const option = group(text, i, '[', ']');
            if (!option) return -1;
            options?.push(option);
            i = skipTrivia(text, option.end);
        }
        return i;
    }

    function parseReference(source) {
        if (typeof source !== 'string') return null;
        const token = commandAt(source, skipTrivia(source, 0));
        if (!token) return null;
        const kind = kindOf(token.name);
        if (!kind) return null;
        const options = [];
        const i = afterOptions(source, token.end, options);
        if (i < 0) return null;
        const argument = token.name === 'printbibliography' ? null : group(source, i);
        if (!argument && token.name !== 'printbibliography') return null;
        if (skipTrivia(source, argument ? argument.end : i) !== source.length) return null;
        const key = argument ? argument.content.trim() : '';
        const multi = kind === 'citation' || token.name === 'bibliography' || ['cref', 'vref'].includes(token.name);
        return {...token, kind, options, argument, key, keys: multi ? key.split(',').map(value => value.trim()).filter(Boolean) : key ? [key] : [], multi};
    }

    // This is a readable metadata approximation, not expansion of arbitrary TeX macros.
    function plainText(text) {
        return String(text || '').replace(/\\(?:[A-Za-z@]+\*?|.)|%[^\r\n]*/g, token => token[0] === '%' ? '' : token).replace(/\\([%&#_$])/g, '$1')
            .replace(/\\(?:LaTeX|TeX)\b/g, match => match.slice(1)).replace(/\\[A-Za-z@]+\*?/g, '')
            .replace(/\\["'`^~=.]\s*/g, '').replace(/[{}$]/g, '').replace(/\\ /g, ' ').replace(/~/g, ' ')
            .replace(/\s+/g, ' ').trim();
    }

    function scanLatex(text, path, result) {
        let title = '';
        const environments = [];
        let mathDelimiter = '';
        for (let i = 0; i < text.length;) {
            if (text[i] === '%') { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end + 1; continue; }
            if (text[i] !== '\\') { i++; continue; }
            const offset = i;
            const token = commandAt(text, i);
            if (!token) { i++; continue; }
            i = token.end;
            if (token.command === '[' || token.command === '(') mathDelimiter = token.command;
            else if ((token.command === ']' && mathDelimiter === '[') || (token.command === ')' && mathDelimiter === '(')) mathDelimiter = '';
            if (token.name === 'verb' || token.name === 'lstinline') {
                if (token.name === 'lstinline') {
                    const option = group(text, skipTrivia(text, i), '[', ']');
                    if (option) i = option.end;
                }
                const delimiter = text[i];
                if (delimiter && !/\s/.test(delimiter)) {
                    const end = text.indexOf(delimiter, i + 1);
                    const newline = text.indexOf('\n', i + 1);
                    i = end >= 0 && (newline < 0 || end < newline) ? end + 1 : newline < 0 ? text.length : newline + 1;
                }
                continue;
            }
            const kind = kindOf(token.name);
            const heading = headings.has(token.name);
            if (!heading && token.name !== 'begin' && token.name !== 'end' &&
                kind !== 'label' && kind !== 'citation' && kind !== 'reference') continue;
            const cursor = afterOptions(text, i);
            if (cursor < 0) continue;
            const argument = group(text, cursor);
            if (!argument) continue;
            if (token.name === 'begin' && verbatim.has(argument.content)) {
                const closing = '\\end{' + argument.content + '}';
                const end = text.indexOf(closing, argument.end);
                i = end < 0 ? text.length : end + closing.length;
            } else if (token.name === 'begin') {
                environments.push(argument.content);
                i = argument.end;
            } else if (token.name === 'end') {
                if (environments[environments.length - 1] === argument.content) environments.pop();
                i = argument.end;
            } else if (heading) {
                title = plainText(argument.content);
                // Continue inside the heading so nested labels and citations remain navigable.
            } else {
                const keys = argument.content.split(',').map(key => key.trim()).filter(Boolean);
                for (const key of keys) {
                    if (kind === 'label') {
                        const equation = !!mathDelimiter || environments.some(name => /^(?:equation|align|alignat|flalign|gather|multline|displaymath|math)\*?$/.test(name));
                        result.labels.push({key, path, offset, title, equation});
                    } else {
                        const entries = kind === 'citation' ? result.citations : result.references;
                        entries.push({key, path, offset});
                    }
                }
                i = argument.end;
            }
        }
    }

    // Read delimiters and strip comments in the same pass. A quoted ')' or
    // a comma inside braces must not expose another entry or start a field.
    function bibEntry(text, start, close) {
        const fields = [];
        let depth = 0, quoted = false, value = '';
        for (let i = start; i < text.length; i++) {
            const ch = text[i];
            if (ch === '\\') { i++; continue; }
            if (ch === '%' && !quoted) {
                const end = text.indexOf('\n', i);
                if (end < 0) return null;
                value += text.slice(start, i) + '\n';
                start = end + 1;
                i = end;
            } else if (ch === '"' && !depth) quoted = !quoted;
            else if (ch === '{') depth++;
            else if (ch === '}' && depth) depth--;
            else if (!depth && !quoted && (ch === ',' || ch === close)) {
                fields.push(value + text.slice(start, i));
                if (ch === close) return {fields, end: i + 1};
                start = i + 1;
                value = '';
            }
        }
        return null;
    }

    function scanBibtex(text, path, output) {
        for (let i = 0; i < text.length;) {
            if (text[i] === '%') { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end + 1; continue; }
            if (text[i] !== '@') { i++; continue; }
            const match = /^@([A-Za-z]+)\s*([{(])/.exec(text.slice(i));
            if (!match) { i++; continue; }
            const offset = i;
            const entry = bibEntry(text, i + match[0].length, match[2] === '{' ? '}' : ')');
            if (!entry) { i += match[0].length; continue; }
            i = entry.end;
            const type = match[1].toLowerCase();
            if (['comment', 'preamble', 'string'].includes(type)) continue;
            const {fields} = entry;
            const key = fields.shift().trim();
            if (!fields.length || !key || /[\s{}()]/.test(key)) continue;
            const metadata = {};
            for (const field of fields) {
                const pair = /^\s*([A-Za-z]+)\s*=\s*([\s\S]*)$/.exec(field);
                if (!pair) continue;
                const name = pair[1].toLowerCase();
                if (!['author', 'title', 'year', 'date'].includes(name)) continue;
                const value = pair[2].trim().replace(/^"([\s\S]*)"$/, '$1');
                metadata[name] = plainText(value);
            }
            output.push({key, path, offset, type, ...metadata});
        }
    }

    // Only ProjectModel replaces file records on edit and rename. A caller's
    // plain snapshot can mutate in place, so never cache those records.
    function scanReferenceFile(file, live) {
        const cached = live && fileReferences.get(file);
        if (cached) return cached;
        const rows = {labels: [], citations: [], bibliography: [], references: []};
        const type = language(file.path);
        if (type === 'latex') scanLatex(file.text, file.path, rows);
        if (type === 'bibtex') scanBibtex(file.text, file.path, rows.bibliography);
        for (const list of Object.values(rows)) list.forEach(Object.freeze);
        if (live) fileReferences.set(file, rows);
        return rows;
    }

    // Navigation and visual chips share one read-only index per revision.
    function referenceIndex(model) {
        const live = model instanceof ProjectModel;
        const previous = live && referenceCache.get(model);
        if (previous && previous.revision === model.revision) return previous;
        const result = {revision: model?.revision, files: [], labels: [], citations: [], bibliography: [], references: []};
        const files = live ? model._files.values() : typeof model?.list === 'function' ? model.list()
            : Array.isArray(model?.files) ? model.files : [];
        for (const file of files) {
            if (!file || typeof file.path !== 'string' || typeof file.text !== 'string' || file.kind === 'binary') continue;
            result.files.push(Object.freeze({path: file.path}));
            for (const [name, rows] of Object.entries(scanReferenceFile(file, live))) {
                for (const row of rows) result[name].push(row);
            }
        }
        for (const items of [result.files, result.labels, result.citations, result.bibliography, result.references]) {
            Object.freeze(items);
        }
        if (live) referenceCache.set(model, result);
        return Object.freeze(result);
    }

    class ProjectModel {
        constructor(options = {}) {
            if (!options || typeof options !== 'object') throw new Error('项目数据无效');
            this.name = options.name === undefined ? '未命名项目' : options.name;
            this._files = new Map();
            this._sizes = new Map();
            this._histories = new Map();
            this.revision = 0;
            this._sequence = 0;
            this._activePath = null;
            this._mainPath = null;
            this.totalBytes = 0;
            if (options.files !== undefined && !Array.isArray(options.files)) throw new Error('项目文件列表无效');
            this.addMany(options.files || []);
            this.activePath = options.activePath === undefined ? this._activePath : options.activePath;
            this.mainPath = options.mainPath === undefined ? this._mainPath : options.mainPath;
        }

        static validatePath(path) { return validatePath(path); }
        static language(path) { return language(path); }
        language(path = this.activePath) { return language(path || ''); }
        get name() { return this._name; }
        set name(value) {
            if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('项目名称无效');
            this._name = value;
        }
        get activePath() { return this._activePath; }
        set activePath(path) {
            if (path === null && this._files.size === 0) { this._activePath = null; return; }
            const normalized = validatePath(path);
            if (!this._files.has(normalized)) throw new Error('文件不存在：' + normalized);
            if (this._activePath !== normalized) this._closeGroup(this._activePath);
            this._activePath = normalized;
        }
        get mainPath() { return this._mainPath; }
        set mainPath(path) {
            if (path === null) {
                if (this._mainPath !== null) this.revision++;
                this._mainPath = null; return;
            }
            const normalized = validatePath(path);
            if (this._files.get(normalized)?.kind !== 'text') throw new Error('主文件必须是项目中的文本文件');
            if (this._mainPath !== normalized) this.revision++;
            this._mainPath = normalized;
        }
        get(path = this.activePath) {
            const file = this._files.get(path);
            return file ? {...file, language: language(file.path)} : null;
        }
        list() { return Array.from(this._files.values(), file => ({...file, language: language(file.path)})); }
        select(path) { this.activePath = path; return this.get(); }

        add(file) { return this.addMany([file])[0]; }
        addMany(files) {
            if (!Array.isArray(files)) throw new Error('导入文件列表无效');
            if (this._files.size + files.length > MAX_FILES) throw new Error('项目最多包含 500 个文件');
            const names = new Set(Array.from(this._files.keys(), pathKey));
            let size = this.totalBytes;
            const records = files.map(input => {
                const record = normalizeFile(input);
                reserveFilePath(record.file.path, names);
                size += record.size;
                if (size > MAX_TOTAL_BYTES) throw new Error('项目大小不能超过 50 MB');
                return record;
            });
            // All validation happens before any file is added.
            for (const {file, size: fileSize} of records) {
                this._files.set(file.path, file);
                this._sizes.set(file.path, fileSize);
                if (!this._activePath) this._activePath = file.path;
                if (!this._mainPath && file.kind === 'text') this._mainPath = file.path;
            }
            this.totalBytes = size;
            if (records.length) this.revision++;
            return records.map(({file}) => this.get(file.path));
        }

        rename(oldPath, nextPath) {
            const file = this._files.get(oldPath);
            if (!file) throw new Error('文件不存在：' + oldPath);
            const path = validatePath(nextPath);
            if (oldPath === path) return this.get(path);
            reserveFilePath(path, new Set(Array.from(this._files.keys()).filter(name => name !== oldPath).map(pathKey)));
            this._files = new Map(Array.from(this._files, ([name, entry]) => name === oldPath ? [path, {...entry, path}] : [name, entry]));
            this._sizes.set(path, this._sizes.get(oldPath));
            this._sizes.delete(oldPath);
            if (this._histories.has(oldPath)) {
                const history = this._histories.get(oldPath);
                for (const tx of [...history.undo, ...history.redo]) {
                    for (const change of tx.changes) if (change.path === oldPath) change.path = path;
                    for (const anchor of [tx.beforeSelection, tx.afterSelection]) if (anchor?.path === oldPath) anchor.path = path;
                }
                this._histories.set(path, history);
                this._histories.delete(oldPath);
            }
            if (this._activePath === oldPath) this._activePath = path;
            if (this._mainPath === oldPath) this._mainPath = path;
            this._closeGroup(path);
            this.revision++;
            return this.get(path);
        }

        remove(path) {
            const removed = this.get(path);
            if (!removed) throw new Error('文件不存在：' + path);
            this.totalBytes -= this._sizes.get(path);
            this._files.delete(path);
            this._sizes.delete(path);
            this._dropHistory(path);
            this.revision++;
            if (this._activePath === path) this._activePath = this._files.keys().next().value || null;
            if (this._mainPath === path) this._mainPath = Array.from(this._files.values()).find(file => file.kind === 'text')?.path || null;
            return removed;
        }

        _history(path) {
            if (!this._histories.has(path)) this._histories.set(path, {undo: [], redo: [], groupedAt: 0});
            return this._histories.get(path);
        }
        _closeGroup(path) { if (this._histories.has(path)) this._histories.get(path).groupedAt = 0; }
        // Losing a checkpoint also invalidates everything *behind* it in every
        // linked stack. Never restore only half of a rename or jump over it.
        _discard(direction, entries) {
            const pending = new Set(entries);
            for (const tx of pending) {
                for (const {path} of tx.changes) {
                    const stack = this._histories.get(path)?.[direction];
                    const index = stack?.indexOf(tx) ?? -1;
                    if (index >= 0) for (const earlier of stack.splice(0, index + 1)) pending.add(earlier);
                }
            }
        }
        _dropHistory(path) {
            const history = this._histories.get(path);
            if (!history) return;
            this._discard('undo', history.undo);
            this._discard('redo', history.redo);
            this._histories.delete(path);
        }
        _prune(path, direction) {
            const stack = this._history(path)[direction];
            let size = 0;
            for (let i = stack.length - 1; i >= 0; i--) {
                size += stack[i].bytes;
                if (stack.length - i > HISTORY_LIMIT || (i < stack.length - 1 && size > HISTORY_BYTES)) {
                    this._discard(direction, [stack[i]]);
                    break;
                }
            }
        }
        _replacementSize(file, text) {
            const size = checkText(text, file.encoding);
            if (this.totalBytes - this._sizes.get(file.path) + size > MAX_TOTAL_BYTES) throw new Error('项目大小不能超过 50 MB');
            return size;
        }
        _replace(file, text, size) {
            this.totalBytes += size - this._sizes.get(file.path);
            this._sizes.set(file.path, size);
            this._files.set(file.path, {...file, text});
            return this.get(file.path);
        }
        update(text, {group = false} = {}) {
            const file = this._files.get(this.activePath);
            if (!file || file.kind !== 'text') throw new Error('请选择可编辑的文本文件');
            if (text === file.text) return this.get();
            const size = this._replacementSize(file, text);
            this._commit([{path:file.path, before:file.text, after:text, beforeSize:this._sizes.get(file.path), afterSize:size}], {group});
            return this.get();
        }
        // Offsets are JS UTF-16 boundaries in the original (not textarea-
        // normalized) file. All preconditions are checked before any mutation.
        applyEdits(edits, options = {}) {
            if (options.revision !== this.revision) throw new Error('项目已变化，请重新定位后再编辑');
            if (!Array.isArray(edits)) throw new Error('需要源码修改列表');
            const groups = new Map();
            for (const edit of edits) {
                const {path, start, end, original, replacement} = edit;
                const file = this._files.get(path);
                if (file?.kind !== 'text') throw new Error('目标不是文本文件：' + path);
                if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start ||
                    end > file.text.length || typeof replacement !== 'string' || file.text.slice(start, end) !== original) {
                    throw new Error('原文或区间不匹配：' + path);
                }
                for (const position of [start, end]) {
                    if (/[\udc00-\udfff]/.test(file.text[position] || '') ||
                        (file.text[position] === '\n' && file.text[position - 1] === '\r')) {
                        throw new Error('不能拆开 Unicode 字符或 CRLF 换行');
                    }
                }
                if (!groups.has(path)) groups.set(path, []);
                groups.get(path).push(edit);
            }
            const changes = [];
            let total = this.totalBytes;
            for (const [path, patches] of groups) {
                const {text:before, encoding} = this._files.get(path);
                const parts = [];
                let cursor = 0, previous = -1;
                for (const {start,end,replacement} of patches.sort((a,b) => a.start-b.start)) {
                    if (start < cursor || previous === start) throw new Error('修改区间重叠：' + path);
                    parts.push(before.slice(cursor,start),replacement);
                    previous = start;
                    cursor = end;
                }
                const after = parts.join('') + before.slice(cursor);
                if (after === before) continue;
                const beforeSize = this._sizes.get(path), afterSize = checkText(after,encoding);
                total += afterSize - beforeSize;
                changes.push({path,before,after,beforeSize,afterSize});
            }
            if (total > MAX_TOTAL_BYTES) throw new Error('项目大小不能超过 50 MB');
            return changes.length ? this._commit(changes, options) : null;
        }
        _commit(changes, {group = false, title = '编辑源码', beforeSelection, afterSelection}) {
            const now = Date.now();
            const history = this._history(changes[0].path);
            const prior = history.undo.at(-1);
            const merge = group && changes.length === 1 && prior?.changes.length === 1 && prior.group === group &&
                prior.order === this._sequence && history.groupedAt && now - history.groupedAt <= 700 && !history.redo.length;
            if (merge) {
                history.undo.pop();
                changes[0].before = prior.changes[0].before;
                changes[0].beforeSize = prior.changes[0].beforeSize;
                beforeSelection = prior.beforeSelection;
            }
            const tx = {changes, title, group, order: ++this._sequence,
                beforeSelection: beforeSelection && {...beforeSelection}, afterSelection: afterSelection && {...afterSelection},
                bytes: changes.reduce((sum,c) => sum + Math.max(c.beforeSize,c.afterSize),0)};
            for (const {path, after, afterSize} of changes) {
                const stack = this._history(path);
                this._discard('redo', stack.redo);
                stack.undo.push(tx);
                stack.groupedAt = group ? now : 0;
                this._replace(this._files.get(path), after, afterSize);
            }
            for (const {path} of changes) this._prune(path,'undo');
            this.revision++;
            return tx;
        }
        setEncoding(path, encoding) {
            const file = this._files.get(path);
            if (!file || file.kind !== 'text') throw new Error('请选择可编辑的文本文件');
            if (encoding !== 'utf-8' && encoding !== 'latin1') throw new Error('不支持的文本编码：' + encoding);
            if (encoding === file.encoding) return this.get(path);
            const converted = {...file, encoding};
            const size = this._replacementSize(converted, file.text);
            // An encoding change starts a new edit history so an old state cannot
            // silently restore characters that the chosen encoding cannot represent.
            this._dropHistory(path);
            this.revision++;
            return this._replace(converted, file.text, size);
        }
        historyEntry(direction, project = false) {
            if (!['undo','redo'].includes(direction)) return null;
            let tx = this._histories.get(this.activePath)?.[direction].at(-1);
            if (project) {
                for (const stack of this._histories.values()) {
                    const candidate = stack[direction].at(-1);
                    if (candidate && (!tx || candidate.order > tx.order)) tx = candidate;
                }
            }
            return tx && tx.changes.every(({path}) => this._histories.get(path)?.[direction].at(-1) === tx) ? tx : null;
        }
        canUndo() { return Boolean(this.historyEntry('undo')); }
        canRedo() { return Boolean(this.historyEntry('redo')); }
        undo() { return this.restoreHistory('undo') && this.get(); }
        redo() { return this.restoreHistory('redo') && this.get(); }
        restoreHistory(from, project = false) {
            const tx = this.historyEntry(from, project);
            if (!tx) return null;
            const to = from === 'undo' ? 'redo' : 'undo';
            const field = from === 'undo' ? 'before' : 'after';
            const bytes = field + 'Size';
            const total = tx.changes.reduce((sum,c) => sum - this._sizes.get(c.path) + c[bytes], this.totalBytes);
            if (total > MAX_TOTAL_BYTES) throw new Error('项目大小不能超过 50 MB');
            for (const change of tx.changes) {
                const history = this._history(change.path);
                history[from].pop();
                history[to].push(tx);
                history.groupedAt = 0;
                this._replace(this._files.get(change.path), change[field], change[bytes]);
            }
            for (const {path} of tx.changes) this._prune(path,to);
            tx.order = ++this._sequence;
            this.revision++;
            return tx;
        }

        snapshot() {
            // File records contain only strings. Copy the records without
            // serializing all the source text and image bytes on every edit.
            return {format: 'visual-workspace', version: 1, name: this.name,
                activePath: this.activePath, mainPath: this.mainPath,
                files: Array.from(this._files.values(), file => ({...file}))};
        }
        serialize() { return JSON.stringify(this.snapshot()); }
        static deserialize(serialized) {
            const data = typeof serialized === 'string' ? JSON.parse(serialized) : serialized;
            if (!data || data.format !== 'visual-workspace' || data.version !== 1) throw new Error('无法识别此项目文件版本');
            return new ProjectModel(data);
        }
        references() {
            const entries = referenceIndex(this);
            const location = ({key, path, offset}) => ({key, path, offset});
            return {
                labels: entries.labels.map(location),
                citations: entries.citations.map(location),
                bibliography: entries.bibliography.map(item => ({...location(item), type: item.type})),
                references: entries.references.map(location)
            };
        }
    }

    ProjectModel.referenceSyntax = Object.freeze({group, parse: parseReference, index: referenceIndex});
    ProjectModel.MAX_FILES = MAX_FILES;
    ProjectModel.MAX_TOTAL_BYTES = MAX_TOTAL_BYTES;
    global.ProjectModel = ProjectModel;
})(globalThis);
