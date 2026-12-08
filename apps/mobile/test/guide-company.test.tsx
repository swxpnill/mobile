// TON-62 PR 3b, screen 53: the company setup guide over the real company form.
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { companySchema } from '@tonnage/shared';
import { z } from 'zod';
import { api } from '../src/api/client';
import { useSession } from '../src/auth/session';
import { GUIDES } from '../src/onboarding/guides';
import { tourStore } from '../src/onboarding/tourStore';
import { CompanyFormScreen } from '../src/screens/admin/CompanyFormScreen';
import type { ReactTestRendererJSON } from 'react-test-renderer';
import { setDevicePrefs } from '../src/prefs/device';
import { darkTokens, lightTokens } from '../src/theme/tokens';
import { auditA11y } from './a11y/audit';
import { enterAfterVerify } from './enterAfterVerify';
import { collectColors, palette } from './palette';
import { type GuideCtx, coachTitle, guideSetup, guideWrap, newBusinessOwner } from './guide-helpers';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: () => true };
const mockBlur: (() => void)[] = [];
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({}),
  useNavigation: () => ({
    addListener: (e: string, cb: () => void) => {
      if (e === 'blur') mockBlur.push(cb);
      return () => undefined;
    },
    dispatch: jest.fn(),
  }),
}));
// Every mounted target reports a place on screen (no native layout in jest).
jest.mock('../src/onboarding/measure', () => ({
  measure: (_n: unknown, cb: (x: number, y: number, w: number, h: number) => void) => cb(20, 300, 372, 52),
}));

let ctx: GuideCtx;
const cards = GUIDES.company.cards;
const companies = () => api('/v1/companies', { schema: z.array(companySchema) });

async function nextUntilLast() {
  for (let i = 0; i < cards.length - 1; i++) await fireEvent.press(screen.getByRole('button', { name: 'Next' }));
}
async function fillCompany(code = 'AIP') {
  await fireEvent.changeText(screen.getByLabelText('Code'), code);
  await fireEvent.changeText(screen.getByLabelText('Company name'), 'Aarav Ispat Pvt Ltd');
}

beforeEach(async () => {
  jest.clearAllMocks();
  ctx = await guideSetup();
});
afterEach(() => ctx.client.clear());

describe('company guide', () => {
  it('opens on card 1 with the bar "1 of 7 · Add company"', async () => {
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    expect(await screen.findByText('Setup guide · 1 of 7 · Add company')).toBeOnTheScreen();
    expect(coachTitle()).toBe(cards[0]!.title);
  });

  it('typing through the cards and Save & continue creates the company and opens the plant guide', async () => {
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await fillCompany();
    await nextUntilLast();
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalled());
    const [aip] = await companies();
    expect(aip).toMatchObject({ code: 'AIP', name: 'Aarav Ispat Pvt Ltd' });
    expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/companies/plant', params: { companyId: aip!.id, guide: 'plant' } });
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(await screen.findByText('Company done. Next: Plant.')).toBeOnTheScreen();
  });

  it('a duplicate code jumps back to the code card with the field error shown', async () => {
    await newBusinessOwner(ctx);
    await api('/v1/companies', { method: 'POST', idempotent: true, body: { code: 'AIP', name: 'First', gstin: null, orderPrefix: 'SO-AIP' } });
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await fillCompany('AIP');
    await nextUntilLast();
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(coachTitle()).toBe(cards[0]!.title));
    expect(tourStore.getState().guide).toMatchObject({ step: 'company', index: 0 });
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('Exit guide keeps what was typed', async () => {
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await fillCompany();
    await fireEvent.press(screen.getByRole('button', { name: 'Exit guide' }));
    expect(screen.queryByTestId('coach-card')).toBeNull();
    expect(screen.getByLabelText('Code').props.value).toBe('AIP');
    expect(screen.getByLabelText('Company name').props.value).toBe('Aarav Ispat Pvt Ltd');
  });

  it('after Exit guide the form saves the plain way', async () => {
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await fillCompany();
    await fireEvent.press(screen.getByRole('button', { name: 'Exit guide' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add company' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });

  it('ignores guide on an edit route', async () => {
    await newBusinessOwner(ctx);
    const c = await api('/v1/companies', { method: 'POST', idempotent: true, body: { code: 'AIP', name: 'Aarav', gstin: null, orderPrefix: 'SO-AIP' }, schema: companySchema });
    await guideWrap(ctx, <CompanyFormScreen id={c.id} guide="company" />);
    expect(await screen.findByLabelText('Code')).toBeOnTheScreen();
    expect(screen.queryByText(/Setup guide/)).toBeNull();
    expect(tourStore.getState().guide).toBeNull();
  });

  it('ignores guide for city staff', async () => {
    const deviceId = await useSession.getState().ensureDeviceId();
    const mobile = '9100067890';
    await ctx.mock.transport.request({ method: 'POST', path: '/v1/auth/request-code', headers: {}, body: { mobile } });
    const res = await ctx.mock.transport.request({ method: 'POST', path: '/v1/auth/verify', headers: {}, body: { mobile, code: '123456', deviceId } });
    await enterAfterVerify(res.body);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    expect(await screen.findByLabelText('Code')).toBeOnTheScreen();
    expect(screen.queryByText(/Setup guide/)).toBeNull();
    expect(tourStore.getState().guide).toBeNull();
  });

  it('falls back to the plain form exit when setup cannot be read', async () => {
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await fillCompany();
    await nextUntilLast();
    ctx.failSetup = true;
    await fireEvent.press(screen.getByRole('button', { name: 'Save & continue' }));
    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(await screen.findByText('AIP added. Add its plants next.')).toBeOnTheScreen();
    expect((await companies()).map((c) => c.code)).toEqual(['AIP']);
  });

  it('ends the guide when another screen opens over the form (a notification link)', async () => {
    await newBusinessOwner(ctx);
    mockBlur.length = 0;
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await act(async () => mockBlur.forEach((cb) => cb()));
    expect(tourStore.getState().guide).toBeNull();
    expect(screen.queryByTestId('coach-card')).toBeNull();
  });

  it('ends the guide when the guided form unmounts', async () => {
    await newBusinessOwner(ctx);
    const r = await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    await act(async () => {
      r.rerender(<></>);
    });
    expect(tourStore.getState().guide).toBeNull();
  });
});

describe('guided company form: accessibility and theme', () => {
  it('passes the a11y audit (bar, Exit guide, coach card buttons, header)', async () => {
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    expect(auditA11y(screen.toJSON() as ReactTestRendererJSON)).toEqual([]);
  });

  it.each(['dark', 'light'] as const)('%s theme: only palette colours', async (scheme) => {
    await setDevicePrefs({ themeMode: scheme });
    await newBusinessOwner(ctx);
    await guideWrap(ctx, <CompanyFormScreen id="new" guide="company" />);
    await screen.findByText('Setup guide · 1 of 7 · Add company');
    const used = collectColors(screen.toJSON());
    const t = scheme === 'dark' ? darkTokens : lightTokens;
    expect(used.has(t.brt)).toBe(true);
    const allowed = palette(scheme);
    expect([...used].filter(([c]) => !allowed.has(c)).map(([c, where]) => `${c} (${where})`)).toEqual([]);
  });
});
