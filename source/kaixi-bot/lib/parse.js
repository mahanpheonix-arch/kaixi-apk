'use strict';

// Robust parser for the agent JSON protocol.
// The model must answer with exactly one JSON object:
//   {"reply": "..."}                                   -> final answer
//   {"tool_calls":[{"id":"..","name":"..","args":{}}]} -> tool requests
// Providers differ a lot, so we: strip ```json fences, extract the first
// balanced {...} block, try two repair passes, and finally fall back to
// treating the whole text as a plain reply.

function stripFences(text) {
  let s = String(text == null ? '' : text).trim();
  // Remove <think>...</think> blocks some reasoning models emit.
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(s);
  if (fence && fence[1] && fence[1].includes('{')) return fence[1].trim();
  return s;
}

// Returns the first balanced {...} substring, honouring strings/escapes.
function extractBalanced(s) {
  const start = s.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let quote = '';
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (c === '\\') {
        esc = true;
      } else if (c === quote) {
        inStr = false;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      inStr = true;
      quote = c;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

// Repair 1: trailing commas + smart quotes + raw newlines inside strings.
function repairCommas(s) {
  let out = s
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/,\s*([}\]])/g, '$1');
  // Escape literal newlines/tabs that appear inside double-quoted strings.
  let res = '';
  let inStr = false;
  let esc = false;
  for (const c of out) {
    if (inStr) {
      if (esc) {
        esc = false;
        res += c;
        continue;
      }
      if (c === '\\') {
        esc = true;
        res += c;
        continue;
      }
      if (c === '"') {
        inStr = false;
        res += c;
        continue;
      }
      if (c === '\n') {
        res += '\\n';
        continue;
      }
      if (c === '\r') continue;
      if (c === '\t') {
        res += '\\t';
        continue;
      }
      res += c;
      continue;
    }
    if (c === '"') inStr = true;
    res += c;
  }
  out = res;
  return out;
}

// Repair 2: single quotes -> double quotes (outside double-quoted strings),
// and unquoted keys -> quoted keys.
function repairQuotes(s) {
  let res = '';
  let inDouble = false;
  let inSingle = false;
  let esc = false;
  for (const c of s) {
    if (esc) {
      res += c;
      esc = false;
      continue;
    }
    if (c === '\\') {
      res += c;
      esc = true;
      continue;
    }
    if (inDouble) {
      if (c === '"') inDouble = false;
      res += c;
      continue;
    }
    if (inSingle) {
      if (c === "'") {
        inSingle = false;
        res += '"';
      } else if (c === '"') {
        res += '\\"';
      } else {
        res += c;
      }
      continue;
    }
    if (c === '"') {
      inDouble = true;
      res += c;
      continue;
    }
    if (c === "'") {
      inSingle = true;
      res += '"';
      continue;
    }
    res += c;
  }
  return res.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":');
}

function tryParse(s) {
  try {
    return JSON.parse(s);
  } catch (_) {
    return undefined;
  }
}

function normalizeCalls(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  list.forEach((c, i) => {
    if (!c || typeof c !== 'object') return;
    const fn = c.function && typeof c.function === 'object' ? c.function : null;
    const name = String(c.name || (fn && fn.name) || c.tool || '').trim();
    if (!name) return;
    let args = c.args !== undefined ? c.args : c.arguments !== undefined ? c.arguments : fn ? fn.arguments : {};
    if (typeof args === 'string') {
      const parsed = tryParse(args) || tryParse(repairQuotes(repairCommas(args)));
      args = parsed && typeof parsed === 'object' ? parsed : { value: args };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) args = {};
    out.push({ id: String(c.id || `call_${Date.now().toString(36)}_${i}`), name, args });
  });
  return out;
}

function interpret(obj, raw) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const calls = normalizeCalls(obj.tool_calls || obj.toolCalls || (obj.tool_call ? [obj.tool_call] : null));
  if (calls.length) return { type: 'tools', tool_calls: calls };
  if (typeof obj.reply === 'string') return { type: 'reply', reply: obj.reply };
  if (obj.reply != null) return { type: 'reply', reply: String(obj.reply) };
  if (typeof obj.answer === 'string') return { type: 'reply', reply: obj.answer };
  if (typeof obj.content === 'string') return { type: 'reply', reply: obj.content };
  // A JSON object without a recognised key: show the raw text.
  return { type: 'reply', reply: String(raw).trim() };
}

// Main entry: always returns {type:'reply', reply} or {type:'tools', tool_calls}.
function parseAgentOutput(text) {
  const raw = String(text == null ? '' : text);
  const cleaned = stripFences(raw);
  const block = extractBalanced(cleaned);
  if (block) {
    const attempts = [block, repairCommas(block), repairQuotes(repairCommas(block))];
    for (const a of attempts) {
      const obj = tryParse(a);
      const r = interpret(obj, raw);
      if (r) return r;
    }
  }
  // Complete failure: the whole text (minus fences/think) is the reply.
  const fallback = cleaned.replace(/^```[a-z]*\s*|```$/gi, '').trim() || raw.trim();
  return { type: 'reply', reply: fallback };
}

module.exports = { parseAgentOutput, extractBalanced, stripFences, repairCommas, repairQuotes };
