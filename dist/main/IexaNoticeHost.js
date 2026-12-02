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
exports.showIexaNotice = showIexaNotice;
const node_child_process_1 = require("node:child_process");
const node_readline_1 = require("node:readline");
const node_net_1 = require("node:net");
const node_crypto_1 = require("node:crypto");
const path = __importStar(require("node:path"));
const fs = __importStar(require("node:fs"));
const resources = path.resolve(__dirname, '../../resources');
let seq = 0, socket;
let stopHelper;
const pending = new Map();
function finish(id, ok) {
    const item = pending.get(id);
    if (!item)
        return;
    pending.delete(id);
    clearTimeout(item.deadline);
    if (!ok)
        item.fallback?.();
}
function attach(executable) {
    // Electron's GUI subsystem on Windows does not reliably inherit stdin/stdout.
    // Use a fresh local named pipe, never an HTTP endpoint or command-line message text.
    const address = '\\\\.\\pipe\\iexa-notice-' + (0, node_crypto_1.randomUUID)();
    let child;
    const server = (0, node_net_1.createServer)(s => {
        if (stopHelper !== stop || socket) {
            s.destroy();
            return;
        }
        socket = s;
        server.close();
        s.unref();
        s.on('error', stop);
        s.on('close', stop);
        (0, node_readline_1.createInterface)({ input: s }).on('line', line => {
            try {
                const ack = JSON.parse(line);
                if (socket === s)
                    finish(ack.seq, ack.ok === true);
            }
            catch { /* A partial frame on shutdown is not a receipt. */ }
        });
        for (const { notice } of pending.values())
            s.write(JSON.stringify(notice) + '\n');
    });
    function stop() {
        if (stopHelper !== stop)
            return;
        stopHelper = undefined;
        socket?.destroy();
        socket = undefined;
        if (server.listening)
            server.close();
        if (child && child.exitCode === null && !child.killed)
            child.kill();
        for (const id of [...pending.keys()])
            finish(id, false);
    }
    stopHelper = stop;
    server.on('error', stop);
    server.listen(address, () => {
        if (stopHelper !== stop) {
            server.close();
            return;
        }
        const env = { ...process.env, IEXA_NOTICE_PIPE: address };
        delete env.ELECTRON_RUN_AS_NODE;
        try {
            child = (0, node_child_process_1.spawn)(executable, [path.join(resources, 'notice-helper.cjs')], { env, stdio: 'ignore', windowsHide: true });
            child.once('error', stop);
            child.once('exit', stop);
            child.unref();
        }
        catch {
            stop();
        }
    });
    server.unref();
}
/** true = accepted for desktop display. Chat never waits for a window to load. */
function showIexaNotice(kind, body, noticeTheme, onFailure) {
    if (process.platform !== 'win32' || process.env.IEXA_HEADLESS === '1' || !body)
        return false;
    const id = ++seq, notice = { seq: id, kind, body: body.slice(0, 4096), noticeTheme };
    if (pending.size === 5)
        finish(pending.keys().next().value, true);
    pending.set(id, { notice, fallback: onFailure });
    try {
        if (process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE) {
            require(path.join(resources, 'notice-window.cjs')).show(notice, () => finish(id, true), () => finish(id, false));
        }
        else {
            if (!stopHelper) {
                const exe = require('electron'); // HTTP-only installations can fall back to the page.
                if (typeof exe !== 'string' || !fs.existsSync(exe))
                    throw Error('missing Electron runtime');
                attach(exe);
            }
            else
                socket?.write(JSON.stringify(notice) + '\n');
        }
        const item = pending.get(id);
        if (item) {
            item.deadline = setTimeout(() => { if (stopHelper)
                stopHelper();
            else
                finish(id, false); }, 12000);
            item.deadline.unref();
        }
        return true;
    }
    catch {
        finish(id, true);
        return false;
    }
}
//# sourceMappingURL=IexaNoticeHost.js.map