import { Link } from 'react-router-dom'
import { clock, timeAgo } from '../lib/format.js'

/** Comentário; se marcado num momento do vídeo, mostra o tempo clicável. */
export default function Comment ({ comment: c, onSeek, infohash }) {
  const time = c.video_time != null && (
    onSeek
      ? <button className="timecode" onClick={() => onSeek(c.video_time)}>{clock(c.video_time)}</button>
      : <Link className="timecode" to={`/watch/${infohash}?t=${Math.floor(c.video_time)}`}>{clock(c.video_time)}</Link>
  )
  return (
    <div className="comment">
      <div className="comment-head">
        <Link to={`/u/${c.username}`} className="strong">{c.username}</Link>
        {c.role !== 'user' && <span className="role">{c.role}</span>}
        <span className="small muted">{timeAgo(c.created_at)}</span>
      </div>
      <div className="comment-body">{time} {c.body}</div>
    </div>
  )
}
