'use strict';
/**
 * Agent-VScreen bridge runtime for AiCode.
 * Wraps the original Operit ToolPkg (dist/agent_vscreen.js) by providing the
 * globals it expects: getLang, getEnv, Tools.Net.http, Tools.SoftwareSettings,
 * and NativeInterface.registerImageFromBase64.
 *
 * Speaks AiCode's NDJSON JSON-RPC protocol over stdin/stdout (no dependencies).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const PLUGIN_ID = 'kilon.agent-vscreen';
const DATA_DIR = process.env.VSCREEN_DATA_DIR || process.env.AICODE_DATA_DIR || path.join(os.homedir(), '.aicode', 'plugins', 'data', PLUGIN_ID);
const SHOTS_DIR = path.join(DATA_DIR, 'shots');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const DEFAULT_URL = 'http://127.0.0.1:18765';
const MAX_RUN_READ_TIMEOUT_S = 80; // stay safely below AiCode's 120s tool timeout

fs.mkdirSync(SHOTS_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// JSON-RPC over NDJSON (host requests + our host.* calls)
// ---------------------------------------------------------------------------
let nextHostId = 1;
const pendingHost = new Map();

function send(msg) {
    process.stdout.write(JSON.stringify(msg) + '\n');
}

function hostCall(method, params, timeoutMs = 20000) {
    const id = 'vscr-' + (nextHostId++);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            if (pendingHost.delete(id)) reject(new Error('hostCall timeout: ' + method));
        }, timeoutMs);
        pendingHost.set(id, { resolve, reject, timer });
        send({ jsonrpc: '2.0', id, method, params: params || {} });
    });
}

// ---------------------------------------------------------------------------
// Config persistence
//   token   -> host.secrets（Android Keystore 加密），不落明文
//   base_url -> <dataDir>/config.json（权限 0600）
//   兼容：环境变量 VSCREEN_TOKEN / VSCREEN_URL，或旧 config.json 里的 token
// ---------------------------------------------------------------------------
const SECRET_KEY = 'VSCREEN_TOKEN';

let envCache = {
    VSCREEN_TOKEN: String(process.env.VSCREEN_TOKEN || '').trim(),
    VSCREEN_URL: String(process.env.VSCREEN_URL || '').trim()
};
let secretLoaded = false;

function readConfigFile() {
    try {
        return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
    } catch (_) {
        return {};
    }
}

function writeConfigFile(cfg) {
    const tmp = CONFIG_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ base_url: cfg.base_url || '' }, null, 2), { mode: 0o600 });
    try { fs.chmodSync(tmp, 0o600); } catch (_) {}
    fs.renameSync(tmp, CONFIG_FILE);
}

async function loadSecretToken() {
    if (secretLoaded) return;
    secretLoaded = true;
    try {
        const r = await hostCall('host.secrets.get', { key: SECRET_KEY }, 8000);
        const v = String((r && r.value) || '').trim();
        if (v) envCache.VSCREEN_TOKEN = v;
    } catch (_) { /* 宿主不支持或没有该键 */ }
}

async function refreshConfig() {
    await loadSecretToken();
    const fileCfg = readConfigFile();
    const legacy = String(fileCfg.token || '').trim(); // 旧版明文，可读不可写
    const token = String(envCache.VSCREEN_TOKEN || legacy || process.env.VSCREEN_TOKEN || '').trim();
    const baseUrl = String(fileCfg.base_url || envCache.VSCREEN_URL || process.env.VSCREEN_URL || '').trim();
    envCache = { VSCREEN_TOKEN: token, VSCREEN_URL: baseUrl };
    process.env.VSCREEN_TOKEN = token;
    if (baseUrl) process.env.VSCREEN_URL = baseUrl;
    return { token, baseUrl: baseUrl || DEFAULT_URL };
}

async function persistConfig(over) {
    const cur = await refreshConfig();
    const nextToken = over && over.token != null ? String(over.token).trim() : cur.token;
    const nextUrl = over && over.base_url != null ? String(over.base_url).trim() : (cur.baseUrl === DEFAULT_URL ? '' : cur.baseUrl);
    if (nextToken !== cur.token) {
        envCache.VSCREEN_TOKEN = nextToken;
        process.env.VSCREEN_TOKEN = nextToken;
        try {
            if (nextToken) await hostCall('host.secrets.set', { key: SECRET_KEY, value: nextToken }, 8000);
            else await hostCall('host.secrets.delete', { key: SECRET_KEY }, 8000);
        } catch (_) { /* 加密存储不可用时仅保留内存态 */ }
    }
    writeConfigFile({ base_url: nextUrl === DEFAULT_URL ? '' : nextUrl });
    envCache.VSCREEN_URL = nextUrl;
    if (nextUrl) process.env.VSCREEN_URL = nextUrl; else delete process.env.VSCREEN_URL;
    return { token: envCache.VSCREEN_TOKEN, baseUrl: nextUrl || DEFAULT_URL };
}

// ---------------------------------------------------------------------------
// Shims for Operit ToolPkg globals
// ---------------------------------------------------------------------------
let currentMaxReadTimeout = MAX_RUN_READ_TIMEOUT_S;
let deadline = 0; // 本次工具调用必须在此（ms 时间戳）前返回，避免触发宿主的 120 秒硬超时
let savedThisCall = [];
let shotSeq = 0;

function cleanupShots() {
    try {
        const files = fs.readdirSync(SHOTS_DIR).filter(f => f.endsWith('.jpg')).map(f => {
            const p = path.join(SHOTS_DIR, f);
            return { p, m: fs.statSync(p).mtimeMs };
        }).sort((a, b) => b.m - a.m);
        for (const item of files.slice(80)) {
            try { fs.unlinkSync(item.p); } catch (_) {}
        }
    } catch (_) {}
}

global.getLang = () => 'zh';
global.getEnv = (name) => envCache[name] || process.env[name] || '';

global.Tools = {
    Net: {
        http: async (opts) => {
            const url = String(opts.url || '');
            const method = String(opts.method || 'GET').toUpperCase();
            let timeoutS = Math.max(1, Math.min(Number(opts.read_timeout || 30), currentMaxReadTimeout, opts.responseType === 'arraybuffer' ? 30 : MAX_RUN_READ_TIMEOUT_S));
            if (deadline) {
                const remainS = Math.floor((deadline - Date.now()) / 1000);
                if (remainS < 2) throw new Error('TimeoutError: 单次工具调用的等待预算已用完');
                timeoutS = Math.max(1, Math.min(timeoutS, remainS));
            }
            try {
                const res = await fetch(url, {
                    method,
                    headers: opts.headers || {},
                    body: opts.body != null && method !== 'GET' && method !== 'HEAD' ? String(opts.body) : undefined,
                    redirect: 'manual',
                    signal: AbortSignal.timeout(timeoutS * 1000)
                });
                const buf = Buffer.from(await res.arrayBuffer());
                return {
                    statusCode: res.status,
                    content: buf.toString('utf8'),
                    contentBase64: buf.toString('base64'),
                    headers: Object.fromEntries(res.headers.entries())
                };
            } catch (e) {
                const code = (e && e.cause && e.cause.code) || (e && e.code) || '';
                const err = new Error((code ? code + ': ' : '') + (e && e.message ? e.message : String(e)));
                throw err;
            }
        }
    },
    SoftwareSettings: {
        writeEnvironmentVariable: async (name, value) => {
            if (name === 'VSCREEN_TOKEN') await persistConfig({ token: String(value || '') });
            else if (name === 'VSCREEN_URL') await persistConfig({ base_url: String(value || '') });
            return true;
        }
    }
};

global.NativeInterface = {
    registerImageFromBase64: (b64) => {
        const name = 'vs-' + Date.now() + '-' + (shotSeq++) + '.jpg';
        const full = path.join(SHOTS_DIR, name);
        fs.writeFileSync(full, Buffer.from(String(b64), 'base64'));
        savedThisCall.push(full);
        return full; // returned as link; original code appends "[图N] <link>" and replaces URLs with [图N]
    }
};

const core = require('./agent_vscreen.js');

function adaptText(text) {
    let out = String(text || '').replace(/Operit/g, 'AiCode');
    if (/TimeoutError|aborted due to timeout|The operation was aborted/i.test(out)) {
        out = '这次等待 Agent-VScreen 回复超时了（命令可能还在手机上执行，也可能服务没响应）。先用 status 确认服务在运行，再用更短的 act 步骤重试；`act --wait` 这类需要长等的命令可改用 `--stop` / `events`。\n\n原始返回：' + out;
    }
    if (savedThisCall.length) {
        out += '\n\n（截图已保存到本机容器路径，可调用 viewImage 工具打开上方 [图N] 对应的 .jpg 路径直接查看画面。）';
        cleanupShots();
    }
    return out;
}

async function runVscreen(args, maxTimeoutS) {
    const prevMax = currentMaxReadTimeout;
    const prevDeadline = deadline;
    if (maxTimeoutS) currentMaxReadTimeout = Math.min(maxTimeoutS, MAX_RUN_READ_TIMEOUT_S);
    if (currentMaxReadTimeout >= 20) deadline = Date.now() + (currentMaxReadTimeout - 8) * 1000;
    savedThisCall = [];
    try {
        await refreshConfig();
        const command = String((args && args.command) || '').trim();
        const session = String((args && args.session) || '').trim() || 'aicode';
        const text = await core.vscreen({ command, session });
        return { text: adaptText(text), shots: savedThisCall.slice() };
    } finally {
        currentMaxReadTimeout = prevMax;
        deadline = prevDeadline;
    }
}

async function configureVscreen(args) {
    const over = {};
    if (args && args.token != null && String(args.token).trim()) over.token = String(args.token).trim();
    if (args && args.base_url != null && String(args.base_url).trim()) over.base_url = String(args.base_url).trim();
    await persistConfig(over);
    savedThisCall = [];
    const cfg = await refreshConfig();
    if (!cfg.token) {
        return '还没有 Agent-VScreen 的令牌。请打开 Agent-VScreen ›「接入 › 新建接入」生成令牌后发给 AI（调用 vscreen_configure 保存），或在本插件配置页填写。';
    }
    const r = await core.vscreen({ command: 'status', session: 'aicode' });
    return adaptText(String(r));
}

function maskToken(t) {
    if (!t) return '';
    if (t.length <= 12) return '****';
    return t.slice(0, 8) + '…' + t.slice(-4);
}

const handlers = {
    'tools.vscreen': async (args) => {
        const r = await runVscreen(args, MAX_RUN_READ_TIMEOUT_S);
        return r.text;
    },
    'tools.vscreen_configure': async (args) => configureVscreen(args || {}),

    // Page bridge handlers (invoked via aicode.invoke)
    'ui.config.get': async () => {
        const cfg = await refreshConfig();
        return { baseUrl: cfg.baseUrl, hasToken: Boolean(cfg.token), tokenMasked: maskToken(cfg.token), dataDir: DATA_DIR };
    },
    'ui.config.save': async (args) => {
        const over = {};
        if (args && args.token != null && String(args.token).trim()) over.token = String(args.token).trim();
        if (args && args.base_url != null && String(args.base_url).trim()) over.base_url = String(args.base_url).trim();
        await persistConfig(over);
        return await handlers['ui.config.get']();
    },
    'ui.status': async () => {
        const r = await runVscreen({ command: 'status' }, 25);
        return { text: r.text };
    },
    'ui.config.clearToken': async () => {
        await persistConfig({ token: '' });
        return await handlers['ui.config.get']();
    },
    'ui.run': async (args) => {
        const r = await runVscreen({ command: String((args && args.command) || 'status'), session: String((args && args.session) || 'aicode-panel') }, 48);
        const previews = [];
        let budget = 1600000; // 预览图合计不超过约 1.6 MB（base64 字符数）
        for (const p of r.shots.slice(0, 3)) {
            try {
                const st = fs.statSync(p);
                if (st.size > 1200000 || st.size * 1.34 > budget) continue;
                const b64 = fs.readFileSync(p).toString('base64');
                budget -= b64.length;
                previews.push('data:image/jpeg;base64,' + b64);
            } catch (_) {}
        }
        return { text: r.text, previews, shots: r.shots };
    }
};

// ---------------------------------------------------------------------------
// NDJSON dispatch
// ---------------------------------------------------------------------------
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', async (line) => {
    const s = line.trim();
    if (!s) return;
    let msg;
    try { msg = JSON.parse(s); } catch (_) { return; }

    // Response to one of our host.* calls
    if (msg && msg.method === undefined && msg.id !== undefined && (Object.prototype.hasOwnProperty.call(msg, 'result') || Object.prototype.hasOwnProperty.call(msg, 'error'))) {
        const p = pendingHost.get(msg.id);
        if (p) {
            pendingHost.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else p.resolve(msg.result);
        }
        return;
    }

    if (!msg || !msg.method) return;
    const { id, method, params } = msg;
    if (method === 'tool.invoke' || method === 'ui.invoke') {
        const h = params && params.handler;
        const fn = handlers[h];
        if (!fn) {
            send({ jsonrpc: '2.0', id, error: { code: 'METHOD_UNKNOWN', message: 'Unknown handler: ' + h } });
            return;
        }
        try {
            const result = await fn((params && params.args) || {});
            send({ jsonrpc: '2.0', id, result: result === undefined ? null : result });
        } catch (e) {
            send({ jsonrpc: '2.0', id, error: { code: 'PLUGIN_ERROR', message: String((e && e.message) || e) } });
        }
    } else if (id !== undefined) {
        send({ jsonrpc: '2.0', id, error: { code: 'METHOD_UNKNOWN', message: 'Unsupported method: ' + method } });
    }
});
