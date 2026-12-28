import type { CSSProperties } from "react";
import type { Block, Manifest, NormalizedRect, PendingSelection } from "../types";

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function rectStyle(r: { x0: number; y0: number; x1: number; y1: number }): CSSProperties {
  return {
    left: `${r.x0 * 100}%`,
    top: `${r.y0 * 100}%`,
    width: `${(r.x1 - r.x0) * 100}%`,
    height: `${(r.y1 - r.y0) * 100}%`,
  };
}

export function padRect(r: NormalizedRect, px: number, py: number): NormalizedRect {
  return {
    page: r.page,
    x0: clamp(r.x0 - px, 0, 1),
    y0: clamp(r.y0 - py, 0, 1),
    x1: clamp(r.x1 + px, 0, 1),
    y1: clamp(r.y1 + py, 0, 1),
  };
}

export function rectContains(r: { x0: number; y0: number; x1: number; y1: number }, nx: number, ny: number, padX = 0, padY = 0): boolean {
  return nx >= r.x0 - padX && nx <= r.x1 + padX && ny >= r.y0 - padY && ny <= r.y1 + padY;
}

/** 点击命中测试：返回鼠标落点所在的正文段落块（仅 paragraph 可聚焦） */
export function blockAtPoint(manifest: Manifest, page: number, nx: number, ny: number): Block | null {
  for (const id of manifest.blockOrder) {
    const b = manifest.blocks[id];
    if (!b || b.type !== "paragraph") continue;
    for (const r of b.rects) {
      if (r.page !== page) continue;
      if (rectContains(r, nx, ny, 0.004, 0.002)) return b;
    }
  }
  return null;
}

export function blockRectAtPoint(block: Block, page: number, nx: number, ny: number): NormalizedRect | null {
  for (const r of block.rects) {
    if (r.page === page && rectContains(r, nx, ny)) return r;
  }
  return null;
}

type MinimalRect = { left: number; right: number; top: number; bottom: number; width: number; height: number };

function unionOf(rects: MinimalRect[]): DOMRect {
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  const right = Math.max(...rects.map((r) => r.right));
  const bottom = Math.max(...rects.map((r) => r.bottom));
  return new DOMRect(left, top, right - left, bottom - top);
}

function mergeLineRects(rects: NormalizedRect[]): NormalizedRect[] {
  const sorted = [...rects].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const out: NormalizedRect[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (!last) {
      out.push({ ...r });
      continue;
    }
    const overlap = Math.min(last.y1, r.y1) - Math.max(last.y0, r.y0);
    const minH = Math.min(last.y1 - last.y0, r.y1 - r.y0);
    const gap = r.x0 - last.x1;
    if (overlap > minH * 0.6 && gap > -0.004 && gap < 0.012) {
      last.x1 = Math.max(last.x1, r.x1);
      last.y0 = Math.min(last.y0, r.y0);
      last.y1 = Math.max(last.y1, r.y1);
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

const HIGHLIGHT_BAND = 0.74;
const LINE_SNAP = 0.55;

/**
 * 把 Layer 3（TextLayer）上的浏览器选区转换成归一化坐标。
 * 关键点：
 *  - Range.getClientRects() 给出的是 PDF.js 文本层每一行的屏幕矩形；
 *  - 减去页面容器偏移、除以当前页面宽高 → 与缩放无关的 [0,1] 比例坐标；
 *  - 选区高度按 74% 居中收窄，视觉上像“印在纸上”的荧光笔；
 *  - 同一视觉行上因 span 拆分产生的碎矩形会被合并成一条。
 */
export function computeSelection(
  pageEl: HTMLElement,
  pageNumber: number,
  allowedRects?: NormalizedRect[] | null
): PendingSelection | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().replace(/\u00a0/g, " ").trim();
  if (!text) return null;
  const range = sel.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const commonEl = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
  if (!commonEl || !pageEl.contains(commonEl)) return null;

  const pageRect = pageEl.getBoundingClientRect();
  if (pageRect.width < 10 || pageRect.height < 10) return null;
  const raw = Array.from(range.getClientRects()).filter((r) => r.width > 1.5 && r.height > 2);
  if (!raw.length) return null;

  const normalized: NormalizedRect[] = [];
  for (const r of raw) {
    const left = Math.max(r.left, pageRect.left);
    const right = Math.min(r.right, pageRect.right);
    const top = Math.max(r.top, pageRect.top);
    const bottom = Math.min(r.bottom, pageRect.bottom);
    if (right - left < 2 || bottom - top < 2) continue;
    const h = bottom - top;
    const cy = (top + bottom) / 2;
    const ht = Math.max(top, cy - (h * HIGHLIGHT_BAND) / 2);
    const hb = Math.min(bottom, cy + (h * HIGHLIGHT_BAND) / 2);
    const x0 = (left - pageRect.left) / pageRect.width;
    const x1 = (right - pageRect.left) / pageRect.width;
    const y0 = (ht - pageRect.top) / pageRect.height;
    const y1 = (hb - pageRect.top) / pageRect.height;
    if (x1 - x0 < 0.003) continue;
    normalized.push({
      page: pageNumber,
      x0: +clamp(x0, 0, 1).toFixed(6),
      y0: +clamp(y0, 0, 1).toFixed(6),
      x1: +clamp(x1, 0, 1).toFixed(6),
      y1: +clamp(y1, 0, 1).toFixed(6),
    });
  }
  if (!normalized.length) return null;
  const merged = mergeLineRects(normalized);

  // 聚焦模式下只允许在聚焦段落内部划词，避免误选被压暗的其他正文
  if (allowedRects && allowedRects.length) {
    const ok = merged.every((r) => {
      const cx = (r.x0 + r.x1) / 2;
      const cy = (r.y0 + r.y1) / 2;
      return allowedRects.some((a) => a.page === r.page && rectContains(a, cx, cy, 0.012, 0.012));
    });
    if (!ok) return null;
  }

  // 浮动工具条锚点：选区首行
  const firstBand = merged[0];
  const firstBandTop = pageRect.top + (firstBand.y0 - 0.03) * pageRect.height;
  const firstBandBottom = pageRect.top + (firstBand.y1 + 0.03) * pageRect.height;
  const bandRects = raw.filter((r) => {
    const cy = (r.top + r.bottom) / 2;
    return cy >= firstBandTop && cy <= firstBandBottom;
  });
  const anchor = bandRects.length ? unionOf(bandRects) : range.getBoundingClientRect();

  return { page: pageNumber, rects: merged, text, anchor };
}

export function virtualAnchor(rect: { left: number; top: number; width: number; height: number; right?: number; bottom?: number }): { getBoundingClientRect(): DOMRect } {
  const r = new DOMRect(rect.left, rect.top, rect.width, rect.height);
  return { getBoundingClientRect: () => r };
}

export function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}
