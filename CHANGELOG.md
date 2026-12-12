# Changelog di hermes sender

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
