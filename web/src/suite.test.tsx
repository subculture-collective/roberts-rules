import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { AppHeader, readSuiteConfig } from './suite';

describe('suite configuration', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('defaults to a neutral Slate header with the four suite apps', () => {
    expect(readSuiteConfig({})).toMatchObject({ organizationName: 'Slate', theme: undefined });
    expect(readSuiteConfig({}).apps.map((app) => app.label)).toEqual(['Directory', 'Forum', 'Chat', 'Meetings']);
  });

  it('treats the empty defaults of the image build as unset', () => {
    expect(readSuiteConfig({ VITE_SUITE_ORG_NAME: '', VITE_SUITE_THEME: '', VITE_SUITE_APPS: '' })).toEqual(readSuiteConfig({}));
  });

  it('reads the organization name, app links and theme from the environment', () => {
    const config = readSuiteConfig({ VITE_SUITE_ORG_NAME: ' Metro DSA ', VITE_SUITE_THEME: 'dsa', VITE_SUITE_APPS: '[{"id":"directory","label":"Directory","href":"https://dir.example/"}]' });
    expect(config).toEqual({ organizationName: 'Metro DSA', theme: 'dsa', apps: [{ id: 'directory', label: 'Directory', href: 'https://dir.example/' }] });
  });

  it('rejects malformed app configuration', () => {
    expect(() => readSuiteConfig({ VITE_SUITE_APPS: '[{"id":"x"}]' })).toThrow('VITE_SUITE_APPS');
  });

  it('renders the header with Meetings as the current app', () => {
    vi.stubEnv('VITE_SUITE_ORG_NAME', 'Metro DSA');
    const html = renderToStaticMarkup(<AppHeader/>);
    expect(html).toContain('Metro DSA');
    expect(html).toMatch(/aria-current="page">Meetings</);
  });

  it.each(['', '/minutes'])('puts the header on a meeting page%s without anything about the meeting', (page) => {
    const meetingId = '11111111-1111-4111-8111-111111111111';
    const header = renderToStaticMarkup(<App pathname={`/meetings/${meetingId}${page}`} linkToken="personal-link-token"/>).match(/<header class="dsa-suite-header">.*?<\/header>/)?.[0];
    expect(header).toContain('href="/meetings"');
    expect(header).not.toContain(meetingId);
    expect(header).not.toContain('personal-link-token');
    expect(header).not.toContain('dsa-suite-header__handle');
  });
});
