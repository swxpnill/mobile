// TON-62 PR 3b, screen 53: the first order guide over the order wizard (step 7).
import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { GUIDES } from '../src/onboarding/guides';
import { tourStore } from '../src/onboarding/tourStore';
import { WizardScreen } from '../src/screens/new-order/WizardScreen';
import { type GuideCtx, coachTitle, doneBefore, guideSetup, guideWrap, newBusinessOwner } from './guide-helpers';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: () => true };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({ addListener: () => () => undefined, dispatch: jest.fn() }),
}));
jest.mock('../src/onboarding/measure', () => ({
  measure: (_n: unknown, cb: (x: number, y: number, w: number, h: number) => void) => cb(20, 300, 372, 52),
}));

let ctx: GuideCtx;
const cards = GUIDES.firstOrder.cards;
const titleOf = (id: string) => cards.find((c) => c.id === id)!.title;
const next = () => fireEvent.press(within(screen.getByTestId('coach-card')).getByRole('button', { name: 'Next' }));
/** The wizard's own footer button (the coach card may show a button with the same name). */
const footer = (name: string) => screen.getAllByRole('button', { name }).find((b) => !within(screen.getByTestId('coach-card')).queryAllByRole('button', { name }).includes(b))!;

beforeEach(async () => {
  jest.clearAllMocks();
  ctx = await guideSetup();
  await newBusinessOwner(ctx);
  await doneBefore('firstOrder');
});
afterEach(() => ctx.client.clear());

describe('first order guide', () => {
  async function pageOne() {
    await guideWrap(ctx, <WizardScreen guide="firstOrder" />);
    expect(await screen.findByText('Setup guide · 7 of 7 · Book your first order')).toBeOnTheScreen();
    expect(coachTitle()).toBe(titleOf('customer'));
    await fireEvent.press(screen.getByRole('radio', { name: 'Customer' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Choose customer' }));
    await fireEvent.press(await screen.findByRole('button', { name: /^Om Sai Steel Agency/ }));
    await next();
    // Order type Customer: there is no broker row, so its card shows centred.
    expect(coachTitle()).toBe(titleOf('broker'));
    await next();
    expect(coachTitle()).toBe(titleOf('next1'));
    expect(within(screen.getByTestId('coach-card')).queryByRole('button', { name: 'Next' })).toBeNull();
  }

  it('walks page 1 and moves on by itself when Continue opens page 2', async () => {
    await pageOne();
    await fireEvent.press(footer('Continue'));
    await waitFor(() => expect(coachTitle()).toBe(titleOf('addLine')));
  });

  it('adding a line through the sheet moves on to the line card, then the review', async () => {
    await pageOne();
    await fireEvent.press(footer('Continue'));
    await waitFor(() => expect(coachTitle()).toBe(titleOf('addLine')));
    await fireEvent.press(screen.getByRole('radio', { name: 'Direct rate' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Choose the company' }));
    await fireEvent.press(await screen.findByRole('radio', { name: /^Aarav Ispat/ }));
    await fireEvent.press(await screen.findByRole('radio', { name: /^TMT Fe500D · 12 mm/ }));
    await fireEvent.changeText(screen.getByLabelText('Quantity'), '10');
    await fireEvent.changeText(screen.getByLabelText('Rate per MT'), '46000');
    await fireEvent.press(screen.getByRole('button', { name: 'Add line' }));
    await waitFor(() => expect(coachTitle()).toBe(titleOf('line')));
    await next();
    expect(coachTitle()).toBe(titleOf('next2'));
    await fireEvent.press(footer('Continue'));
    await waitFor(() => expect(coachTitle()).toBe(titleOf('review')));
    await next();
    expect(coachTitle()).toBe(titleOf('save'));
    await fireEvent.press(within(screen.getByTestId('coach-card')).getByRole('button', { name: 'Create order' }));
    await waitFor(() => expect(mockRouter.navigate).toHaveBeenCalledWith('/'));
    expect(await screen.findByText("Setup done. You're ready to book orders.")).toBeOnTheScreen();
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it("the broker card's spotlight covers Order type and the broker, so an owner without a broker can switch to Customer", async () => {
    await guideWrap(ctx, <WizardScreen guide="firstOrder" />);
    await screen.findByText('Setup guide · 7 of 7 · Book your first order');
    expect(cards.find((c) => c.id === 'broker')!.target).toBe('wizard.broker');
    const area = screen.getByTestId('target-wizard.broker');
    expect(within(area).getByRole('radio', { name: 'Customer' })).toBeOnTheScreen();
    expect(within(area).getByRole('button', { name: 'Choose broker' })).toBeOnTheScreen();
  });

  it('Back from the line card stays on Add a line (it does not bounce forward)', async () => {
    await guideWrap(ctx, <WizardScreen guide="firstOrder" />);
    await screen.findByText('Setup guide · 7 of 7 · Book your first order');
    await fireEvent.press(screen.getByRole('radio', { name: 'Customer' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Choose customer' }));
    await fireEvent.press(await screen.findByRole('button', { name: /^Om Sai Steel Agency/ }));
    await next();
    await next();
    await fireEvent.press(footer('Continue'));
    await waitFor(() => expect(coachTitle()).toBe(titleOf('addLine')));
    await fireEvent.press(screen.getByRole('radio', { name: 'Direct rate' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Choose the company' }));
    await fireEvent.press(await screen.findByRole('radio', { name: /^Aarav Ispat/ }));
    await fireEvent.press(await screen.findByRole('radio', { name: /^TMT Fe500D · 12 mm/ }));
    await fireEvent.changeText(screen.getByLabelText('Quantity'), '10');
    await fireEvent.changeText(screen.getByLabelText('Rate per MT'), '46000');
    await fireEvent.press(screen.getByRole('button', { name: 'Add line' }));
    await waitFor(() => expect(coachTitle()).toBe(titleOf('line')));
    await fireEvent.press(within(screen.getByTestId('coach-card')).getByRole('button', { name: 'Back' }));
    expect(coachTitle()).toBe(titleOf('addLine'));
  });

  it('a resumed draft is not guided', async () => {
    await guideWrap(ctx, <WizardScreen draftId="019a4c00-0000-7000-8000-0000000000aa" guide="firstOrder" />);
    await waitFor(() => expect(screen.queryByText(/Setup guide/)).toBeNull());
    expect(tourStore.getState().guide).toBeNull();
  });
});
