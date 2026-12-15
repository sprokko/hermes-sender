# hermes sender 1.4.2

L'installer stabile e lo ZIP di aggiornamento mantengono l'identità dell'app e la cartella dati della 1.4.1. Non è necessario disinstallare, migrare o riconfigurare Jira o le caselle.

## Installazione e ripristino dell'avvio

Se la porta 4780 non risponde, l'aggiornamento dall'interfaccia non è raggiungibile: usare l'installer completo della release ufficiale, senza disinstallare la versione esistente. Chiudere prima hermes sender dall'icona accanto all'orologio. Mantenere il percorso d'installazione esistente, non selezionare la migrazione da Lead Outreach e avviare dal collegamento Windows. Aprire poi `http://127.0.0.1:4780` e verificare versione 1.4.2.

L'avvio installato usa sempre la porta 4780, elimina i flag di sviluppo ereditati e non passa dal proxy HTTP di sistema per il controllo locale. Le operazioni della tray sono serializzate. I log di avvio sono in `%LOCALAPPDATA%\hermes-sender\logs` e non contengono le password.

Per una copia di sicurezza preventiva, dopo la chiusura dell'app eseguire in PowerShell:

```powershell
$install = Join-Path $env:LOCALAPPDATA 'Programs\hermes-sender'
$active = @(Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'hermes-sender.exe' -or ($_.Name -eq 'node.exe' -and $_.ExecutablePath -like "$install\*")
})
if ($active.Count -or (Get-NetTCPConnection -LocalPort 4780 -State Listen -ErrorAction SilentlyContinue)) {
  throw 'Chiudi prima hermes sender. Nessun processo è stato terminato.'
}
$backup = Join-Path ([Environment]::GetFolderPath('Desktop')) ('Backup-hermes-' + (Get-Date -Format yyyyMMdd-HHmmss))
New-Item $backup -ItemType Directory -ErrorAction Stop | Out-Null
$data = Join-Path $env:APPDATA 'hermes-sender'
if (Test-Path $data) { Copy-Item -LiteralPath $data -Destination (Join-Path $backup 'dati') -Recurse -Force -ErrorAction Stop }
foreach ($name in @('current.json','update-status.json')) {
  $file = Join-Path $install $name
  if (Test-Path $file) { Copy-Item -LiteralPath $file -Destination $backup -ErrorAction Stop }
}
"Copia di sicurezza: $backup"
```

La copia include database, eventuali file WAL, impostazioni e programmazioni locali. Le credenziali rimangono nel portachiavi Windows e l'installer non le cancella. Per un percorso dati personalizzato va copiato quel percorso.

Per riparare **la stessa 1.4.1**, se `current.json` conferma `1.4.1`, usare l'[installer ufficiale 1.4.1](https://github.com/sprokko/hermes-sender/releases/download/v1.4.1/hermes-sender-setup.exe) dopo la stessa chiusura e copia di sicurezza, senza disinstallazione o migrazione. SHA-256: `fbba98a2f38b1c3b2b91a9f5dd4ddb52d47f5fd4be236bb3ddc371aa16331b61`. Non applicare manualmente un downgrade dopo la 1.4.2: usare il rollback e il backup del launcher. Se il processo non si chiude o un altro programma occupa la porta, raccogliere la diagnostica prima di interrompere processi o cambiare configurazioni.

## Collaudo senza produzione

Il workflow Windows controlla le suite, l'installer, l'avvio effettivo della tray sulla porta 4780 con variabili di sviluppo ostili, tre aperture concorrenti e l'aggiornamento dallo ZIP ufficiale 1.4.1 al nuovo pacchetto. Il vecchio launcher è quello effettivamente distribuito; il nuovo servizio serve sia la pagina HTML sia l'API. La prova verifica credenziali sintetiche, database, identità, storico, coda e configurazioni Jira simulate. Mantiene anche la prova di compatibilità con la 1.4.0.

Il pacchetto facoltativo **PROVA ISOLATA** usa un AppId diverso, una cartella diversa e la porta 4782. Non include il launcher di produzione o la migrazione; ha solo Jira, DNS, SMTP e IMAP simulati. Non si aggiorna automaticamente e non importa credenziali o dati esistenti.
