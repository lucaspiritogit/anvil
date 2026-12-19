import { expect, test } from 'vitest'
import { checkTailscaleEndpoint, chooseTailscalePort } from '../apps/server/src/tailscale'

test('only verifies a successful response from the current Tailscale listener', async () => {
  const origin = 'https://host.tailnet.ts.net:8443'
  const probe = (id: string, status = 200) => checkTailscaleEndpoint(origin, 'current', async (url, options) => {
    expect(url).toBe(origin + '/health')
    expect(options?.redirect).toBe('error')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    return new Response('ok', { status, headers: { 'X-Anvil-Endpoint': id } })
  })
  expect((await probe('current')).result).toBe('verified')
  expect((await probe('other')).result).toBe('mismatch')
  expect((await probe('current', 503)).result).toBe('httpError')
  expect((await checkTailscaleEndpoint(origin, 'current', async () => { throw new Error('Offline') })).result).toBe('unreachable')
})

const serving = (...ports: number[]) => ({
  Foreground: { other: { TCP: Object.fromEntries(ports.map((port) => [String(port), { HTTPS: true }])) } }
})

test('uses the preferred port when it is free', () => {
  expect(chooseTailscalePort(null, 443)).toBe(443)
  expect(chooseTailscalePort(serving(443), 9443)).toBe(9443)
})

test('falls back to the next free port when another app serves the preferred one', () => {
  expect(chooseTailscalePort(serving(443, 8443), 443)).toBe(10000)
  expect(chooseTailscalePort({ TCP: { 443: {} } }, 443)).toBe(8443)
  expect(chooseTailscalePort(serving(9443, 443, 8443, 10000), 9443)).toBe(8444)
})

test('fails when every candidate port is taken', () => {
  const taken = [443, 8443, 10000, ...Array.from({ length: 20 }, (_, index) => 8444 + index)]
  expect(() => chooseTailscalePort(serving(...taken), 443)).toThrow(/every fallback port/)
})
