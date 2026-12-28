import { useEffect, useState } from "react";
import { getStroke } from "perfect-freehand";
import type { SketchStroke } from "@shared/types";

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

export function useIsDesktopBoard(): boolean {
  return useMediaQuery("(min-width: 768px)");
}

export function getSvgPathFromStroke(points: number[][]): string {
  if (!points.length) return "";
  const d = points.reduce<(string | number)[]>(
    (acc, [x0, y0], i, arr) => {
      const [x1, y1] = arr[(i + 1) % arr.length];
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      return acc;
    },
    ["M", ...points[0], "Q"],
  );
  d.push("Z");
  return d.join(" ");
}

export function resolveStrokeColor(tokenOrHex: string, theme: "light" | "dark"): string {
  if (tokenOrHex === "ink") return theme === "dark" ? "#ebe7df" : "#1f1e1b";
  if (tokenOrHex === "primary") return theme === "dark" ? "#5cb5ba" : "#1a666b";
  if (tokenOrHex === "danger") return theme === "dark" ? "#e06a5f" : "#b53a2f";
  if (tokenOrHex === "warning") return theme === "dark" ? "#d9a441" : "#a67118";
  return tokenOrHex;
}

export interface Bounds2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function computeStrokesBounds(strokes: SketchStroke[]): Bounds2D | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;

  for (const stroke of strokes) {
    const half = Math.max(4, stroke.size / 2);
    for (const [x, y] of stroke.points) {
      found = true;
      if (x - half < minX) minX = x - half;
      if (y - half < minY) minY = y - half;
      if (x + half > maxX) maxX = x + half;
      if (y + half > maxY) maxY = y + half;
    }
  }

  return found ? { minX, minY, maxX, maxY } : null;
}

export function shiftStroke(stroke: SketchStroke, dx: number, dy: number): SketchStroke {
  return {
    ...stroke,
    points: stroke.points.map(([x, y, p]) => [
      Math.round((x + dx) * 10) / 10,
      Math.round((y + dy) * 10) / 10,
      p,
    ]),
  };
}

export function scaleStroke(stroke: SketchStroke, sx: number, sy: number): SketchStroke {
  return {
    ...stroke,
    points: stroke.points.map(([x, y, p]) => [
      Math.round(x * sx * 10) / 10,
      Math.round(y * sy * 10) / 10,
      p,
    ]),
  };
}

export function boundsIntersect(a: Bounds2D, b: Bounds2D, pad = 48): boolean {
  return (
    a.minX <= b.maxX + pad &&
    a.maxX + pad >= b.minX &&
    a.minY <= b.maxY + pad &&
    a.maxY + pad >= b.minY
  );
}

export function pointInPolygon(x: number, y: number, polygon: [number, number][]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function strokeIntersectsLasso(
  stroke: SketchStroke,
  polygon: [number, number][],
  offsetX = 0,
  offsetY = 0,
): boolean {
  if (polygon.length < 3 || stroke.points.length === 0) return false;
  let hits = 0;
  for (const [x, y] of stroke.points) {
    if (pointInPolygon(x + offsetX, y + offsetY, polygon)) {
      hits += 1;
      if (hits >= Math.max(1, Math.floor(stroke.points.length * 0.25))) {
        return true;
      }
    }
  }
  return false;
}

export function strokeHitByEraser(
  stroke: SketchStroke,
  eraserPoints: [number, number][],
  offsetX = 0,
  offsetY = 0,
  radius = 16,
): boolean {
  const r2 = radius * radius;
  for (const [sx, sy] of stroke.points) {
    const gx = sx + offsetX;
    const gy = sy + offsetY;
    for (const [ex, ey] of eraserPoints) {
      const dx = gx - ex;
      const dy = gy - ey;
      if (dx * dx + dy * dy <= r2) return true;
    }
  }
  return false;
}

/**
 * Renders a SketchStroke list onto an offscreen canvas and returns a data URL PNG.
 */
export function renderSketchToPngDataUrl(
  strokes: SketchStroke[],
  options?: {
    width?: number;
    height?: number;
    background?: "paper" | "grid" | "blank";
    theme?: "light" | "dark";
  },
): string {
  const width = Math.max(120, Math.round(options?.width ?? 960));
  const height = Math.max(120, Math.round(options?.height ?? 640));
  const theme = options?.theme ?? "light";
  const background = options?.background ?? "paper";

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";

  if (background !== "blank") {
    ctx.fillStyle = theme === "dark" ? "#1d1c1a" : "#fbf9f4";
    ctx.fillRect(0, 0, width, height);
  }

  if (background === "grid") {
    ctx.fillStyle = theme === "dark" ? "rgba(235, 231, 223, 0.14)" : "rgba(31, 30, 27, 0.14)";
    for (let x = 24; x < width; x += 24) {
      for (let y = 24; y < height; y += 24) {
        ctx.beginPath();
        ctx.arc(x, y, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  for (const stroke of strokes) {
    if (!stroke.points.length) continue;
    const isEraser = stroke.tool === "eraser";
    const isHighlighter = stroke.tool === "highlighter";

    const outline = getStroke(stroke.points, {
      size: stroke.size,
      thinning: isHighlighter ? 0.1 : 0.55,
      smoothing: 0.5,
      streamline: 0.5,
      simulatePressure: stroke.points.every((p) => p[2] === 0.5 || p[2] === 0),
    });

    const pathData = getSvgPathFromStroke(outline);
    if (!pathData) continue;

    ctx.save();
    if (isEraser) {
      ctx.fillStyle = theme === "dark" ? "#1d1c1a" : "#fbf9f4";
      ctx.globalAlpha = 1;
    } else {
      ctx.fillStyle = resolveStrokeColor(stroke.color, theme);
      ctx.globalAlpha = isHighlighter ? 0.32 : 0.96;
    }
    const path2d = new Path2D(pathData);
    ctx.fill(path2d);
    ctx.restore();
  }

  return canvas.toDataURL("image/png");
}

/**
 * Renders an ink-group widget (local stroke coordinates) tightly cropped with clean paper margin.
 */
export function renderInkGroupToPngDataUrl(
  strokes: SketchStroke[],
  layoutW: number,
  layoutH: number,
  theme: "light" | "dark" = "light",
): string {
  const bounds = computeStrokesBounds(strokes);
  if (!bounds) {
    return renderSketchToPngDataUrl(strokes, {
      width: Math.max(240, layoutW),
      height: Math.max(160, layoutH),
      background: "paper",
      theme,
    });
  }
  const pad = 24;
  const contentW = Math.max(160, Math.ceil(bounds.maxX - bounds.minX + pad * 2));
  const contentH = Math.max(120, Math.ceil(bounds.maxY - bounds.minY + pad * 2));
  const shifted = strokes.map((s) => shiftStroke(s, -bounds.minX + pad, -bounds.minY + pad));
  return renderSketchToPngDataUrl(shifted, {
    width: contentW,
    height: contentH,
    background: "paper",
    theme,
  });
}
