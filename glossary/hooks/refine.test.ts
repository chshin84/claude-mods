import { expect, test } from 'claude-code/testing'

type Stub = Parameters<Parameters<typeof test>[1]>[1]
type Engine = Parameters<Parameters<typeof test>[1]>[0]

const RULES = '# 원칙\n## 행동\n행동 조항\n## 출력\n문체 조항'
const BANNED = '금지어 목록'

// Sending the reply to the model runs unawaited after the turn, so a test waits for it before drawing.
const settle = () => new Promise(done => setTimeout(done, 50))

const answer = (text: string) => ({
  value: {
    isAnswered: true,
    text,
    usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  },
})

const turn = { answer: '', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't1' } as const

// Stands in for everything beneath the plugin and records what the model was sent. The engine's drawing shows the
// text it received, so a test reads what the plugin passed down.
const stage = (on: Stub, reply: string, edits: unknown[], files: Record<string, string> = { 'agent-principles.md': RULES, 'korean-banned-words.md': BANNED }, found: unknown[] = []) => {
  const order: string[] = []
  const termPrompts: string[] = []
  const limits: unknown[] = []
  const sent = Object.assign([] as { system: string; prompt: string }[], { order, termPrompts, limits })
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'C:/Users/me' }))
  on('fs.read', (_, e) => {
    const name = Object.keys(files).find(one => e.path.endsWith(one))
    if (name === undefined) throw new Error('missing')
    return { value: files[name] }
  })
  on('session.messages', () => ({ value: [{ role: 'user', text: '질문', toolUses: [] }, { role: 'assistant', text: reply, toolUses: [] }] }))
  on('model.complete', (_, e) => {
    if (!String(e.system).includes('"edits"')) {
      order.push('terms')
      termPrompts.push(String(e.prompt))
      return answer(JSON.stringify({ terms: found }))
    }
    order.push('edits')
    limits.push(e.timeoutMs)
    sent.push({ system: String(e.system), prompt: String(e.prompt) })
    return answer(JSON.stringify({ edits }))
  })
  on('turn.complete', () => ({ text: '' }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, null, (e.props as { text: string }).text)
  })
  return sent
}

const shownText = async ($: Engine, text: string) => {
  const ui = await $.ui.mount({ plugin: 'glossary', surface: 'terminal', component: 'AssistantMessage', props: { text, isFirstOfReply: true }, viewport: { columns: 120, rows: 40, isFullscreen: false } })
  const found = (await ui.find({ type: 'Text' }))?.text
  await ui.unmount()
  return found
}

test('an accepted edit changes the drawn reply and leaves other replies as written', async ($, on) => {
  const reply = '결과를 확인했습니다. 그냥 끝냈습니다.'
  stage(on, reply, [{ from: '그냥 끝냈습니다', to: '별도 조치 없이 끝냈습니다' }])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe('결과를 확인했습니다. 별도 조치 없이 끝냈습니다.')
  expect(await shownText($, '그냥 끝냈습니다')).toBe('그냥 끝냈습니다')
})

test('edits that touch a number, a path or an identifier are dropped while a sound edit still applies', async ($, on) => {
  const reply = '수치는 30 입니다. 경로는 D:/a/b.ts 입니다. 함수 runAll 을 호출합니다. 그냥 끝냈습니다.'
  stage(on, reply, [
    { from: '수치는 30 입니다', to: '수치는 40 입니다' },
    { from: '경로는 D:/a/b.ts 입니다', to: '경로는 D:/a/c.ts 입니다' },
    { from: '함수 runAll 을', to: '함수 runSome 을' },
    { from: '그냥 끝냈습니다', to: '별도 조치 없이 끝냈습니다' },
  ])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe('수치는 30 입니다. 경로는 D:/a/b.ts 입니다. 함수 runAll 을 호출합니다. 별도 조치 없이 끝냈습니다.')
})

test('an edit whose source appears twice or not at all is dropped', async ($, on) => {
  const reply = '같은 문장입니다. 같은 문장입니다.'
  stage(on, reply, [
    { from: '같은 문장입니다', to: '다른 문장입니다' },
    { from: '없는 문장입니다', to: '다른 문장입니다' },
  ])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe(reply)
})

test('code stays out of what the model reads and comes back intact around an edit', async ($, on) => {
  const reply = '그냥 `git status` 를 실행했습니다.\n\n```\nsecret code\n```'
  const sent = stage(on, reply, [{ from: '그냥 ⟦0⟧ 를', to: '별도 조치 없이 ⟦0⟧ 를' }])
  await $.turn.complete(turn)
  await settle()

  expect(sent[0]?.prompt.includes('git status')).toBe(false)
  expect(sent[0]?.prompt.includes('secret code')).toBe(false)
  expect(await shownText($, reply)).toBe('별도 조치 없이 `git status` 를 실행했습니다.\n\n```\nsecret code\n```')
})

test('the model gets the output section of the principles and the banned word list', async ($, on) => {
  const sent = stage(on, '답변입니다.', [])
  await $.turn.complete(turn)
  await settle()

  expect(sent[0]?.system.includes('문체 조항')).toBe(true)
  expect(sent[0]?.system.includes('금지어 목록')).toBe(true)
  expect(sent[0]?.system.includes('행동 조항')).toBe(false)
})

test('without the rule files the model is not asked and the reply stays as written', async ($, on) => {
  const sent = stage(on, '그냥 끝냈습니다.', [{ from: '그냥 끝냈습니다', to: '끝냈습니다' }], {})
  await $.turn.complete(turn)
  await settle()

  expect(sent).toHaveLength(0)
  expect(await shownText($, '그냥 끝냈습니다.')).toBe('그냥 끝냈습니다.')
})

test("an interrupted turn and a subagent's turn are not sent", async ($, on) => {
  const sent = stage(on, '답변입니다.', [])
  await $.turn.complete({ ...turn, isAborted: true, reason: 'aborted' })
  await $.turn.complete({ ...turn, agentId: 'a1' })
  await settle()

  expect(sent).toHaveLength(0)
})

test('indented lines and a shell command with its output stay out of what the model reads', async ($, on) => {
  const reply = '로그입니다.\n\n    ERROR 실패 4건\n\n$ git status\nOn branch main\n\n그냥 끝냈습니다.'
  const sent = stage(on, reply, [{ from: '그냥 끝냈습니다', to: '별도 조치 없이 끝냈습니다' }])
  await $.turn.complete(turn)
  await settle()

  for (const hidden of ['ERROR', 'git status', 'On branch']) expect(sent[0]?.prompt.includes(hidden)).toBe(false)
  expect(sent[0]?.prompt.includes('그냥 끝냈습니다')).toBe(true)
  expect(await shownText($, reply)).toBe('로그입니다.\n\n    ERROR 실패 4건\n\n$ git status\nOn branch main\n\n별도 조치 없이 끝냈습니다.')
})

test('a fence left open hides everything after it', async ($, on) => {
  const sent = stage(on, '결과입니다.\n```\n첫 줄\n둘째 줄', [])
  await $.turn.complete(turn)
  await settle()

  expect(sent[0]?.prompt.includes('첫 줄')).toBe(false)
  expect(sent[0]?.prompt.includes('둘째 줄')).toBe(false)
})

test('a count may be dropped, but no other number and no changed value', async ($, on) => {
  const reply = '감사 발견 4건을 정리했습니다. 과제 3가지를 끝냈습니다. 비율은 30%입니다. 비용은 5달러입니다. 시간은 2초입니다. 날짜는 2026-10-05 입니다. 항목 7건을 봤습니다. 3번째 파일을 고쳤습니다.'
  stage(on, reply, [
    { from: '감사 발견 4건을', to: '감사 발견을' },
    { from: '과제 3가지를', to: '과제를' },
    { from: '비율은 30%입니다', to: '비율은 높습니다' },
    { from: '비용은 5달러입니다', to: '비용은 적습니다' },
    { from: '시간은 2초입니다', to: '시간은 짧습니다' },
    { from: '날짜는 2026-10-05 입니다', to: '날짜는 어제입니다' },
    { from: '항목 7건을', to: '항목 8건을' },
    { from: '3번째 파일을', to: '파일을' },
  ])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe('감사 발견을 정리했습니다. 과제를 끝냈습니다. 비율은 30%입니다. 비용은 5달러입니다. 시간은 2초입니다. 날짜는 2026-10-05 입니다. 항목 7건을 봤습니다. 3번째 파일을 고쳤습니다.')
})

test('a count beside another use of the same number does not excuse dropping both', async ($, on) => {
  const reply = '오류 2건이 2초 뒤에 났습니다.'
  stage(on, reply, [{ from: '오류 2건이 2초 뒤에', to: '오류가 뒤에' }])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe(reply)
})

test('edits that lose code, empty a text or span sentences are dropped', async ($, on) => {
  const reply = '`a.ts` 를 고쳤습니다. 첫 문장입니다. 둘째 문장입니다. 지울 문장입니다.'
  stage(on, reply, [
    { from: '⟦0⟧ 를', to: '0 를' },
    { from: '첫 문장입니다. 둘째 문장입니다', to: '두 문장입니다' },
    { from: '지울 문장입니다.', to: '' },
  ])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe(reply)
})

test('the edit request carries a time limit', async ($, on) => {
  const sent = stage(on, '답변입니다.', [])
  await $.turn.complete(turn)
  await settle()

  expect(sent.limits).toEqual([120_000])
})

const FILES = { 'agent-principles.md': RULES, 'korean-banned-words.md': BANNED }
const COMMIT = { term: '커밋', desc: '변경 내용을 기록으로 남기는 작업이다.' }

test('terms are chosen first and the edit request then names them as terms to keep', async ($, on) => {
  const sent = stage(on, '커밋을 그냥 마쳤습니다.', [], FILES, [COMMIT])
  await $.turn.complete(turn)
  await settle()

  expect(sent.order).toEqual(['terms', 'edits'])
  expect(/Keep these terms:.*커밋/.test(sent[0]?.prompt ?? '')).toBe(true)
})

test('an edit that drops a kept term is dropped while a sound edit still applies', async ($, on) => {
  const reply = '커밋을 마쳤습니다. 그냥 끝냈습니다.'
  stage(on, reply, [{ from: '커밋을 마쳤습니다', to: '기록을 마쳤습니다' }, { from: '그냥 끝냈습니다', to: '별도 조치 없이 끝냈습니다' }], FILES, [COMMIT])
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe('커밋을 마쳤습니다. 별도 조치 없이 끝냈습니다.')
})

test('both requests read the same conversation: code hidden, the last reply whole', async ($, on) => {
  const reply = `\`git status\` 결과입니다. ${'가'.repeat(2500)} 마지막문장입니다.`
  const sent = stage(on, reply, [])
  await $.turn.complete(turn)
  await settle()

  for (const prompt of [sent.termPrompts[0] ?? '', sent[0]?.prompt ?? '']) {
    expect(prompt.includes('마지막문장입니다')).toBe(true)
    expect(prompt.includes('git status')).toBe(false)
    expect(prompt.includes('질문')).toBe(true)
  }
})

test('the reply is still edited when choosing terms fails', async ($, on) => {
  const reply = '그냥 끝냈습니다.'
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'C:/Users/me' }))
  on('fs.read', () => ({ value: RULES }))
  on('session.messages', () => ({ value: [{ role: 'assistant', text: reply, toolUses: [] }] }))
  on('model.complete', (_, e) => {
    if (!String(e.system).includes('"edits"')) throw new Error('down')
    return answer(JSON.stringify({ edits: [{ from: '그냥 끝냈습니다', to: '별도 조치 없이 끝냈습니다' }] }))
  })
  on('turn.complete', () => ({ text: '' }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, null, (e.props as { text: string }).text)
  })
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, reply)).toBe('별도 조치 없이 끝냈습니다.')
})

test('in the fullscreen layout the term card is drawn on the edited reply', async ($, on) => {
  const reply = '커밋을 그냥 마쳤습니다.'
  stage(on, reply, [{ from: '그냥 마쳤습니다', to: '별도 조치 없이 마쳤습니다' }], FILES, [COMMIT])
  await $.turn.complete(turn)
  await settle()

  const ui = await $.ui.mount({ plugin: 'glossary', surface: 'terminal', component: 'AssistantMessage', props: { text: reply, isFirstOfReply: true }, viewport: { columns: 120, rows: 40, isFullscreen: true } })
  expect(await ui.find({ text: '별도' })).toBeDefined()
  expect(await ui.find({ text: '그냥' })).toBeUndefined()
  expect((await ui.findAll({ type: 'Client' })).some(one => (one.props.props as { text?: string }).text === '커밋')).toBe(true)
  await ui.unmount()
})

test('a reply the model answers with malformed text stays as written', async ($, on) => {
  on('ui.status', () => ({ value: undefined }))
  on('env.get', () => ({ value: 'C:/Users/me' }))
  on('fs.read', () => ({ value: RULES }))
  on('session.messages', () => ({ value: [{ role: 'assistant', text: '그냥 끝냈습니다.', toolUses: [] }] }))
  on('model.complete', () => answer('고칠 내용이 없습니다'))
  on('turn.complete', () => ({ text: '' }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, null, (e.props as { text: string }).text)
  })
  await $.turn.complete(turn)
  await settle()

  expect(await shownText($, '그냥 끝냈습니다.')).toBe('그냥 끝냈습니다.')
})
