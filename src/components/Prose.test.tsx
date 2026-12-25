import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Description, InlineText } from './Prose';

const tests = new Map([
  ['RNID-04', 'Load a masternode'],
  ['MNP2SH-11', 'Owner-withdrawal destination guard'],
]);

describe('Description', () => {
  const html = renderToStaticMarkup(
    <Description
      text={'Masternode (`masternodeDetail`, `RNID-04` fixture). (1) On PV15 (guard `#7257`): attempt it. '
        + 'Pass: **refused locally**. (2) On PV16: repeat `MNP2SH-11`. Pass: it settles.'}
      tests={tests}
      self="MNP2SH-11"
      onOpenTest={() => {}}
    />,
  );

  it('renders the numbered steps as a list with the outcome under each', () => {
    expect(html.match(/<li>/g)).toHaveLength(2);
    expect(html).toContain('<span class="prose-tag pass">Pass</span>');
    expect(html).toContain('<strong>refused locally</strong>');
    expect(html).not.toContain('(1)');
  });

  it('opens another test from its id and leaves the described test as code', () => {
    expect(html).toContain('<button type="button" class="test-ref" title="Load a masternode">RNID-04</button>');
    expect(html).toContain('<code>MNP2SH-11</code>');
  });

  it('links a pull request in a new tab', () => {
    expect(html).toContain(
      '<a href="https://github.com/dashpay/platform/issues/7257" target="_blank" rel="noreferrer noopener"><code>#7257</code></a>',
    );
  });

  it('escapes what looks like HTML in the plan text', () => {
    const out = renderToStaticMarkup(<Description text="Type <amount> & `<hex>` <img src=x onerror=alert(1)>" />);
    expect(out).toContain('&lt;amount&gt;');
    expect(out).toContain('<code>&lt;hex&gt;</code>');
    expect(out).not.toContain('<img');
  });
});

describe('InlineText', () => {
  it('renders a title with code and no link when plain', () => {
    const out = renderToStaticMarkup(<InlineText text="Create an `indexOnly` document (#7257)" plain />);
    expect(out).toBe('Create an <code>indexOnly</code> document (#7257)');
  });
});
