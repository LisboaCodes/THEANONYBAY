import { Link } from 'react-router-dom'
import { setPrefs } from '../lib/prefs.js'

/** Confirmação de idade antes de mostrar conteúdo adulto. */
export default function AgeGate () {
  return (
    <div className="age-gate">
      <div className="age-gate-icon">🔞</div>
      <h2>Conteúdo adulto</h2>
      <p>
        Esta área tem conteúdo sexualmente explícito. Ao continuar, você confirma que tem <b>18 anos ou mais</b> e
        que a lei do seu país permite acessar esse tipo de material.
      </p>
      <p className="small muted">
        Viu conteúdo íntimo publicado sem consentimento ou envolvendo menores? Denuncie como prioritário: ele é
        ocultado na hora e revisado pela moderação.
      </p>
      <div className="actions center">
        <button className="btn primary lg" onClick={() => setPrefs({ showAdult: true })}>Tenho 18 anos ou mais</button>
        <Link to="/" className="btn ghost lg">Voltar</Link>
      </div>
      <div className="tiny muted">Você pode desligar isso a qualquer momento em Configurações.</div>
    </div>
  )
}
