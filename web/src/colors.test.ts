import { describe, expect, it } from 'vitest';

const sources = import.meta.glob<string>(['./**/*.{ts,tsx,css}', '!./colors.test.ts'], { query: '?raw', import: 'default', eager: true });

describe('colors', () => {
  // Colors come from the @dsaslate/ui tokens, so that a deployment's theme reaches every page.
  it('has no hard-coded color in the sources', () => {
    expect(sources['./styles.css']).toContain('@dsaslate/ui/theme.css');
    expect(Object.entries(sources).filter(([, text]) => /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgba?|hsla?|oklch)\(/i.test(text)).map(([file]) => file)).toEqual([]);
  });
});
