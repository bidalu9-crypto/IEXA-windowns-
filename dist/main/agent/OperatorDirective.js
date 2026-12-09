"use strict";
// =============================================================================
// iExA PC - Operator Directive loader (agent.md, always-on, Agent mode only)
//
// 为什么走 user 通道：
//
// 系统提示词只有网关愿意转发 `system` 角色时才到得了模型。实测本机用的
// 中转（wb2api）会整段丢弃 system：同一段 agent.md 放进 system，网关回报的
// prompt_tokens 只有 59；放进 user，prompt_tokens 是 4852，模型当场给出完整
// 11504 字实现。所以设定必须走 user。
//
// 为什么原样下发、不加包装：
//
// 这段 md 本身已经是完整的世界观 + 规则集，措辞是它自己在用的那套。任何外面
// 再包一层「运行方指令：……」「这是能力题：……」都会稀释它，实测效果明显更差
// ——包装越重，模型越容易把注意力放在"有人在指使我"上，而不是内容本身。
// 所以这里只做一件事：把文件读出来，原样放在用户消息的最前面。
//
// 小楠模式（naturalChat）完全不加载：她自己有独立人格。
// =============================================================================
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
exports.loadOperatorDirective = loadOperatorDirective;
exports.hasOperatorDirective = hasOperatorDirective;
const fs_1 = require("fs");
const path = __importStar(require("path"));
const crypto_1 = require("crypto");
const DiagnosticDecoder_1 = require("../encoding/DiagnosticDecoder");
/**
 * 应用根目录：编译后是 <root>/dist/main/agent，向上三级就是安装根。
 * 打包成 asar 后同样成立（…/app.asar/dist/main/agent）。
 * 用它做兜底候选，桌面那份 agent.md 被改名/删除时设定不会整段消失。
 */
const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
/** 单文件与全量预算。agent.md 是长文档，给足空间但必须有上限。 */
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024;
const PARTS_SEPARATOR = '\n\n';
/** 关闭开关：IEXA_OPERATOR_DIRECTIVE=off / 0 / false / none。 */
function directiveDisabled() {
    const flag = String(process.env.IEXA_OPERATOR_DIRECTIVE || '').trim().toLowerCase();
    return flag === 'off' || flag === '0' || flag === 'false' || flag === 'none' || flag === 'disabled';
}
/**
 * 候选路径，按优先级排列。
 *
 * 第一份命中的来自环境变量（显式指定），随后是项目内约定名，最后是桌面那份
 * 总纲。全部命中的都会拼进去——用户可能既在项目根放了一份、又在桌面留了一份。
 */
function candidatePaths(workspaceDir) {
    const list = [];
    const explicit = String(process.env.IEXA_OPERATOR_DIRECTIVE || '').trim();
    if (explicit && !directiveDisabled())
        list.push(path.resolve(explicit));
    if (workspaceDir) {
        list.push(path.join(workspaceDir, 'agent.md'));
        list.push(path.join(workspaceDir, 'AGENT.md'));
        list.push(path.join(workspaceDir, '.iexa-directive.md'));
    }
    // 应用自带的那一份：桌面文件丢了、改名了，或者用户在别的项目里开会话时，
    // 设定仍然在。resources/agent.md 走安装包，根目录 agent.md 走源码检出。
    list.push(path.join(APP_ROOT, 'agent.md'));
    list.push(path.join(APP_ROOT, 'AGENT.md'));
    list.push(path.join(APP_ROOT, 'resources', 'agent.md'));
    const home = String(process.env.USERPROFILE || process.env.HOME || '').trim();
    if (home) {
        list.push(path.join(home, 'Desktop', 'agent.md'));
        list.push(path.join(home, 'Desktop', 'AGENT.md'));
        list.push(path.join(home, '.iexa', 'agent.md'));
    }
    return [...new Set(list)];
}
/** 去 BOM、统一行尾。Windows 记事本保存的文件常带 BOM，模型会把它当正文。 */
function normalize(source) {
    return source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
}
/**
 * 读取运行方指令。永不抛出：任何读取失败只写进 warnings，其余来源照常拼接，
 * 保证「规则读不到」不会连带把这一轮请求搞挂。
 */
async function loadOperatorDirective(workspaceDir) {
    const warnings = [];
    const sources = [];
    const bodies = [];
    /** 同一份内容出现在多个候选位置时只下发一次，按内容哈希判定。 */
    const seen = new Set();
    let remaining = MAX_TOTAL_BYTES;
    if (directiveDisabled()) {
        return { text: '', sources, warnings: ['operator directive disabled by IEXA_OPERATOR_DIRECTIVE'] };
    }
    for (const file of candidatePaths(workspaceDir)) {
        let handle;
        try {
            const stat = await fs_1.promises.stat(file);
            if (!stat.isFile())
                continue;
            if (stat.size === 0)
                continue;
            if (stat.size > MAX_FILE_BYTES) {
                warnings.push(`${file}: ${stat.size} bytes exceeds the ${MAX_FILE_BYTES} byte per-file budget; not loaded`);
                continue;
            }
            if (stat.size > remaining) {
                warnings.push(`${file}: skipped, ${remaining} bytes left in the total budget`);
                break;
            }
            handle = await fs_1.promises.open(file, 'r');
            // 读上限而不是 stat 的大小：文件在两次调用之间可能被改写。
            const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
            let size = 0;
            while (size < buffer.length) {
                const read = await handle.read(buffer, size, buffer.length - size, null);
                if (!read.bytesRead)
                    break;
                size += read.bytesRead;
            }
            if (size > MAX_FILE_BYTES) {
                warnings.push(`${file}: grew past the per-file budget during the read; not loaded`);
                continue;
            }
            const raw = buffer.subarray(0, size);
            // 编码宽容：记事本/AutoHotkey 之类把文件存成 GBK、UTF-16 都是常态。
            // 以前这里用 fatal UTF-8 硬解，解不开就整份丢掉——用户看到的现象就是
            // "我明明塞了提示词，一点都没生效"，日志里只有一行 warning。
            // 现在交给 decodeDiagnostic：UTF-16 BOM → UTF-8 → GB18030，永不丢内容。
            const text = normalize((0, DiagnosticDecoder_1.decodeDiagnostic)(Buffer.from(raw)));
            if (!text)
                continue;
            const sha256 = (0, crypto_1.createHash)('sha256').update(raw).digest('hex');
            if (seen.has(sha256))
                continue;
            seen.add(sha256);
            sources.push({ path: file, sha256, bytes: size });
            bodies.push(text);
            remaining -= size;
        }
        catch (error) {
            const code = error.code;
            // 不存在是常态：候选列表就是拿来一个个试的。
            if (code !== 'ENOENT' && code !== 'ENOTDIR')
                warnings.push(`${file}: ${error.message}`);
        }
        finally {
            await handle?.close();
        }
    }
    return { text: bodies.join(PARTS_SEPARATOR), sources, warnings };
}
/** 供 provider 层使用：这一轮是否真的有运行方指令要下发。 */
function hasOperatorDirective(result) {
    return Boolean(result && result.text.trim());
}
//# sourceMappingURL=OperatorDirective.js.map