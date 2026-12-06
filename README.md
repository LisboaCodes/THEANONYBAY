# TheAnonyBay

Cliente torrent com cara de comunidade, sobre uma **rede híbrida descentralizada**: o catálogo vive
em todos os apps (P2P), os dados privados vivem em vários super nós que se replicam, e só o dono da
rede, com a chave de admin no pendrive, administra.

```
desktop/   App Electron + React + WebTorrent: baixa, assiste enquanto baixa, faz seed, nó P2P
server/    Super nó: API, tracker com passkey, índice do catálogo, replicação, backups
shared/    Protocolo P2P comum: eventos assinados, cadeia de confiança, anti-spam, gossip
deploy/    Docker + Caddy (HTTPS) e guia para Oracle, DigitalOcean, AWS e Magalu
```

## Como a rede funciona

| Camada | O que guarda | Onde |
|---|---|---|
| **Pública** | posts, comentários, votos, notas, perfis, moderação, bans | **em todo app** (cada um repassa aos outros, via Hyperswarm). Basta 1 PC ligado. |
| **Privada** | contas, e-mails, senhas, passkeys, ratio, denúncias, .torrent, capas | **só nos super nós**, replicada entre eles a cada minuto |
| **Backup** | snapshot completo (parte privada cifrada) | espelhos S3 (AWS/DO/Magalu/Oracle) e Firebase |

- **Raiz de confiança = chave de admin** (arquivo cifrado com senha, no pendrive). Ela certifica super
  nós e moderadores e assina bans; tudo é verificado por qualquer app ou nó, sem servidor central.
- **Failover:** o app troca de super nó sozinho quando um cai; o login (JWT por nome de usuário) vale em todos.
- **Se todos os nós caírem**, o app continua navegando, assistindo e postando pela rede P2P; um nó novo
  se reconstrói a partir de um espelho (`npm run admin -- restore --from s3`).

## Rodando em desenvolvimento

Requer Node 24+.

```bash
cd server && npm install && npm run seed && npm run dev     # http://127.0.0.1:4000
cd desktop && npm install && npm run dev                     # outro terminal
```

Sem chave de admin o servidor roda em **modo desenvolvimento** (a chave do próprio nó faz o papel de admin).

## Virando dono da rede

```bash
cd server
npm run admin -- keygen                                    # gera admin-key.json → pendrive
npm run admin -- certify-node --key E:/admin-key.json      # autoriza este PC como super nó
```

No app: **🛡 Administração** → desbloqueie a chave → denúncias, usuários (com e-mail), bans, moderadores e super nós.
Para outros servidores, veja **[deploy/DEPLOY.md](deploy/DEPLOY.md)**.

## Instalador do Windows

```bash
cd desktop
npm run dist        # gera desktop/release/TheAnonyBay Setup x.y.z.exe
```

Antes de distribuir, coloque em `desktop/anonybay.config.json` a `adminPubkey` e as URLs dos seus super nós.

## Comunidade e segurança

- Ratio: seed obrigatório até ratio 1.0 ou 30 min; ratio ≥ 0.3 para assistir depois de 5 GB baixados.
- Conteúdo +18 fora do feed por padrão, com confirmação de idade, capas borradas e consentimento obrigatório ao postar.
- Denúncias "sem consentimento" e "menor de idade" ocultam o conteúdo na hora após 2 denúncias de pessoas diferentes.
- Anti-spam: limite de eventos por chave (30/min, 400/h) em todos os nós e apps.

## Agente uploader (AnonyBot)

Em **🛡 Administração → 🤖 Agente** você cadastra as fontes:

- **Site:** as páginas que o agente lê, uma por linha (até 10). Com o filtro preenchido (ex.: `/torrent/`), ele
  entra nos links do mesmo site que contêm esse trecho. Vai um nível só, até 30 páginas por rodada, e não volta
  em páginas que já resolveu. Nunca sai do site.
- **Feed RSS**, busca ou coleção do **Internet Archive**, ou um magnet ou `.torrent` direto. A cada rodada o agente faz o seguinte:

1. Lê os itens novos e descarta os que já estão no catálogo, sem gastar IA.
2. Usa a IA (`AGENT_API_KEY` no `server/.env`) para escolher o canal, conferir se tem áudio ou legenda
   PT-BR (DUBLADO, DUAL, LEGENDADO, nacional) e escrever a descrição em português.
3. Busca capa e sinopse no TMDB.
4. Posta como **AnonyBot**, assinando com a chave dele (`server/data/agent-key.json`).

Comece no **modo teste**, que mostra o que seria postado sem postar. Conteúdo adulto nunca é postado.
Rode o agente em um só super nó, para não repetir o trabalho (e os tokens) nos outros.

## Limitações conhecidas

- O ratio é informado pelo cliente (como em qualquer tracker privado), com limite de sanidade por relatório.
- Os espelhos S3/Firebase e o failover entre nós em servidores reais ainda não foram testados contra provedores de verdade
  (a replicação entre dois nós e o backup/restauração foram testados localmente).
- O instalador não é assinado digitalmente (o Windows mostra aviso do SmartScreen) e usa o ícone padrão do Electron.
- O logo atual usa o navio do The Pirate Bay: troque por um próprio antes de divulgar.
