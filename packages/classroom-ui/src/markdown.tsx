import type { ReactNode } from 'react';

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (link) {
        nodes.push(
          <a key={key++} href={link[2]} target="_blank" rel="noreferrer">
            {link[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function MarkdownDocument({
  text,
  className = 'document-body',
}: {
  text: string;
  className?: string;
}) {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trimStart().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre key={blocks.length} className="document-code">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    if (line.startsWith('### ')) {
      blocks.push(<h3 key={blocks.length}>{renderInline(line.slice(4))}</h3>);
    } else if (line.startsWith('## ')) {
      blocks.push(<h2 key={blocks.length}>{renderInline(line.slice(3))}</h2>);
    } else if (line.startsWith('# ')) {
      blocks.push(<h2 key={blocks.length}>{renderInline(line.slice(2))}</h2>);
    } else if (line.startsWith('> ')) {
      blocks.push(
        <blockquote key={blocks.length} className="document-quote">
          {renderInline(line.slice(2))}
        </blockquote>,
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      blocks.push(
        <p className="document-bullet" key={blocks.length}>
          {renderInline(line.slice(2))}
        </p>,
      );
    } else if (/^\d+\.\s+/.test(line)) {
      blocks.push(
        <p className="document-ordered" key={blocks.length}>
          {renderInline(line)}
        </p>,
      );
    } else {
      blocks.push(<p key={blocks.length}>{line ? renderInline(line) : '\u00a0'}</p>);
    }
    i++;
  }
  return <div className={className}>{blocks}</div>;
}
