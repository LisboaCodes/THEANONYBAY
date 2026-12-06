import { useEffect, useState } from 'react'
import { publish } from '../lib/p2p.js'

/** Voto ▲ (evento assinado). Clicar de novo retira o voto. Atualiza na hora, sem esperar a rede. */
export default function VoteButton ({ infohash, score = 0, myVote = 0, vertical = true }) {
  const [state, setState] = useState({ score, mine: myVote })
  useEffect(() => setState({ score, mine: myVote }), [score, myVote])

  const toggle = async (e) => {
    e.preventDefault()
    e.stopPropagation()
    const value = state.mine ? 0 : 1
    setState(s => ({ score: s.score + (value - s.mine), mine: value }))
    try {
      await publish('vote', { target: infohash, value })
    } catch {
      setState({ score, mine: myVote })
    }
  }

  return (
    <button className={`vote ${vertical ? 'vote-v' : ''} ${state.mine ? 'voted' : ''}`} onClick={toggle} title={state.mine ? 'Retirar voto' : 'Votar'}>
      <span className="vote-arrow">▲</span>
      <span className="vote-score">{state.score}</span>
    </button>
  )
}
