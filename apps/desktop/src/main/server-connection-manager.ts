import type { ServerConnection } from './server-process'

export interface ServerConnectionManagerOptions {
  connect(): Promise<ServerConnection>
  startActivity(url: string): () => void
  reportCleanupError?(error: unknown): void
}

export class ServerConnectionManager {
  private active?: { connection: ServerConnection; stopActivity(): void }

  constructor(private readonly options: ServerConnectionManagerOptions) {}

  async start(): Promise<string> {
    if (this.active) return this.active.connection.url
    const connection = await this.options.connect()
    try {
      this.active = { connection, stopActivity: this.options.startActivity(connection.url) }
      return connection.url
    } catch (error) {
      await connection.close().catch((cleanupError) => this.reportCleanupError(cleanupError))
      throw error
    }
  }

  async close(): Promise<void> {
    const active = this.active
    this.active = undefined
    if (!active) return
    try {
      active.stopActivity()
    } catch (error) {
      this.reportCleanupError(error)
    }
    await active.connection.close()
  }

  private reportCleanupError(error: unknown): void {
    try {
      this.options.reportCleanupError?.(error)
    } catch {}
  }
}
