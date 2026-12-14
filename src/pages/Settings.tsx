import { useEffect, useRef, useState } from 'react'
import { db, TABLES } from '../db'
import { getSetting, setSetting, type SettingKey } from '../settings'
import { localSnapshot, importData, syncNow, type Snapshot } from '../sync'
import { disableShare, enableShare, shareNow } from '../share'
import { shareOn } from '../settings'

function SettingInput({
  settingKey,
  label,
  placeholder,
  password = false,
}: {
  settingKey: SettingKey
  label: string
  placeholder?: string
  password?: boolean
}) {
  const [value, setValue] = useState(getSetting(settingKey))
  const [show, setShow] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // macOS turns on Secure Event Input while a password field holds focus, and
  // the browser only turns it back off once focus leaves. Leave the window
  // with the cursor still sitting in the token or passphrase and it can stay
  // on system-wide, eating other apps' keystrokes. So let the field go the
  // moment the page stops being the thing you are looking at.
  useEffect(() => {
    if (!password) return
    const release = () => {
      if (inputRef.current && document.activeElement === inputRef.current) {
        inputRef.current.blur()
      }
    }
    const onVisibility = () => {
      if (document.hidden) release()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', release)
    // Fires on cmd-tab, when the window is still visible but no longer yours.
    window.addEventListener('blur', release)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', release)
      window.removeEventListener('blur', release)
      release() // and on unmount — leaving settings must not hold it either
    }
  }, [password])

  function commit(v: string) {
    setValue(v)
    setSetting(settingKey, v.trim())
  }

  return (
    <label className="field">
      <span className="label-text">{label}</span>
      <div className="row">
        <input
          ref={inputRef}
          type={password && !show ? 'password' : 'text'}
          placeholder={placeholder}
          value={value}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => commit(e.target.value)}
        />
        {password && (
          <button type="button" className="btn-small btn-ghost" onClick={() => setShow(!show)}>
            {show ? 'hide' : 'show'}
          </button>
        )}
      </div>
    </label>
  )
}

function ConnectorCard() {
  const [url, setUrl] = useState(getSetting('shareUrl'))
  const [token, setToken] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [msg, setMsg] = useState('')
  const [on, setOn] = useState(shareOn())
  const [offArmed, setOffArmed] = useState(false)

  const lastAt = getSetting('shareLastAt')
  const error = getSetting('shareError')

  async function connect() {
    setMsg('connecting…')
    try {
      await enableShare(url, token)
      setOn(true)
      setToken('')
      setMsg('connected ✓')
    } catch (e) {
      setMsg(e instanceof Error ? e.message.toLowerCase() : 'could not connect')
    }
  }

  async function send() {
    setMsg('sending…')
    const drained = await shareNow()
    const err = getSetting('shareError')
    const landed = drained
      ? [
          drained.added && `${drained.added} added`,
          drained.changed && `${drained.changed} changed`,
          drained.removed && `${drained.removed} removed`,
        ].filter(Boolean).join(' · ')
      : ''
    setMsg(err ? err.toLowerCase() : landed ? `claude: ${landed}` : 'sent ✓')
  }

  async function turnOff() {
    setMsg('turning off…')
    try {
      await disableShare()
      setOn(false)
      setOffArmed(false)
      setMsg('off · wiped from the server')
    } catch (e) {
      setMsg(e instanceof Error ? e.message.toLowerCase() : 'could not turn it off')
    }
  }

  return (
    <div className="card">
      <h2>claude connector</h2>
      <label className="field">
        <span className="label-text">connector address</span>
        <input
          type="text"
          placeholder="https://….workers.dev"
          value={url}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
        />
      </label>
      <label className="field">
        <span className="label-text">send token</span>
        <div className="row">
          <input
            type={showToken ? 'text' : 'password'}
            placeholder={on ? 'stored · paste again to change' : 'the push token'}
            value={token}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => setToken(e.target.value)}
          />
          <button type="button" className="btn-small btn-ghost" onClick={() => setShowToken(!showToken)}>
            {showToken ? 'hide' : 'show'}
          </button>
        </div>
      </label>

      <div className="row">
        {on ? (
          <>
            <button className="btn-primary" onClick={send}>
              send now
            </button>
            {offArmed ? (
              <>
                <button className="btn-small danger" onClick={turnOff}>
                  sure?
                </button>
                <button className="btn-small btn-ghost" onClick={() => setOffArmed(false)}>
                  ×
                </button>
              </>
            ) : (
              <button className="btn-small btn-ghost danger-hover" onClick={() => setOffArmed(true)}>
                turn off
              </button>
            )}
          </>
        ) : (
          <button className="btn-primary" onClick={connect} disabled={!url.trim() || !token.trim()}>
            connect
          </button>
        )}
        <span className="muted small">
          {msg ||
            error?.toLowerCase() ||
            (on
              ? lastAt
                ? `last sent ${new Date(Number(lastAt)).toLocaleString()}`
                : 'not sent yet'
              : 'off')}
        </span>
      </div>

      <p className="muted small">
        everything except ideas you mark <span className="nowrap">hidden</span> · hiding one pulls
        it off the server on the next send. changes claude makes land when bounty next opens.
      </p>
    </div>
  )
}

export default function Settings() {
  const [syncMsg, setSyncMsg] = useState('')
  const [importMsg, setImportMsg] = useState('')
  const [erasing, setErasing] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const lastSync = getSetting('lastSyncAt')

  async function doSync() {
    setSyncMsg('syncing…')
    try {
      await syncNow()
      setSyncMsg('synced ✓')
    } catch (e) {
      setSyncMsg(e instanceof Error ? e.message.toLowerCase() : 'sync failed')
    }
  }

  async function exportJSON() {
    const snap = await localSnapshot()
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `bounty-export-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  async function importJSON(file: File) {
    try {
      const snap = JSON.parse(await file.text()) as Snapshot
      await importData(snap)
      setImportMsg('merged ✓')
    } catch {
      setImportMsg('couldn’t read that file — it should be a bounty json export.')
    }
    setTimeout(() => setImportMsg(''), 4000)
  }

  async function eraseLocal() {
    await db.transaction('rw', TABLES.map((t) => db.table(t)), async () => {
      for (const t of TABLES) await db.table(t).clear()
    })
    localStorage.clear()
    location.reload()
  }

  return (
    <div>
      <p className="crumb">
        <a href="#/">← people</a>
      </p>

      <div className="card">
        <h2>sync across devices</h2>
        <SettingInput
          settingKey="ghToken"
          label="github token (gist scope)"
          placeholder="github_pat_… or ghp_…"
          password
        />
        <SettingInput
          settingKey="passphrase"
          label="sync passphrase (same on every device)"
          placeholder="a phrase only you know"
          password
        />
        <SettingInput
          settingKey="gistId"
          label="gist id (found automatically — set it only to force a specific gist)"
        />
        <div className="row">
          <button className="btn-primary" onClick={doSync}>
            sync now
          </button>
          <span className="muted small">
            {syncMsg ||
              (lastSync
                ? `last synced ${new Date(Number(lastSync)).toLocaleString()}`
                : 'never synced')}
          </span>
        </div>
        <details className="help">
          <summary>how to set up sync</summary>
          <ol>
            <li>
              github → settings → developer settings → personal access tokens →{' '}
              <em>tokens (classic)</em> → generate. tick only the <code>gist</code> scope.
            </li>
            <li>
              pick a passphrase. your stash is encrypted with it <em>before</em> it leaves the
              device — github only ever stores ciphertext. lose the passphrase and the synced copy
              is unrecoverable.
            </li>
            <li>tap “sync now”. a private gist is created and its id appears above.</li>
            <li>
              on your other devices: same token, same passphrase, then sync. bounty finds the
              existing gist on the account itself — don't paste an id unless you mean to point at
              a particular one.
            </li>
          </ol>
          <p className="muted small">
            bounty keeps its own gist · it never shares storage with anchor or helm.
          </p>
        </details>
      </div>

      <ConnectorCard />

      <div className="card">
        <h2>your data</h2>
        <div className="row">
          <button onClick={exportJSON}>export json</button>
          <button onClick={() => fileRef.current?.click()}>import json</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void importJSON(f)
              e.target.value = ''
            }}
          />
          {importMsg && <span className="muted small">{importMsg}</span>}
        </div>
        {/* this has to stay true as features land — the connector changed it once */}
        <p className="muted small">
          everything lives in this browser · no ai in the app, no analytics, no sharing.{' '}
          {shareOn()
            ? 'it leaves the device two ways: your encrypted gist, and the claude connector above — which gets everything except ideas you mark hidden.'
            : 'nothing leaves the device except through your own encrypted gist.'}
        </p>
        {erasing ? (
          <div className="row">
            <button className="btn-danger btn-small" onClick={eraseLocal}>
              sure? erase everything on this device
            </button>
            <button className="btn-small btn-ghost" onClick={() => setErasing(false)}>
              ×
            </button>
          </div>
        ) : (
          <button className="btn-small danger-hover" onClick={() => setErasing(true)}>
            erase all local data
          </button>
        )}
      </div>
    </div>
  )
}
