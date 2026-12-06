import { useState } from 'react'
import { useAuth } from '../lib/auth.jsx'
import logo from '../assets/logo.png'

export default function Login () {
  const { login, register } = useAuth()
  const [mode, setMode] = useState('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [email, setEmail] = useState('')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      if (mode === 'login') await login(username, password)
      else await register(username, password, email)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <div className="login-pitch">
        <img src={logo} alt="TheAnonyBay" className="login-logo" />
        <h1>Baixe, assista e compartilhe junto com a comunidade.</h1>
        <ul className="rules">
          <li><strong>Assista enquanto baixa:</strong> filmes tocam direto no app.</li>
          <li><strong>Quem assiste, compartilha:</strong> você faz seed enquanto assiste e depois do download, até chegar a ratio 1.0 ou 30 min de seed.</li>
          <li><strong>Ratio importa:</strong> depois de 5 GB baixados, é preciso ratio 0.3 para continuar assistindo no app.</li>
          <li><strong>Comunidade:</strong> comente, avalie e denuncie conteúdo falso ou que viole direitos.</li>
        </ul>
      </div>

      <form className="card login-form" onSubmit={submit}>
        <div className="tabs">
          <button type="button" className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Entrar</button>
          <button type="button" className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>Criar conta</button>
        </div>
        <label>
          Usuário
          <input value={username} onChange={e => setUsername(e.target.value)} autoFocus autoComplete="username" />
        </label>
        <label>
          Senha
          <input type="password" value={password} onChange={e => setPassword(e.target.value)}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
        </label>
        {mode === 'register' && (
          <label>
            E-mail <span className="small muted">(opcional, só a administração vê)</span>
            <input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" />
          </label>
        )}
        {mode === 'register' && <p className="small muted">Ao criar a conta você concorda com as regras de seed e de conteúdo da comunidade.</p>}
        {error && <div className="error">{error}</div>}
        <button className="btn primary" disabled={busy}>{mode === 'login' ? 'Entrar' : 'Criar conta'}</button>
      </form>
    </div>
  )
}
