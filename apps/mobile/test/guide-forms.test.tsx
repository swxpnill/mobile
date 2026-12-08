// TON-62 PR 3b, screen 53: the plant, product, customer, broker and team setup guides.
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { companySchema, plantSchema } from '@tonnage/shared';
import { api } from '../src/api/client';
import { GUIDES } from '../src/onboarding/guides';
import { onboardingStore } from '../src/onboarding/store';
import { tourStore } from '../src/onboarding/tourStore';
import { PlantFormScreen } from '../src/screens/admin/PlantFormScreen';
import { ProductFormScreen } from '../src/screens/products/ProductFormScreen';
import { type GuideCtx, coachTitle, guideSetup, guideWrap, newBusinessOwner } from './guide-helpers';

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
/** The text field with this label (a coach card's title can read the same). */
const field = (label: string) => screen.getAllByLabelText(label).find((e) => typeof e.props.onChangeText === 'function')!;

async function nextToLast(step: keyof typeof GUIDES) {
  for (let i = 0; i < GUIDES[step].cards.length - 1; i++) {
    expect(coachTitle()).toBe(GUIDES[step].cards[i]!.title);
    await fireEvent.press(screen.getByRole('button', { name: 'Next' }));
  }
}
async function company() {
  return api('/v1/companies', {
    method: 'POST',
    idempotent: true,
    body: { code: 'AIP', name: 'Aarav Ispat Pvt Ltd', gstin: null, orderPrefix: 'SO-AIP' },
    schema: companySchema,
  });
}
async function plant(companyId: string) {
  return api('/v1/plants', { method: 'POST', idempotent: true, body: { companyId, name: 'Siltara', location: 'Raipur' }, schema: plantSchema });
}

beforeEach(async () => {
  jest.clearAllMocks();
  ctx = await guideSetup();
  await newBusinessOwner(ctx);
});
afterEach(() => ctx.client.clear());

describe('plant guide', () => {
  it('cards follow the fields; Save & continue opens the product guide', async () => {
    const c = await company();
    await guideWrap(ctx, <PlantFormScreen companyId={c.id} guide="plant" />);
    expect(await screen.findByText('Setup guide · 2 of 7 · Add plant')).toBeOnTheScreen();
    await fireEvent.changeText(field('Plant name'), 'Siltara');
    await fireEvent.changeText(field('Town or city'), 'Raipur');
    await nextToLast('plant');
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/products/form', params: { guide: 'products' } }));
    expect(await screen.findByText('Plant done. Next: Products.')).toBeOnTheScreen();
  });

  it('editing a plant is never guided', async () => {
    const c = await company();
    const p = await plant(c.id);
    await guideWrap(ctx, <PlantFormScreen companyId={c.id} id={p.id} guide="plant" />);
    expect(await screen.findByLabelText('Plant name')).toBeOnTheScreen();
    expect(tourStore.getState().guide).toBeNull();
  });
});

describe('product guide', () => {
  it('cards follow the form; Save & continue opens the customer guide', async () => {
    const c = await company();
    await plant(c.id);
    await guideWrap(ctx, <ProductFormScreen guide="products" />);
    expect(await screen.findByText('Setup guide · 3 of 7 · Add a product')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: '+ New' }));
    await fireEvent.changeText(field('New category'), 'TMT');
    await fireEvent.changeText(field('Size'), '12 mm');
    await fireEvent.press(screen.getByRole('checkbox', { name: /Aarav Ispat Pvt Ltd/ }));
    await nextToLast('products');
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/parties/form', params: { type: 'customer', guide: 'customers' } }),
    );
    expect(await screen.findByText('Products done. Next: Customers.')).toBeOnTheScreen();
  });

  it('a missing size reopens the size card', async () => {
    const c = await company();
    await plant(c.id);
    await guideWrap(ctx, <ProductFormScreen guide="products" />);
    await screen.findByText('Setup guide · 3 of 7 · Add a product');
    await fireEvent.press(screen.getByRole('button', { name: '+ New' }));
    await fireEvent.changeText(field('New category'), 'TMT');
    await fireEvent.press(screen.getByRole('checkbox', { name: /Aarav Ispat Pvt Ltd/ }));
    await nextToLast('products');
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(coachTitle()).toBe(GUIDES.products.cards.find((x) => x.target === 'product.size')!.title));
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('the guide waits while a sheet is open', async () => {
    await guideWrap(ctx, <ProductFormScreen guide="products" />);
    await screen.findByText('Setup guide · 3 of 7 · Add a product');
    await waitFor(() => expect(screen.getByTestId('coach-card')).toBeOnTheScreen());
    onboardingStore.getState().sheetOpened();
    await waitFor(() => expect(screen.queryByTestId('coach-card')).toBeNull());
    onboardingStore.getState().sheetClosed();
    await waitFor(() => expect(coachTitle()).toBe(GUIDES.products.cards[0]!.title));
  });
});
