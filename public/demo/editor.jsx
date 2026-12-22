import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Markdown } from '../markdown';

function Demo() {
  const [text, setText] = useState('# Weekend plans\n\n- Pick a trail\n- Pack **water** and a map\n\n> Leave before noon.');
  return (
    <>
      <label htmlFor="draft">Markdown</label>
      <textarea id="draft" value={text} onChange={(event) => setText(event.target.value)} maxLength={10000} />
      <section aria-label="Markdown preview"><Markdown text={text} /></section>
    </>
  );
}

createRoot(document.getElementById('demo')).render(<Demo />);
