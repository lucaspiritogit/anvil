import { MAX_CREW_QUESTION_OPTIONS, MAX_CREW_QUESTIONS, MIN_CREW_QUESTION_OPTIONS, type CrewItem, type CrewQuestionAnswer } from '@anvil/protocol/crews'

export function parseQuestions(args: Record<string, unknown>): { question: string; options?: string[] }[] {
  const single = typeof args.question === 'string' ? args.question.trim() : ''
  if (args.questions === undefined) {
    if (!single) throw new Error('Ask a non-empty question')
    return [{ question: single }]
  }
  if (single) throw new Error('Pass either question or questions, not both')
  if (!Array.isArray(args.questions) || !args.questions.length) throw new Error('questions must list at least one question')
  if (args.questions.length > MAX_CREW_QUESTIONS) throw new Error(`Ask at most ${MAX_CREW_QUESTIONS} questions at once`)
  return args.questions.map((entry, index) => {
    const value = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {}
    const question = typeof value.question === 'string' ? value.question.trim() : ''
    if (!question) throw new Error(`Question ${index + 1} is empty`)
    if (value.options === undefined) return { question }
    if (!Array.isArray(value.options)) throw new Error(`Options for question ${index + 1} must be a list`)
    const options = [...new Set(value.options.map((option) => typeof option === 'string' ? option.trim().slice(0, 200) : '').filter(Boolean))]
    if (options.length < MIN_CREW_QUESTION_OPTIONS || options.length > MAX_CREW_QUESTION_OPTIONS) {
      throw new Error(`Question ${index + 1} needs ${MIN_CREW_QUESTION_OPTIONS} to ${MAX_CREW_QUESTION_OPTIONS} distinct options`)
    }
    return { question, options }
  })
}

export function questionReply(item: CrewItem, answer: Omit<CrewQuestionAnswer, 'itemId'>): { reply: string; custom: boolean } {
  const options = item.options ?? []
  if (answer.option !== undefined) {
    if (answer.reply !== undefined) throw new Error('Choose an option or type an answer, not both')
    const chosen = options[answer.option]
    if (chosen === undefined) throw new Error(`"${item.title}" has no option ${answer.option + 1}`)
    return { reply: chosen, custom: false }
  }
  const reply = answer.reply?.trim() ?? ''
  if (!reply) throw new Error(`Answer "${item.title}"`)
  return { reply, custom: !options.includes(reply) }
}

export function formatAnswers(items: CrewItem[]): string {
  if (items.length === 1 && !items[0].options) return items[0].reply ?? ''
  const lines = items.map((item, index) => {
    const mark = item.options && item.custom ? ' (custom answer, not one of your options)' : ''
    return `${index + 1}. ${item.title}\n› ${item.reply ?? ''}${mark}`
  })
  return `The user answered your ${items.length === 1 ? 'question' : `${items.length} questions`}:\n\n${lines.join('\n\n')}`
}
