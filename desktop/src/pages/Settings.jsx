import { useEffect, useState } from 'react'
import { getNodes, onNodeChange } from '../lib/api.js'
import { setPrefs, usePrefs } from '../lib/prefs.js'
import { useP2PStatus } from '../lib/p2p.js'

export default function Settings () {
  const prefs = usePrefs()
  const p2p = useP2PStatus()
  const [s, setS] = useState(null)
  const [saved, setSaved] = useState(false)
  const [nodes, setNodes] = useState(getNodes())

  useEffect(() => { window.anony.settings.get().then(setS).catch(() => {}) }, [])
  useEffect(() => onNodeChange(() => setNodes(getNodes())), [])

  const save = async (patch) => {
    const next = await window.anony.settings.set(patch)
    setS(prev => ({ ...prev, ...next }))
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  if (!s) return <div className="post skeleton" />

  return (
    <div className="settings">
      <div className="page-head">
        <h1>⚙ Configurações</h1>
        {saved && <span className="good small">✓ Salvo</span>}
      </div>

      <section className="card settings-section">
        <h3>Downloads</h3>
        <div className="setting">
          <div>
            <div className="strong">Pasta de download</div>
            <div className="small muted">{s.downloadPath || s.defaultDownloadPath}</div>
          </div>
          <div className="actions">
            <button className="btn small" onClick={async () => { const dir = await window.anony.pick('folder'); if (dir) save({ downloadPath: dir }) }}>Alterar</button>
            {s.downloadPath && <button className="btn small ghost" onClick={() => save({ downloadPath: null })}>Padrão</button>}
          </div>
        </div>
        <div className="setting">
          <div>
            <div className="strong">Limite de download</div>
            <div className="small muted">KB/s. 0 = sem limite.</div>
          </div>
          <input type="number" min="0" className="num" defaultValue={s.maxDownloadKBps} onBlur={e => save({ maxDownloadKBps: e.target.value })} />
        </div>
        <div className="setting">
          <div>
            <div className="strong">Limite de upload (seed)</div>
            <div className="small muted">KB/s. 0 = sem limite. Limitar demais derruba o seu ratio.</div>
          </div>
          <input type="number" min="0" className="num" defaultValue={s.maxUploadKBps} onBlur={e => save({ maxUploadKBps: e.target.value })} />
        </div>
      </section>

      <section className="card settings-section">
        <h3>Sistema</h3>
        <Toggle label="Iniciar com o Windows" hint="Continua fazendo seed sem você abrir o app." checked={s.startWithSystem} onChange={v => save({ startWithSystem: v })} />
        <Toggle label="Iniciar minimizado na bandeja" hint="Quando abre junto com o Windows." checked={s.startMinimized} onChange={v => save({ startMinimized: v })} />
        <div className="setting">
          <div>
            <div className="strong">Modo pouca memória</div>
            <div className="small muted">Desliga o pré-carregamento de filmes. {s.lowMemoryNow ? 'Ativo agora: a memória livre está baixa.' : ''}</div>
          </div>
          <select className="sel" value={s.lowMemoryMode} onChange={e => save({ lowMemoryMode: e.target.value })}>
            <option value="auto">Automático</option>
            <option value="on">Sempre</option>
            <option value="off">Nunca</option>
          </select>
        </div>
      </section>

      <section className="card settings-section">
        <h3>Conteúdo</h3>
        <Toggle
          label="Mostrar conteúdo adulto (+18)"
          hint="Ao ligar, você confirma ter 18 anos ou mais."
          checked={prefs.showAdult}
          onChange={v => setPrefs({ showAdult: v })}
        />
        <Toggle label="Borrar capas +18" hint="As capas aparecem ao passar o mouse." checked={prefs.blurAdult} onChange={v => setPrefs({ blurAdult: v })} />
      </section>

      <section className="card settings-section">
        <h3>Rede</h3>
        <div className="small muted">Super nós (o app troca sozinho quando um cai):</div>
        <ul className="node-list">
          {nodes.map(n => <li key={n.url}><span className={`dot ${n.active ? 'on' : ''}`} /> {n.url} {n.active && <span className="chip chip-p2p">em uso</span>}</li>)}
        </ul>
        <div className="small muted">
          Rede P2P: {p2p?.peers ?? '—'} peers · {p2p?.events ?? '—'} eventos · seu nó <code>{p2p?.pubkey?.slice(0, 12)}…</code>
        </div>
      </section>
    </div>
  )
}

function Toggle ({ label, hint, checked, onChange }) {
  return (
    <label className="setting toggle-row">
      <div>
        <div className="strong">{label}</div>
        {hint && <div className="small muted">{hint}</div>}
      </div>
      <span className={`switch ${checked ? 'on' : ''}`}>
        <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} hidden />
        <span className="knob" />
      </span>
    </label>
  )
}
