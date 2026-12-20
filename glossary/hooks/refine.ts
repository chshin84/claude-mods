import type { EngineInterface } from 'claude-code'

type Edit = { from: string; to: string }

const SYSTEM = `You copy-edit the last assistant message of a conversation between a person and a coding assistant, following the writing rules below. Earlier messages are context only.
Fix only sentences of that message that break a rule. Do not rewrite the message, change its facts or conclusions, add or remove content, or reorder sentences or paragraphs.
A marker such as ⟦0⟧ stands for code the reader sees: keep each marker exactly as it is in any text you change.
Do not change numbers, file paths, or English identifiers, nor the terms listed after "Keep these terms:".
Answer with a JSON object only, no prose:
{"edits": [{"from": "<an exact excerpt of the last assistant message, long enough to appear only once>", "to": "<the corrected excerpt>"}]}
If nothing breaks a rule, answer an empty edits array.`

// Code the reader sees, which the model never reads: fenced blocks, inline code, indented lines, and a shell command with
// the lines up to the next blank one.
const CODE = /```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]*`|^(?: {4}|\t).*$|^\$ .*(?:\n.+)*/gm
const MARKER = /⟦(\d+)⟧/g
// Numbers, paths and English identifiers, trailing punctuation left out. A marker's number counts as one.
const PROTECTED = /[A-Za-z0-9](?:[\w.,:/\\%$+~-]*[\w%$/\\])?/g

// The longest a model request may take: the slowest measured took 55 seconds, and a request that never answers holds up the queue.
export const TIMEOUT_MS = 120_000

const markers = (text: string) => (text.match(MARKER) ?? []).sort().join()

// Whether every protected token of the source stays in the result, unchanged. Only a bare number counting something may
// go: as many as the source writes it before 건, 개, 가지 or 번, and not an ordinal such as 3번째.
const keepsTokens = (from: string, to: string) => {
  const left = from.match(PROTECTED) ?? []
  for (const token of to.match(PROTECTED) ?? []) {
    const at = left.indexOf(token)
    if (at === -1) return false
    left.splice(at, 1)
  }
  return left.every(token => {
    if (!/^\d+$/.test(token)) return false
    const counts = from.match(new RegExp(`(?<![\\w.,:/\\\\-])${token}\\s*(?:건|개|가지|번)(?!째)`, 'g')) ?? []
    return left.filter(one => one === token).length <= counts.length
  })
}

// How many times a term stands in a text, whatever its case.
const count = (text: string, term: string) => text.toLowerCase().split(term.toLowerCase()).length - 1

// The text with its code replaced by markers, the code kept to put back.
export const mask = (text: string) => {
  const code: string[] = []
  return { masked: text.replace(CODE, found => `⟦${code.push(found) - 1}⟧`), code }
}

const parseEdits = (reply: string): Edit[] => {
  try {
    const list: unknown = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1))?.edits
    if (!Array.isArray(list)) return []
    return list.filter((one): one is Edit => typeof one?.from === 'string' && typeof one?.to === 'string')
  } catch {
    return []
  }
}

// The text with each edit applied that stays inside one sentence, whose source appears exactly once, and whose result
// keeps its code markers, kept terms, paths, identifiers and every number but a dropped count.
const applyEdits = (text: string, edits: Edit[], keep: string[]) =>
  edits.reduce((current, { from, to }) => {
    if (from === '' || to.trim() === '' || current.split(from).length !== 2) return current
    if (/[.!?]\s+\S|\n/.test(from.trim()) || to.includes('\n')) return current
    if (markers(from) !== markers(to) || !keepsTokens(from, to)) return current
    if (keep.some(term => count(from, term) !== count(to, term))) return current
    return current.replace(from, () => to)
  }, text)

// The output rules and the banned word list; rejects when the disciplined-coder files are not on this computer.
async function readRules($: EngineInterface) {
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const principles = await $.fs.read(`${home}/.claude/disciplined-coder/agent-principles.md`)
  const banned = await $.fs.read(`${home}/.claude/disciplined-coder/korean-banned-words.md`)
  return `${principles.slice(Math.max(0, principles.indexOf('## 출력')))}\n\n${banned}`
}

// The reply copy-edited by the model, or the reply itself when the model changes nothing. The conversation is what the
// term request read; the kept terms are the glossary's terms in the reply.
export async function refine($: EngineInterface, text: string, conversation: string, keep: string[]) {
  const rules = await readRules($)
  const { masked, code } = mask(text)
  const reply = await $.model.complete({
    model: 'claude-haiku-5-5',
    system: [{ text: `${SYSTEM}\n\n${rules}`, cache: true }],
    prompt: `Keep these terms: ${keep.join(', ') || '(none)'}\n\nRecent conversation:\n${conversation}`,
    maxTokens: 4000,
    timeoutMs: TIMEOUT_MS,
  })
  if (!reply.isAnswered) return text
  return applyEdits(masked, parseEdits(reply.text), keep).replace(MARKER, (found, at) => code[Number(at)] ?? found)
}
