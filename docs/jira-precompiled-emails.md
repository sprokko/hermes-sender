# hermes sender — testi Jira e aggiornamento alla versione 0.4.0

Questa versione aggiunge una scelta per progetto in **Impostazioni → Preparazione email e mappatura Jira**. Le configurazioni precedenti continuano a usare **Generazione IA**. Puoi cambiare modalità senza eliminare template, firme, offerta, credenziali o mappature.

## Configurazione dei testi Jira

1. Scegli **Testi precompilati in Jira** nelle impostazioni del progetto.
2. Cerca e seleziona i campi per **Testo della prima email**, **Testo del primo follow-up**, **Testo del secondo follow-up**. La ricerca funziona per nome o ID Jira. I campi disponibili nei tipi di elemento del progetto compaiono per primi; gli altri restano selezionabili. Se Jira nega l’accesso ai metadati, l’interfaccia lo segnala e mostra comunque i campi del sito.
3. Scegli esplicitamente **Modalità oggetto**: **Campo Jira della scheda** (mappa anche **Oggetto dell’email**) oppure **Oggetto fisso per il progetto** (scrivi il testo). Non si usa automaticamente il riepilogo dell’issue.
4. Controlla **Testo di disiscrizione**, nella lingua desiderata, e la firma già configurata. Salva modalità e mappatura.
5. Inserisci una chiave del lead in **Anteprima dalla scheda Jira** e seleziona l’email da vedere. L’anteprima rilegge Jira, non crea bozze e non invia nulla. I follow-up richiedono lo storico della prima email per ricostruire il thread.

Per SOICOM — Steel On It comercial, i riferimenti forniti dall’operatore sono:

| Mappatura | Campo Jira | ID |
| --- | --- | --- |
| Testo della prima email | SOICOM - Texto mail | customfield_10977 |
| Testo del primo follow-up | SOICOM - Follow up 1 | customfield_10978 |
| Testo del secondo follow-up | SOICOM - Follow up 2 | customfield_10979 |

Questi ID sono esempi di configurazione e non sono incorporati nel codice. Ogni progetto sceglie i propri campi. Non è stato fornito un campo oggetto SOICOM: selezionalo oppure usa un oggetto fisso.

## Comportamento degli invii

Il contenuto viene riletto dalla scheda Jira subito prima dell’invio. I testi semplici rimangono letterali, compresi eventuali segnaposto come `{nome}`: non sono template da completare. I documenti ADF vengono convertiti deterministicamente in testo, conservando paragrafi, interruzioni, elenchi e destinazioni dei link. Un contenuto ADF non supportato, come un allegato incorporato, blocca l’invio: non viene inviata una versione parziale.

L’app aggiunge la firma configurata e il testo di disiscrizione senza duplicarne un blocco già presente. Non traduce il corpo, l’oggetto o il testo di disiscrizione. Non serve installare o autenticare un provider IA; nel wizard puoi usare **Continua senza IA (testi Jira)** e scegliere poi la modalità nelle impostazioni dello spazio.

I primi contatti e i follow-up seguono lo stesso flusso di invio esistente, con limiti, fasce, pause, esclusioni, controllo del destinatario, lease del PC e registrazione preventiva dell’invio. Gli intervalli programmati restano quelli del progetto. I follow-up mantengono l’oggetto originale e i riferimenti del thread anche se l’oggetto configurato cambia. Gli ID del thread salvati come stringhe dalle versioni precedenti restano leggibili; le nuove scritture del campo multilinea usano ADF per Jira REST v3.

Se manca il corpo della singola email, l’oggetto necessario o il thread di un follow-up, l’email non parte. Il lead passa a **richiede attenzione**, con una nota in Jira che indica il problema. Dopo aver corretto i dati, l’operatore può ripristinare lo stato e la data previsti per quel passaggio usando le azioni già disponibili: non riportare un contatto già inviato a **da contattare**.

Una risposta ricevuta cancella i follow-up pendenti e passa a **in conversazione**, da gestire manualmente. Un lead già in **richiede attenzione** mantiene quello stato. In modalità Jira non vengono create risposte IA e l’interruttore automatico non genera risposte. Restano attive disiscrizione tramite il pulsante del client/oggetto «Disiscrizione» e risposte letterali come `disiscrivimi`, `unsubscribe`, `STOP`, `baja`. Altre richieste scritte liberamente fermano comunque i follow-up e restano da gestire nella conversazione.

Il sistema di approvazione e invio delle bozze già presenti resta disponibile. Le approvazioni rimangono legate alla versione letta; una nuova risposta ritira la bozza precedente. Per i primi contatti e i follow-up si mantiene il comportamento precedente: la scelta della modalità non introduce un nuovo passaggio di approvazione.

## Aggiornare un’installazione esistente

La versione 0.4.0 è predisposta nel branch di sviluppo; queste istruzioni diventano applicabili dopo l’approvazione e la pubblicazione della release stabile. Non è necessario disinstallare, importare dati o ripetere il wizard.

1. Avvia **hermes sender** dal collegamento installato, così è attivo anche il launcher degli aggiornamenti.
2. Vai in **Impostazioni → Aggiornamenti**, abilita **Aggiornamenti automatici** e premi **Controlla ora**. L’app controlla anche all’avvio e ogni sei ore.
3. Attendi il riavvio e verifica che **Versione in uso** mostri `0.4.0`.
4. Controlla il progetto nelle impostazioni: le mappature e le firme precedenti sono conservate e la modalità resta **Generazione IA** finché non scegli **Testi precompilati in Jira**.

La cartella dati resta `%APPDATA%\hermes-sender`, oppure quella già impostata con `HERMES_SENDER_DATA_DIR`. `settings.json`, `machine.json`, il database `hermes-sender.sqlite` e il servizio del portachiavi `hermes-sender` mantengono nomi e percorsi. Account Jira, mailbox e credenziali non vengono riscritti dalla nuova impostazione per progetto. Firme, mappature, limiti e offerta restano nella proprietà di configurazione Jira già usata; template e liste di esclusione non vengono cancellati. Nessuna nuova migrazione SQLite è richiesta.

Il launcher scarica `hermes-sender-v0.4.0-win-x64.zip` e il relativo `.sha256`, verifica l’integrità, ferma ordinatamente il servizio e crea un backup coerente in `backups` nella cartella dati. Le versioni del programma vivono in cartelle separate. Se il nuovo servizio non supera il controllo di avvio, vengono ripristinati database e versione precedente.

## Verifica e distribuzione

I test automatici usano dati sintetici, Jira simulato, provider IA finti e trasporti email finti. Coprono lettura ADF, entrambe le modalità, mappature per progetto, ricerca, tastiera, anteprima senza scritture, invii mancanti, thread, disiscrizioni, risposte e duplicati dopo ricostruzione della coda/riavvio del ciclo di invio. I test del launcher usano un database con lo schema reale dell’app e controllano identità, impostazioni e cronologia dopo aggiornamento e rollback; la versione difettosa cancella deliberatamente dati sintetici prima di fallire, per verificare il ripristino.

Il controllo del pacchetto con `npm run package:release -- --dry-run` verifica che siano presenti le risorse attese e i nomi del pacchetto 0.4.0. Non produce un pacchetto Windows distribuibile su Linux. La build dell’installer e delle dipendenze native Windows va eseguita nel workflow Windows esistente, seguita da una prova su un’installazione Windows di test. Non è stata verificata direttamente l’installazione sul PC dell’utente né usato il suo portachiavi.

Prima della distribuzione: review del branch, build Windows con pubblicazione disabilitata, prova di aggiornamento su Windows con dati sintetici e verifica dei diritti prevista dal workflow. Tag e pubblicazione della release di produzione richiedono l’approvazione dell’operatore. Non eseguire merge o pubblicazione automaticamente.

### Risultati nell’ambiente di sviluppo Linux

- `npm test`: **62 file superati; 732 test superati e 1 escluso**. Il test escluso richiede Windows per eseguire uno shim `.cmd`.
- `npm run typecheck`: superato.
- `npm run lint`: superato.
- `npm run build`: superato.
- `npm run package:release -- --dry-run`: superato, con nome pacchetto e checksum per 0.4.0.
- `git diff --check`: superato.

Non sono stati eseguiti i test di integrazione che richiedono GreenMail o il portachiavi reale. Non sono state inviate email reali, letti dati commerciali o pubblicati pacchetti di produzione. La verifica del launcher usa pacchetti sintetici e non sostituisce la prova dell’installer Windows.
