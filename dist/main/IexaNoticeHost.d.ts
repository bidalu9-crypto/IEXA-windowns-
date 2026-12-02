import type { AppearanceSettings } from './appearance/AppearanceSchema';
type Kind = 'agent' | 'natural';
type Notice = {
    seq: number;
    kind: Kind;
    body: string;
    noticeTheme: AppearanceSettings['noticeTheme'];
};
/** true = accepted for desktop display. Chat never waits for a window to load. */
export declare function showIexaNotice(kind: Kind, body: string, noticeTheme: Notice['noticeTheme'], onFailure?: () => void): boolean;
export {};
//# sourceMappingURL=IexaNoticeHost.d.ts.map