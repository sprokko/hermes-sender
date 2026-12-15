# Changelog di hermes sender

## 1.4.2

- Tabella Lead più ampia, con stato commerciale Jira distinto dallo stato Outreach e dal tipo della prossima email. Cambio commerciale direttamente nella riga, colori distintivi, filtri indipendenti e icone più leggibili con tooltip.
- Aggiornamento commerciale solo dopo conferma SMTP; i retry sincronizzano Jira senza reinviare email e rispettano gli stati avanzati protetti.
- Editor dei campi Jira, confronto delle revisioni e gestione dei conflitti; motivi degli stati Outreach ricavati dallo storico.
- Approvazione singola e multipla dei primi contatti separata dalle risposte IA. Recupero dei follow-up senza data con anteprima e conferma, mantenendo thread, esclusioni e controlli anti duplicazione.
- Pulsante Aggiorna / Sincronizza Jira senza invii diretti e configurazioni replicabili tra progetti senza duplicare credenziali o dati dei lead.
- Avvio Windows serializzato, porta locale 4780 esplicita, rimozione dei flag di sviluppo ereditati e log del launcher. Gli invii manuali attendono la fine della sincronizzazione.
- L'installer include l'intero output della tray .NET, comprese eventuali dipendenze native esterne all'eseguibile.
- Migrazioni SQLite additive e aggiornamento dalla 1.4.1 con conservazione di caselle, credenziali, impostazioni, storico, coda e programmazioni.
- Ambiente Windows di prova separato su porta 4782 con Jira e posta simulati.

## 1.4.1

- Tabella Lead con previsione a 14 giorni, riordino, pause e riprogrammazioni condivise tramite Jira. Invio manuale con conferma e prova recapitata alla casella mittente.
- Controllo IMAP prima dei follow-up, anteprime dai testi Jira e transizioni del workflow configurabili per progetto.
- Registro invii con filtri ed esportazione CSV. Il webhook facoltativo `email.sent` parte dopo l’accettazione SMTP. I tentativi rimasti in sospeso riprendono al riavvio.
- Per Make o Google Sheets, usare `data.messageId` (anche nell’header `Idempotency-Key`) come chiave univoca per cercare e aggiornare la stessa riga. I retry mantengono lo stesso identificativo e payload.
- Il wizard salva la modalità Jira quando si prosegue senza IA. Salute casella mostra gli IPv4 verificati per il server SMTP e consente di ripetere il controllo.
- Migrazione SQLite additiva. Per applicare la programmazione condivisa, il PC titolare degli invii deve usare la 1.4.1.

## 1.4.0 — prima release stabile ufficiale, in preparazione

### Novità

- Scelta per progetto tra generazione IA e testi precompilati nei campi Jira, senza provider IA per la seconda modalità.
- Mappatura indipendente per prima email, due follow-up e oggetto; oggetto da campo Jira o testo fisso esplicito.
- Lettura dei campi multilinea ADF con paragrafi, interruzioni, elenchi e destinazioni dei link.
- Firma HTML e testo di disiscrizione aggiunti senza duplicazioni; anteprima dalla scheda Jira senza invio.
- Selettori Jira con lente d’ingrandimento, ricerca per nome/ID, tastiera, cancellazione e priorità ai campi del progetto.
- Conversazioni manuali in modalità Jira dopo la risposta del destinatario; follow-up interrotti e richieste letterali di disiscrizione rispettate senza IA.
- Blocco del singolo invio e segnalazione del lead quando manca un testo, l’oggetto o lo storico necessario al thread.

### Compatibilità e distribuzione

- Aggiornamento dalla 0.3.0 alla 1.4.0 con il launcher esistente, senza disinstallazione o riconfigurazione.
- Conservati database, identità del PC, credenziali, mailbox, configurazioni Jira, mappature, configurazioni IA, template, firme e storico.
- Nessuna nuova migrazione SQLite e nessun cambiamento a nomi/percorsi dei dati o al servizio del portachiavi.
- Versione allineata per API/interfaccia, installer, metadati della tray e pacchetto di aggiornamento.
- Pipeline Windows x64 con test unitari e di integrazione, controllo esplicito dello shim `.cmd`, verifica dell’installer e prova del pacchetto reale attraverso “Controlla ora”.
- Checksum SHA-256, backup prima dell’aggiornamento e rollback verificati con dati sintetici.
- Corretto il confezionamento Windows escludendo fixture di test di una dipendenza che il `tar.exe` dell’updater 0.3.0 non riusciva a estrarre. Nessun aggiornamento preliminare del launcher è necessario.

La release non è ancora pubblicata. Il push del branch e la compilazione degli artefatti di collaudo non creano tag, non effettuano merge e non attivano l’aggiornamento delle installazioni di produzione.
