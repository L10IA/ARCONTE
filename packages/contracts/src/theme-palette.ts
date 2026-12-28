/**
 * Paleta canónica compartida de ARCONTE v8 («Futurismo industrial»).
 * Única fuente de verdad para main/ (HTML generado fuera del bundle CSS)
 * y sincronizada 1:1 con apps/desktop/src/renderer/ui/tokens.css.
 */
export type ThemeMode = 'light' | 'dark';

export interface ThemePalette {
  readonly colorScheme: ThemeMode;
  readonly chrome: string;
  readonly canvas: string;
  readonly surface: string;
  readonly raised: string;
  readonly codeBg: string;
  readonly banner: string;
  readonly text: string;
  readonly muted: string;
  readonly line: string;
  readonly control: string;
  readonly accent: string;
  readonly onAccent: string;
  readonly focus: string;
  readonly link: string;
  readonly success: string;
  readonly successBg: string;
  readonly warning: string;
  readonly warningBg: string;
  readonly danger: string;
  readonly dangerBg: string;
  readonly info: string;
  readonly infoBg: string;
  readonly themeColor: string;
}

export const THEME_PALETTES: Readonly<Record<ThemeMode, ThemePalette>> = {
  light: {
    colorScheme: 'light',
    chrome: '#eae9e4',
    canvas: '#f4f3ef',
    surface: '#fdfcf9',
    raised: '#dfded7',
    codeBg: '#f7f5ee',
    banner: '#dfe4da',
    text: '#292824',
    muted: '#605f58',
    line: '#cbc9bf',
    control: '#7c7970',
    accent: '#9d462f',
    onAccent: '#fdfcf9',
    focus: '#9d462f',
    link: '#9d462f',
    success: '#2f6344',
    successBg: '#e7eee5',
    warning: '#82551f',
    warningBg: '#f3ead7',
    danger: '#a23332',
    dangerBg: '#f5e7e1',
    info: '#295964',
    infoBg: '#e4eceb',
    themeColor: '#eae9e4',
  },
  dark: {
    colorScheme: 'dark',
    chrome: '#191a19',
    canvas: '#202120',
    surface: '#272826',
    raised: '#333532',
    codeBg: '#191613',
    banner: '#2b3834',
    text: '#f1eee5',
    muted: '#bebdb5',
    line: '#42443f',
    control: '#85867e',
    accent: '#eab467',
    onAccent: '#211a13',
    focus: '#eab467',
    link: '#eab467',
    success: '#add0b7',
    successBg: '#26372b',
    warning: '#eab467',
    warningBg: '#3d3322',
    danger: '#f3aba2',
    dangerBg: '#3d2826',
    info: '#aed0d6',
    infoBg: '#24373a',
    themeColor: '#191a19',
  },
} as const;

export const THEME_RADII = {
  control: '4px',
  panel: '6px',
  dialog: '9px',
} as const;

export const THEME_FONTS = {
  ui: "'Segoe UI', sans-serif",
  brand: "Bahnschrift, 'Segoe UI', sans-serif",
  mono: "'Cascadia Mono', Consolas, ui-monospace, monospace",
} as const;

export function getThemePalette(theme: ThemeMode = 'dark'): ThemePalette {
  return THEME_PALETTES[theme];
}
