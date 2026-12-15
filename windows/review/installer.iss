[Setup]
AppId={{32BB4A74-839C-4D19-9D8F-E707FF7A43A2}
AppName=hermes sender 1.4.2 - PROVA ISOLATA
AppVersion=1.4.2
VersionInfoVersion=1.4.2.0
AppPublisher=hermes sender
DefaultDirName={localappdata}\Programs\hermes-sender-review-1.4.2
DefaultGroupName=hermes sender - PROVA ISOLATA
OutputDir=..\..\release
OutputBaseFilename=hermes-sender-1.4.2-prova-isolata-setup
SetupIconFile=..\..\assets\hermes-sender.ico
UninstallDisplayIcon={app}\hermes-sender-review.exe
Compression=lzma2
SolidCompression=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
DisableDirPage=yes
UsePreviousAppDir=no
CloseApplications=no
RestartApplications=no
InfoBeforeFile=LEGGIMI.txt

[Files]
Source: "..\..\release\review-stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\hermes sender 1.4.2 - PROVA ISOLATA"; Filename: "{app}\hermes-sender-review.exe"

[Run]
Filename: "{app}\hermes-sender-review.exe"; Description: "Apri hermes sender 1.4.2 - prova isolata"; Flags: nowait postinstall skipifsilent

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if CompareText(AddBackslash(WizardDirValue), AddBackslash(ExpandConstant('{localappdata}\Programs\hermes-sender-review-1.4.2'))) <> 0 then
    Result := 'La prova isolata può essere installata solo nella sua cartella dedicata.';
end;
