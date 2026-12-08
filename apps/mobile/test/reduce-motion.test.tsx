// useReduceMotion remembers the phone's setting for components that mount later.
import { act, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Text } from 'react-native';
import { useReduceMotion } from '../src/a11y/useReduceMotion';

function Probe({ id }: { id: string }) {
  const reduce = useReduceMotion();
  return <Text testID={id}>{String(reduce)}</Text>;
}

it('a component mounting after the setting was read starts from it (no first-frame animation)', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  const first = await render(<Probe id="a" />);
  await act(async () => undefined);
  expect(screen.getByTestId('a').props.children).toBe('true');
  await first.unmount();
  // A promise that never settles: the only source is what the hook remembered.
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(new Promise(() => undefined));
  await render(<Probe id="b" />);
  expect(screen.getByTestId('b').props.children).toBe('true');
});
