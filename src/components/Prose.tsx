import { Fragment, useMemo } from 'react';
import { parseInline, parseProse, type Inline, type Part } from '../prose';

interface References {
  /** Titles of the shown app's tests, by test id: a reference to one opens it. */
  tests?: ReadonlyMap<string, string>;
  /** The test being described. */
  self?: string;
  onOpenTest?: (testId: string) => void;
}

function Nodes({ nodes, tests, onOpenTest }: { nodes: Inline[] } & References) {
  return (
    <>
      {nodes.map((node, i) => {
        switch (node.kind) {
          case 'text':
            return <Fragment key={i}>{node.text}</Fragment>;
          case 'code':
            return <code key={i}>{node.text}</code>;
          case 'strong':
            return (
              <strong key={i}>
                <Nodes nodes={node.children} tests={tests} onOpenTest={onOpenTest} />
              </strong>
            );
          case 'em':
            return (
              <em key={i}>
                <Nodes nodes={node.children} tests={tests} onOpenTest={onOpenTest} />
              </em>
            );
          case 'link':
            return (
              <a key={i} href={node.url} target="_blank" rel="noreferrer noopener">
                {node.code ? <code>{node.text}</code> : node.text}
              </a>
            );
          case 'test':
            return onOpenTest ? (
              <button
                key={i}
                type="button"
                className="test-ref"
                title={tests?.get(node.testId)}
                onClick={() => onOpenTest(node.testId)}
              >
                {node.testId}
              </button>
            ) : (
              <code key={i}>{node.testId}</code>
            );
        }
      })}
    </>
  );
}

/** Text with `code` and emphasis, and with links unless `plain`. */
export function InlineText({
  text,
  plain,
  ...references
}: { text: string; plain?: boolean } & References) {
  const { tests, self } = references;
  const nodes = useMemo(
    () => parseInline(text, plain ? { links: false } : { tests, self }),
    [text, plain, tests, self],
  );
  return <Nodes nodes={nodes} {...references} />;
}

const tone = (label: string) => (/^pass\b/i.test(label) ? ' pass' : /^fail\b/i.test(label) ? ' fail' : '');

function Lines({ part, references }: { part: Part; references: References }) {
  return (
    <>
      {part.lines.map((line, i) => (
        <p key={i} className="prose-line">
          <Nodes nodes={line} {...references} />
        </p>
      ))}
    </>
  );
}

/** A test's description: its labelled sections, with numbered steps as a list. */
export function Description({ text, ...references }: { text: string } & References) {
  const { tests, self } = references;
  const prose = useMemo(() => parseProse(text, { tests, self }), [text, tests, self]);

  return (
    <div className="prose">
      {prose.sections.map((section, s) => (
        <section key={s} className="prose-section">
          {section.label && <h4 className={`prose-heading${tone(section.label)}`}>{section.label}</h4>}
          {section.lead.map((part, p) => (
            <Fragment key={p}>
              {part.label && <h4 className={`prose-heading${tone(part.label)}`}>{part.label}</h4>}
              <Lines part={part} references={references} />
            </Fragment>
          ))}
          {section.steps.length > 0 && (
            <ol className="prose-steps">
              {section.steps.map((step, n) => (
                <li key={n}>
                  {step.map((part, p) =>
                    part.label ? (
                      <div key={p} className="prose-outcome">
                        <span className={`prose-tag${tone(part.label)}`}>{part.label}</span>
                        <div>
                          <Lines part={part} references={references} />
                        </div>
                      </div>
                    ) : (
                      <Lines key={p} part={part} references={references} />
                    ),
                  )}
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
      {prose.truncated && (
        <p className="prose-note muted">
          The contract stores at most 2,048 characters of a description, so this one stops short.
          The app's test plan has the rest.
        </p>
      )}
    </div>
  );
}
