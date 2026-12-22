import React from 'react';

function inline(text) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    return <em key={index}>{part.slice(1, -1)}</em>;
  });
}

export function Markdown({ text }) {
  const blocks = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const code = [];
      const start = i;
      while (++i < lines.length && !lines[i].startsWith('```')) code.push(lines[i]);
      blocks.push(<pre key={start}><code>{code.join('\n')}</code></pre>);
    } else if (/^#{1,6} /.test(line)) {
      const space = line.indexOf(' ');
      const Heading = 'h' + space;
      blocks.push(<Heading key={i}>{inline(line.slice(space + 1))}</Heading>);
    } else if (/^[-*] /.test(line)) {
      const items = [];
      const start = i;
      do {
        items.push(<li key={i}>{inline(lines[i].slice(2))}</li>);
      } while (/^[-*] /.test(lines[++i] ?? ''));
      i--;
      blocks.push(<ul key={start}>{items}</ul>);
    } else if (line.startsWith('> ')) {
      blocks.push(<blockquote key={i}>{inline(line.slice(2))}</blockquote>);
    } else if (line.trim()) {
      blocks.push(<p key={i}>{inline(line)}</p>);
    }
  }
  return blocks;
}
