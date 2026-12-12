# hermes sender 1.4.0 — rapporto di validazione

Il numero di release confermato dall’operatore è **1.4.0**. Il branch di sviluppo e collaudo è `feature/jira-precompiled-emails`. Non sono stati effettuati merge, creati tag o pubblicate release di produzione.

## Esito definitivo Windows x64

**Pipeline completata con successo:** [esecuzione 49038705617](https://github.com/sprokko/hermes-sender/actions/runs/49038705617).

Commit di codice verificato: `ddac9e3cb6869d241fdebe761bc97b690b269302`.

| Controllo Windows | Risultato |
| --- | --- |
| Suite unitaria | 62 file, **733 test superati**, zero esclusi |
| Shim Windows `.cmd` | Superato ed esplicitamente richiesto dal controllo del rapporto |
| Integrazione SMTP, IMAP, portachiavi e flusso completo | 4 file, **15 test superati**, zero esclusi |
| Typecheck, lint e build | Superati |
| Tray .NET 10 x64 | Compilata; prodotto “hermes sender”, ProductVersion 1.4.0, FileVersion 1.4.0.0 |
| Installer Inno Setup | Compilato e installato silenziosamente nel percorso di prova con spazi |
| Metadati installer | Prodotto “hermes sender”, versione 1.4.0 |
| Logo installato | Hash identico all’icona ufficiale del repository |
| ZIP aggiornamento reale | Estratto dall’updater originale, nuovo servizio avviato e versione 1.4.0 verificata |
| Conservazione dati e credenziali | Tutte le asserzioni del collaudo del pacchetto reale superate |
| Backup, checksum e rollback | Superati nel collaudo reale e nei 12 test del launcher, incluso il fallimento forzato |
| Job di pubblicazione | **Escluso**, come richiesto; nessun tag o release creati |

Totale Windows: **748 test superati senza esclusioni**, oltre alle verifiche del pacchetto e dell’installer.

- [Artefatti Windows: installer, ZIP dell’app e checksum](https://github.com/sprokko/hermes-sender/actions/runs/49038705617/artifacts/16643858372).
- [Rapporti completi JSON, log GreenMail, installazione e prova di aggiornamento](https://github.com/sprokko/hermes-sender/actions/runs/49038705617/artifacts/16644616723).

| File verificato | SHA-256 |
| --- | --- |
| `hermes-sender-setup.exe` | `6bb1ce9be8c6ba64bd35090a2009ce74c743e83a151760126e945e1c822602ef` |
| `hermes-sender-v1.4.0-win-x64.zip` | `6d14ccc9836cfcb14581cccfe39e3c1d19e460a41d720fcba3554b7f3428755c` |

Questi hash identificano gli artefatti di questa esecuzione. Una ricompilazione dal tag può produrre hash differenti, che devono essere verificati nuovamente prima della pubblicazione. Il file ZIP esterno di GitHub Actions raggruppa gli artefatti e non è il pacchetto dell’app.

## Ambito dei test

Sono stati usati esclusivamente dati sintetici. Jira è simulato con MSW o con un server HTTP locale; le prove SMTP/IMAP avvengono su GreenMail limitato a `127.0.0.1`. I test dei provider IA eseguono risposte simulate, senza accedere a provider o account commerciali. Il test nativo delle credenziali usa il portachiavi del runner Windows, con valori sintetici creati e rimossi dal collaudo. Nessun dato Jira di produzione è stato modificato e nessuna email è stata inviata a server reali.

## Risultati locali Linux

| Controllo | Risultato |
| --- | --- |
| Suite unitaria | 62 file, 732 test superati e 1 escluso perché richiede Windows |
| Shim `.cmd` escluso su Linux | Eseguito nella suite Windows |
| Typecheck | Superato |
| Lint | Superato |
| Build | Superata |
| Verifica pacchetto a secco | Nome ZIP e checksum per 1.4.0 corretti |
| Test runtime dopo la correzione della sincronizzazione del test | 28 superati; typecheck e lint nuovamente superati |

## Copertura funzionale

| Funzione | Verifica automatica |
| --- | --- |
| Generazione IA e ritorno dalla modalità Jira | Template esistenti riutilizzati; campi del corpo Jira ignorati in modalità IA; 27 test di generazione e traduzione, 20 test del runner su Windows |
| Testi Jira senza provider IA | Gate di lingua e template non chiamati; job IA non avviati; contenuti letti di nuovo dalla scheda prima di ogni invio |
| Campi ADF | Paragrafi, interruzioni, elenchi, link, firma e ID del thread; documenti non supportati bloccati senza invio parziale; 11 test del lettore dei contenuti |
| Oggetto | Modalità campo/fisso, testo letterale, blocco di oggetto mancante o con ritorni a capo, oggetto originale mantenuto nei follow-up |
| Firma HTML | Firma e footer già presenti non duplicati, anche con CRLF; markup sanitizzato e anteprima coerente |
| Anteprima | Lettura dei campi attuali, nessuna scrittura Jira, nessun job IA e nessun invio; isolamento dell’iframe |
| Risposte e follow-up | Cancellazione della coda dopo una risposta, gestione manuale in modalità Jira, disiscrizioni e deduplicazione delle risposte; 63 test del ciclo inbox |
| Testi mancanti | Prima email e ciascun follow-up bloccati individualmente; stato “richiede attenzione” e nota in Jira |
| Invii duplicati | Ricostruzione della coda, nuova istanza del ciclo di invio, regressione dello stato, claim preventivo, esclusioni, pause e limiti; 63 test del ciclo di invio |
| Mappature | Ricerca fra centinaia di campi per nome e ID, lente, elenco, frecce/Home/End/Enter/Escape, cancellazione e selezioni salvate; 5 test della combobox e 2 delle impostazioni |
| Priorità dei campi del progetto | Metadati paginati per tipo di elemento, unione dei campi e ripiego sull’elenco globale quando Jira nega l’accesso |
| Configurazione precedente | Modalità IA predefinita, mappe conservate anche ripetendo il setup, impostazioni/credenziali non riscritte |

Gli ID SOICOM non compaiono nel codice applicativo, negli script di build o nei test: sono presenti esclusivamente come riferimenti nella guida operativa.

## Aggiornamento, integrità e rollback

I 12 test del launcher coprono il salto **0.3.0 → 1.4.0**, download, SHA-256, backup coerente SQLite, cambio versione, ripristino e rifiuto della versione difettosa. La fixture di aggiornamento contiene schema reale dell’app, cronologia invii, risposte ricevute, coda, job IA, cursore IMAP, impostazioni e identità del PC.

La versione difettosa della prova di rollback cancella dati sintetici e aggiunge una tabella prima di terminare con errore. Il test controlla il ripristino del database precedente, l’assenza della tabella aggiunta, le impostazioni e l’identità invariate; poi verifica che la release rifiutata non venga riprovata e che una versione successiva sia accettata. Un archivio con checksum errato viene rifiutato prima del cambio versione.

Il sorgente del launcher attuale è identico a quello della 0.3.0 (con terminatori LF): SHA-256 `91bab48def3f18815b38ef833260ee5756c76a4407185a6ce76ca2fb164a3b11`. Non è richiesto un aggiornamento preliminare dell’updater. Sono verificati semanticamente sia 0.3.0 → 1.4.0 sia 0.3.0 → 1.0.0; la versione distribuita sarà soltanto 1.4.0.

## Correzioni emerse dal collaudo Windows

- La prima esecuzione ha rilevato che GreenMail avviato in un passo separato non era disponibile al passo dei test. Server e suite di integrazione ora vivono nello stesso passo, con chiusura in `finally` e controllo esplicito contro i test esclusi.
- Un test del passaggio lease dipendeva da un’attesa fissa di 30 ms. È stato reso deterministico attendendo la transizione osservabile; le condizioni di sicurezza verificate rimangono le stesse.
- Inno Setup riempie le risorse dei metadati con spazi finali. La verifica ora normalizza tale riempimento, mantiene il confronto esatto con il nome e la versione richiesti e registra anche lo stato della firma. Il confronto del sorgente del launcher normalizza soltanto i terminatori di riga Windows.

- La prova dello ZIP reale ha rilevato due voci non estraibili dal `tar.exe` della 0.3.0: la directory di una fixture Unicode di `@fastify/send` e il suo file. Il confezionamento esclude ora i test di quella dipendenza dai soli artefatti distribuiti. Le dipendenze installate per lo sviluppo e tutti i file runtime sono conservati. Il launcher installato non è stato modificato.

## Limiti e consegna

Non è stato usato né verificato direttamente il PC dell’operatore. La compatibilità delle credenziali è stata verificata con valori sintetici e con gli stessi nomi di servizio/chiavi; le credenziali reali rimangono nel portachiavi esistente.

L’archivio automatico aggiorna servizio e launcher. La shell tray già installata nella 0.3.0 resta compatibile e non viene sostituita da questo archivio; la shell con metadati 1.4.0 è nell’installer. La versione autorevole del servizio aggiornato è mostrata in **Impostazioni → Aggiornamenti**.

Lo stato Authenticode verificato è `NotSigned` sia per l’installer sia per la tray. La firma dell’editore non è configurata nel workflow. Il checksum SHA-256 verifica l’integrità dell’archivio, ma non costituisce una firma di un editore certificato.

Gli artefatti di collaudo sono conservati da GitHub Actions per 14 giorni. La produzione resta subordinata all’approvazione definitiva e alla verifica dei diritti prevista dal workflow. La procedura è in [release-1.4.0.md](release-1.4.0.md).
