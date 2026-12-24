import { FEATURE_ICON } from './feature-icons'

export const SETTINGS_SECTIONS = [
  { id: 'general', icon: FEATURE_ICON.general, label: 'General', description: 'Task behavior and project preferences.' },
  { id: 'providers', icon: FEATURE_ICON.providers, label: 'Providers', description: 'Connect your accounts and choose the provider and model for new sessions.' },
  { id: 'crews', icon: FEATURE_ICON.crews, label: 'Crews', description: 'Choose a pattern to create a workflow, or edit a saved one.' },
  { id: 'source-control', icon: FEATURE_ICON.sourceControl, label: 'Source control', description: 'Connect GitHub and choose how to handle task branches.' },
  { id: 'shortcuts', icon: FEATURE_ICON.shortcuts, label: 'Keyboard shortcuts', description: 'Make Anvil work with your keyboard.' },
  { id: 'connections', icon: FEATURE_ICON.connections, label: 'Connections', description: 'Manage remote access through Tailscale.' },
  { id: 'display', icon: FEATURE_ICON.display, label: 'Display', description: 'Adjust text size and the background of your workspace.' }
] as const

export type SettingsSectionId = typeof SETTINGS_SECTIONS[number]['id']
