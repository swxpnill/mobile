import { act, fireEvent, screen } from '@testing-library/react-native';
import type { SetupStepKey } from '@tonnage/shared';
import { useEffect, useState } from 'react';
import { BackHandler, Dimensions, Keyboard, Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { useSession } from '../src/auth/session';
import { contrastRatio } from '../src/theme/contrast';
import { lightTokens } from '../src/theme/tokens';
import { blockersAround } from '../src/onboarding/geometry';
import { setGuideHandlers } from '../src/onboarding/guideHandlers';
import { registerGuideScroll } from '../src/onboarding/guideScroll';
import { GUIDES } from '../src/onboarding/guides';
import { TourProvider } from '../src/onboarding/TourProvider';
import { onboardingStore } from '../src/onboarding/store';
import { TourTarget } from '../src/onboarding/TourTarget';
import { targetsStore } from '../src/onboarding/targets';
import { tourStore } from '../src/onboarding/tourStore';
import { type Ctx, MOBILE, ids, setup, signInAs, wrap } from './onboarding-helpers';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn() }) }));
jest.mock('../src/onboarding/measure', () => ({ measure: () => undefined }));

let backHandlers: (() => boolean)[] = [];
let keyboard: Record<string, (e: { endCoordinates: { height: number } }) => void> = {};
let ctx: Ctx;
const under = jest.fn();

function Form() {
  const [code, setCode] = useState('');
  return (
    <>
      <TourTarget id="company.code">
        <TextInput accessibilityLabel="Code" value={code} onChangeText={setCode} />
      </TourTarget>
      <Text testID="typed">{code}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="under" onPress={under}>
        <Text>under</Text>
      </Pressable>
    </>
  );
}

const CODE = { x: 20, y: 200, w: 372, h: 52 };
const place = (extra: Record<string, { x: number; y: number; w: number; h: number }> = {}) =>
  act(() => targetsStore.setState({ rects: { 'company.code': CODE, 'company.name': { x: 20, y: 290, w: 372, h: 52 }, ...extra } }));

async function start(step: SetupStepKey = 'company') {
  await signInAs(ctx.mock, MOBILE.owner);
  // An owner reaching setup has seen the first sign-in intro.
  onboardingStore.getState().update(ids.users.rahul, { introSeen: true });
  await wrap(ctx.client, <TourProvider><Form /></TourProvider>);
  await place();
  await act(() => tourStore.getState().beginGuide(step, ids.users.rahul));
}
const begin = (step: SetupStepKey) =>
  act(() => tourStore.getState().beginGuide(step, ids.users.rahul));
const title = () => screen.getByTestId('coach-title').props.children as string;
const next = () => fireEvent.press(screen.getByRole('button', { name: 'Next' }));

beforeEach(async () => {
  jest.clearAllMocks();
  backHandlers = [];
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, h) => {
    backHandlers.push(h as () => boolean);
    return { remove: () => (backHandlers = backHandlers.filter((x) => x !== h)) };
  });
  keyboard = {};
  jest.spyOn(Keyboard, 'addListener').mockImplementation(((e: string, h: (e: { endCoordinates: { height: number } }) => void) => {
    keyboard[e] = h;
    return { remove: () => undefined };
  }) as never);
  ctx = await setup();
  setGuideHandlers(null);
});
afterEach(() => ctx.client.clear());

describe('guide layer', () => {
  it('the bar reads "Setup guide · 1 of 7 · Add company" and Exit guide ends it', async () => {
    await start();
    expect(screen.getByText('Setup guide · 1 of 7 · Add company')).toBeOnTheScreen();
    expect(title()).toBe(GUIDES.company.cards[0]!.title);
    await fireEvent.press(screen.getByRole('button', { name: 'Exit guide' }));
    expect(tourStore.getState().guide).toBeNull();
    expect(screen.queryByTestId('coach-card')).toBeNull();
  });

  it('the bar is opaque (card under the blue tint), so its text stays readable over the dim', async () => {
    await start();
    const bar = StyleSheet.flatten(screen.getByTestId('guide-bar').props.style) as { backgroundColor?: string };
    const tint = StyleSheet.flatten(screen.getByTestId('guide-bar-tint').props.style) as { backgroundColor?: string };
    expect(bar.backgroundColor).toBe(lightTokens.card);
    expect(tint.backgroundColor).toBe(lightTokens.brs);
    expect(contrastRatio(lightTokens.brt, lightTokens.brs, lightTokens.card)).toBeGreaterThanOrEqual(4.5);
  });

  it('typing into the highlighted field works while the guide is up', async () => {
    await start();
    await fireEvent.changeText(screen.getByLabelText('Code'), 'AIP');
    expect(screen.getByTestId('typed').props.children).toBe('AIP');
  });

  it('blockers cover everything but the highlighted field', async () => {
    await start();
    const blockers = screen.getAllByTestId('guide-blocker').map((b) => {
      const s = StyleSheet.flatten(b.props.style) as { left: number; top: number; width: number; height: number };
      return { x: s.left, y: s.top, w: s.width, h: s.height };
    });
    // The layer covers the window (not measured in jest: the whole window).
    const { width, height } = Dimensions.get('window');
    expect(blockers).toEqual(blockersAround({ w: width, h: height }, CODE, 6));
  });

  it('a card with no target blocks the whole screen but the card', async () => {
    await start();
    await act(() => targetsStore.setState({ rects: {} }));
    expect(screen.getAllByTestId('guide-blocker')).toHaveLength(1);
  });

  it('Next moves on, Back returns; hardware back on the first card ends the guide', async () => {
    await start();
    expect(screen.getByText('Fill it in, then Next')).toBeOnTheScreen();
    await next();
    expect(title()).toBe(GUIDES.company.cards[1]!.title);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(title()).toBe(GUIDES.company.cards[0]!.title);
    await next();
    await act(() => backHandlers.at(-1)!());
    expect(title()).toBe(GUIDES.company.cards[0]!.title);
    let handled = false;
    await act(() => {
      handled = backHandlers.at(-1)!();
    });
    expect(handled).toBe(true);
    expect(tourStore.getState().guide).toBeNull();
  });

  it('the last card reads "Save & continue" and calls the registered save', async () => {
    const save = jest.fn();
    setGuideHandlers({ save });
    await start();
    const last = GUIDES.company.cards.length - 1;
    await act(() => tourStore.getState().guideGo(last, GUIDES.company.cards.length));
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('Skip this step shows only for partners and team, on the first card', async () => {
    const skip = jest.fn();
    setGuideHandlers({ save: jest.fn(), skip });
    await start();
    expect(screen.queryByRole('button', { name: 'Skip this step' })).toBeNull();
    await begin('partners');
    await fireEvent.press(screen.getByRole('button', { name: 'Skip this step' }));
    expect(skip).toHaveBeenCalledTimes(1);
    await next();
    expect(screen.queryByRole('button', { name: 'Skip this step' })).toBeNull();
    await begin('team');
    expect(screen.getByRole('button', { name: 'Skip this step' })).toBeOnTheScreen();
  });

  it('a card with advanceWhen has no Next and moves on when that target appears', async () => {
    await start();
    await begin('firstOrder');
    const i = GUIDES.firstOrder.cards.findIndex((c) => c.advanceWhen);
    const card = GUIDES.firstOrder.cards[i]!;
    await act(() => tourStore.getState().guideGo(i, GUIDES.firstOrder.cards.length));
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    await place({ [card.advanceWhen!]: { x: 20, y: 400, w: 200, h: 44 } });
    expect(tourStore.getState().guide?.index).toBe(i + 1);
  });

  it('the keyboard opening or closing makes every target measure again', async () => {
    jest.useFakeTimers();
    try {
      await start();
      const before = targetsStore.getState().tick;
      await act(async () => keyboard.keyboardDidShow!({ endCoordinates: { height: 300 } }));
      await act(async () => jest.advanceTimersByTimeAsync(200));
      expect(targetsStore.getState().tick).toBeGreaterThan(before);
      const shown = targetsStore.getState().tick;
      await act(async () => keyboard.keyboardDidHide!({ endCoordinates: { height: 0 } }));
      await act(async () => jest.advanceTimersByTimeAsync(200));
      expect(targetsStore.getState().tick).toBeGreaterThan(shown);
    } finally {
      jest.useRealTimers();
    }
  });

  it('an advanceWhen target already on screen does not skip its card (Back stays put)', async () => {
    await start();
    await begin('firstOrder');
    const i = GUIDES.firstOrder.cards.findIndex((c) => c.advanceWhen);
    const card = GUIDES.firstOrder.cards[i]!;
    await place({ [card.advanceWhen!]: { x: 20, y: 400, w: 200, h: 44 } });
    await act(() => tourStore.getState().guideGo(i, GUIDES.firstOrder.cards.length));
    expect(tourStore.getState().guide?.index).toBe(i);
    // It goes away (page changed back) and comes again: now the card moves on.
    await place({});
    await place({ [card.advanceWhen!]: { x: 20, y: 400, w: 200, h: 44 } });
    expect(tourStore.getState().guide?.index).toBe(i + 1);
  });

  it('hides while locked or a sheet is open and resumes on the same card', async () => {
    await start();
    await next();
    await act(() => onboardingStore.getState().sheetOpened());
    expect(screen.queryByTestId('coach-card')).toBeNull();
    await act(() => onboardingStore.getState().sheetClosed());
    expect(title()).toBe(GUIDES.company.cards[1]!.title);
    await act(() => useSession.setState({ status: 'locked' }));
    expect(screen.queryByTestId('coach-card')).toBeNull();
    await act(() => useSession.setState({ status: 'signedIn' }));
    // Unlocking greets first (Welcome back); the guide comes back on the same card after it.
    expect(tourStore.getState().welcome).toBe(true);
    await act(() => tourStore.getState().hideWelcome());
    expect(title()).toBe(GUIDES.company.cards[1]!.title);
  });

  it('a guide begun by a form that mounts with the app survives the layer mounting (deep link, cold start)', async () => {
    await signInAs(ctx.mock, MOBILE.owner);
    onboardingStore.getState().update(ids.users.rahul, { introSeen: true });
    function BeginsOnMount() {
      useEffect(() => tourStore.getState().beginGuide('company', ids.users.rahul), []);
      return <Form />;
    }
    await wrap(ctx.client, <TourProvider><BeginsOnMount /></TourProvider>);
    await place();
    expect(tourStore.getState().guide).toMatchObject({ step: 'company' });
    expect(screen.getByText('Setup guide · 1 of 7 · Add company')).toBeOnTheScreen();
  });

  it('a person switch ends the guide', async () => {
    await start();
    await act(() => useSession.setState({ identity: useSession.getState().identity + 1 }));
    expect(tourStore.getState().guide).toBeNull();
  });

  it('scrolls a target that is out of view into view', async () => {
    const scrollBy = jest.fn();
    const off = registerGuideScroll({ scrollBy, viewport: () => ({ top: 0, bottom: 915 }) });
    await start();
    await place({ 'company.name': { x: 20, y: 1200, w: 372, h: 52 } });
    await next();
    expect(scrollBy).toHaveBeenCalledWith(1200 + 52 - (915 - 24));
    off();
  });

  it('the screen under the guide stays accessible; the coach card is not modal', async () => {
    await start();
    expect(screen.getByRole('button', { name: 'under' })).toBeOnTheScreen();
    expect(screen.getByTestId('coach-card').props.accessibilityViewIsModal).toBe(false);
  });
});

describe('Screen and the guide scroll', () => {
  it('a scrolling Screen registers its scroll view while mounted', async () => {
    const { Screen } = jest.requireActual<typeof import('../src/ui/layout')>('../src/ui/layout');
    const { currentGuideScroll } = jest.requireActual<typeof import('../src/onboarding/guideScroll')>('../src/onboarding/guideScroll');
    expect(currentGuideScroll()).toBeNull();
    const r = await wrap(ctx.client, <Screen title="Add company"><Text>form</Text></Screen>);
    const scroller = currentGuideScroll();
    expect(scroller).not.toBeNull();
    expect(() => scroller!.scrollBy(120)).not.toThrow();
    await r.unmount();
    expect(currentGuideScroll()).toBeNull();
  });

  it('a non-scrolling Screen does not register', async () => {
    const { Screen } = jest.requireActual<typeof import('../src/ui/layout')>('../src/ui/layout');
    const { currentGuideScroll } = jest.requireActual<typeof import('../src/onboarding/guideScroll')>('../src/onboarding/guideScroll');
    await wrap(ctx.client, <Screen scroll={false}><Text>fixed</Text></Screen>);
    expect(currentGuideScroll()).toBeNull();
  });
});
