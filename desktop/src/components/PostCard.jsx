import { Link, useNavigate } from 'react-router-dom'
import { bytes, timeAgo, CATEGORY_LABELS } from '../lib/format.js'
import { CATEGORY_ICONS } from '../App.jsx'
import Poster from './Poster.jsx'
import VoteButton from './VoteButton.jsx'
import { isAdult, usePrefs } from '../lib/prefs.js'

/** Card de um torrent no feed, estilo post de rede social. */
export default function PostCard ({ t }) {
  const navigate = useNavigate()
  const prefs = usePrefs()
  const blur = isAdult(t) && prefs.blurAdult
  const text = t.overview || t.excerpt
  const open = () => navigate(`/t/${t.infohash}`)

  return (
    <article className="post" onClick={open}>
      <VoteButton infohash={t.infohash} score={t.vote_score || 0} myVote={t.my_vote || 0} />
      <Poster url={t.poster_url} title={t.title} className={`post-poster ${blur ? 'nsfw' : ''}`} />
      <div className="post-body">
        <div className="post-meta">
          <Link to={`/?c=${t.category}`} onClick={e => e.stopPropagation()} className="channel-tag">
            {CATEGORY_ICONS[t.category]} #{(CATEGORY_LABELS[t.category] || t.category).toLowerCase()}
          </Link>
          <span>·</span>
          <span>por <Link to={`/u/${t.uploader}`} onClick={e => e.stopPropagation()}>{t.uploader || 'anônimo'}</Link></span>
          <span>·</span>
          <span>{timeAgo(t.created_at)}</span>
          {t.offline && <span className="chip chip-p2p" title="Lido da rede P2P (servidor fora do ar)">P2P</span>}
        </div>
        <h2 className="post-title">
          {t.title}
          {t.tmdb_rating != null && <span className="chip chip-star">★ {t.tmdb_rating}</span>}
        </h2>
        {text && <p className="post-text">{text}</p>}
        <div className="post-stats">
          {t.size != null && <span>💾 {bytes(t.size)}</span>}
          {t.seeders != null && <span className="good" title="Seeders">▲ {t.seeders}</span>}
          {t.leechers != null && <span title="Leechers">▼ {t.leechers}</span>}
          {t.snatches != null && <span title="Downloads na comunidade">⬇ {t.snatches}</span>}
          {t.rating != null && <span title={`${t.rating_count} avaliações`}>★ {t.rating}</span>}
          {t.genres && <span className="muted">{t.genres}</span>}
        </div>
        <div className="post-actions" onClick={e => e.stopPropagation()}>
          <button className="pill primary" onClick={() => navigate(`/watch/${t.infohash}`)}>▶ Assistir</button>
          <button className="pill" onClick={open}>💬 {t.comment_count} comentário{t.comment_count === 1 ? '' : 's'}</button>
        </div>
      </div>
    </article>
  )
}
