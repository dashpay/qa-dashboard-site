import { describe, expect, it } from 'vitest';
import { parseInline, parseProse, plainText, type Inline, type Part } from './prose';

const text = (part: Part) => part.lines.map(plainText);
const kinds = (nodes: Inline[]) => nodes.map((n) => n.kind);

describe('parseInline', () => {
  it('reads code and bold, and bold around code', () => {
    const nodes = parseInline('Tap **Withdraw** in `IdentityDetailScreen`, then **`ok`**.');
    expect(kinds(nodes)).toEqual(['text', 'strong', 'text', 'code', 'text', 'strong', 'text']);
    expect(nodes[5]).toEqual({ kind: 'strong', children: [{ kind: 'code', text: 'ok' }] });
  });

  it('reads italics and leaves a star between letters or digits alone', () => {
    expect(parseInline('*Not yet run.* 2*3 and a*b')).toEqual([
      { kind: 'em', children: [{ kind: 'text', text: 'Not yet run.' }] },
      { kind: 'text', text: ' 2*3 and a*b' },
    ]);
  });

  it('keeps a mark or a backtick that has no partner as text', () => {
    expect(plainText(parseInline('keeps **With'))).toBe('keeps **With');
    expect(plainText(parseInline('3 `ML_'))).toBe('3 `ML_');
    expect(plainText(parseInline('a ** b * c'))).toBe('a ** b * c');
  });

  it('never reads markup inside code', () => {
    expect(parseInline('`a **b** #7257 ID-01`', { tests: new Set(['ID-01']) })).toEqual([
      { kind: 'code', text: 'a **b** #7257 ID-01' },
    ]);
  });

  it('links a pull request number, written as text or as code', () => {
    expect(parseInline('guard `#7257`/#7258')).toEqual([
      { kind: 'text', text: 'guard ' },
      { kind: 'link', text: '#7257', url: 'https://github.com/dashpay/platform/issues/7257', code: true },
      { kind: 'text', text: '/' },
      { kind: 'link', text: '#7258', url: 'https://github.com/dashpay/platform/issues/7258', code: false },
    ]);
  });

  it('links a number of another repository, named or after "DET"', () => {
    const urls = (raw: string) =>
      parseInline(raw).flatMap((n) => (n.kind === 'link' ? [n.url] : []));
    expect(urls('`dash-evo-tool#1357` and dashpay/grovedb#412')).toEqual([
      'https://github.com/dashpay/dash-evo-tool/issues/1357',
      'https://github.com/dashpay/grovedb/issues/412',
    ]);
    expect(urls('with DET `#1357` guard')).toEqual(['https://github.com/dashpay/dash-evo-tool/issues/1357']);
    expect(urls('unknown-repo#1357')).toEqual([]);
  });

  it('does not link a key number, a short number or part of a word', () => {
    for (const raw of ['keys are #0 and #12', 'color a#1234', '&#8203;', 'see `#12`']) {
      expect(kinds(parseInline(raw))).not.toContain('link');
    }
  });

  it('links a web address without the full stop after it', () => {
    expect(parseInline('See https://example.org/a_b.')).toEqual([
      { kind: 'text', text: 'See ' },
      { kind: 'link', text: 'https://example.org/a_b', url: 'https://example.org/a_b', code: false },
      { kind: 'text', text: '.' },
    ]);
  });

  it('refers only to a test that exists and is not the one described', () => {
    const tests = new Set(['ID-04', 'ID-48', 'DC-11a']);
    const found = (raw: string) =>
      parseInline(raw, { tests, self: 'ID-48' }).flatMap((n) => (n.kind === 'test' ? [n.testId] : []));
    expect(found('`ID-04`, ID-04, `DC-11a`, `ID-48`, `PL-19`, SHA-384, ML-DSA-65')).toEqual([
      'ID-04',
      'ID-04',
      'DC-11a',
    ]);
    expect(found('mn-p2sh:ID-04-old')).toEqual([]);
  });

  it('leaves references as text when links are off', () => {
    expect(parseInline('**Send** `#7257` ID-04', { tests: new Set(['ID-04']), links: false })).toEqual([
      { kind: 'strong', children: [{ kind: 'text', text: 'Send' }] },
      { kind: 'text', text: ' ' },
      { kind: 'code', text: '#7257' },
      { kind: 'text', text: ' ID-04' },
    ]);
  });
});

describe('parseProse', () => {
  it('keeps a short description as one line', () => {
    const { sections, truncated } = parseProse('`TOK-02`, recipient = wallet B. Switch to B; verify it arrived.');
    expect(truncated).toBe(false);
    expect(sections).toHaveLength(1);
    expect(sections[0].steps).toEqual([]);
    expect(sections[0].lead.map(text)).toEqual([['TOK-02, recipient = wallet B. Switch to B; verify it arrived.']]);
  });

  it('splits at bold labels and turns numbered steps into a list', () => {
    const { sections } = parseProse(
      '`getIdentity`. **Prerequisites:** PV16; a P2SH owner. **Steps & pass:** (1) Query the keys. '
        + '(2) Withdraw (no `output_script`). (3) Track `Pooled` → `Complete`. **Gate:** testnet is at 15.',
    );
    expect(sections.map((s) => s.label)).toEqual([null, 'Prerequisites', 'Steps & pass', 'Gate']);
    expect(sections[1].lead.map(text)).toEqual([['PV16; a P2SH owner.']]);
    expect(sections[2].lead).toEqual([]);
    expect(sections[2].steps.map((step) => step.map(text))).toEqual([
      [['Query the keys.']],
      [['Withdraw (no output_script).']],
      [['Track Pooled → Complete.']],
    ]);
    expect(sections[3].lead.map(text)).toEqual([['testnet is at 15.']]);
  });

  it('puts a plain "Pass:" under its step', () => {
    const { sections } = parseProse(
      'Masternode (`masternodeDetail`). (1) On PV15: attempt it. Pass: **refused locally**; nothing spent. '
        + '(2) On PV16: repeat. Pass: it settles.',
    );
    const [only] = sections;
    expect(only.lead.map(text)).toEqual([['Masternode (masternodeDetail).']]);
    expect(only.steps.map((step) => step.map((p) => [p.label, ...text(p)]))).toEqual([
      [[null, 'On PV15: attempt it.'], ['Pass', 'refused locally; nothing spent.']],
      [[null, 'On PV16: repeat.'], ['Pass', 'it settles.']],
    ]);
  });

  it('reads plain labels at the start of a sentence only', () => {
    const { sections } = parseProse('`fetch`. Steps: fetch it. Pass: it is there. Fixture: an identity.');
    expect(sections[0].lead.map((p) => p.label)).toEqual([null, 'Steps', 'Pass', 'Fixture']);

    const mid = parseProse('The row reads Pass: yes, and in `Pass: no` too.');
    expect(mid.sections[0].lead.map((p) => p.label)).toEqual([null]);
  });

  it('does not take a number inside a sentence, or a list that does not count up, for steps', () => {
    for (const raw of ['Repeat (1) to (3) after a relaunch.', 'Code (2) then (1).', 'Only (1) here.']) {
      expect(parseProse(raw).sections[0].steps).toEqual([]);
    }
    const { sections } = parseProse('(1) One. (2) Two; repeat (1) once. (3) Three.');
    expect(sections[0].steps.map((s) => s.map(text))).toEqual([
      [['One.']],
      [['Two; repeat (1) once.']],
      [['Three.']],
    ]);
  });

  it('keeps a bold control name inline and takes only a bold ending in a colon as a label', () => {
    const { sections } = parseProse('Tap **Send**, then **Done**. **Pass (refused):** nothing is sent.');
    expect(sections.map((s) => s.label)).toEqual([null, 'Pass (refused)']);
    expect(kinds(sections[0].lead[0].lines[0])).toEqual(['text', 'strong', 'text', 'strong', 'text']);
  });

  it('shows a long part one sentence per line, not splitting inside brackets, quotes or code', () => {
    const long = `${'Open the screen and wait for the sync to end, which takes a while on a new wallet. '.repeat(3)}`
      + 'It reads "Sent. Check later." (see e.g. the note. It is long) and `a. B` stays. Then stop.';
    const [part] = parseProse(long).sections[0].lead;
    expect(text(part)).toEqual([
      'Open the screen and wait for the sync to end, which takes a while on a new wallet.',
      'Open the screen and wait for the sync to end, which takes a while on a new wallet.',
      'Open the screen and wait for the sync to end, which takes a while on a new wallet.',
      'It reads "Sent. Check later." (see e.g. the note. It is long) and a. B stays.',
      'Then stop.',
    ]);
  });

  it('says when the stored text was cut at the contract limit', () => {
    expect(parseProse(`${'a'.repeat(2047)}…`).truncated).toBe(true);
    expect(parseProse('and so on…').truncated).toBe(false);
  });

  it('loses no text', () => {
    const raw = 'A `b` **C:** (1) d. Pass: e (2) f **g** *h* `#7257` ID-04 ** i `j';
    const { sections } = parseProse(raw, { tests: new Set(['ID-04']) });
    const out = sections
      .map((s) => {
        const part = (p: Part) => (p.label ? `${p.label}:` : '') + p.lines.map(plainText).join('');
        return (s.label ? `${s.label}:` : '') + s.lead.map(part).join('')
          + s.steps.map((step, i) => `(${i + 1})${step.map(part).join('')}`).join('');
      })
      .join('');
    const squash = (s: string) => s.replace(/[`*\s]/g, '');
    expect(squash(out)).toBe(squash(raw));
  });
});
