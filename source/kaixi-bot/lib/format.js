'use strict';

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// s must already be HTML-escaped
function inlineMd(s) {
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
  s = s.replace(/__([^_\n]+)__/g, '<b>$1</b>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>');
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  return s;
}

function mdToHtml(raw) {
  const parts = [];
  const re = /```([A-Za-z0-9_-]*)\n?([\s\S]*?)```/g;
  let last = 0;
  let m;
  while ((m = re.exec(raw)) !== null) {
    parts.push({ t: 'text', v: raw.slice(last, m.index) });
    parts.push({ t: 'code', v: m[2].replace(/\n$/, ''), lang: m[1] });
    last = re.lastIndex;
  }
  parts.push({ t: 'text', v: raw.slice(last) });

  let out = '';
  for (const p of parts) {
    if (p.t === 'text') out += inlineMd(escapeHtml(p.v));
    else out += '<pre><code>' + escapeHtml(p.v) + '</code></pre>';
  }
  return out;
}

// Split raw markdown into chunks <= limit chars, never breaking inside a
// fenced code block (fence is closed and reopened across the split instead).
function chunkRaw(raw, limit = 3900) {
  const chunks = [];
  let cur = '';
  let inFence = false;

  const push = () => {
    if (cur.trim()) chunks.push(cur);
    cur = '';
  };

  for (const line of raw.split('\n')) {
    const isFence = line.trimStart().startsWith('```');
    const longLine = line.length > limit;

    if (longLine && !inFence && !isFence) {
      push();
      let rest = line;
      while (rest.length > limit) {
        chunks.push(rest.slice(0, limit));
        rest = rest.slice(limit);
      }
      cur = rest;
      continue;
    }

    const overflow = cur.length + line.length + 1 > limit;
    if (overflow && !isFence) {
      if (inFence) {
        cur += '\n```';
        push();
        cur = '```\n' + line;
      } else {
        push();
        cur = line;
      }
    } else {
      cur = cur ? cur + '\n' + line : line;
    }

    if (isFence) inFence = !inFence;
  }
  if (inFence) cur += '\n```';
  push();
  return chunks.length ? chunks : [''];
}

function render(raw) {
  return chunkRaw(String(raw || '')).map(mdToHtml).filter((s) => s.trim());
}

module.exports = { escapeHtml, mdToHtml, chunkRaw, render };
