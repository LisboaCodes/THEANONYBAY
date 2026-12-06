import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useAuth } from '../lib/auth.jsx'
import { bytes, CATEGORY_LABELS } from '../lib/format.js'
import { bytesToBase64, fileToBytes, sourceFor } from '../lib/torrent.js'
import TmdbPicker from '../components/TmdbPicker.jsx'
import { publish } from '../lib/p2p.js'

// Trackers públicos adicionados aos torrents criados no app, além do tracker da comunidade
const PUBLIC_TRACKERS = ['udp://tracker.opentrackr.org:1337/announce', 'udp://open.demonii.com:1337/announce']
const TMDB_CATEGORIES = ['filmes', 'series', 'animacao', 'documentarios']

const MODES = [
  ['file', 'Enviar .torrent'],
  ['create', 'Criar dos meus arquivos'],
  ['magnet', 'Magnet link']
]

export default function Post () {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [config, setConfig] = useState({ tmdb: false })
  const [mode, setMode] = useState('file')
  const [torrent, setTorrent] = useState(null) // { bytes, name, length? }
  const [magnet, setMagnet] = useState('')
  const [seedDir, setSeedDir] = useState(null)
  const [seedNow, setSeedNow] = useState(true)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState({ title: '', category: 'filmes', description: '' })
  const [tmdb, setTmdb] = useState(null)
  const [cover, setCover] = useState(null) // { base64, preview }
  const [adultConsent, setAdultConsent] = useState(false)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }))

  useEffect(() => { api('/config').then(setConfig).catch(() => {}) }, [])

  const switchMode = (m) => {
    setMode(m)
    setTorrent(null)
    setMagnet('')
    setSeedDir(null)
    setTmdb(null)
    setError(null)
  }

  const pickTorrentFile = async (e) => {
    const file = e.target.files[0]
    if (!file) return
    setTorrent({ bytes: await fileToBytes(file), name: file.name.replace(/\.torrent$/i, '') })
  }

  const createFromDisk = async (kind) => {
    const inputPath = await window.anony.pick(kind)
    if (!inputPath) return
    setCreating(true)
    setError(null)
    try {
      const created = await window.anony.createTorrent(inputPath, { announce: [user.announceUrl, ...PUBLIC_TRACKERS] })
      setTorrent({ bytes: created.torrentFile, name: created.name, length: created.length })
    } catch (err) {
      setError(err.message)
    } finally {
      setCreating(false)
    }
  }

  const pickCover = async (e) => {
    const file = e.target.files[0]
    if (!file) return
    const bytesArr = await fileToBytes(file)
    setCover({ base64: bytesToBase64(bytesArr), preview: URL.createObjectURL(file) })
  }

  const magnetName = (() => {
    try { return new URLSearchParams(magnet.slice(magnet.indexOf('?') + 1)).get('dn') } catch { return null }
  })()
  const releaseName = mode === 'magnet' ? magnetName : torrent?.name
  const hasSource = mode === 'magnet' ? /^magnet:\?/i.test(magnet.trim()) : !!torrent
  const useTmdb = config.tmdb && TMDB_CATEGORIES.includes(form.category)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      // 1) o servidor lê o .torrent/magnet, busca no TMDB e devolve o conteúdo do post
      const content = await api('/torrents/prepare', {
        method: 'POST',
        body: {
          ...form,
          torrentFile: torrent ? bytesToBase64(torrent.bytes) : undefined,
          magnet: mode === 'magnet' ? magnet.trim() : undefined,
          tmdb: useTmdb && tmdb ? { type: tmdb.type, id: tmdb.id } : undefined,
          cover: cover?.base64
        }
      })
      // 2) você assina o post com a sua chave; ele vai para a rede P2P e para o servidor
      await publish('post', content)
      const { infohash } = content
      // Torrents criados no app já estão em seed; nos outros, começa a semear com o .torrent/magnet personalizado
      if (mode !== 'create' && seedNow) {
        const t = await api(`/torrents/${infohash}`)
        window.anony.add(await sourceFor(t), t.title, { dir: seedDir || undefined }).catch(() => {})
      }
      navigate(`/t/${infohash}`)
    } catch (err) {
      if (err.status === 409 && err.data?.infohash) return navigate(`/t/${err.data.infohash}`)
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="post-page">
      <h1>Postar torrent</h1>
      <form className="card form" onSubmit={submit}>
        <div className="tabs">
          {MODES.map(([key, label]) => (
            <button type="button" key={key} className={mode === key ? 'active' : ''} onClick={() => switchMode(key)}>{label}</button>
          ))}
        </div>

        {mode === 'file' && (
          <>
            <label className="dropzone">
              <input type="file" accept=".torrent,application/x-bittorrent" onChange={pickTorrentFile} hidden />
              {torrent ? <span>📄 <strong>{torrent.name}.torrent</strong></span> : <span>Clique para escolher o arquivo <strong>.torrent</strong></span>}
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={seedNow} onChange={e => setSeedNow(e.target.checked)} />
              Começar a compartilhar agora
            </label>
            {seedNow && (
              <div className="seed-dir small">
                <button type="button" className="btn small" onClick={async () => setSeedDir(await window.anony.pick('folder'))}>
                  Já tenho os arquivos: escolher pasta
                </button>
                <span className="muted">{seedDir ? `Semeando de: ${seedDir}` : 'Escolha a pasta onde os arquivos (ou a pasta do torrent) estão. Sem pasta, o app baixa de quem já tem.'}</span>
              </div>
            )}
          </>
        )}

        {mode === 'create' && (
          <div className="create-box">
            {!torrent && !creating && (
              <>
                <p className="muted small">Escolha um arquivo ou uma pasta. O app gera o .torrent, já usando o tracker da comunidade, e começa a semear direto dali, sem copiar nada.</p>
                <div className="actions">
                  <button type="button" className="btn" onClick={() => createFromDisk('file')}>Escolher arquivo</button>
                  <button type="button" className="btn" onClick={() => createFromDisk('folder')}>Escolher pasta</button>
                </div>
              </>
            )}
            {creating && <div className="muted">Gerando o torrent (calculando hashes, pode demorar em arquivos grandes)…</div>}
            {torrent && <div>✅ <strong>{torrent.name}</strong> · {bytes(torrent.length)} · já está em seed</div>}
          </div>
        )}

        {mode === 'magnet' && (
          <>
            <label>
              Magnet link
              <input value={magnet} onChange={e => setMagnet(e.target.value)} placeholder="magnet:?xt=urn:btih:…" />
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={seedNow} onChange={e => setSeedNow(e.target.checked)} />
              Adicionar aos meus torrents e começar a compartilhar
            </label>
          </>
        )}

        <label>
          Categoria
          <select value={form.category} onChange={set('category')}>
            {Object.entries(CATEGORY_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>

        {form.category === 'adulto' && (
          <label className="checkbox consent">
            <input type="checkbox" checked={adultConsent} onChange={e => setAdultConsent(e.target.checked)} />
            <span>Confirmo que <b>todas as pessoas</b> neste conteúdo são <b>maiores de 18 anos</b> e <b>consentiram</b> com a gravação e a publicação. Conteúdo íntimo publicado sem consentimento ou envolvendo menores resulta em remoção imediata e banimento.</span>
          </label>
        )}

        {useTmdb && hasSource && (
          <div>
            <div className="label">Informações do TMDB {tmdb && <span className="good small">· {tmdb.title} ({tmdb.year}) selecionado</span>}</div>
            <TmdbPicker key={releaseName} guessName={releaseName} selected={tmdb} onSelect={setTmdb} />
          </div>
        )}
        {TMDB_CATEGORIES.includes(form.category) && !config.tmdb && (
          <div className="small muted">TMDB não configurado no servidor: envie uma capa manualmente.</div>
        )}

        <label>
          Título {useTmdb && tmdb && <span className="small muted">(opcional, padrão: “{tmdb.title}{tmdb.year ? ` (${tmdb.year})` : ''}”)</span>}
          <input value={form.title} onChange={set('title')} placeholder={releaseName || 'Nome (ano) — qualidade'} />
        </label>

        {!(useTmdb && tmdb) && (
          <div className="cover-row">
            {cover && <img src={cover.preview} alt="" className="cover-preview" />}
            <label className="btn small">
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={pickCover} hidden />
              {cover ? 'Trocar capa' : 'Enviar capa (opcional)'}
            </label>
          </div>
        )}

        <label>
          Descrição
          <textarea rows={5} value={form.description} onChange={set('description')}
            placeholder="Qualidade, idioma, legendas, licença do conteúdo…" />
        </label>
        <p className="small muted">
          Só poste conteúdo que você tem direito de compartilhar (domínio público, Creative Commons, software livre, obras próprias).
          Conteúdo denunciado é revisado pela moderação.
        </p>
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy || creating || !hasSource || (form.category === 'adulto' && !adultConsent)}>{busy ? 'Postando…' : 'Postar'}</button>
      </form>
    </div>
  )
}
