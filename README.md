# 🔒 Chat di famiglia

Una chat **solo testo**, **cifrata end-to-end**, a cui si entra **solo su invito**.
Si usa dal browser (computer o telefono), senza installare app.

![La chat di famiglia aperta nel browser](docs/screenshot.png)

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
