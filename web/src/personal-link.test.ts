import { describe, expect, it, vi } from 'vitest';
import { takeLinkToken } from './personal-link';

const open = (hash: string) => {
  const location = { pathname: '/meetings/m', search: '', hash };
  // As in a browser, the location follows the history.
  const history = { replaceState: vi.fn((_data: unknown, _title: string, url?: string | URL | null) => { location.hash = new URL(String(url), 'http://localhost').hash; }) };
  return { history, token: takeLinkToken({ location, history }) };
};

describe('takeLinkToken', () => {
  it('takes the token and removes it from the address bar', () => {
    const { token, history } = open('#token=single-use');
    expect(token).toBe('single-use');
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/meetings/m');
  });

  it('leaves other addresses alone', () => {
    for (const hash of ['', '#agenda']) {
      const { token, history } = open(hash);
      expect(token).toBeUndefined();
      expect(history.replaceState).not.toHaveBeenCalled();
    }
  });
});
