# 🔒 Chat di famiglia (Family Chat)

**English** · [Italiano](#italiano)

A **text-only**, **end-to-end encrypted** chat that people can join **by invitation only**.
It runs in the browser (computer or phone), with no app to install.

![The family chat open in the browser](docs/screenshot.png)

- **End-to-end encryption**: messages are encrypted in the sender's browser and decrypted
  only in the recipients' browsers. The server stores nothing but unreadable data: not
  even the person running it can read the messages.
- **Approved people only**: the administrator (you) creates a personal invitation link for
  each person. Each link works only once and expires after 3 days. You can remove a person
  at any time.
- **One group chat, "Famiglia"** (Family), plus **private conversations** between two people.
- **Security code**: in a private conversation, «Verifica 🔑» (Verify) shows a code to
  compare by voice. If it is the same on both phones, nobody is in the middle.
- **Easy to host**: a single Node.js program, with **no dependencies** to download and no
  database to install (the data are files in the `data/` folder).

> The app's interface is in Italian. The buttons mentioned here are given in Italian, with
> a translation.

## Try it on your computer (5 minutes)

On Debian:

```bash
sudo apt install nodejs git
git clone https://github.com/ugeen65/chat-famiglia.git
cd chat-famiglia
node server.js
```

On first start the terminal prints a link like this ("open this link to create your
administrator account"):

```
=== PRIMO AVVIO ===
Apri questo link per creare il tuo account di amministratore:
http://localhost:3000/#invito=AbCd...
```

Open it in the browser, choose your name and you are in. To try it with a second person,
press 👥 → «Crea link di invito» (Create invitation link) and open the link in a private
window.

> Locally it works only on `localhost`. To let others use it you need an **https** address
> (see below): browsers allow encryption only on secure connections.

## Put it online for your family

You need:

1. **An always-on computer reachable from the internet**: the simplest option is a small
   virtual server (VPS) running Debian, for a few euros a month (Hetzner, OVH, Contabo, …).
   Alternatively, a computer at home with port 443 open on the router.
2. **A domain name** pointing to that computer's IP address, for example
   `chat.yourdomain.com`. A free subdomain (e.g. DuckDNS) works too.

Then, on the server, as a user with `sudo`:

```bash
# 1. Required programs (Caddy handles the https certificate by itself)
sudo apt update
sudo apt install nodejs git caddy

# 2. Download the chat and create a dedicated user
sudo git clone https://github.com/ugeen65/chat-famiglia.git /opt/chat-famiglia
sudo useradd --system --no-create-home --shell /usr/sbin/nologin chatfamiglia

# 3. Automatic start as a service
sudo cp /opt/chat-famiglia/deploy/chat-famiglia.service /etc/systemd/system/
sudo nano /etc/systemd/system/chat-famiglia.service   # set PUBLIC_URL to your domain
sudo systemctl daemon-reload
sudo systemctl enable --now chat-famiglia

# 4. https with Caddy
sudo cp /opt/chat-famiglia/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile                         # replace chat.esempio.it with your domain
sudo systemctl reload caddy

# 5. Read the first-start link
sudo journalctl -u chat-famiglia | grep invito=
```

Open that link from **your own** phone or computer: you will become the administrator.
If the link is no longer in the logs, run `sudo systemctl restart chat-famiglia`: until
someone has created the account, a new one is printed at every start.

If you use a firewall (`ufw`), open ports 80 and 443: `sudo ufw allow 80,443/tcp`.

### Updating

```bash
cd /opt/chat-famiglia && sudo git pull && sudo systemctl restart chat-famiglia
```

### Backup

All the data are in `/var/lib/chat-famiglia/` (locally: in the `data/` folder). Copy that
folder to make a backup. It contains only encrypted messages, names and public keys:
without the participants' phones the messages remain unreadable.

## How to use it

- **Invite someone** (administrator only): 👥 → «Crea link di invito» (Create invitation
  link) → «Copia» (Copy), then send the link to that person only. Whoever opens the link
  chooses a name and is in.
- **Remove someone**: 👥 → «Rimuovi» (Remove). The person loses access immediately and your
  private conversation is deleted from the server.
- **Verify the encryption**: open the private conversation with a person → «Verifica 🔑»
  (Verify) and compare the code by voice or in person.
- **On the phone**: choose "Add to Home screen" from the browser menu to have it like an app.

### Important: one account = one device

Each person's secret key is created and **stays inside the browser** used to register, and
never leaves the device. Therefore:

- everyone must always use the same phone/computer and the same browser;
- if the browser data are cleared, the phone is replaced or private browsing is used, the
  account is lost: the administrator removes the old account and sends a new invitation.
  Old messages will no longer be readable on the new account;
- people who join later do not see messages written before they arrived (those were
  encrypted only for the people already there).

## How the encryption works (for the curious)

Everything uses the browser's Web Crypto API, with no external libraries:

- each person has an **ECDH P-256** key pair; the private key is created as
  *non-exportable* and stored in IndexedDB;
- a shared key is derived for each pair of people with ECDH + HKDF-SHA-256;
- each message is encrypted with **AES-256-GCM** separately for each recipient (including
  the sender), with a random IV. The message ID, sender, conversation and recipient are
  authenticated together with the text, so the server cannot alter them or move a message
  from one conversation to another;
- the browser remembers each person's key and warns with ⚠️ if it changes (a possible
  interception attempt): in that case, verify the security code.

What the server **can** see: names, who writes to whom and when, and message length. What
it **cannot** see: the content.

Known limits of this first version: no forward secrecy (anyone who steals the phone and the
key can decrypt old messages stored on the server); no attachments, text only; no push
notifications when the app is closed.

## Structure

```
server.js            HTTP server (API, real-time notifications, static files)
public/              web app (HTML, CSS, JavaScript with the encryption)
deploy/              example configurations for systemd and Caddy
data/                data (created on first start, excluded from git)
```

Environment variables: `PORT` (3000), `HOST` (127.0.0.1), `DATA_DIR` (`./data`),
`PUBLIC_URL` (used only to print the first-start link).

---

<a id="italiano"></a>

# 🔒 Chat di famiglia (Italiano)

[English](#-chat-di-famiglia-family-chat) · **Italiano**

Una chat **solo testo**, **cifrata end-to-end**, a cui si entra **solo su invito**.
Si usa dal browser (computer o telefono), senza installare app.

- **Cifratura end-to-end**: i messaggi vengono cifrati nel browser di chi scrive e
  decifrati solo nel browser di chi li riceve. Il server conserva soltanto dati
  illeggibili: nemmeno chi gestisce il server può leggerli.
- **Solo persone approvate**: l'amministratore (tu) crea un link di invito personale
  per ogni persona. Ogni link si usa una volta sola e scade dopo 3 giorni.
  Puoi rimuovere una persona in qualsiasi momento.
- **Una chat di gruppo "Famiglia"** più **conversazioni private** tra due persone.
- **Codice di sicurezza**: in una conversazione privata, «Verifica 🔑» mostra un codice
  da confrontare a voce. Se è uguale sui due telefoni, nessuno si è messo in mezzo.
- **Semplice da ospitare**: un solo programma Node.js, **nessuna dipendenza** da
  scaricare, nessun database da installare (i dati sono file nella cartella `data/`).

## Provarla sul tuo computer (5 minuti)

Su Debian:

```bash
sudo apt install nodejs git
git clone https://github.com/ugeen65/chat-famiglia.git
cd chat-famiglia
node server.js
```

Al primo avvio il terminale stampa un link come questo:

```
=== PRIMO AVVIO ===
Apri questo link per creare il tuo account di amministratore:
http://localhost:3000/#invito=AbCd...
```

Aprilo nel browser, scegli il tuo nome ed entra. Per provare con una seconda persona,
premi 👥 → «Crea link di invito» e apri il link in una finestra anonima.

> In locale funziona solo su `localhost`. Per farla usare agli altri serve un indirizzo
> **https** (vedi sotto): il browser permette la cifratura solo su connessioni sicure.

## Metterla online per la famiglia

Ti serve:

1. **Un computer sempre acceso raggiungibile da internet**: il modo più semplice è un
   piccolo server virtuale (VPS) con Debian, da pochi euro al mese (Hetzner, OVH,
   Contabo, …). In alternativa un computer di casa con la porta 443 aperta sul router.
2. **Un nome di dominio** che punti all'indirizzo IP di quel computer, per esempio
   `chat.tuodominio.it`. Va bene anche un sottodominio gratuito (es. DuckDNS).

Poi, sul server, da utente con `sudo`:

```bash
# 1. Programmi necessari (Caddy pensa da solo al certificato https)
sudo apt update
sudo apt install nodejs git caddy

# 2. Scarica la chat e crea un utente dedicato
sudo git clone https://github.com/ugeen65/chat-famiglia.git /opt/chat-famiglia
sudo useradd --system --no-create-home --shell /usr/sbin/nologin chatfamiglia

# 3. Avvio automatico come servizio
sudo cp /opt/chat-famiglia/deploy/chat-famiglia.service /etc/systemd/system/
sudo nano /etc/systemd/system/chat-famiglia.service   # cambia PUBLIC_URL con il tuo dominio
sudo systemctl daemon-reload
sudo systemctl enable --now chat-famiglia

# 4. https con Caddy
sudo cp /opt/chat-famiglia/deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile                         # cambia chat.esempio.it con il tuo dominio
sudo systemctl reload caddy

# 5. Leggi il link del primo avvio
sudo journalctl -u chat-famiglia | grep invito=
```

Apri quel link dal **tuo** telefono o computer: diventerai l'amministratore.
Se il link non c'è più nei log, basta `sudo systemctl restart chat-famiglia`: finché
nessuno ha creato l'account, ad ogni avvio ne viene stampato uno nuovo.

Se usi un firewall (`ufw`), apri le porte 80 e 443: `sudo ufw allow 80,443/tcp`.

### Aggiornare

```bash
cd /opt/chat-famiglia && sudo git pull && sudo systemctl restart chat-famiglia
```

### Backup

Tutti i dati sono in `/var/lib/chat-famiglia/` (in locale: nella cartella `data/`).
Copia quella cartella per fare un backup. Contiene solo messaggi cifrati, nomi e
chiavi pubbliche: senza i telefoni dei partecipanti i messaggi restano illeggibili.

## Come si usa

- **Invitare qualcuno** (solo amministratore): 👥 → «Crea link di invito» → «Copia», e
  manda il link solo a quella persona. Chi apre il link sceglie il suo nome ed è dentro.
- **Rimuovere qualcuno**: 👥 → «Rimuovi». La persona perde subito l'accesso e la vostra
  conversazione privata viene cancellata dal server.
- **Verificare la cifratura**: apri la conversazione privata con una persona → «Verifica 🔑»
  e confrontate il codice a voce o di persona.
- **Sul telefono**: dal menu del browser scegli «Aggiungi a schermata Home» per averla
  come un'app.

### Importante: un account = un dispositivo

La chiave segreta di ogni persona viene creata e **resta dentro il browser** in cui si è
registrata, e non lascia mai il dispositivo. Quindi:

- ognuno deve usare sempre lo stesso telefono/computer e lo stesso browser;
- se si cancellano i dati del browser, si cambia telefono o si usa la navigazione in
  incognito, l'account è perso: l'amministratore rimuove il vecchio account e manda
  un nuovo invito. I messaggi vecchi non saranno più leggibili su quel nuovo account;
- chi entra dopo non vede i messaggi scritti prima del suo arrivo (sono stati cifrati
  solo per chi c'era).

## Come funziona la cifratura (per chi è curioso)

Tutto usa la Web Crypto API del browser, senza librerie esterne:

- ogni persona ha una coppia di chiavi **ECDH P-256**; la chiave privata è creata come
  *non esportabile* e salvata in IndexedDB;
- per ogni coppia di persone si ricava una chiave comune con ECDH + HKDF-SHA-256;
- ogni messaggio è cifrato con **AES-256-GCM** separatamente per ogni destinatario
  (chi scrive compreso), con IV casuale. Identificativo del messaggio, mittente,
  conversazione e destinatario sono autenticati insieme al testo, così il server non
  può modificarli né spostare un messaggio da una conversazione all'altra;
- il browser ricorda la chiave di ogni persona e avvisa con ⚠️ se cambia
  (possibile tentativo di intercettazione): in quel caso verificate il codice di sicurezza.

Cosa il server **può** vedere: i nomi, chi scrive a chi e quando, la lunghezza dei
messaggi. Cosa **non può** vedere: il contenuto.

Limiti noti di questa prima versione: nessuna "forward secrecy" (se qualcuno ruba il
telefono e la chiave, può decifrare i messaggi vecchi salvati sul server); niente
allegati, solo testo; nessuna notifica push quando l'app è chiusa.

## Struttura

```
server.js            server HTTP (API, notifiche in tempo reale, file statici)
public/              app web (HTML, CSS, JavaScript con la cifratura)
deploy/              esempi di configurazione per systemd e Caddy
data/                dati (creata al primo avvio, esclusa da git)
```

Variabili d'ambiente: `PORT` (3000), `HOST` (127.0.0.1), `DATA_DIR` (`./data`),
`PUBLIC_URL` (usato solo per stampare il link del primo avvio).
