import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const HOME_FRAME_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Untitled</title>
</head>
<body>
  <h1>Untitled design</h1>
</body>
</html>
`

export function seedHomeFrame(directory: string): void {
  mkdirSync(join(directory, 'frames'), { recursive: true })
  writeFileSync(join(directory, 'frames', 'home.html'), HOME_FRAME_HTML)
  writeFileSync(join(directory, 'canvas.json'), `${JSON.stringify({ frames: [{ id: 'home', name: 'Home', file: 'frames/home.html', width: 1280, height: 800, x: 0, y: 0 }] }, null, 2)}\n`)
}
