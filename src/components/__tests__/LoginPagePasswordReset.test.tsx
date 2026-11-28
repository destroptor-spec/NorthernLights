import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LoginPage } from '../LoginPage';

/**
 * After an admin resets a password, the sign-in with the given password is
 * answered with 'password_change_required', and finishes with a new one.
 */

jest.mock('../SoftAurora', () => () => null);
jest.mock('../../hooks/useAuthConfig', () => ({
  useAuthConfig: () => ({ turnstileEnabled: false, turnstileSiteKey: '', loading: false }),
}));

async function signInWithGivenPassword(onLogin: jest.Mock) {
  render(<LoginPage onLogin={onLogin} />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'bo' } });
  fireEvent.click(screen.getByRole('button', { name: /continue/i }));
  fireEvent.change(document.getElementById('login-password')!, { target: { value: 'k7mq-x3vd-ph9t-c2wn' } });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
  await screen.findByLabelText('New password');
}

const finish = () => screen.getByRole('button', { name: /set password and sign in/i }) as HTMLButtonElement;

test('a reset password leads to choosing a new one, sent along with it', async () => {
  const onLogin = jest.fn()
    .mockResolvedValueOnce({ success: false, error: 'Your password was reset.', code: 'password_change_required' })
    .mockResolvedValueOnce({ success: true });
  await signInWithGivenPassword(onLogin);
  expect(screen.queryByRole('alert')).toBeNull();

  fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'my-own-new-password' } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'my-own-new-password' } });
  fireEvent.click(finish());

  await waitFor(() => expect(onLogin).toHaveBeenLastCalledWith('bo', 'k7mq-x3vd-ph9t-c2wn', true, undefined, 'my-own-new-password'));
});

test('the new passwords are checked before anything is sent', async () => {
  const onLogin = jest.fn().mockResolvedValue({ success: false, error: 'reset', code: 'password_change_required' });
  await signInWithGivenPassword(onLogin);

  fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'short' } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'short' } });
  fireEvent.click(finish());
  expect((await screen.findByRole('alert')).textContent).toMatch(/at least 12 characters/);

  fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'my-own-new-password' } });
  fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'my-own-new-passwordX' } });
  fireEvent.click(finish());
  expect((await screen.findByRole('alert')).textContent).toMatch(/don't match/);

  expect(onLogin).toHaveBeenCalledTimes(1);
});
