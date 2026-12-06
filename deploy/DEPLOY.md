# Como colocar um super nó no ar

Todo super nó roda o mesmo software. Eles se sincronizam sozinhos (dados públicos pela rede P2P,
dados privados entre si, autenticados pela chave de cada nó) e o app troca de nó automaticamente
quando um cai. Comece com 1 e vá adicionando.

```
           🔑 chave de admin (pendrive)
                  │ autoriza
   ┌──────────────┼──────────────┐
 nó Oracle     nó DigitalOcean  nó AWS / Magalu …   ← sincronizam entre si (privado)
   └──────────────┼──────────────┘
          rede P2P (público)
   app  app  app  app  app …                         ← cada app guarda o catálogo e repassa
                  │
   espelhos de backup: S3 (AWS/DO/Magalu/Oracle) + Firebase
```

## 0. Uma vez só: a chave de admin

No seu PC, dentro de `server/`:

```bash
npm run admin -- keygen
```

Guarde o `admin-key.json` **num pendrive** (e uma cópia em lugar seguro) e apague do PC.
Anote a chave pública que aparece: ela vai em `ADMIN_PUBKEY` de todos os nós.

Gere também, uma única vez, o `JWT_SECRET` e a `BACKUP_KEY` — os mesmos para todos os nós:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 1. Criar a máquina

Qualquer VPS com Ubuntu 24.04 e 1 GB de RAM serve.

| Provedor | Onde | Observações |
|---|---|---|
| **Oracle Cloud** | Compute → Instances (Always Free, Ampere A1) | Grátis. Libere 80 e 443 na *Security List* **e** no firewall da máquina (`sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -j ACCEPT`). |
| **DigitalOcean** | Droplets → Basic | Firewall: libere 80/443. |
| **AWS Lightsail** | Instances → Linux/Ubuntu | Aba *Networking*: adicione 443 (HTTPS). |
| **Magalu Cloud** | Máquinas Virtuais | Grupo de segurança: libere 80/443. |

Aponte um domínio para o IP da máquina (registro DNS **A**), ex.: `no1.seudominio.com`.

## 2. Instalar e subir

```bash
curl -fsSL https://get.docker.com | sudo sh
git clone <seu repositório> theanonybay && cd theanonybay
cp deploy/.env.example deploy/.env
nano deploy/.env            # DOMAIN, PUBLIC_URL, ADMIN_PUBKEY, JWT_SECRET, BACKUP_KEY, TMDB_API_KEY…
sudo docker compose -f deploy/docker-compose.yml up -d --build
```

O Caddy emite o certificado HTTPS sozinho. Teste: `https://no1.seudominio.com/config`.

## 3. Autorizar o nó

Veja a chave deste nó:

```bash
sudo docker compose -f deploy/docker-compose.yml exec node node server/src/admin-cli.js show
```

No app: **🛡 Administração → Super nós**, desbloqueie a chave de admin (pendrive) e cole a chave do nó,
um nome (ex.: `oracle-1`) e a URL `https://no1.seudominio.com`. Pronto: os outros nós começam a
sincronizar com ele em até 1 minuto e os apps passam a usá-lo no failover.

> Antes de gerar o instalador do app, coloque as URLs dos seus nós em `desktop/anonybay.config.json`
> (`"nodes"`) junto com a `adminPubkey`. Assim o app já nasce sabendo onde procurar e em quem confiar.

## 4. Espelhos de backup (opcional, recomendado)

- **S3** (AWS S3, DigitalOcean Spaces, Magalu Cloud Object Storage, Oracle Object Storage): crie um
  bucket privado e uma chave de acesso; preencha `S3_*` no `.env`.
- **Firebase**: crie um projeto, ative o *Realtime Database*, e em *Configurações do projeto → Contas de
  serviço → Chaves secretas do banco de dados* copie a chave; preencha `FIREBASE_DB_URL` e `FIREBASE_DB_SECRET`.

Os nós enviam um snapshot a cada `BACKUP_INTERVAL_MIN`. A parte privada vai cifrada com `BACKUP_KEY`.

### Se tudo cair

Suba um nó novo (passos 1–3) e restaure:

```bash
sudo docker compose -f deploy/docker-compose.yml exec node node server/src/admin-cli.js restore --from s3
# ou --from firebase, ou --from arquivo --file backup.json.gz
```

## Comandos úteis

```bash
docker compose -f deploy/docker-compose.yml logs -f node       # ver o que o nó está fazendo
docker compose -f deploy/docker-compose.yml exec node node server/src/admin-cli.js backup   # backup agora
git pull && docker compose -f deploy/docker-compose.yml up -d --build                       # atualizar
```
