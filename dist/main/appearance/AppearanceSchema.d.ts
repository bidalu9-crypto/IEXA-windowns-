/**
 * Appearance settings: the shape the renderer persists, and the only place a
 * stored value is turned into a valid one. Kept out of server.ts so the request
 * handler stays a bootstrap.
 */
export interface AppearanceSettings {
    scaleVersion: 2;
    fontScale: number;
    iconScale: number;
    motion: 'system' | 'full' | 'reduced';
    /** The stored choice, never the resolved colour: `auto` follows the operating
     *  system and is re-resolved by the renderer whenever Windows flips. */
    theme: 'light' | 'dark' | 'auto';
    noticeEnabled: boolean;
    noticeTheme: 'auto' | 'light' | 'dark';
    accent: typeof ACCENTS[number] | `#${string}`;
    /** Interface language. Mirrored server-side so a new renderer origin (a random
     *  port, a fresh profile) does not silently fall back to the system language. */
    locale: 'zh-CN' | 'en-US' | 'ja-JP';
    sidebarWidth: number;
    filesPanelWidth: number;
    collapseConsecutiveTools: boolean;
}
declare const ACCENTS: readonly ["amber", "violet", "blue", "green", "rose", "mono"];
export declare function normalizeAppearance(value: unknown): AppearanceSettings;
export {};
//# sourceMappingURL=AppearanceSchema.d.ts.map