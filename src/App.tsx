import { useEffect, useState } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import AppSwitcher from '@personal-os/kit/AppSwitcher'
import Home from './pages/Home'
import PersonPage from './pages/PersonPage'
import IdeaPage from './pages/IdeaPage'
import Settings from './pages/Settings'
import { initAutoSync, syncNow } from './sync'
import { syncConfigured } from './settings'
import { shareNow, shareOn } from './share'

type SyncState = 'idle' | 'syncing' | 'ok' | 'error'

function SyncButton() {
  const [state, setState] = useState<SyncState>('idle')
  const [error, setError] = useState('')
  const [fromClaude, setFromClaude] = useState('')

  async function run(silent = false) {
    if (!syncConfigured()) {
      if (!silent) setError('set up sync in settings first.')
      return
    }
    setState('syncing')
    setError('')
    try {
      await syncNow()
      setState('ok')
      setTimeout(() => setState('idle'), 2500)
      // the gist first, then the connector: a hide made on another device has
      // to be here before this one pushes anything
      await exchange()
    } catch (e) {
      setState('error')
      if (!silent) setError(e instanceof Error ? e.message.toLowerCase() : 'sync failed')
    }
  }

  async function exchange() {
    if (!shareOn()) return
    const drained = await shareNow()
    if (!drained) return
    const landed = [
      drained.added && `${drained.added} added`,
      drained.changed && `${drained.changed} changed`,
      drained.removed && `${drained.removed} removed`,
    ].filter(Boolean)
    if (landed.length) {
      setFromClaude(`✦ ${landed.join(' · ')}`)
      setTimeout(() => setFromClaude(''), 6000)
    }
  }

  useEffect(() => {
    // pull the latest from other devices on app open, then push every local
    // change automatically (debounced) so nothing is lost between devices
    void run(true)
    // sharing can be on while gist sync isn't — exchange either way
    if (!syncConfigured()) void exchange()
    initAutoSync(() => {
      setState('ok')
      setTimeout(() => setState('idle'), 2000)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const label = state === 'syncing' ? '…' : state === 'ok' ? '✓' : state === 'error' ? '✶' : '↻'
  return (
    <>
      <button
        className="btn-small btn-ghost"
        title="sync now"
        onClick={() => run()}
        disabled={state === 'syncing'}
        aria-label="Sync"
        style={state === 'error' ? { color: 'var(--danger)' } : undefined}
      >
        {label}
      </button>
      {error && <span className="error-text small">{error}</span>}
      {fromClaude && <span className="via small">{fromClaude}</span>}
    </>
  )
}

// The suite. Each app's dot is its own accent — the palette is the wayfinding.
const APPS = [
  { name: 'helm', url: 'https://helm-blush.vercel.app', color: '#7ad6c0' },
  { name: 'anchor', url: 'https://wtnelson1.github.io/Session-Notes/', color: '#e8b64c' },
  { name: 'bounty', url: 'https://wtnelson1.github.io/bounty/', color: '#d08a5a' },
]

export default function App() {
  return (
    <div className="app-shell">
      <header className="app-header">
        {/* The word goes home; the caret opens the suite. */}
        <h1>
          <Link to="/">bounty</Link>
          <AppSwitcher apps={APPS} current="bounty" label="" />
        </h1>
        <div className="header-actions">
          <SyncButton />
          <Link to="/settings" className="btn btn-small btn-ghost" aria-label="Settings">
            ⚙
          </Link>
        </div>
      </header>

      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/p/:personId" element={<PersonPage />} />
        <Route path="/p/:personId/i/:ideaId" element={<IdeaPage />} />
        <Route path="/settings" element={<Settings />} />
      </Routes>
    </div>
  )
}
