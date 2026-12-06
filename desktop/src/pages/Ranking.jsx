import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'
import { bytes, ratio } from '../lib/format.js'

export default function Ranking () {
  const [rows, setRows] = useState([])
  useEffect(() => { api('/leaderboard').then(setRows).catch(() => {}) }, [])

  return (
    <div>
      <h1>Ranking de quem mais compartilha</h1>
      <p className="muted">Quem faz seed mantém os filmes vivos para todo mundo.</p>
      <div className="card">
        <table className="table">
          <thead>
            <tr><th>#</th><th>Membro</th><th>Enviado</th><th>Baixado</th><th>Ratio</th><th>Horas de seed</th><th>Pontos</th></tr>
          </thead>
          <tbody>
            {rows.map((u, i) => (
              <tr key={u.id}>
                <td>{i + 1}</td>
                <td><Link to={`/u/${u.username}`}>{u.username}</Link></td>
                <td className="good">{bytes(u.uploaded)}</td>
                <td>{bytes(u.downloaded)}</td>
                <td>{ratio(u.ratio)}</td>
                <td>{u.seedHours}</td>
                <td>{u.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
