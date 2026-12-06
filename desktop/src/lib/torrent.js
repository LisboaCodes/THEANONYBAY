import { apiBytes } from './api.js'

/**
 * Fonte para o motor local: o .torrent personalizado (com a passkey do usuário)
 * quando a comunidade tem o arquivo, senão o magnet (que também já vem com a passkey).
 */
export async function sourceFor (t) {
  if (t.has_file) return { torrentFile: await apiBytes(`/torrents/${t.infohash}/file`) }
  return { magnet: t.magnet }
}

export function bytesToBase64 (bytes) {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export const fileToBytes = async (file) => new Uint8Array(await file.arrayBuffer())

export function saveBytes (bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/x-bittorrent' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: filename })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Converte legenda .srt para WebVTT (formato aceito pelo <track>). */
export function srtToVtt (srt) {
  return 'WEBVTT\n\n' + srt
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2')
}
