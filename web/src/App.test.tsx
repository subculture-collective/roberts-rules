import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import App from './App';

describe('App', () => {
  it('says what the site is for and what it is not', () => {
    const html = renderToString(<App pathname="/"/>);
    expect(html).toContain('Going to a meeting?');
    expect(html).toContain('not binding and not secret');
  });

  it('rejects an incomplete meeting link', () => {
    expect(renderToString(<App pathname="/meetings/not-a-uuid"/>)).toContain('This meeting link is not complete');
  });
});
