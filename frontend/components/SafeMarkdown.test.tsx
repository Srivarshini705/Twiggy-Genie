import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SafeMarkdown from './SafeMarkdown';

describe('SafeMarkdown', () => {
  it('renders Markdown formatting and skips raw HTML', () => {
    const markup = renderToStaticMarkup(
      <SafeMarkdown>{'**Bold text**\n\n<img src=x onerror=alert(1)>'}</SafeMarkdown>,
    );

    expect(markup).toContain('<strong>Bold text</strong>');
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('onerror');
  });
});
