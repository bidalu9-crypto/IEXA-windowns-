"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleTerminalRoute = handleTerminalRoute;
const path = __importStar(require("path"));
const HttpServer_1 = require("./HttpServer");
async function handleTerminalRoute(req, res, url, ctx) {
    if (url.pathname === '/api/terminal/sessions' && req.method === 'GET') {
        (0, HttpServer_1.jsonReply)(res, 200, { sessions: ctx.terminals.list() });
        return true;
    }
    if (url.pathname === '/api/terminal/sessions' && req.method === 'POST') {
        try {
            const body = JSON.parse(await (0, HttpServer_1.readBody)(req) || '{}');
            if (body.shell !== undefined && body.shell !== 'powershell') {
                (0, HttpServer_1.jsonReply)(res, 400, { error: '此终端仅使用 PowerShell。' });
                return true;
            }
            const cwd = ctx.getProjectRoot() || ctx.workspaceDir;
            const directoryKey = (dir) => {
                const resolved = path.resolve(dir);
                return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
            };
            const key = directoryKey(cwd);
            // Check and create synchronously, so two clients opening the same
            // project get the same PTY rather than taking two process slots.
            const current = body.reuse === true && ctx.terminals.list().find(session => session.running && session.shell === 'powershell' && directoryKey(session.cwd) === key);
            const session = current || ctx.terminals.create(cwd, 'powershell', { cols: body.cols, rows: body.rows });
            (0, HttpServer_1.jsonReply)(res, current ? 200 : 201, { session });
        }
        catch (error) {
            (0, HttpServer_1.jsonReply)(res, 400, { error: error.message });
        }
        return true;
    }
    if (url.pathname.startsWith('/api/terminal/sessions/')) {
        const parts = url.pathname.split('/').filter(Boolean);
        const id = parts[3] || '';
        const action = parts[4] || '';
        try {
            if (!id)
                throw new Error('终端会话 ID 无效。');
            if (!action && req.method === 'GET') {
                const after = Number(url.searchParams.get('after') || '0');
                if (url.searchParams.get('wait') === '1') {
                    const controller = new AbortController();
                    const cancel = () => controller.abort();
                    res.once('close', cancel);
                    try {
                        await ctx.terminals.waitForOutput(id, after, controller.signal);
                    }
                    finally {
                        res.off('close', cancel);
                    }
                    if (res.destroyed)
                        return true;
                }
                (0, HttpServer_1.jsonReply)(res, 200, ctx.terminals.output(id, after));
                return true;
            }
            if ((action === 'input' || action === 'execute') && req.method === 'POST') {
                const body = JSON.parse(await (0, HttpServer_1.readBody)(req) || '{}');
                ctx.terminals.write(id, action === 'input' ? String(body.input || '') : String(body.command || ''), action === 'execute');
                (0, HttpServer_1.jsonReply)(res, 200, { ok: true });
                return true;
            }
            if (action === 'resize' && req.method === 'POST') {
                const body = JSON.parse(await (0, HttpServer_1.readBody)(req) || '{}');
                ctx.terminals.resize(id, Number(body.cols), Number(body.rows));
                (0, HttpServer_1.jsonReply)(res, 200, { ok: true });
                return true;
            }
            if (action === 'terminate' && req.method === 'POST') {
                await ctx.terminals.terminate(id);
                (0, HttpServer_1.jsonReply)(res, 200, { ok: true });
                return true;
            }
            (0, HttpServer_1.jsonReply)(res, 404, { error: '终端接口不存在' });
        }
        catch (error) {
            (0, HttpServer_1.jsonReply)(res, 400, { error: error.message });
        }
        return true;
    }
    return false;
}
//# sourceMappingURL=TerminalRoutes.js.map