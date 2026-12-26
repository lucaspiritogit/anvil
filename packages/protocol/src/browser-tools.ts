export interface BrowserToolDefinition {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, object>; required?: string[]; additionalProperties: false }
}

export type BrowserToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: 'image/png' }

export interface BrowserToolResult {
  [key: string]: unknown
  isError?: boolean
  content: BrowserToolContent[]
}

const selector = { type: 'string', description: 'CSS selector from browser_snapshot.' }

export const BROWSER_TOOLS: BrowserToolDefinition[] = [
  { name: 'browser_open', description: 'Open a loopback HTTP or HTTPS URL in this task\'s browser pane. The user sees the same browser and can navigate it too, and it stays open between turns.', inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false } },
  { name: 'browser_snapshot', description: 'Read the current page URL, title, visible text and interactive elements. Call this first to see what the user has open.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'browser_screenshot', description: 'Capture the current visible browser viewport as PNG.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'browser_click', description: 'Click an element by CSS selector or viewport coordinates.', inputSchema: { type: 'object', properties: { selector, x: { type: 'number' }, y: { type: 'number' } }, additionalProperties: false } },
  { name: 'browser_type', description: 'Replace the value of an input, textarea or contenteditable element.', inputSchema: { type: 'object', properties: { selector, text: { type: 'string' } }, required: ['selector', 'text'], additionalProperties: false } },
  { name: 'browser_press', description: 'Send one supported key to the current page.', inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false } },
  { name: 'browser_scroll', description: 'Scroll the current page by pixel deltas.', inputSchema: { type: 'object', properties: { deltaX: { type: 'number' }, deltaY: { type: 'number' } }, required: ['deltaX', 'deltaY'], additionalProperties: false } },
  { name: 'browser_evaluate', description: 'Evaluate JavaScript in the current page and return a JSON-compatible result.', inputSchema: { type: 'object', properties: { expression: { type: 'string' } }, required: ['expression'], additionalProperties: false } },
  { name: 'browser_viewport', description: 'Switch the browser between desktop 1280x800 and mobile 390x844.', inputSchema: { type: 'object', properties: { viewport: { type: 'string', enum: ['desktop', 'mobile'] } }, required: ['viewport'], additionalProperties: false } },
  { name: 'browser_close', description: 'Close this task\'s browser pane for both the agent and the user.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
]
