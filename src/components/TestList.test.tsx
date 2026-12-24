import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TestCaseView } from '../data/compute';
import { testKey } from '../data/sessions';
import { TestList } from './TestList';

const view = (app: string): TestCaseView => ({
  testCase: {
    documentId: app,
    testId: 'DC-11d',
    title: `title of ${app}`,
    tier: null,
    layer: null,
    category: null,
    tags: [],
    implStatus: 'unknown',
    app,
    raw: {},
  },
  latestRun: null,
  latestResult: 'unknown',
  runCount: 0,
  history: [],
});

function rows(apps: string[], pending: string[], selected: string | null) {
  const html = renderToStaticMarkup(
    <TestList
      views={apps.map(view)}
      selectedKey={selected}
      onSelect={() => {}}
      onRefreshTest={() => {}}
      pendingKeys={new Set(pending)}
      claims={new Map()}
      identityOf={(id) => id}
    />,
  );
  return html.split('<tbody>')[1].split('<tr').slice(1);
}

describe('TestList with a test id shared by two apps', () => {
  const a = testKey('AppA', 'DC-11d');

  it('spins and disables only the row being refreshed', () => {
    const [first, second] = rows(['AppA', 'AppB'], [a], null);
    expect(first).toContain('spinning');
    expect(second).not.toContain('spinning');
    expect(second).not.toContain('disabled');
  });

  it('leaves the other app free while that refresh is still pending', () => {
    const [only] = rows(['AppB'], [a], null);
    expect(only).not.toContain('disabled');
  });

  it('highlights only the selected app\'s row', () => {
    const [first, second] = rows(['AppA', 'AppB'], [], a);
    expect(first).toContain('selected');
    expect(second).not.toContain('selected');
  });
});
