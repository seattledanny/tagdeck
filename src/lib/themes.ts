/**
 * Theme registry. Each theme overrides a small set of CSS custom
 * properties on :root. The default theme matches the bundled tokens —
 * other themes apply via `applyTheme(name)` which writes the overrides
 * to document.documentElement.style.
 */

export type ThemeName =
  | "default"
  | "midnight"
  | "noir"
  | "lavender"
  | "matrix"
  | "newsprint";

export type ThemeDef = {
  name: ThemeName;
  label: string;
  description: string;
  vars: Record<string, string>;
};

export const THEMES: ThemeDef[] = [
  {
    name: "default",
    label: "Groovix",
    description: "Burnt-orange wordmark, deep brown grounds.",
    vars: {
      "--color-bg": "#161312",
      "--color-surface": "#1f1916",
      "--color-surface-hi": "#2a221d",
      "--color-surface-low": "#1a1513",
      "--color-text": "#f0e4d6",
      "--color-text-quiet": "#c8b8a3",
      "--color-text-dim": "#8c7c6a",
      "--color-border": "#3a2d24",
      "--color-border-quiet": "#2a221c",
      "--color-accent": "#e8a05c",
      "--color-accent-hover": "#f0b478",
      "--color-accent-quiet": "#c47b3a",
      "--color-accent-rgb": "232, 160, 92",
    },
  },
  {
    name: "midnight",
    label: "Midnight",
    description: "Cool indigo accent on near-black grounds.",
    vars: {
      "--color-bg": "#0d0f15",
      "--color-surface": "#161a25",
      "--color-surface-hi": "#1f243a",
      "--color-surface-low": "#13161f",
      "--color-text": "#e6e9f4",
      "--color-text-quiet": "#a7adc4",
      "--color-text-dim": "#6f7693",
      "--color-border": "#272d44",
      "--color-border-quiet": "#1d2233",
      "--color-accent": "#7c83ff",
      "--color-accent-hover": "#969cff",
      "--color-accent-quiet": "#5a61c8",
      "--color-accent-rgb": "124, 131, 255",
    },
  },
  {
    name: "noir",
    label: "Noir",
    description: "Monochrome charcoal with crisp white accents.",
    vars: {
      "--color-bg": "#0e0e0e",
      "--color-surface": "#171717",
      "--color-surface-hi": "#222222",
      "--color-surface-low": "#141414",
      "--color-text": "#ededed",
      "--color-text-quiet": "#a8a8a8",
      "--color-text-dim": "#6e6e6e",
      "--color-border": "#272727",
      "--color-border-quiet": "#1c1c1c",
      "--color-accent": "#f4f4f4",
      "--color-accent-hover": "#ffffff",
      "--color-accent-quiet": "#c8c8c8",
      "--color-accent-rgb": "244, 244, 244",
    },
  },
  {
    name: "lavender",
    label: "Lavender",
    description: "Soft violet on dusty plum, late-night-radio mood.",
    vars: {
      "--color-bg": "#16121a",
      "--color-surface": "#1f1828",
      "--color-surface-hi": "#2a2138",
      "--color-surface-low": "#1a1422",
      "--color-text": "#ece4f5",
      "--color-text-quiet": "#bdaecf",
      "--color-text-dim": "#7e6f8d",
      "--color-border": "#392d4a",
      "--color-border-quiet": "#231c2f",
      "--color-accent": "#b486f5",
      "--color-accent-hover": "#caa3ff",
      "--color-accent-quiet": "#8b65c5",
      "--color-accent-rgb": "180, 134, 245",
    },
  },
  {
    name: "matrix",
    label: "Matrix",
    description: "CRT-green on jet black — full hacker mode.",
    vars: {
      "--color-bg": "#0a0e0a",
      "--color-surface": "#0f140f",
      "--color-surface-hi": "#152015",
      "--color-surface-low": "#0c100c",
      "--color-text": "#d6f4d6",
      "--color-text-quiet": "#8fcc8f",
      "--color-text-dim": "#508a55",
      "--color-border": "#1e3320",
      "--color-border-quiet": "#142016",
      "--color-accent": "#3dff8e",
      "--color-accent-hover": "#62ffa9",
      "--color-accent-quiet": "#2bb967",
      "--color-accent-rgb": "61, 255, 142",
    },
  },
  {
    name: "newsprint",
    label: "Newsprint",
    description: "Editorial light theme — Instrument serif everywhere.",
    vars: {
      "--color-bg": "#f5f1e8",
      "--color-surface": "#ece6d8",
      "--color-surface-hi": "#e3dbc8",
      "--color-surface-low": "#efe9da",
      "--color-text": "#211b13",
      "--color-text-quiet": "#544a3d",
      "--color-text-dim": "#928775",
      "--color-border": "#c8bea7",
      "--color-border-quiet": "#dad0bb",
      "--color-accent": "#a14c1f",
      "--color-accent-hover": "#b75a2a",
      "--color-accent-quiet": "#7b3a17",
      "--color-accent-rgb": "161, 76, 31",
    },
  },
];

export function applyTheme(name: ThemeName): void {
  const theme = THEMES.find((t) => t.name === name) ?? THEMES[0];
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) {
    root.style.setProperty(k, v);
  }
  try {
    localStorage.setItem("groovix-tagdeck:theme", name);
  } catch {
    /* ignore */
  }
}

export function getStoredTheme(): ThemeName {
  try {
    const v = localStorage.getItem("groovix-tagdeck:theme");
    if (v && THEMES.some((t) => t.name === v)) return v as ThemeName;
  } catch {
    /* ignore */
  }
  return "default";
}
