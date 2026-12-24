import { expect, test } from 'vitest'
import { CREW_PATTERN_ICON, FEATURE_ICON } from '../apps/web/src/feature-icons'
import { SETTINGS_SECTIONS } from '../apps/web/src/settings-sections'

test('gives every feature its own icon', () => {
  const features = Object.entries({ ...FEATURE_ICON, ...CREW_PATTERN_ICON })
  const owners = new Map<string, string[]>()
  for (const [feature, icon] of features) owners.set(icon, [...owners.get(icon) ?? [], feature])
  expect([...owners].filter(([, names]) => names.length > 1)).toEqual([])
  expect(new Set(SETTINGS_SECTIONS.map((section) => section.icon)).size).toBe(SETTINGS_SECTIONS.length)
})
