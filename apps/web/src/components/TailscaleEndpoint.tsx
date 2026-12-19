import { QRCodeSVG } from 'qrcode.react'
import { useState, type JSX } from 'react'
import type { ConnectionsStatus } from '@anvil/protocol/types'
import { btn, cn } from '../ui'
import { CopyableText } from './CopyableText'

const messages = {
  verified: 'The HTTPS address reached this Anvil server.',
  mismatch: 'The address returned a different endpoint. Check the hostname and Tailscale Serve port before sharing.',
  httpError: 'HTTPS responded with an error. Check that Tailscale Serve points to Anvil.',
  unreachable: 'This host could not reach the HTTPS address. Check MagicDNS, certificates and network access.'
}

export function TailscaleEndpoint({ url, check, onTest }: {
  url: string
  check: ConnectionsStatus['tailscaleCheck']
  onTest: () => Promise<void>
}): JSX.Element {
  const [showCode, setShowCode] = useState(false)
  const [testing, setTesting] = useState(false)
  const verified = check?.result === 'verified'
  const test = async (): Promise<void> => {
    setTesting(true)
    try {
      await onTest()
    } finally {
      setTesting(false)
    }
  }
  return (
    <div className="space-y-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-fg">Tailscale HTTPS address</span>
        <span className="text-xs text-dim">{check && `Last tested ${new Date(check.checkedAt).toLocaleString()}`}</span>
      </div>
      <div className="flex min-w-0 bg-canvas px-3 py-1.5">
        {check?.result === 'mismatch' ? <code className="break-all text-xs text-dim">{url}</code> : <CopyableText label="Tailscale URL" value={url} />}
      </div>
      <p role="status" className={cn('text-xs', testing ? 'text-dim' : verified ? 'text-ok' : 'text-warn')}>
        {testing ? 'Testing HTTPS and server identity…' : check ? messages[check.result] : 'This address has not been verified.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn.ghost} disabled={testing} onClick={() => void test()}>Test connection</button>
        {verified && <button type="button" className={btn.ghost} aria-expanded={showCode} onClick={() => setShowCode(!showCode)}>
          {showCode ? 'Hide' : 'Show'} QR code
        </button>}
      </div>
      {verified && showCode && (
        <div className="flex flex-wrap items-center gap-4">
          <QRCodeSVG value={url} size={156} marginSize={4} title="Tailscale HTTPS address" />
          <p className="max-w-60 text-xs text-dim">Connect your phone to the same tailnet and scan to open Anvil. This code contains only the server URL.</p>
        </div>
      )}
    </div>
  )
}
