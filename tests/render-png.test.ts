import { describe, expect, it } from "vitest";
import { Resvg } from "@resvg/resvg-js";
import { SAMPLE_SPEC } from "../src/shared/sample.js";
import { renderSpecToSvg } from "../src/shared/svg.js";
import { themeByName } from "../src/shared/themes.js";
import { fontsAvailable, RESVG_OPTIONS, specToPng, svgToPng } from "../src/server/render-png.js";

const fonts = fontsAvailable();
if (!fonts) console.warn("render-png: public/fonts/*.ttf missing — screenshot-has-text test skipped");

describe.skipIf(!fonts)("specToPng (bundled font)", () => {
  it("renders text: differs meaningfully from the same picture without <text>", () => {
    const svg = renderSpecToSvg(SAMPLE_SPEC, { scale: 1, theme: themeByName(SAMPLE_SPEC.theme).colors });
    const bare = svg.replace(/<text[\s\S]*?<\/text>/g, "");
    expect(bare.length).toBeLessThan(svg.length);
    // the shared helper is what both call sites use
    expect(specToPng(SAMPLE_SPEC, 1).length).toBeGreaterThan(svgToPng(bare).length * 1.2);
    const a = new Resvg(svg, RESVG_OPTIONS).render().pixels;
    const b = new Resvg(bare, RESVG_OPTIONS).render().pixels;
    expect(a.length).toBe(b.length);
    let differing = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) differing++;
    }
    // text glyphs cover a real share of the pixels, not a handful
    expect(differing).toBeGreaterThan(a.length / 4 / 100);
  }, 30_000);
});
