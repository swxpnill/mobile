import { SETUP_STEPS, SKIPPABLE_STEPS, type SetupStepKey } from '@tonnage/shared';
import { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeProvider';
import { MIN_TOUCH } from '../theme/tokens';
import { Icon, Text } from '../ui';
import { CoachCard } from './CoachCard';
import { blockersAround, intersects, placeGuideCard, scrollDelta } from './geometry';
import { getGuideHandlers, useGuideHandlers } from './guideHandlers';
import { currentGuideScroll } from './guideScroll';
import { GUIDES } from './guides';
import { SpotlightOverlay } from './SpotlightOverlay';
import { targetsStore, toOverlay, useOverlayFrame } from './targets';
import { tourStore } from './tourStore';

export const GUIDE_BAR_H = 56;
const CARD_SIDE = 20;
const CARD_ESTIMATE = 200;
/** Time for a scroll to settle before targets measure again. */
const SETTLE_MS = 120;

const isSkippable = (step: SetupStepKey) => (SKIPPABLE_STEPS as readonly string[]).includes(step);

/**
 * A setup guide over its form (canvas 53, TON-62 PR 3b). Like the tour's layer, but the spotlight's
 * hole lets touches through, so the owner types into the real field; the rest of the screen is
 * covered by blockers. The form under it stays reachable by TalkBack. Mounted by `TourProvider`,
 * which hides it while the app is locked or a sheet is open.
 */
export function GuideLayer() {
  const { t } = useTheme();
  const insets = useSafeAreaInsets();
  const guide = tourStore((s) => s.guide);
  const rects = targetsStore((s) => s.rects);
  const frame = useOverlayFrame();
  const [cardH, setCardH] = useState(CARD_ESTIMATE);
  const [keyboardH, setKeyboardH] = useState(0);
  const scrolledFor = useRef<string | null>(null);

  const def = guide ? GUIDES[guide.step] : null;
  const count = def?.cards.length ?? 0;
  const card = guide && def ? def.cards[guide.index] : undefined;
  const seen = card?.target ? rects[card.target] : undefined;
  const advanceSeen = card?.advanceWhen ? rects[card.advanceWhen] : undefined;
  const handlers = useGuideHandlers();

  useEffect(() => {
    // The screen resizes for the keyboard (and Android scrolls the focused field), so every target
    // measures again once that has settled.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remeasure = () => {
      clearTimeout(timer);
      timer = setTimeout(() => targetsStore.getState().bump(), SETTLE_MS);
    };
    const show = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardH(e.endCoordinates.height);
      remeasure();
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardH(0);
      remeasure();
    });
    return () => {
      clearTimeout(timer);
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const g = tourStore.getState().guide;
      if (!g) return false;
      if (g.index === 0) tourStore.getState().endGuide();
      else tourStore.getState().guideGo(g.index - 1, GUIDES[g.step].cards.length);
      return true;
    });
    return () => sub.remove();
  }, []);

  // Each card: every target measures again (the form may have scrolled or changed page).
  useEffect(() => {
    targetsStore.getState().bump();
  }, [guide?.step, guide?.index]);

  // Bring the card's field into view once, when it is first known (scrolled out or under the bar).
  useEffect(() => {
    if (!guide || !card || !seen) return;
    const key = `${guide.step}:${card.id}`;
    if (scrolledFor.current === key) return;
    scrolledFor.current = key;
    const scroller = currentGuideScroll();
    const port = scroller?.viewport();
    if (!scroller || !port) return;
    const view = {
      top: Math.max(port.top, frame.y + insets.top + GUIDE_BAR_H),
      bottom: Math.min(port.bottom, frame.y + frame.h - keyboardH),
    };
    const dy = scrollDelta(seen, view);
    if (dy === 0) return;
    scroller.scrollBy(dy);
    setTimeout(() => targetsStore.getState().bump(), SETTLE_MS);
  }, [guide, card, seen, frame, insets.top, keyboardH]);

  // A card that waits for the next page moves on when that page's target appears, not when it was
  // already there (Back onto the card must stay on it).
  useEffect(() => {
    if (!guide || !card?.advanceWhen) return;
    if (!advanceSeen) tourStore.getState().armGuide();
    else if (guide.armed) tourStore.getState().guideGo(guide.index + 1, count);
  }, [guide, card, advanceSeen, count]);

  if (!guide || !def || !card) return null;
  const size = { w: frame.w, h: frame.h };
  const placed = seen ? toOverlay(seen, frame) : null;
  const hole = placed && intersects(size, placed) ? placed : null;
  const barBottom = insets.top + GUIDE_BAR_H;
  const place = placeGuideCard(size, hole, cardH, keyboardH, barBottom);
  const first = guide.index === 0;
  const last = guide.index === count - 1;
  const n = SETUP_STEPS.indexOf(guide.step) + 1;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <SpotlightOverlay hole={hole} size={size} />
      {blockersAround(size, hole).map((r, i) => (
        <Pressable
          key={i}
          testID="guide-blocker"
          accessible={false}
          importantForAccessibility="no"
          onPress={() => undefined}
          style={{ position: 'absolute', left: r.x, top: r.y, width: r.w, height: r.h }}
        />
      ))}
      {/* Opaque card under the blue tint: the bar sits above the dim and must stay readable. */}
      <View testID="guide-bar" style={[styles.barBase, { height: barBottom, backgroundColor: t.card }]}>
      <View testID="guide-bar-tint" style={[styles.bar, { paddingTop: insets.top, backgroundColor: t.brs }]}>
        <Icon name="layers" size={18} color={t.brt} strokeWidth={2} />
        <Text weight="semibold" color="brt" style={styles.barText} numberOfLines={1}>
          {`Setup guide · ${n} of 7 · ${def.barTitle}`}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Exit guide"
          onPress={() => tourStore.getState().endGuide()}
          hitSlop={4}
          style={[styles.exit, { backgroundColor: t.inv }]}
        >
          <Text weight="semibold" style={{ color: t.invtx, fontSize: 13 }}>
            Exit guide
          </Text>
        </Pressable>
      </View>
      </View>
      <View style={[styles.card, { top: place.top }]}>
        <CoachCard
          step={card}
          index={guide.index}
          total={count}
          lastLabel={def.saveLabel}
          modal={false}
          compact={place.compact}
          firstHint="Fill it in, then Next"
          hideNext={Boolean(card.advanceWhen)}
          secondary={
            first && isSkippable(guide.step) && handlers?.skip
              ? { label: 'Skip this step', onPress: () => void handlers.skip?.() }
              : undefined
          }
          onBack={() => tourStore.getState().guideGo(guide.index - 1, count)}
          onNext={() => (last ? void getGuideHandlers()?.save() : tourStore.getState().guideGo(guide.index + 1, count))}
          onLayoutHeight={setCardH}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  barBase: { position: 'absolute', left: 0, right: 0, top: 0 },
  bar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
  },
  barText: { flex: 1, fontSize: 13 },
  exit: { minHeight: MIN_TOUCH - 8, paddingHorizontal: 14, borderRadius: 18, justifyContent: 'center' },
  card: { position: 'absolute', left: CARD_SIDE, right: CARD_SIDE },
});
