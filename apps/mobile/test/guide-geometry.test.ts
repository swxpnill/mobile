import { blockersAround, placeGuideCard, scrollDelta, type Rect } from '../src/onboarding/geometry';
import { overlayOf, resetTourForTests, tourStore } from '../src/onboarding/tourStore';

const screen = { w: 400, h: 800 };
const area = (r: Rect) => r.w * r.h;
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('blockersAround', () => {
  it('covers everything outside the padded hole, without covering the hole', () => {
    const hole = { x: 20, y: 100, w: 360, h: 50 };
    const padded = { x: 14, y: 94, w: 372, h: 62 };
    const rects = blockersAround(screen, hole, 6);
    expect(rects).toHaveLength(4);
    for (const r of rects) expect(overlaps(r, padded)).toBe(false);
    expect(rects.reduce((s, r) => s + area(r), 0) + area(padded)).toBe(area({ x: 0, y: 0, ...screen }));
  });

  it('no hole: one rect over the whole screen', () => {
    expect(blockersAround(screen, null)).toEqual([{ x: 0, y: 0, w: 400, h: 800 }]);
  });

  it('a hole touching the left edge leaves no left blocker', () => {
    const rects = blockersAround(screen, { x: 0, y: 100, w: 200, h: 50 }, 6);
    expect(rects).toHaveLength(3);
    for (const r of rects) expect(r.w > 0 && r.h > 0).toBe(true);
  });

  it('a hole partly off screen is clamped', () => {
    const rects = blockersAround(screen, { x: 20, y: -30, w: 360, h: 50 }, 6);
    for (const r of rects) {
      expect(r.y).toBeGreaterThanOrEqual(0);
      expect(r.y + r.h).toBeLessThanOrEqual(800);
    }
    expect(rects).toHaveLength(3);
  });
});

describe('placeGuideCard', () => {
  it('no keyboard, room below: under the hole', () => {
    const r = placeGuideCard(screen, { x: 20, y: 150, w: 360, h: 50 }, 200, 0, 100);
    expect(r.compact).toBe(false);
    expect(r.top).toBeGreaterThanOrEqual(150 + 50);
  });

  it('keyboard up and the hole low: above the hole, inside the area left', () => {
    const r = placeGuideCard(screen, { x: 20, y: 420, w: 360, h: 50 }, 200, 300, 100);
    expect(r.compact).toBe(false);
    expect(r.top + 200).toBeLessThanOrEqual(420);
    expect(r.top).toBeGreaterThanOrEqual(100);
  });

  it('never under the keyboard', () => {
    const r = placeGuideCard(screen, { x: 20, y: 120, w: 360, h: 50 }, 200, 300, 100);
    expect(r.top + 200).toBeLessThanOrEqual(800 - 300);
  });

  it('nothing fits: compact at the top of the area', () => {
    expect(placeGuideCard(screen, { x: 20, y: 300, w: 360, h: 50 }, 260, 380, 100)).toEqual({ top: 100, compact: true });
  });

  it('no hole: centred in the area left', () => {
    const r = placeGuideCard(screen, null, 200, 0, 100);
    expect(r).toEqual({ top: 100 + (700 - 200) / 2, compact: false });
  });
});

describe('scrollDelta', () => {
  const view = { top: 100, bottom: 600 };
  it('a visible target needs no scroll', () => expect(scrollDelta({ x: 0, y: 200, w: 10, h: 50 }, view)).toBe(0));
  it('below the view: scroll content up by the overflow plus the margin', () =>
    expect(scrollDelta({ x: 0, y: 700, w: 10, h: 50 }, view, 24)).toBe(700 + 50 - (600 - 24)));
  it('above the view: scroll down (negative)', () =>
    expect(scrollDelta({ x: 0, y: 40, w: 10, h: 50 }, view, 24)).toBe(40 - (100 + 24)));
  it('taller than the view: align its top', () =>
    expect(scrollDelta({ x: 0, y: 300, w: 10, h: 900 }, view, 24)).toBe(300 - (100 + 24)));
});

describe('guide state', () => {
  beforeEach(() => resetTourForTests());

  it('beginGuide shows the guide and clears a tip', () => {
    tourStore.getState().showTip('home.bell');
    tourStore.getState().beginGuide('company', 'u1');
    const s = tourStore.getState();
    expect(overlayOf(s)).toBe('guide');
    expect(s.tip).toBeNull();
    expect(s.guide).toEqual({ step: 'company', index: 0, userId: 'u1' });
  });

  it('the welcome outranks the guide', () => {
    tourStore.getState().beginGuide('company', 'u1');
    tourStore.getState().showWelcome();
    expect(overlayOf(tourStore.getState())).toBe('welcome');
  });

  it('guideGo clamps to the card count', () => {
    tourStore.getState().beginGuide('company', 'u1');
    tourStore.getState().guideGo(9, 4);
    expect(tourStore.getState().guide?.index).toBe(3);
    tourStore.getState().guideGo(-2, 4);
    expect(tourStore.getState().guide?.index).toBe(0);
  });

  it('endGuide returns the guide and clears it', () => {
    tourStore.getState().beginGuide('plant', 'u1');
    expect(tourStore.getState().endGuide()).toEqual({ step: 'plant', index: 0, userId: 'u1' });
    expect(tourStore.getState().guide).toBeNull();
    expect(overlayOf(tourStore.getState())).toBe('none');
  });
});
