# hermes sender 1.4.0 — procedura di pubblicazione stabile

La versione confermata è **1.4.0**. Il salto ufficiale è **0.3.0 → 1.4.0**. Il confronto semantico riconosce anche 0.3.0 → 1.0.0, ma 1.0.0 non è il numero di questa release.

Pipeline verificata: [49038705617](https://github.com/sprokko/hermes-sender/actions/runs/49038705617), commit `ddac9e3cb6869d241fdebe761bc97b690b269302`. Tutti i 748 test Windows e i controlli dell’installer/pacchetto sono superati. Il [rapporto definitivo](validation-1.4.0.md) contiene i link agli artefatti e i checksum.

## Materiale da approvare

- Branch `feature/jira-precompiled-emails` e commit esatto verificato dalla pipeline.
- [Changelog 1.4.0](../CHANGELOG.md).
- Installer `hermes-sender-setup.exe` e relativo checksum.
- Aggiornamento `hermes-sender-v1.4.0-win-x64.zip` e relativo `.sha256`.
- Rapporti Windows di test unitari, integrazione, installer e aggiornamento del pacchetto reale.

I file negli artefatti GitHub Actions sono materiale di collaudo. Non costituiscono una release stabile e il launcher delle installazioni esistenti non li scarica automaticamente.

## Verifiche prima della pubblicazione

Il workflow `Windows installer and release` esegue su Windows x64 i test unitari, compreso lo shim `.cmd`, e richiede zero test esclusi. I test di integrazione usano GreenMail limitato a `127.0.0.1`, account sintetici e il portachiavi del runner con chiavi di prova isolate e rimosse alla fine. Non sono necessarie credenziali Jira o IONOS reali.

La build assegna 1.4.0 a installer e metadati della tray. La tray delle nuove installazioni legge anche la versione del servizio per il tooltip. Installer e pacchetto conservano il nome hermes sender e il logo ufficiale.

La prova del pacchetto reale usa l’updater originale della 0.3.0, una API iniziale simulata e il nuovo servizio effettivo estratto dall’archivio Windows. Innesca l’aggiornamento tramite `POST /api/version/check`, il percorso di **Controlla ora**, e verifica versione, backup, impostazioni, identità, credenziali sintetiche, template, firme, mappature e cronologia. Jira è un server locale simulato e tutte le configurazioni remote rimangono invariate.

Il sorgente del launcher, normalizzato con terminatori LF, ha SHA-256 `91bab48def3f18815b38ef833260ee5756c76a4407185a6ce76ca2fb164a3b11`, identico al commit 0.3.0 `02247788a508f9750117a48d527b99b0775e8fe7`. Le verifiche di rollback cancellano deliberatamente dati sintetici prima del fallimento e controllano il ripristino di database, conversazioni, coda e impostazioni. Il checksum non valido viene respinto prima di sostituire la versione.

La prova non accede al PC dell’utente. Il pacchetto automatico aggiorna il servizio web e il launcher; la shell tray già installata nella 0.3.0 resta compatibile e non viene sostituita dall’archivio del servizio. I metadati 1.4.0 della nuova shell sono inclusi nell’installer. La versione autorevole dopo l’aggiornamento è quella in **Impostazioni → Aggiornamenti → Versione in uso**.

## Passaggi finali — solo dopo approvazione definitiva

1. Verificare che pipeline e rapporti siano verdi per il commit scelto, che i checksum corrispondano e che gli artefatti non siano scaduti. Non usare il file ZIP che raggruppa gli artefatti GitHub Actions al posto dell’archivio di aggiornamento dell’app.
2. Completare la verifica dei diritti di redistribuzione prevista dal workflow e decidere se firmare l’installer Windows. Non impostare `rights_verified` come semplice scorciatoia per la build.
3. Ottenere l’approvazione definitiva alla pubblicazione. Non è necessario fare merge nel branch principale per pubblicare un tag del commit approvato.
4. Creare il tag stabile annotato `v1.4.0` sul commit approvato e pubblicare soltanto quel tag.
5. Avviare il workflow dal branch verificato con `tag=v1.4.0`, `publish=true` e `rights_verified=true` solo dopo la verifica effettiva. Un push del branch di collaudo non soddisfa la condizione del job di pubblicazione.
6. Controllare che la release GitHub sia stabile e non prerelease, che il tag corrisponda al commit approvato e che siano allegati installer, ZIP dell’app e checksum. Conservare i rapporti della pipeline.
7. Solo dopo tale pubblicazione, verificare che la release stabile sia restituita dall’endpoint GitHub `/releases/latest`, che è quello usato dalla 0.3.0.

I comandi seguenti sono indicazioni per il passaggio successivo, da eseguire soltanto dopo l’approvazione definitiva e l’effettiva verifica dei diritti:

```sh
# Sostituire SHA_APPROVATO con il commit completo autorizzato, inclusa la documentazione finale.
git tag -a v1.4.0 SHA_APPROVATO -m "hermes sender 1.4.0"
git push origin refs/tags/v1.4.0
gh workflow run release.yml --repo sprokko/hermes-sender --ref feature/jira-precompiled-emails -f tag=v1.4.0 -F publish=true -F rights_verified=true
```

Il workflow ricompila dal tag prima di pubblicare: se una dipendenza esterna o il runner causano un errore, la pubblicazione non avviene.

## Aggiornamento sul PC già configurato

1. Avviare **hermes sender** dal collegamento installato.
2. Aprire **Impostazioni → Aggiornamenti**, lasciare attivi gli aggiornamenti automatici e premere **Controlla ora**.
3. Attendere il riavvio del servizio e verificare **Versione in uso: 1.4.0**.
4. Le impostazioni rimangono disponibili. Non disinstallare, non selezionare la migrazione da Lead Outreach e non rifare il wizard. I progetti esistenti rimangono in modalità IA finché non viene scelta esplicitamente la modalità Jira.
5. Per SOICOM, scegliere nelle impostazioni i tre campi già creati e configurare l’oggetto; gli ID SOICOM non sono incorporati nell’app.

Database e file restano nella cartella dati già in uso (`%APPDATA%\hermes-sender`, salvo override esistente). Le credenziali restano nel servizio `hermes-sender` del portachiavi Windows. I backup sono nella sottocartella `backups`. In caso di mancato avvio il launcher ritorna alla versione precedente e ripristina il database; non riprova la stessa versione rifiutata.
