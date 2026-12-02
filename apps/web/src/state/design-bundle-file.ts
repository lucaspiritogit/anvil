import { DESIGN_BUNDLE_EXTENSION } from '@anvil/protocol/design'

export const DESIGN_BUNDLE_ACCEPT = `${DESIGN_BUNDLE_EXTENSION},.zip`

export function isDesignBundleFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return name.endsWith(DESIGN_BUNDLE_EXTENSION) || name.endsWith('.zip')
}

export function droppedDesignBundle(transfer: DataTransfer | null): File | null {
  return Array.from(transfer?.files ?? []).find(isDesignBundleFile) ?? null
}

export function draggingFiles(transfer: DataTransfer | null): boolean {
  return Array.from(transfer?.types ?? []).includes('Files')
}
