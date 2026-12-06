# TheAnonyBay

Cliente torrent com cara de comunidade: um tracker com catálogo, perfis, comentários e notas,
e um app desktop que baixa, **toca o vídeo enquanto baixa** e faz seed em segundo plano.

```
desktop/   App Electron + React + WebTorrent (download, streaming, seed, criação de torrents)
server/    API Fastify + SQLite + tracker BitTorrent (announce/scrape com passkey) + TMDB
```

## Rodando em desenvolvimento

Requer Node 24+ (o servidor usa o `node:sqlite` embutido).

```bash
# 1) Servidor da comunidade
cd server
npm install
npm run seed          # cria o admin (a senha aparece no terminal) e 4 filmes abertos da Blender
npm run dev           # http://127.0.0.1:4000

# 2) App desktop (outro terminal)
cd desktop
npm install
node node_modules/electron/install.js   # só se o npm bloquear o download do Electron
npm run dev
```

### Variáveis do servidor

| Variável | Para quê | Padrão |
|---|---|---|
| `TMDB_API_KEY` | Capas, sinopse, gêneros e nota de filmes/séries. Aceita a API Key (v3) ou o Read Access Token (v4) | sem TMDB |
| `PUBLIC_URL` | URL pública usada no announce do tracker (precisa ser acessível pelos peers) | `http://127.0.0.1:4000` |
| `HOST` / `PORT` | Onde o servidor escuta (`0.0.0.0` para aceitar conexões externas) | `127.0.0.1` / `4000` |
| `JWT_SECRET` | Assinatura dos logins. **Troque em produção** | valor de dev |
| `TRUST_PROXY` | Use `1` atrás de proxy reverso (pega o IP real do peer) | desligado |
| `ADMIN_PASSWORD` | Senha do admin criado pelo `npm run seed` | aleatória |

O app usa `VITE_API_URL` (renderer) e `API_URL` (processo principal) para achar o servidor.

## Como funciona

- **Tracker com passkey**: cada usuário tem uma passkey. O `.torrent` e o magnet baixados pelo app
  vêm com `PUBLIC_URL/announce/<passkey>` na frente dos trackers públicos originais (o infohash não muda).
  O tracker só rastreia torrents postados e não removidos pela moderação.
- **Seeders/leechers**: maior valor entre o nosso tracker e o scrape dos trackers públicos (a cada 15 min).
  "Membros em seed" conta quem está com o app aberto agora.
- **Postar**: enviar `.torrent`, criar o torrent a partir de um arquivo ou pasta do PC (o app já começa
  a semear dali, sem copiar) ou colar magnet. Filmes e séries puxam os dados do TMDB pelo nome do release.
- **Assistir**: streaming via servidor HTTP local do WebTorrent, com legendas `.srt` do torrent.
  Formatos que o Chromium não toca (MKV/HEVC etc.) abrem no VLC.
- **Regras de seed**: o app reporta upload, download e tempo de seed a cada 30 s.
  Só dá para remover um torrent depois de ratio 1.0 ou 30 min de seed. Depois de 5 GB baixados,
  é preciso ratio 0.3 para assistir no app. Fechar a janela mantém o app na bandeja, fazendo seed.

## Limitações conhecidas

- As estatísticas de ratio são informadas pelo próprio cliente (como em qualquer tracker privado) e só
  têm um limite de sanidade por relatório.
- O tracker guarda os peers em memória: reiniciar o servidor zera seeders/leechers até o próximo announce.
- Tracker só HTTP (sem UDP/WebSocket por enquanto).
