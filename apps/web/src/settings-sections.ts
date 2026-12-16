export const SETTINGS_SECTIONS = [
  { id: 'general', icon: 'settings', label: 'General', description: 'Task behavior and project preferences.' },
  { id: 'providers', icon: 'brain-circuit', label: 'Providers', description: 'Connect your accounts and choose the provider and model for new sessions.' },
  { id: 'crews', icon: 'users', label: 'Crews', description: 'Choose a pattern to create a workflow, or edit a saved one.' },
  { id: 'factories', icon: 'layers', label: 'Factories', description: 'Edit local Open Factory blueprints. The active choice is saved for this workspace and does not change how crews run.' },
  { id: 'source-control', icon: 'git-branch', label: 'Source control', description: 'Connect GitHub and choose how to handle task branches.' },
  { id: 'shortcuts', icon: 'keyboard', label: 'Keyboard shortcuts', description: 'Make Anvil work with your keyboard.' },
  { id: 'connections', icon: 'waypoints', label: 'Connections', description: 'Manage remote access through Tailscale.' },
  { id: 'display', icon: 'monitor', label: 'Display', description: 'Adjust text size and the background of your workspace.' }
] as const

export type SettingsSectionId = typeof SETTINGS_SECTIONS[number]['id']
