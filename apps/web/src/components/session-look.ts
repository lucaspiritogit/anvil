import type { Rgb } from './dither-kit/palette'

export interface SessionLook {
  seed: number
  waves: number
  colors: readonly [Rgb, Rgb, Rgb, Rgb]
}

const PALETTES: readonly SessionLook['colors'][] = [
  [[58, 26, 13], [138, 55, 16], [255, 106, 31], [255, 178, 135]],
  [[16, 29, 56], [36, 71, 127], [91, 149, 245], [181, 210, 255]],
  [[34, 26, 56], [81, 61, 134], [164, 131, 236], [221, 207, 253]],
  [[14, 40, 27], [29, 94, 58], [82, 196, 126], [184, 240, 205]],
  [[50, 18, 34], [125, 42, 79], [232, 104, 154], [255, 200, 220]],
  [[46, 34, 10], [122, 90, 24], [238, 186, 66], [255, 232, 176]]
]

export function sessionLook(id: string): SessionLook {
  let hash = 2166136261
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0
  return { seed: hash % 9973, waves: 4 + (hash >>> 8) % 3, colors: PALETTES[(hash >>> 4) % PALETTES.length] }
}
