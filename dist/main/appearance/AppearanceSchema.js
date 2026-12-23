"use strict";
/**
 * Appearance settings: the shape the renderer persists, and the only place a
 * stored value is turned into a valid one. Kept out of server.ts so the request
 * handler stays a bootstrap.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeAppearance = normalizeAppearance;
const LOCALES = ['zh-CN', 'en-US', 'ja-JP'];
const ACCENTS = ['amber', 'violet', 'blue', 'green', 'rose', 'mono'];
function hexAccent(value) {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.trim()))
        return undefined;
    return `#${value.trim().slice(1).toLowerCase()}`;
}
function normalizeAccent(source) {
    const custom = hexAccent(source.accent);
    if (custom)
        return custom;
    // The old editor kept the user's custom accent inside the active palette.
    // Only import that colour; never write the retired palette back out.
    if (source.skinPreset === 'custom' && source.customSkin && typeof source.customSkin === 'object') {
        const palettes = source.customSkin;
        const palette = palettes[source.theme === 'light' ? 'light' : 'dark'];
        if (palette && typeof palette === 'object') {
            const legacy = hexAccent(palette.accent);
            if (legacy)
                return legacy;
        }
    }
    return ACCENTS.find(id => id === source.accent) ?? 'rose';
}
function normalizeAppearance(value) {
    const source = value && typeof value === 'object' ? value : {};
    const width = (raw, fallback, min, max) => {
        const number = Number(raw);
        return Number.isFinite(number) ? Math.round(Math.min(max, Math.max(min, number))) : fallback;
    };
    // Pre-v2 clients persisted 100/100 even if the scale controls were never used.
    const legacyDefault = source.scaleVersion !== 2 && Number(source.fontScale) === 100
        && Number(source.iconScale ?? 100) === 100;
    return {
        scaleVersion: 2,
        fontScale: legacyDefault ? 125 : width(source.fontScale ?? 125, 125, 100, 180),
        iconScale: width(source.iconScale, 100, 100, 160),
        theme: source.theme === 'light' ? 'light' : source.theme === 'auto' ? 'auto' : 'dark',
        noticeEnabled: source.noticeEnabled !== false,
        noticeTheme: source.noticeTheme === 'dark' || source.noticeTheme === 'light' ? source.noticeTheme : 'auto',
        motion: source.motion === 'system' || source.motion === 'reduced' ? source.motion : 'full',
        accent: normalizeAccent(source),
        sidebarWidth: width(source.sidebarWidth, 315, 315, 420),
        filesPanelWidth: width(source.filesPanelWidth, 300, 220, 560),
        collapseConsecutiveTools: source.collapseConsecutiveTools === true,
        locale: LOCALES.includes(String(source.locale))
            ? String(source.locale)
            : 'zh-CN',
    };
}
//# sourceMappingURL=AppearanceSchema.js.map