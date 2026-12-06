import { useState } from 'react'
import { api } from '../lib/api.js'

export const REPORT_KINDS = [
  ['minor', '🚨 Envolve menor de idade', true],
  ['nonconsensual', '🚨 Conteúdo íntimo sem consentimento', true],
  ['fake', 'Fake / não é o que diz'],
  ['virus', 'Vírus ou malware'],
  ['copyright', 'Violação de direitos autorais'],
  ['spam', 'Spam'],
  ['other', 'Outro motivo']
]

/** Denúncia com tipo; os marcados com 🚨 são prioritários e ocultam o conteúdo após 2 denúncias. */
export default function ReportForm ({ infohash, onDone }) {
  const [kind, setKind] = useState('fake')
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const priority = REPORT_KINDS.find(k => k[0] === kind)?.[2]

  const submit = async (e) => {
    e.preventDefault()
    try {
      const res = await api(`/torrents/${infohash}/report`, { method: 'POST', body: { kind, reason } })
      onDone(res.autoHidden
        ? 'Denúncia enviada. O conteúdo foi ocultado imediatamente e vai para revisão da moderação.'
        : 'Denúncia enviada para a moderação. Obrigado!')
    } catch (err) {
      setError(err.message)
    }
  }

  return (
    <form className="report-box" onSubmit={submit}>
      <div className="report-kinds">
        {REPORT_KINDS.map(([key, label, urgent]) => (
          <label key={key} className={`report-kind ${kind === key ? 'active' : ''} ${urgent ? 'urgent' : ''}`}>
            <input type="radio" name="kind" value={key} checked={kind === key} onChange={() => setKind(key)} hidden />
            {label}
          </label>
        ))}
      </div>
      <input placeholder={priority ? 'Detalhes (opcional)' : 'Explique o que há de errado'} value={reason} onChange={e => setReason(e.target.value)} />
      {priority && <div className="small warn">Denúncias prioritárias ocultam o conteúdo na hora quando duas pessoas denunciam. Use só quando for o caso.</div>}
      {error && <div className="error">{error}</div>}
      <button className="btn danger" disabled={kind === 'other' && !reason.trim()}>Enviar denúncia</button>
    </form>
  )
}
