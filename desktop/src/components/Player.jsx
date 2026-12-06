import { useCallback, useEffect, useRef, useState } from 'react'
import { clock, speed } from '../lib/format.js'
import { srtToVtt } from '../lib/torrent.js'

const SKIP_SECONDS = 10
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2]
const SUB_SIZES = [['sm', 'Pequena'], ['md', 'Média'], ['lg', 'Grande'], ['xl', 'Enorme']]
const HIDE_CONTROLS_MS = 2800
const PREFS_KEY = 'anonybay.player'
const LANGUAGES = {
  pt: 'Português', por: 'Português', 'pt-br': 'Português (BR)', pob: 'Português (BR)', en: 'Inglês', eng: 'Inglês',
  es: 'Espanhol', spa: 'Espanhol', ja: 'Japonês', jpn: 'Japonês', fr: 'Francês', fre: 'Francês', fra: 'Francês',
  it: 'Italiano', ita: 'Italiano', de: 'Alemão', ger: 'Alemão', deu: 'Alemão', ko: 'Coreano', kor: 'Coreano'
}
const isPortuguese = (text = '') => /^(pt|por|pob)\b|portugu|pt[-_ ]?br|dublad/i.test(text)

/** Nome da faixa de áudio: o título do arquivo quando é útil, senão o idioma ("SoundHandler" não diz nada). */
function audioLabel (track, index) {
  const lang = LANGUAGES[(track.language || '').toLowerCase()]
  const name = track.label && !/handler|^track\s*\d*$|^und$/i.test(track.label) ? track.label : ''
  if (name && lang && !name.toLowerCase().includes(lang.slice(0, 5).toLowerCase())) return `${name} · ${lang}`
  return name || lang || (track.language && track.language !== 'und' ? track.language.toUpperCase() : `Faixa ${index + 1}`)
}

// Falas sem marcação: tags WebVTT (<i>, <c.cor>) e comandos ASS que às vezes vêm no .srt ({\an8})
const cleanCue = (text = '') => text.replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim()

function loadPrefs () {
  try { return { volume: 1, muted: false, subSize: 'md', subsOn: true, ...JSON.parse(localStorage.getItem(PREFS_KEY)) } } catch { return { volume: 1, muted: false, subSize: 'md', subsOn: true } }
}
function savePrefs (patch) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch })) } catch {}
}

const toVttUrl = (text, name = '') => {
  const vtt = /^﻿?WEBVTT/.test(text) || /\.vtt$/i.test(name) ? text : srtToVtt(text)
  return URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
}

/**
 * Player no estilo dos serviços de streaming: controles por cima do vídeo que somem sozinhos,
 * legendas (do torrent ou enviadas) com tamanho e atraso ajustáveis, troca de faixa de áudio e tela cheia.
 */
export default function Player ({ stream, title, fileName, startAt = 0, loadingText, stats, error, onTime, playerRef, onExternal }) {
  const boxRef = useRef(null)
  const videoRef = useRef(null)
  const barRef = useRef(null)
  const fileRef = useRef(null)
  const hideTimer = useRef(null)
  const originalCueTimes = useRef(new WeakMap())
  const prefs = useRef(loadPrefs()).current

  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(true)
  const [playError, setPlayError] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [bufferedEnd, setBufferedEnd] = useState(0)
  const [volume, setVolume] = useState(prefs.volume)
  const [muted, setMuted] = useState(prefs.muted)
  const [rate, setRate] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [controls, setControls] = useState(true)
  const [menu, setMenu] = useState(null) // 'subs' | 'audio' | 'speed'
  const [flash, setFlash] = useState(null)
  const [hover, setHover] = useState(null) // { x, time } sobre a barra de progresso
  const [subs, setSubs] = useState([]) // { id, label, url }
  const [activeSub, setActiveSub] = useState(null)
  const [subSize, setSubSize] = useState(prefs.subSize)
  const [subDelay, setSubDelay] = useState(0)
  const [cueText, setCueText] = useState('')
  const [boxHeight, setBoxHeight] = useState(400)
  const [audioTracks, setAudioTracks] = useState(null) // null = navegador sem suporte a faixas
  const [activeAudio, setActiveAudio] = useState(0)
  const [noAudio, setNoAudio] = useState(false) // true = imagem sem som decodificado (AC3/DTS); 'dismissed' = aviso fechado

  // Alguns segundos depois de começar: se nenhuma faixa de áudio foi reconhecida e nada de som foi
  // decodificado, o áudio está num formato que o Chromium não toca (comum em MKV com AC3/DTS)
  useEffect(() => {
    if (!playing || noAudio) return
    const timer = setTimeout(() => {
      const video = videoRef.current
      if (!video || video.paused) return
      if ((video.audioTracks?.length ?? 1) === 0 || video.webkitAudioDecodedByteCount === 0) setNoAudio(true)
    }, 4000)
    return () => clearTimeout(timer)
  }, [playing, noAudio])

  const showFlash = useCallback((text) => {
    setFlash(text)
    clearTimeout(showFlash.timer)
    showFlash.timer = setTimeout(() => setFlash(null), 700)
  }, [])

  useEffect(() => { if (stream && !stream.browserPlayable) setPlayError(true) }, [stream])

  // Legendas que vêm no torrent (.srt vira WebVTT, que o <video> entende)
  useEffect(() => {
    if (!stream?.subtitles?.length) return
    let created = []
    Promise.all(stream.subtitles.map(async (s, i) => ({ id: `t${i}`, label: s.label, url: toVttUrl(await (await fetch(s.url)).text(), s.url) })))
      .then(list => {
        created = list
        setSubs(prev => [...list, ...prev.filter(s => s.id.startsWith('f'))])
        if (prefs.subsOn) setActiveSub(cur => cur ?? (list.find(s => isPortuguese(s.label)) || list[0]).id)
      })
      .catch(() => {})
    return () => created.forEach(s => URL.revokeObjectURL(s.url))
  }, [stream, prefs.subsOn])

  // A faixa escolhida fica "hidden" (o navegador calcula as falas, mas quem desenha é o player,
  // para a legenda subir quando os controles aparecem); as outras ficam desativadas
  useEffect(() => {
    const tracks = videoRef.current?.textTracks
    if (!tracks) return
    let active = null
    subs.forEach((s, i) => {
      if (!tracks[i]) return
      tracks[i].mode = s.id === activeSub ? 'hidden' : 'disabled'
      if (s.id === activeSub) active = tracks[i]
    })
    setCueText('')
    if (!active) return
    const onCue = () => setCueText([...(active.activeCues || [])].map(c => cleanCue(c.text)).join('\n'))
    active.addEventListener('cuechange', onCue)
    onCue()
    return () => active.removeEventListener('cuechange', onCue)
  }, [subs, activeSub, stream])

  // Atraso da legenda: desloca os tempos de cada fala a partir dos originais
  const applyDelay = useCallback(() => {
    const tracks = videoRef.current?.textTracks
    if (!tracks) return
    for (const track of tracks) {
      for (const cue of track.cues || []) {
        if (!originalCueTimes.current.has(cue)) originalCueTimes.current.set(cue, [cue.startTime, cue.endTime])
        const [start, end] = originalCueTimes.current.get(cue)
        cue.startTime = Math.max(0, start + subDelay)
        cue.endTime = Math.max(0.1, end + subDelay)
      }
    }
  }, [subDelay])
  useEffect(() => { applyDelay() }, [applyDelay])

  // Faixas de áudio (DUAL: dublado + original). Prefere português quando existir.
  const readAudioTracks = useCallback(() => {
    const list = videoRef.current?.audioTracks
    if (!list) return setAudioTracks(null)
    const tracks = [...list].map((t, i) => ({ index: i, label: audioLabel(t, i), language: t.language, enabled: t.enabled }))
    setAudioTracks(tracks)
    const pt = tracks.find(t => isPortuguese(t.language) || isPortuguese(t.label))
    const chosen = pt && tracks.length > 1 ? pt.index : Math.max(0, tracks.findIndex(t => t.enabled))
    selectAudio(chosen, false)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const selectAudio = (index, announce = true) => {
    const list = videoRef.current?.audioTracks
    if (!list) return
    for (let i = 0; i < list.length; i++) list[i].enabled = i === index
    setActiveAudio(index)
    if (announce && list[index]) showFlash(`🔈 ${audioLabel(list[index], index)}`)
  }

  // ---------- Controles ----------

  const v = () => videoRef.current
  const togglePlay = useCallback(() => {
    const video = v()
    if (!video) return
    if (video.paused) { video.play().catch(() => {}); showFlash('▶') } else { video.pause(); showFlash('⏸') }
  }, [showFlash])
  const skip = useCallback((delta) => {
    const video = v()
    if (!video) return
    video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta))
    showFlash(delta > 0 ? `+${delta}s` : `${delta}s`)
  }, [showFlash])
  const seekTo = useCallback((sec, play = true) => {
    const video = v()
    if (!video) return
    video.currentTime = Math.max(0, sec)
    if (play) video.play().catch(() => {})
  }, [])
  const changeVolume = useCallback((next) => {
    const video = v()
    if (!video) return
    const vol = Math.max(0, Math.min(1, next))
    video.volume = vol
    video.muted = vol === 0
    setVolume(vol)
    setMuted(vol === 0)
    savePrefs({ volume: vol, muted: vol === 0 })
  }, [])
  const toggleMute = useCallback(() => {
    const video = v()
    if (!video) return
    video.muted = !video.muted
    if (!video.muted && video.volume === 0) { video.volume = 0.5; setVolume(0.5) }
    setMuted(video.muted)
    savePrefs({ muted: video.muted })
    showFlash(video.muted ? '🔇' : '🔊')
  }, [showFlash])
  const setSpeed = (next) => {
    setRate(next)
    if (v()) v().playbackRate = next
    showFlash(`${next}×`)
    setMenu(null)
  }
  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) document.exitFullscreen()
    else boxRef.current?.requestFullscreen()
  }, [])
  const chooseSub = (id) => {
    setActiveSub(id)
    prefs.subsOn = id != null
    savePrefs({ subsOn: id != null })
    showFlash(id ? `💬 ${subs.find(s => s.id === id)?.label}` : 'Legendas desligadas')
  }
  const toggleSubs = useCallback(() => {
    if (!subs.length) return showFlash('Sem legenda: envie uma pelo menu 💬')
    chooseSub(activeSub ? null : (subs.find(s => isPortuguese(s.label)) || subs[0]).id)
  }, [subs, activeSub]) // eslint-disable-line react-hooks/exhaustive-deps

  const uploadSub = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const text = await file.text()
    const sub = { id: `f${Date.now()}`, label: file.name.replace(/\.(srt|vtt)$/i, ''), url: toVttUrl(text, file.name) }
    setSubs(prev => [...prev, sub])
    setActiveSub(sub.id)
    setSubDelay(0)
    showFlash('💬 Legenda carregada')
  }

  // Comentários com tempo pulam para o momento certo
  useEffect(() => { if (playerRef) playerRef.current = { seek: seekTo } }, [playerRef, seekTo])

  // Controles somem depois de alguns segundos parado, só com o vídeo rodando e nenhum menu aberto
  const poke = useCallback(() => {
    setControls(true)
    clearTimeout(hideTimer.current)
    hideTimer.current = setTimeout(() => setControls(false), HIDE_CONTROLS_MS)
  }, [])
  useEffect(() => () => clearTimeout(hideTimer.current), [])
  const controlsVisible = controls || !playing || !!menu || waiting

  // Os menus nunca passam da altura do player (ele corta o que sai da borda)
  useEffect(() => {
    if (!boxRef.current) return
    const observer = new ResizeObserver(([entry]) => setBoxHeight(entry.contentRect.height))
    observer.observe(boxRef.current)
    return () => observer.disconnect()
  }, [])
  const menuMax = Math.max(140, boxHeight - 90)

  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  // Atalhos: espaço/K pausa, ←/→ 10 s, ↑/↓ volume, F tela cheia, M mudo, C legenda, < > velocidade
  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || !videoRef.current) return
      const key = e.key.toLowerCase()
      const actions = {
        ' ': togglePlay, k: togglePlay,
        arrowright: () => skip(SKIP_SECONDS), l: () => skip(SKIP_SECONDS),
        arrowleft: () => skip(-SKIP_SECONDS), j: () => skip(-SKIP_SECONDS),
        arrowup: () => { changeVolume(videoRef.current.volume + 0.1); showFlash(`🔊 ${Math.round(Math.min(1, videoRef.current.volume) * 100)}%`) },
        arrowdown: () => { changeVolume(videoRef.current.volume - 0.1); showFlash(`🔉 ${Math.round(Math.max(0, videoRef.current.volume) * 100)}%`) },
        f: toggleFullscreen, m: toggleMute, c: toggleSubs,
        '>': () => setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(videoRef.current.playbackRate) + 1)] || 1),
        '<': () => setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(videoRef.current.playbackRate) - 1)] || 1),
        escape: () => setMenu(null)
      }
      if (!actions[key]) return
      e.preventDefault()
      actions[key]()
      poke()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [togglePlay, skip, changeVolume, toggleFullscreen, toggleMute, toggleSubs, poke, showFlash]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Barra de progresso ----------

  const timeAt = (clientX) => {
    const rect = barRef.current.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
    return { x: ratio * rect.width, time: ratio * (duration || 0) }
  }
  const onBarDown = (e) => {
    if (!duration) return
    barRef.current.setPointerCapture(e.pointerId)
    seekTo(timeAt(e.clientX).time, false)
  }
  const onBarMove = (e) => {
    if (!duration) return
    const at = timeAt(e.clientX)
    setHover(at)
    if (e.buttons === 1) seekTo(at.time, false)
  }

  const updateBuffered = () => {
    const video = v()
    if (!video) return
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime + 1 && video.buffered.end(i) >= video.currentTime) return setBufferedEnd(video.buffered.end(i))
    }
    setBufferedEnd(video.currentTime)
  }

  const pct = (n) => duration ? `${Math.min(100, (n / duration) * 100)}%` : '0%'
  const volumeIcon = muted || volume === 0 ? '🔇' : volume < 0.5 ? '🔉' : '🔊'

  return (
    <div
      ref={boxRef}
      className={`nplayer sub-${subSize} ${controlsVisible ? '' : 'idle'} ${fullscreen ? 'is-fullscreen' : ''}`}
      onMouseMove={poke}
      onMouseLeave={() => playing && !menu && setControls(false)}
    >
      {stream && !playError && (
        <video
          ref={videoRef}
          src={stream.url}
          autoPlay
          preload="auto"
          onClick={() => (menu ? setMenu(null) : togglePlay())}
          onDoubleClick={toggleFullscreen}
          onLoadedMetadata={(e) => {
            const video = e.currentTarget
            video.volume = volume
            video.muted = muted
            setDuration(video.duration || 0)
            if (startAt) video.currentTime = startAt
            readAudioTracks()
            video.audioTracks?.addEventListener?.('addtrack', readAudioTracks)
          }}
          onDurationChange={e => setDuration(e.currentTarget.duration || 0)}
          onWaiting={() => setWaiting(true)}
          onCanPlay={() => setWaiting(false)}
          onPlaying={() => { setWaiting(false); setPlaying(true) }}
          onPlay={() => { setPlaying(true); poke() }}
          onPause={() => setPlaying(false)}
          onTimeUpdate={e => { setCurrent(e.currentTarget.currentTime); onTime?.(e.currentTarget.currentTime); updateBuffered() }}
          onProgress={updateBuffered}
          onError={() => setPlayError(true)}
        >
          {subs.map(s => <track key={s.id} kind="subtitles" label={s.label} src={s.url} onLoad={applyDelay} />)}
        </video>
      )}

      {cueText && !playError && (
        <div className={`np-subs ${controlsVisible ? 'raised' : ''}`}>
          {cueText.split('\n').map((line, i) => <span key={i}>{line}</span>)}
        </div>
      )}

      {(waiting || !stream) && !playError && !error && (
        <div className="np-loading">
          <div className="spinner" />
          <div>{loadingText}</div>
          {stats && <div className="small">↓ {speed(stats.downloadSpeed)} · {stats.numPeers} peers · {(stats.progress * 100).toFixed(1)}% baixado</div>}
        </div>
      )}
      {flash && <div className="player-flash">{flash}</div>}
      {noAudio === true && !playError && (
        <div className="np-notice" onClick={e => e.stopPropagation()}>
          <span>🔇 Sem som: o áudio deste arquivo (AC3/DTS) não toca no player interno.</span>
          <button className="btn small primary" onClick={onExternal}>Abrir no VLC</button>
          <button className="np-link" onClick={() => setNoAudio('dismissed')}>Continuar sem som</button>
        </div>
      )}
      {playError && (
        <div className="np-overlay">
          <p>O player interno não toca esse formato ({fileName || stream?.fileName}).</p>
          <button className="btn primary" onClick={onExternal}>Abrir no VLC</button>
          <p className="small">O download e o seed continuam no app.</p>
        </div>
      )}
      {error && <div className="np-overlay"><div className="error">{error}</div></div>}

      {stream && !playError && (
        <>
          <div className="np-top">
            <div className="np-title">{title}</div>
            {fileName && <div className="np-file">{fileName}</div>}
          </div>

          {!playing && !waiting && <button className="np-bigplay" onClick={togglePlay} aria-label="Reproduzir">▶</button>}

          <div className="np-bottom" onClick={e => e.stopPropagation()}>
            <div
              ref={barRef}
              className="np-bar"
              onPointerDown={onBarDown}
              onPointerMove={onBarMove}
              onPointerLeave={() => setHover(null)}
            >
              <div className="np-bar-buffer" style={{ width: pct(bufferedEnd) }} />
              <div className="np-bar-played" style={{ width: pct(current) }} />
              <div className="np-bar-handle" style={{ left: pct(current) }} />
              {hover && <div className="np-bar-tip" style={{ left: hover.x }}>{clock(hover.time)}</div>}
            </div>

            <div className="np-row">
              <button className="np-btn np-main" onClick={togglePlay} title="Pausar/continuar (espaço)">{playing ? '⏸' : '▶'}</button>
              <button className="np-btn" onClick={() => skip(-SKIP_SECONDS)} title="Voltar 10 s (←)">⟲10</button>
              <button className="np-btn" onClick={() => skip(SKIP_SECONDS)} title="Avançar 10 s (→)">10⟳</button>
              <div className="np-volume">
                <button className="np-btn" onClick={toggleMute} title="Mudo (M)">{volumeIcon}</button>
                <input type="range" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={e => changeVolume(Number(e.target.value))} aria-label="Volume" />
              </div>
              <span className="np-time">{clock(current)} / {duration ? clock(duration) : '--:--'}</span>
              <span className="np-spacer" />

              <div className="np-menu-wrap">
                <button className={`np-btn ${menu === 'speed' ? 'on' : ''}`} onClick={() => setMenu(m => m === 'speed' ? null : 'speed')} title="Velocidade">{rate}×</button>
                {menu === 'speed' && (
                  <div className="np-menu" style={{ maxHeight: menuMax }}>
                    <div className="np-menu-title">Velocidade</div>
                    {SPEEDS.map(s => <button key={s} className={s === rate ? 'active' : ''} onClick={() => setSpeed(s)}>{s === 1 ? 'Normal' : `${s}×`}</button>)}
                  </div>
                )}
              </div>

              <div className="np-menu-wrap">
                <button className={`np-btn ${menu === 'audio' ? 'on' : ''}`} onClick={() => setMenu(m => m === 'audio' ? null : 'audio')} title="Áudio">🔈 Áudio</button>
                {menu === 'audio' && (
                  <div className="np-menu" style={{ maxHeight: menuMax }}>
                    <div className="np-menu-title">Áudio</div>
                    {audioTracks?.length > 0
                      ? audioTracks.map(t => (
                        <button key={t.index} className={t.index === activeAudio ? 'active' : ''} onClick={() => { selectAudio(t.index); setMenu(null) }}>{t.label}</button>
                      ))
                      : <div className="np-menu-note">Faixa única neste arquivo.</div>}
                    {audioTracks?.length <= 1 && (
                      <div className="np-menu-note">Se o release diz DUAL e só aparece uma faixa, o áudio extra pode estar em um formato (AC3/DTS) que só o VLC toca. <button className="np-link" onClick={onExternal}>Abrir no VLC</button></div>
                    )}
                  </div>
                )}
              </div>

              <div className="np-menu-wrap">
                <button className={`np-btn ${menu === 'subs' ? 'on' : ''} ${activeSub ? 'lit' : ''}`} onClick={() => setMenu(m => m === 'subs' ? null : 'subs')} title="Legendas (C)">💬 Legendas</button>
                {menu === 'subs' && (
                  <div className="np-menu np-menu-wide" style={{ maxHeight: menuMax }}>
                    <div className="np-cols">
                      <div className="np-col">
                        <div className="np-menu-title">Legendas</div>
                        <button className={activeSub == null ? 'active' : ''} onClick={() => chooseSub(null)}>Desligadas</button>
                        {subs.map(s => <button key={s.id} className={s.id === activeSub ? 'active' : ''} onClick={() => chooseSub(s.id)}>{s.label}</button>)}
                        <button className="np-upload" onClick={() => fileRef.current?.click()}>＋ Enviar legenda (.srt ou .vtt)</button>
                        <input ref={fileRef} type="file" accept=".srt,.vtt,text/vtt" hidden onChange={uploadSub} />
                      </div>
                      {activeSub && (
                        <div className="np-col">
                          <div className="np-menu-title">Tamanho</div>
                          <div className="np-seg np-seg-grid">
                            {SUB_SIZES.map(([k, label]) => <button key={k} className={k === subSize ? 'active' : ''} onClick={() => { setSubSize(k); savePrefs({ subSize: k }) }}>{label}</button>)}
                          </div>
                          <div className="np-menu-title">Sincronia</div>
                          <div className="np-seg">
                            <button onClick={() => setSubDelay(d => Math.round((d - 0.5) * 10) / 10)}>−0,5 s</button>
                            <span className="np-delay">{subDelay > 0 ? '+' : ''}{subDelay.toFixed(1).replace('.', ',')} s</span>
                            <button onClick={() => setSubDelay(d => Math.round((d + 0.5) * 10) / 10)}>+0,5 s</button>
                          </div>
                          <div className="np-menu-note">− se a legenda vem depois da fala, + se vem antes.</div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <button className="np-btn" onClick={toggleFullscreen} title="Tela cheia (F)">{fullscreen ? '🗗' : '⛶'}</button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
