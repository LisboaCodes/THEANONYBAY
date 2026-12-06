# TheAnonyBay: resumo do que foi feito

Cliente de torrent com cara de comunidade (estilo uTorrent + rede social), sobre uma rede híbrida
descentralizada inspirada no ZeroNet. Atualizado em 06/12/2026.

## Como rodar de novo (depois de reiniciar o PC)

Dois terminais, com Node 24+:

```bash
cd server && npm run dev        # super nó em http://127.0.0.1:4000 (lê o server/.env sozinho)
cd desktop && npm run dev       # Vite + app Electron
```

- **Login de admin:** usuário `admin`; a senha foi mostrada pelo `npm run seed` (está na conversa com o Claude).
- **Chaves:** ficam em `server/.env` (TMDB e API de IA da Klyro). Esse arquivo não vai para o git.
- O servidor está em **modo desenvolvimento** (ainda sem chave de admin no pendrive).

## O que existe hoje

### App desktop (Electron + React + WebTorrent)
- Baixar torrents (magnet ou .torrent), pausar, retomar e cancelar; seed obrigatório (ratio 1.0 ou 30 min).
- Assistir enquanto baixa, com pré-carga ao abrir a página do torrent.
- **Player estilo Netflix:** controles por cima do vídeo que somem sozinhos, barra de progresso com o tempo ao passar
  o mouse, ±10 s, volume, velocidade, tela cheia, atalhos (espaço, ←/→, ↑/↓, F, M, C, < >).
  - Legendas: do torrent ou enviadas (.srt/.vtt), ligar/desligar, tamanho e sincronia (±0,5 s); sobem com os controles.
  - Áudio: escolhe dublado/original nos arquivos DUAL; começa em português quando existe.
  - MKV, MP4, MOV com H.264, x265 (HEVC), 10-bit e áudio AAC tocam no app. Áudio AC3/DTS: aviso + botão do VLC.
- Visual de comunidade com paleta pergaminho (inspirada no The Pirate Bay), logo na barra lateral, canais por categoria.
- Feed (quente/novos/mais seeds/top/discutidos), posts com votos, notas, comentários (inclusive marcados no tempo do vídeo).
- Ranking, perfil, Configurações (pasta, limites de banda, iniciar com o Windows, bandeja).
- Funciona sem servidor lendo a rede P2P; **reconecta sozinho** quando um super nó volta.
- Instalador do Windows (`cd desktop && npm run dist`).

### Servidor / super nó (Fastify + SQLite)
- Tracker próprio com passkey, seeders/leechers, scrape de trackers públicos.
- Catálogo com TMDB (capa, sinopse, ano, gêneros, nota) e capas enviadas.
- Moderação: só admin e moderadores editam/excluem; denúncias com prioridade; ocultar/reexibir; bans.
- Conteúdo +18 fora do feed por padrão, confirmação de idade, capas borradas.
- Anti-spam por chave (30/min, 400/h) e por IP.

### Rede híbrida descentralizada
- **Pública** (posts, comentários, votos, perfis, moderação, bans): em todo app, via Hyperswarm. Basta 1 PC ligado.
- **Privada** (contas, e-mails, senhas, passkeys, ratio, denúncias): só nos super nós, replicada entre eles a cada minuto.
- **Chave de admin** (arquivo cifrado no pendrive) é a raiz de confiança: certifica super nós e moderadores, assina bans.
- Failover entre super nós (seu PC, Oracle, DigitalOcean, AWS, Magalu…); backups em S3 e Firebase.
- Deploy com Docker + Caddy: veja `deploy/DEPLOY.md`.

### Administração (🛡 no menu)
- Denúncias, ocultos, usuários (com e-mail), bans, moderadores, super nós.
- **🤖 Agente (AnonyBot):**
  - **Postar por link:** cola magnet ou .torrent → a IA monta título, canal, descrição e checa PT-BR → TMDB traz a capa →
    você revisa (título, canal, descrição, capa por URL ou arquivo, trocar filme no TMDB, ver arquivos) → posta.
  - **Modo automático** (recolhido): fontes cadastradas por você (páginas de site, RSS, Internet Archive, link direto),
    agendamento, modo teste e histórico. A fonte "site" lê só as páginas listadas e entra um nível nos links do mesmo site.
- **💬 Assistente:** conversa em português sobre os dados da comunidade (denúncias, torrents sem seed, usuários,
  guia da chave de admin). Ações (banir, ocultar, excluir, tornar mod) aparecem com botão **Confirmar**; ele não navega em sites.

## Próximos passos (quando quiser)

1. Gerar a chave de admin: `cd server && npm run admin -- keygen` → copiar `admin-key.json` para o pendrive (e um 2º pendrive)
   → apagar do PC → reiniciar o servidor → `npm run admin -- certify-node --key E:/admin-key.json`.
2. Subir um super nó na nuvem (Oracle grátis ou DigitalOcean) seguindo `deploy/DEPLOY.md`, com as mesmas chaves no `deploy/.env`.
3. Colocar a `adminPubkey` e as URLs dos super nós em `desktop/anonybay.config.json` antes de distribuir o instalador.
4. Trocar o logo (hoje usa o navio do The Pirate Bay) e o ícone do instalador; assinar o instalador.
5. Testar os espelhos S3/Firebase com contas reais.

## Histórico (commits)

| Commit | O quê |
|---|---|
| `271c8d7` | Primeira versão |
| `775df3a` | Rede híbrida fase 1: chave de admin, super nós, bans, failover |
| `0720408` | Correção do rebaixamento da conta admin em modo dev |
| `ae7324b` | Fase 2: replicação dos dados privados entre super nós |
| `d975afb` | Fase 2: backups S3 + Firebase e deploy em VPS |
| `5f3d505` | Fase 3: política +18, denúncias prioritárias, anti-spam, Configurações |
| `2fe36f3` | Instalador do Windows |
| `d3be270` | Progresso ao pausar; remover quando os arquivos sumiram |
| `daa998d` | Servidor lê `server/.env` (chave do TMDB) |
| `d082ce4` | Agente uploader (AnonyBot) |
| `22971cf` | Agente: fonte do tipo site |
| `59e9d80` | App reconecta sozinho aos super nós |
| `ce356d9` | CORS com PUT/PATCH/DELETE (ligar agente, editar/excluir) |
| `8f73028` | Postar por link com prévia + Assistente da moderação |
| `ad78fc1` | Player estilo streaming |
| `0bbc36d` | Prévia: capa por URL/arquivo, trocar TMDB, arquivos |
| `10dbf9f` | MKV/MOV no player interno; aviso para áudio AC3/DTS |
