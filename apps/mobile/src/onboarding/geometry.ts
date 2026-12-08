/** A view's place on screen, in window coordinates (what `measureInWindow` reports). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

const n = (v: number) => Math.round(v * 10) / 10;

/**
 * The dimmed scrim as one SVG path: the whole screen, plus (with `fillRule="evenodd"`) a rounded
 * hole `pad` around the target, so the target shows through.
 */
export function spotlightPath(screen: Size, hole: Rect | null, pad = 6, radius = 16): string {
  const outer = `M0 0H${n(screen.w)}V${n(screen.h)}H0Z`;
  if (!hole) return outer;
  const x = hole.x - pad;
  const y = hole.y - pad;
  const w = hole.w + pad * 2;
  const h = hole.h + pad * 2;
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  const inner =
    `M${n(x + r)} ${n(y)}H${n(x + w - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + w)} ${n(y + r)}` +
    `V${n(y + h - r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + w - r)} ${n(y + h)}` +
    `H${n(x + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x)} ${n(y + h - r)}` +
    `V${n(y + r)}A${n(r)} ${n(r)} 0 0 1 ${n(x + r)} ${n(y)}Z`;
  return outer + inner;
}

/** Whether any part of `r` is inside a screen of `size` (overlay coordinates). */
export function intersects(size: Size, r: Rect): boolean {
  return r.x < size.w && r.x + r.w > 0 && r.y < size.h && r.y + r.h > 0;
}

/**
 * Where the coach card goes: below the hole if it fits, else above, else centred. `pad` is the
 * hole's padding, `margin` the gap between hole and card and to the screen edges.
 */
export function placeCard(
  screen: Size,
  hole: Rect | null,
  cardH: number,
  margin = 16,
  pad = 6,
): { top: number } {
  const centred = { top: Math.max(margin, (screen.h - cardH) / 2) };
  // A target scrolled out of sight: the card shows centred, as for a step with no target.
  if (!hole || !intersects(screen, hole)) return centred;
  const clamp = (top: number) => ({ top: Math.max(margin, Math.min(top, screen.h - margin - cardH)) });
  const below = hole.y + hole.h + pad + margin;
  if (below + cardH <= screen.h - margin) return clamp(below);
  const above = hole.y - pad - margin - cardH;
  if (above >= margin) return clamp(above);
  return centred;
}

/**
 * The touch blockers of a guide step (TON-62 PR 3b): rects that together cover the screen except
 * the padded hole, so the highlighted field still takes taps and typing. No hole: the whole screen.
 */
export function blockersAround(screen: Size, hole: Rect | null, pad = 6): Rect[] {
  const full = { x: 0, y: 0, w: screen.w, h: screen.h };
  if (!hole) return [full];
  const clampX = (v: number) => Math.max(0, Math.min(screen.w, v));
  const clampY = (v: number) => Math.max(0, Math.min(screen.h, v));
  const left = clampX(hole.x - pad);
  const right = clampX(hole.x + hole.w + pad);
  const top = clampY(hole.y - pad);
  const bottom = clampY(hole.y + hole.h + pad);
  return [
    { x: 0, y: 0, w: screen.w, h: top },
    { x: 0, y: bottom, w: screen.w, h: screen.h - bottom },
    { x: 0, y: top, w: left, h: bottom - top },
    { x: right, y: top, w: screen.w - right, h: bottom - top },
  ].filter((r) => r.w > 0 && r.h > 0);
}

/**
 * Where a guide's coach card goes: inside the area between the guide bar (`topReserve`) and the
 * keyboard, below the hole or else above it. When neither fits, a compact card at the top of the
 * area. No hole (or one out of that area): centred in it.
 */
export function placeGuideCard(
  screen: Size,
  hole: Rect | null,
  cardH: number,
  keyboardH: number,
  topReserve: number,
  margin = 16,
  pad = 6,
): { top: number; compact: boolean } {
  const areaTop = topReserve;
  const areaBottom = screen.h - keyboardH;
  const visible = hole && hole.y + hole.h > areaTop && hole.y < areaBottom;
  if (!visible) return { top: areaTop + Math.max(0, (areaBottom - areaTop - cardH) / 2), compact: false };
  const below = hole.y + hole.h + pad + margin;
  if (below + cardH <= areaBottom - margin) return { top: below, compact: false };
  const above = hole.y - pad - margin - cardH;
  if (above >= areaTop + margin) return { top: above, compact: false };
  return { top: areaTop, compact: true };
}

/**
 * How far to scroll so `target` sits inside `view` with `margin` to spare (positive scrolls the
 * content up). 0 when it already does; a target taller than the view lines up its top.
 */
export function scrollDelta(target: Rect, view: { top: number; bottom: number }, margin = 24): number {
  const top = view.top + margin;
  const bottom = view.bottom - margin;
  if (target.h > bottom - top) return target.y - top;
  if (target.y < top) return target.y - top;
  if (target.y + target.h > bottom) return target.y + target.h - bottom;
  return 0;
}
