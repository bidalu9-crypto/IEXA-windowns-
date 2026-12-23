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

const LOCALES = ['zh-CN', 'en-US', 'ja-JP'] as const;
const ACCENTS = ['amber', 'violet', 'blue', 'green', 'rose', 'mono'] as const;

function hexAccent(value: unknown): `#${string}` | undefined {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.trim())) return undefined;
  return `#${value.trim().slice(1).toLowerCase()}`;
}

function normalizeAccent(source: Record<string, unknown>): AppearanceSettings['accent'] {
  const custom = hexAccent(source.accent);
  if (custom) return custom;
  // The old editor kept the user's custom accent inside the active palette.
  // Only import that colour; never write the retired palette back out.
  if (source.skinPreset === 'custom' && source.customSkin && typeof source.customSkin === 'object') {
    const palettes = source.customSkin as Record<string, unknown>;
    const palette = palettes[source.theme === 'light' ? 'light' : 'dark'];
    if (palette && typeof palette === 'object') {
      const legacy = hexAccent((palette as Record<string, unknown>).accent);
      if (legacy) return legacy;
    }
  }
  return ACCENTS.find(id => id === source.accent) ?? 'rose';
}

export function normalizeAppearance(value: unknown): AppearanceSettings {
  const source = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const width = (raw: unknown, fallback: number, min: number, max: number) => {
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
    locale: LOCALES.includes(String(source.locale) as typeof LOCALES[number])
      ? String(source.locale) as AppearanceSettings['locale']
      : 'zh-CN',
  };
}
