const { readFileSync } = require('node:fs')
const args = process.argv.slice(2)
if (process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || process.env.ANTIGRAVITY_API_KEY) process.exit(9)
if (args.join(' ') === 'login --status') process.exit(process.env.SIGNED_OUT ? 1 : 0)
if (args.join(' ') === 'models') {
  console.log('Available models:\ngemini-flash\tGemini Flash\ngemini-pro\tGemini Pro')
  process.exit(0)
}
if (args.join(' ') !== '--input-format stream-json --output-format stream-json --model gemini-pro --effort high --conversation previous') process.exit(8)
const input = JSON.parse(readFileSync(0, 'utf8'))
if (input.event !== 'user') process.exit(7)
const send = frame => console.log(JSON.stringify(frame))
const prompt = input.message.content
if (prompt === 'malformed') console.log('broken')
else if (prompt === 'hang') setInterval(() => {}, 1000)
else {
  send({ event: 'step_update', step_update: { conversation_id: 'previous', step_type: 'agent_response', text_delta: 'Hello' } })
  send({ event: 'result', result: { status: 'SUCCESS', conversation_id: 'previous', response: 'Hello ' + prompt,
    usage: { input_tokens: 100, cache_read_tokens: 40, output_tokens: 10, total_tokens: 110 } } })
}
