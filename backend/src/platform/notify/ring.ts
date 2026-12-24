import { encodeRgbaPng } from "../image/png.js";

/** The colour of a score, the same bands the console uses: green from 85, blue from 70, amber from 55, red below. */
export function ringColor(score: number): { hex: string; name: "Good" | "Accent" | "Warning" | "Attention" } {
  return score >= 85 ? { hex: "#10b981", name: "Good" } : score >= 70 ? { hex: "#0ea5e9", name: "Accent" } : score >= 55 ? { hex: "#f59e0b", name: "Warning" } : { hex: "#ef4444", name: "Attention" };
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

/**
 * The score as a ring, the way the console draws it: a faint full circle, and a round-capped arc from the top, clockwise, for the
 * share of 100 that was scored. Transparent behind it, so it sits on a light or dark card. Drawn with 4x4 sampling so the edges are smooth.
 */
export function ringPng(score: number, size = 128): Buffer {
  const share = Math.max(0, Math.min(100, score)) / 100;
  const [r, g, b] = rgb(ringColor(score).hex);
  const radius = size * 0.4;
  const half = size * 0.055;
  const centre = size / 2;
  const angle = share * Math.PI * 2;
  const end = { x: centre + radius * Math.sin(angle), y: centre - radius * Math.cos(angle) };
  const start = { x: centre, y: centre - radius };
  const pixels = new Uint8Array(size * size * 4);
  const samples = 4;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let alpha = 0;
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = px + (sx + 0.5) / samples;
          const y = py + (sy + 0.5) / samples;
          const distance = Math.hypot(x - centre, y - centre);
          const onBand = Math.abs(distance - radius) <= half;
          let arc = false;
          if (share > 0) {
            if (onBand) {
              // Clockwise from the top: 0 at 12 o'clock.
              const theta = (Math.atan2(x - centre, centre - y) + Math.PI * 2) % (Math.PI * 2);
              arc = share >= 1 || theta <= angle;
            }
            if (!arc && (Math.hypot(x - start.x, y - start.y) <= half || Math.hypot(x - end.x, y - end.y) <= half)) arc = true;
          }
          if (arc) {
            alpha += 1;
            red += r;
            green += g;
            blue += b;
          } else if (onBand) {
            // The track: slate at 35%.
            alpha += 0.35;
            red += 148 * 0.35;
            green += 163 * 0.35;
            blue += 184 * 0.35;
          }
        }
      }
      const total = samples * samples;
      const o = (py * size + px) * 4;
      if (alpha > 0) {
        pixels[o] = Math.round(red / alpha);
        pixels[o + 1] = Math.round(green / alpha);
        pixels[o + 2] = Math.round(blue / alpha);
        pixels[o + 3] = Math.round((alpha / total) * 255);
      }
    }
  }
  return encodeRgbaPng(size, size, pixels);
}
