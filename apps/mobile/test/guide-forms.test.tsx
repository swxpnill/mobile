// TON-62 PR 3b, screen 53: the plant, product, customer, broker and team setup guides.
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { companySchema, plantSchema, setupStatusSchema } from '@tonnage/shared';
import { api } from '../src/api/client';
import { GUIDES } from '../src/onboarding/guides';
import { onboardingStore } from '../src/onboarding/store';
import { tourStore } from '../src/onboarding/tourStore';
import { InviteScreen } from '../src/screens/admin/InviteScreen';
import { PlantFormScreen } from '../src/screens/admin/PlantFormScreen';
import { PartyFormScreen } from '../src/screens/parties/PartyFormScreen';
import { ProductFormScreen } from '../src/screens/products/ProductFormScreen';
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

describe('customer guide', () => {
  async function fillCustomer() {
    await fireEvent.changeText(field('Business name'), 'Om Sai Steel Agency');
    await fireEvent.changeText(field('City'), 'Bilaspur');
    await fireEvent.changeText(field('Contact name'), 'Om Prakash');
    await fireEvent.changeText(field('Phone number'), '98261 77001');
    await fireEvent.changeText(field('Bill to address'), 'Link Road, Bilaspur');
    await fireEvent.changeText(field('Site address 1'), 'Link Road, Bilaspur');
  }

  it('covers its cards and continues to the broker guide', async () => {
    await doneBefore('customers');
    await guideWrap(ctx, <PartyFormScreen type="customer" guide="customers" />);
    expect(await screen.findByText('Setup guide · 4 of 7 · Add a customer')).toBeOnTheScreen();
    await fillCustomer();
    await nextToLast('customers');
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/parties/form', params: { type: 'broker', guide: 'partners' } }),
    );
    expect(await screen.findByText('Customers done. Next: Brokers.')).toBeOnTheScreen();
  });

  it('a missing contact number reopens the contacts card', async () => {
    await guideWrap(ctx, <PartyFormScreen type="customer" guide="customers" />);
    await screen.findByText('Setup guide · 4 of 7 · Add a customer');
    await fillCustomer();
    await fireEvent.changeText(field('Phone number'), '');
    await nextToLast('customers');
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(coachTitle()).toBe(GUIDES.customers.cards.find((x) => x.target === 'party.contact')!.title));
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});

describe('broker guide', () => {
  it('Save & continue continues to the team guide', async () => {
    await doneBefore('partners');
    await guideWrap(ctx, <PartyFormScreen type="broker" guide="partners" />);
    expect(await screen.findByText('Setup guide · 5 of 7 · Add a broker')).toBeOnTheScreen();
    await fireEvent.changeText(field('Business name'), 'Saxena Steel Brokers');
    await fireEvent.changeText(field('City'), 'Raipur');
    await fireEvent.changeText(field('Default commission'), '150');
    await fireEvent.changeText(field('Contact name'), 'Vinod Kapoor');
    await fireEvent.changeText(field('Phone number'), '98271 55012');
    await nextToLast('partners');
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/users/invite', params: { guide: 'team' } }));
  });

  it('Skip this step skips brokers and opens the team guide', async () => {
    await doneBefore('partners');
    await guideWrap(ctx, <PartyFormScreen type="broker" guide="partners" />);
    await screen.findByText('Setup guide · 5 of 7 · Add a broker');
    await fireEvent.press(screen.getByRole('button', { name: 'Skip this step' }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/users/invite', params: { guide: 'team' } }));
    expect(await screen.findByText('Brokers skipped. Next: Team.')).toBeOnTheScreen();
    const status = await api('/v1/setup', { schema: setupStatusSchema });
    expect(status.steps.find((x) => x.key === 'partners')?.state).toBe('skipped');
  });

  it('a transporter form opened with guide=partners is not guided', async () => {
    await guideWrap(ctx, <PartyFormScreen type="transporter" guide="partners" />);
    expect(await screen.findByText('New transporter')).toBeOnTheScreen();
    expect(tourStore.getState().guide).toBeNull();
  });
});

describe('team guide', () => {
  it('sends the invite and continues to the first order guide', async () => {
    await doneBefore('team');
    await guideWrap(ctx, <InviteScreen guide="team" />);
    expect(await screen.findByText('Setup guide · 6 of 7 · Invite your team')).toBeOnTheScreen();
    await fireEvent.changeText(field('Full name'), 'Dinesh Nair');
    await fireEvent.changeText(field('Email'), 'dinesh.nair@example.com');
    await fireEvent.changeText(field('Mobile number'), '98260 12345');
    await fireEvent.press(screen.getByRole('radio', { name: /^Loading supervisor/ }));
    await fireEvent.press(await screen.findByRole('radio', { name: /Siltara/ }));
    await nextToLast('team');
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite & continue' }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/order-form', params: { guide: 'firstOrder' } }));
    expect(await screen.findByText('Team done. Next: First order.')).toBeOnTheScreen();
  });

  it('Skip this step on the team guide continues to the first order', async () => {
    await doneBefore('team');
    await guideWrap(ctx, <InviteScreen guide="team" />);
    await screen.findByText('Setup guide · 6 of 7 · Invite your team');
    await fireEvent.press(screen.getByRole('button', { name: 'Skip this step' }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/order-form', params: { guide: 'firstOrder' } }));
    expect(await screen.findByText('Team skipped. Next: First order.')).toBeOnTheScreen();
  });

  it('a missing email reopens the email card', async () => {
    await doneBefore('team');
    await guideWrap(ctx, <InviteScreen guide="team" />);
    await screen.findByText('Setup guide · 6 of 7 · Invite your team');
    await fireEvent.changeText(field('Full name'), 'Dinesh Nair');
    await fireEvent.changeText(field('Mobile number'), '98260 12345');
    await nextToLast('team');
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite & continue' }));
    await waitFor(() => expect(coachTitle()).toBe('Their email'));
    expect(GUIDES.team.fieldTargets.email).toBe('invite.email');
  });

  it('a missing mobile reopens the mobile card', async () => {
    await doneBefore('team');
    await guideWrap(ctx, <InviteScreen guide="team" />);
    await screen.findByText('Setup guide · 6 of 7 · Invite your team');
    await fireEvent.changeText(field('Full name'), 'Dinesh Nair');
    await fireEvent.changeText(field('Email'), 'dinesh.nair@example.com');
    await nextToLast('team');
    await fireEvent.press(screen.getByRole('button', { name: 'Send invite & continue' }));
    await waitFor(() => expect(coachTitle()).toBe(GUIDES.team.cards.find((x) => x.target === 'invite.mobile')!.title));
  });
});
