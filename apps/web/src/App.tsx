import type { Transport } from '@connectrpc/connect'
import { useQuery } from '@tanstack/react-query'
import { systemPingOptions } from './system-ping'
import './App.css'

export default function App({ transport }: { transport: Transport }) {
  const ping = useQuery(systemPingOptions(transport))

  return (
    <main className="connection-status">
      <h1>Vietstar One</h1>
      <p role="status">
        {ping.isPending && 'Connecting to the server…'}
        {ping.isError && 'Could not connect to the server.'}
        {ping.data && `Connected to server v${ping.data.version}`}
      </p>
      <button type="button" disabled={ping.isFetching} onClick={() => void ping.refetch()}>
        Check connection
      </button>
    </main>
  )
}
