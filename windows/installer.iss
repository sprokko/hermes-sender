#define AppVersion GetEnv("HERMES_SENDER_VERSION")
#if AppVersion == ""
  #error HERMES_SENDER_VERSION must be set by the build
#endif

[Setup]
AppId={{DB98486B-012A-4EBC-B928-4074E2140EB7}
AppName=hermes sender
AppVersion={#AppVersion}
VersionInfoVersion={#AppVersion}
VersionInfoProductName=hermes sender
VersionInfoProductVersion={#AppVersion}
AppPublisher=hermes sender
DefaultDirName={localappdata}\Programs\hermes-sender
DefaultGroupName=hermes sender
OutputDir=..\release
OutputBaseFilename=hermes-sender-setup
SetupIconFile=..\assets\hermes-sender.ico
UninstallDisplayIcon={app}\assets\hermes-sender.ico
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Crea un'icona sul desktop"; Flags: checkedonce
Name: "autostart"; Description: "Avvia hermes sender con Windows"; Flags: unchecked
Name: "migrate"; Description: "Importa i dati da Lead Outreach (richiede la vecchia app chiusa)"; Flags: unchecked

[Files]
Source: "..\release\stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "install-state.mjs"; DestDir: "{app}"; Flags: ignoreversion
Source: "migrate.mjs"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\hermes sender"; Filename: "{app}\hermes-sender.exe"; IconFilename: "{app}\assets\hermes-sender.ico"
Name: "{autodesktop}\hermes sender"; Filename: "{app}\hermes-sender.exe"; IconFilename: "{app}\assets\hermes-sender.ico"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "hermes sender"; ValueData: """{app}\hermes-sender.exe"""; Tasks: autostart; Flags: uninsdeletevalue

[Run]
Filename: "{app}\hermes-sender.exe"; Description: "Avvia hermes sender"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}\versions"
Type: filesandordirs; Name: "{app}\downloads"

[Code]
var
  AiPage: TWizardPage;

function ProviderAvailable(Name: String): Boolean;
var
  ExitCode: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\where.exe'), '/Q ' + Name, '', SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function ProviderState(Name: String): String;
begin
  if ProviderAvailable(Name) then Result := 'trovato'
  else Result := 'da configurare';
end;

procedure InitializeWizard();
var
  AiInfo: TNewStaticText;
begin
  AiPage := CreateCustomPage(wpSelectTasks, 'Assistente IA', 'Verifica Claude Code o Codex');
  AiInfo := TNewStaticText.Create(AiPage);
  AiInfo.Parent := AiPage.Surface;
  AiInfo.AutoSize := False;
  AiInfo.WordWrap := True;
  AiInfo.Width := AiPage.SurfaceWidth;
  AiInfo.Height := ScaleY(170);
  AiInfo.Caption := 'Claude Code: ' + ProviderState('claude') + #13#10 +
    'Codex: ' + ProviderState('codex') + #13#10#13#10 +
    'Node.js è incluso nell''installazione. I progetti con testi precompilati in Jira non richiedono un provider IA. Per la generazione IA, installa e autentica Claude Code o Codex, poi usa il test nella configurazione di hermes sender.';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ExitCode: Integer;
  NodePath: String;
begin
  if CurStep <> ssPostInstall then Exit;
  NodePath := ExpandConstant('{app}\runtime\node.exe');
  if WizardIsTaskSelected('migrate') then
  begin
    if (not Exec(NodePath, '"' + ExpandConstant('{app}\migrate.mjs') + '"', '', SW_HIDE, ewWaitUntilTerminated, ExitCode)) or (ExitCode <> 0) then
      MsgBox('Importazione non riuscita. I dati precedenti sono rimasti intatti. Puoi configurare hermes sender da zero.', mbError, MB_OK);
  end;
  if (not Exec(NodePath, '"' + ExpandConstant('{app}\install-state.mjs') + '" "' + ExpandConstant('{app}') + '" "{#AppVersion}"', '', SW_HIDE, ewWaitUntilTerminated, ExitCode)) or (ExitCode <> 0) then
    RaiseException('Impossibile inizializzare la versione installata.');
end;
