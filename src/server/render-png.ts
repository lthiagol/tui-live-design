import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import type { TuiSpec } from "../shared/spec.js";
import { renderSpecToSvg } from "../shared/svg.js";
import { themeByName } from "../shared/themes.js";

/**
 * Spec → PNG with the bundled JetBrainsMono Nerd Font Mono (public/fonts).
 * System fonts are never loaded: the host may have none, and screenshots must
 * not depend on what is installed.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const FONTS_DIR = path.join(__dirname, "../../public/fonts");
export const FONT_FAMILY = "JetBrainsMono Nerd Font Mono";
export const FONT_FILES = [
  path.join(FONTS_DIR, "JetBrainsMonoNerdFontMono-Regular.ttf"),
  path.join(FONTS_DIR, "JetBrainsMonoNerdFontMono-Bold.ttf"),
];

export function fontsAvailable(): boolean {
  return FONT_FILES.every((f) => existsSync(f));
}

export const RESVG_OPTIONS = {
  font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: FONT_FAMILY },
};

export function svgToPng(svg: string): Buffer {
  return Buffer.from(new Resvg(svg, RESVG_OPTIONS).render().asPng());
}

export function specToPng(spec: TuiSpec, scale?: number): Buffer {
  return svgToPng(renderSpecToSvg(spec, { scale, theme: themeByName(spec.theme).colors }));
}
