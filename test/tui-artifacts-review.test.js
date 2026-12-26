import test from 'node:test';
import assert from 'node:assert/strict';
import { formatArtifactReviewMessage } from '../src/routes/tui.js';
import { renderMarkdownBlocks, renderMarkdownHtml } from '../src/client/markdown.js';

test('formatArtifactReviewMessage formats approve, reject, and per-line comments', () => {
  assert.equal(
    formatArtifactReviewMessage({ title: 'plan.md', action: 'approve' }),
    'Approved artifact "plan.md".'
  );

  const rejected = formatArtifactReviewMessage({
    title: 'plan.md',
    action: 'reject',
    comments: [{ line: 12, quote: 'Use regex', text: 'Switch to cell grid instead.' }]
  });
  assert.match(rejected, /^Rejected artifact "plan\.md"\./);
  assert.match(rejected, /- Line 12 \("Use regex"\): Switch to cell grid instead\./);

  const commented = formatArtifactReviewMessage({
    title: 'notes.md',
    action: 'comment',
    comments: [{ line: 3, quote: '', text: 'Clarify this step.' }]
  });
  assert.match(commented, /^Comments on artifact "notes\.md":/);
  assert.match(commented, /- Line 3: Clarify this step\./);
});

test('renderMarkdownBlocks emits line-numbered blocks and escapes HTML safely', () => {
  const md = [
    '# Heading <script>alert(1)</script>',
    '',
    '> [!IMPORTANT] Check this',
    '',
    '- [x] Done item',
    '- [ ] Pending item',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| `code` | [link](javascript:alert(1)) |',
    '',
    '```js',
    'const x = 1 < 2;',
    '```'
  ].join('\n');

  const blocks = renderMarkdownBlocks(md);
  assert.ok(blocks.length >= 6);
  assert.equal(blocks[0].line, 1);

  const html = renderMarkdownHtml(md);
  assert.doesNotMatch(html, /<script>/i);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /href="javascript:/i);
  assert.match(html, /data-line="1"/);
  assert.match(html, /IMPORTANT/);
  assert.match(html, /☑/);
  assert.match(html, /☐/);
  assert.match(html, /<table/);
  assert.match(html, /const x = 1 &lt; 2;/);
});
