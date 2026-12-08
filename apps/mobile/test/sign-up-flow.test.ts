import { SIGN_UP_START, detailsProblem, signUpBack, signUpStepNumber, type SignUpState } from '../src/screens/account/signUpFlow';

const at = (step: SignUpState['step']): SignUpState => ({ ...SIGN_UP_START, step, personName: 'Meera Kumar', tenantName: 'Kumar Steels', mobile: '9900000077' });

describe('sign-up step machine', () => {
  it('back walks the steps and keeps values', () => {
    expect(signUpBack(at('verify'))).toEqual(at('mobile'));
    expect(signUpBack(at('mobile'))).toEqual(at('details'));
    expect(signUpBack(at('details'))).toEqual(at('welcome'));
  });
  it('welcome back leaves the flow', () => expect(signUpBack(SIGN_UP_START)).toBe('leave'));
  it('created and existing have no back', () => {
    expect(signUpBack(at('created'))).toEqual(at('created'));
    expect(signUpBack(at('existing'))).toEqual(at('existing'));
  });
  it('step numbers', () => {
    expect(['welcome', 'details', 'mobile', 'verify', 'created', 'existing'].map((s) => signUpStepNumber(s as SignUpState['step']))).toEqual([
      null, 1, 2, 3, null, null,
    ]);
  });
  it('details problems, first field first', () => {
    expect(detailsProblem({ ...at('details'), personName: ' ' })).toEqual({ field: 'personName', message: 'Use 2 to 60 characters.' });
    expect(detailsProblem({ ...at('details'), tenantName: 'K' })).toEqual({ field: 'tenantName', message: 'Use 2 to 60 characters.' });
    expect(detailsProblem(at('details'))).toBeNull();
  });
});
