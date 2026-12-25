// Structure for the text of a test case and of a run's notes.
//
// A test's description is the last cell of its row in a TEST_PLAN.md table, so
// it reaches the dashboard as one line of Markdown: `code`, **bold**, bold
// labels ("**Prerequisites:**"), plain labels ("Pass:"), steps numbered inline
// as "(1) ... (2) ...", and references to pull requests and to other tests.
// This module turns that line into sections, steps and inline nodes. It never
// drops text: what it cannot place stays where it was, as written.

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'em'; children: Inline[] }
  /** A pull request, an issue or a web address. */
  | { kind: 'link'; text: string; url: string; code: boolean }
  /** Another test of the same app. */
  | { kind: 'test'; testId: string; code: boolean };

/** Text under one label, as one line per sentence when it is long. */
export interface Part {
  label: string | null;
  lines: Inline[][];
}

export interface Section {
  label: string | null;
  /** What precedes the numbered steps, or all of it when there are none. */
  lead: Part[];
  steps: Part[][];
}

export interface Prose {
  sections: Section[];
  /** The text was cut at the contract's length limit when it was stored. */
  truncated: boolean;
}

export interface InlineOptions {
  /** Ids of the tests a reference may open. */
  tests?: { has(testId: string): boolean };
  /** The test being described: a reference to itself is left as text. */
  self?: string;
  /** False: only code and emphasis, for text shown inside another control. */
  links?: boolean;
}

/** `description` is at most this long on chain; the seeder ends a cut one with "…". */
const STORED_LIMIT = 2048;

/** Plain labels that start a part. A bold label needs no list: its colon marks it. */
const PLAIN_LABELS = [
  'Steps & pass',
  'Protocol coverage',
  'Rust coverage',
  'Unit coverage',
  'Unit tests',
  'Prerequisites',
  'Preconditions',
  'Precondition',
  'Fixtures',
  'Fixture',
  'Expected',
  'Expect',
  'Verify',
  'Steps',
  'Tests',
  'Specs',
  'Spec',
  'Pass',
  'Fail',
  'Gate',
];
const PLAIN_LABEL_RE = new RegExp(
  `(^\\s*|[.;)"”]\\s+)(${PLAIN_LABELS.map((l) => l.replace('&', '\\&')).join('|')}):(?=\\s|$)`,
  'g',
);

const MAX_BOLD_LABEL = 64;
/** A part longer than this is shown one sentence per line. */
const LONG_PART = 280;

const GITHUB = 'https://github.com/dashpay';
const REPOSITORIES = new Set([
  'platform',
  'dash-evo-tool',
  'rust-dashcore',
  'grovedb',
  'tenderdash',
  'dips',
  'dash',
]);
const TEST_ID_RE = /^[A-Z][A-Z0-9]*-\d+[a-z]?$/;
const ISSUE_RE = /^(?:(?:dashpay\/)?([a-z][a-z0-9-]*))?#(\d{3,6})$/;
// A web address, an issue reference, or something shaped like a test id.
const REFERENCE_RE =
  /https?:\/\/[^\s<>()[\]"'`]+|(?:(?:dashpay\/)?[a-z][a-z0-9-]*)?#\d{3,6}\b|\b[A-Z][A-Z0-9]*-\d+[a-z]?\b/g;

const isWordChar = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

// --- Inline -----------------------------------------------------------------

type Token =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'mark'; mark: '**' | '*'; canOpen: boolean; canClose: boolean };

/** Split at backticks. One with no partner stays in the text. */
function splitCode(raw: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < raw.length) {
    const open = raw.indexOf('`', i);
    const close = open === -1 ? -1 : raw.indexOf('`', open + 1);
    if (close === -1) break;
    if (open > i) out.push({ t: 'text', text: raw.slice(i, open) });
    if (close === open + 1) out.push({ t: 'text', text: '``' });
    else out.push({ t: 'code', text: raw.slice(open + 1, close) });
    i = close + 1;
  }
  if (i < raw.length) out.push({ t: 'text', text: raw.slice(i) });
  return out;
}

/** Find the `**` and `*` that can open or close emphasis. */
function splitMarks(tokens: Token[]): Token[] {
  const out: Token[] = [];
  tokens.forEach((token, index) => {
    if (token.t !== 'text') {
      out.push(token);
      return;
    }
    const { text } = token;
    // Code next to a mark counts as a letter: "**`x`**" is bold code.
    const before = index > 0 && tokens[index - 1].t === 'code' ? 'x' : undefined;
    const after = index + 1 < tokens.length && tokens[index + 1].t === 'code' ? 'x' : undefined;
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      if (text[i] !== '*') continue;
      const mark = text[i + 1] === '*' ? '**' : '*';
      const prev = i > 0 ? text[i - 1] : before;
      const next = i + mark.length < text.length ? text[i + mark.length] : after;
      let canOpen = !isSpace(next);
      let canClose = !isSpace(prev);
      if (mark === '*') {
        // A lone star between letters or digits is a product or a wildcard.
        canOpen = canOpen && !isWordChar(prev);
        canClose = canClose && !isWordChar(next);
      }
      if (i > start) out.push({ t: 'text', text: text.slice(start, i) });
      out.push({ t: 'mark', mark, canOpen, canClose });
      i += mark.length - 1;
      start = i + 1;
    }
    if (start < text.length) out.push({ t: 'text', text: text.slice(start) });
  });
  return out;
}

function pushText(into: Inline[], text: string) {
  const last = into[into.length - 1];
  if (last?.kind === 'text') last.text += text;
  else if (text) into.push({ kind: 'text', text });
}

/** Pair the marks. A mark with no partner is put back as the text it was. */
function pairMarks(tokens: Token[]): Inline[] {
  const root: Inline[] = [];
  const frames: { mark: '**' | '*'; children: Inline[] }[] = [];
  const current = () => (frames.length ? frames[frames.length - 1].children : root);

  for (const token of tokens) {
    if (token.t === 'text') pushText(current(), token.text);
    else if (token.t === 'code') current().push({ kind: 'code', text: token.text });
    else {
      const top = frames[frames.length - 1];
      if (top?.mark === token.mark && token.canClose && top.children.length > 0) {
        frames.pop();
        current().push({ kind: token.mark === '**' ? 'strong' : 'em', children: top.children });
      } else if (token.canOpen && !frames.some((f) => f.mark === token.mark)) {
        frames.push({ mark: token.mark, children: [] });
      } else {
        pushText(current(), token.mark);
      }
    }
  }
  while (frames.length) {
    const open = frames.pop()!;
    const parent = current();
    pushText(parent, open.mark);
    for (const child of open.children) {
      if (child.kind === 'text') pushText(parent, child.text);
      else parent.push(child);
    }
  }
  return root;
}

function issueLink(reference: string, textBefore: string): { url: string } | null {
  const m = ISSUE_RE.exec(reference);
  if (!m) return null;
  let repository = m[1];
  if (repository === undefined) {
    // "DET #1357" is the Dash Evo Tool's own number; a bare one is Platform's.
    repository = /\bDET\s*$/.test(textBefore) ? 'dash-evo-tool' : 'platform';
  } else if (!REPOSITORIES.has(repository)) {
    return null;
  }
  return { url: `${GITHUB}/${repository}/issues/${m[2]}` };
}

function isOpenableTest(testId: string, options: InlineOptions): boolean {
  return testId !== options.self && options.tests?.has(testId) === true;
}

function linkText(text: string, options: InlineOptions): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(REFERENCE_RE)) {
    let found = m[0];
    const at = m.index;
    let node: Inline | null = null;
    if (found.startsWith('http')) {
      found = found.replace(/[.,;:!?]+$/, '');
      node = { kind: 'link', text: found, url: found, code: false };
    } else if (found.includes('#')) {
      // "&#8203;" and "a#1234" are not references.
      const bare = found.startsWith('#');
      const prev = text[at - 1];
      const link = bare && (isWordChar(prev) || prev === '&' || prev === '#')
        ? null
        : issueLink(found, text.slice(0, at));
      if (link) node = { kind: 'link', text: found, url: link.url, code: false };
    } else if (text[at - 1] !== '-' && text[at + found.length] !== '-' && isOpenableTest(found, options)) {
      node = { kind: 'test', testId: found, code: false };
    }
    if (!node) continue;
    pushText(out, text.slice(last, at));
    out.push(node);
    last = at + found.length;
  }
  pushText(out, text.slice(last));
  return out;
}

function linkNodes(nodes: Inline[], options: InlineOptions): Inline[] {
  const out: Inline[] = [];
  nodes.forEach((node, index) => {
    if (node.kind === 'text') {
      for (const part of linkText(node.text, options)) {
        if (part.kind === 'text') pushText(out, part.text);
        else out.push(part);
      }
    } else if (node.kind === 'code') {
      const previous = nodes[index - 1];
      const link = issueLink(node.text, previous?.kind === 'text' ? previous.text : '');
      if (link) out.push({ kind: 'link', text: node.text, url: link.url, code: true });
      else if (TEST_ID_RE.test(node.text) && isOpenableTest(node.text, options)) {
        out.push({ kind: 'test', testId: node.text, code: true });
      } else out.push(node);
    } else if (node.kind === 'strong' || node.kind === 'em') {
      out.push({ kind: node.kind, children: linkNodes(node.children, options) });
    } else out.push(node);
  });
  return out;
}

/** One run of text as inline nodes: code, emphasis and, unless turned off, links. */
export function parseInline(raw: string, options: InlineOptions = {}): Inline[] {
  const nodes = pairMarks(splitMarks(splitCode(raw)));
  return options.links === false ? nodes : linkNodes(nodes, options);
}

/** The text of some nodes without its markup. */
export function plainText(nodes: Inline[]): string {
  return nodes
    .map((node) => {
      switch (node.kind) {
        case 'text':
        case 'code':
        case 'link':
          return node.text;
        case 'test':
          return node.testId;
        default:
          return plainText(node.children);
      }
    })
    .join('');
}

// --- Structure --------------------------------------------------------------

/** A place between characters of the top-level nodes. */
interface Position {
  node: number;
  offset: number;
}

function slice(nodes: Inline[], from: Position, to: Position): Inline[] {
  const out: Inline[] = [];
  for (let i = from.node; i <= to.node && i < nodes.length; i += 1) {
    const node = nodes[i];
    const start = i === from.node ? from.offset : 0;
    if (node.kind !== 'text') {
      if (start === 0 && i < to.node) out.push(node);
      continue;
    }
    const end = i === to.node ? to.offset : node.text.length;
    if (end > start) out.push({ kind: 'text', text: node.text.slice(start, end) });
  }
  return out;
}

const startOf: Position = { node: 0, offset: 0 };
const endOf = (nodes: Inline[]): Position => ({ node: nodes.length, offset: 0 });

function trimmed(nodes: Inline[]): Inline[] {
  const out = nodes.map((n) => (n.kind === 'text' ? { ...n } : n));
  const first = out[0];
  if (first?.kind === 'text') first.text = first.text.trimStart();
  const last = out[out.length - 1];
  if (last?.kind === 'text') last.text = last.text.trimEnd();
  return out.filter((n) => n.kind !== 'text' || n.text !== '');
}

/** A bold run that ends in a colon names what follows it. */
function boldLabel(node: Inline): string | null {
  if (node.kind !== 'strong') return null;
  const text = plainText(node.children).trim();
  if (!text.endsWith(':') || text.length > MAX_BOLD_LABEL) return null;
  return text.slice(0, -1).trim() || null;
}

interface StepMark {
  number: number;
  start: Position;
  end: Position;
}

/**
 * The marks "(1)", "(2)", ... that number steps, in order. A number in the
 * middle of a sentence ("repeat (1) to (3)") follows a letter and is not one.
 */
function stepMarks(nodes: Inline[]): StepMark[] {
  const marks: StepMark[] = [];
  nodes.forEach((node, index) => {
    if (node.kind !== 'text') return;
    for (const m of node.text.matchAll(/\((\d{1,2})\)(?=\s|$)/g)) {
      const before = node.text.slice(0, m.index).trimEnd();
      const startsSentence = before === '' ? true : !isWordChar(before[before.length - 1]);
      if (!startsSentence) continue;
      if (Number(m[1]) !== marks.length + 1) continue;
      marks.push({
        number: marks.length + 1,
        start: { node: index, offset: m.index },
        end: { node: index, offset: m.index + m[0].length },
      });
    }
  });
  return marks.length >= 2 ? marks : [];
}

/** Sentence ends at the top level, outside brackets and quotation marks. */
function sentenceEnds(nodes: Inline[]): Position[] {
  const ends: Position[] = [];
  let depth = 0;
  let quoted = false;
  nodes.forEach((node, index) => {
    if (node.kind !== 'text') return;
    const { text } = node;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (c === '(') depth += 1;
      else if (c === ')') depth = Math.max(0, depth - 1);
      else if (c === '"') quoted = !quoted;
      else if (c === '“') quoted = true;
      else if (c === '”') quoted = false;
      else if (c === '.' && depth === 0 && !quoted && /\s/.test(text[i + 1] ?? '')) {
        if (/(?:\b(?:e\.g|i\.e|etc|vs|approx|cf|incl)|\b[A-Z])$/.test(text.slice(0, i))) continue;
        const rest = text.slice(i + 1).trimStart();
        const next = nodes[index + 1];
        const startsSentence = rest === ''
          ? next !== undefined && next.kind !== 'text'
          : /^[\p{Lu}"“(]/u.test(rest);
        if (startsSentence) ends.push({ node: index, offset: i + 1 });
      }
    }
  });
  return ends;
}

function lines(nodes: Inline[]): Inline[][] {
  const content = trimmed(nodes);
  if (content.length === 0) return [];
  if (plainText(content).length <= LONG_PART) return [content];
  const out: Inline[][] = [];
  let from = startOf;
  for (const end of [...sentenceEnds(content), endOf(content)]) {
    const line = trimmed(slice(content, from, end));
    if (line.length) out.push(line);
    from = end;
  }
  return out;
}

/** Split at the plain labels ("Pass:"), which start a sentence. */
function parts(nodes: Inline[]): Part[] {
  const cuts: { label: string; start: Position; end: Position }[] = [];
  nodes.forEach((node, index) => {
    if (node.kind !== 'text') return;
    for (const m of node.text.matchAll(PLAIN_LABEL_RE)) {
      const labelAt = m.index + m[1].length;
      cuts.push({
        label: m[2],
        start: { node: index, offset: labelAt },
        end: { node: index, offset: labelAt + m[2].length + 1 },
      });
    }
  });

  const out: Part[] = [];
  const first = lines(slice(nodes, startOf, cuts[0]?.start ?? endOf(nodes)));
  if (first.length) out.push({ label: null, lines: first });
  cuts.forEach((cut, i) => {
    out.push({ label: cut.label, lines: lines(slice(nodes, cut.end, cuts[i + 1]?.start ?? endOf(nodes))) });
  });
  return out;
}

function section(label: string | null, nodes: Inline[]): Section {
  const marks = stepMarks(nodes);
  if (marks.length === 0) return { label, lead: parts(nodes), steps: [] };
  return {
    label,
    lead: parts(slice(nodes, startOf, marks[0].start)),
    steps: marks.map((mark, i) => parts(slice(nodes, mark.end, marks[i + 1]?.start ?? endOf(nodes)))),
  };
}

/** A test's description as sections, steps and inline nodes. */
export function parseProse(raw: string, options: InlineOptions = {}): Prose {
  const nodes = parseInline(raw.trim(), options);
  const sections: Section[] = [];
  let label: string | null = null;
  let from = 0;
  const close = (to: number) => {
    const made = section(label, nodes.slice(from, to));
    if (made.label !== null || made.lead.length > 0 || made.steps.length > 0) sections.push(made);
  };
  nodes.forEach((node, index) => {
    const found = boldLabel(node);
    if (found === null) return;
    close(index);
    label = found;
    from = index + 1;
  });
  close(nodes.length);

  const text = raw.trimEnd();
  return { sections, truncated: text.length >= STORED_LIMIT - 1 && text.endsWith('…') };
}
