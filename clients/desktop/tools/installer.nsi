; Native Rooftop Windows NSIS Installer
; Drop-in replacement for the Electron NSIS installer (same AppId `gg.rooftop.Rooftop`,
; same default per-user install directory `$LOCALAPPDATA\Programs\Rooftop`, supports silent `/S`
; upgrades pushed by Electron's `electron-updater` AND by Rust's native updater!).

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

!insertmacro GetParameters
!insertmacro GetOptions

; Legacy electron-builder UUIDv5 for appId `gg.rooftop.Rooftop`
!define ELECTRON_GUID "dab4a77b-bd19-5a1c-8039-f1cf1dac68f5"

!ifndef VERSION
  !define VERSION "449.0.0"
!endif
!ifndef BINARY_PATH
  !define BINARY_PATH "..\target\x86_64-pc-windows-msvc\release\rooftop-native.exe"
!endif
!ifndef ICON_PATH
  !define ICON_PATH "..\..\resources\icon.ico"
!endif
!ifndef ROOT_DIR
  !define ROOT_DIR "..\.."
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\..\dist\native\rooftop-${VERSION}-windows-setup.exe"
!endif

Name "Rooftop"
OutFile "${OUT_FILE}"
Unicode True
ManifestDPIAware true
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "Rooftop"
VIAddVersionKey /LANG=1033 "CompanyName" "Solar Beam SAS"
VIAddVersionKey /LANG=1033 "FileDescription" "Rooftop Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}.0"
InstallDir "$LOCALAPPDATA\Programs\Rooftop"
InstallDirRegKey HKCU "Software\gg.rooftop.Rooftop" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define MUI_ICON "${ICON_PATH}"
!define MUI_UNICON "${ICON_PATH}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "French"
!insertmacro MUI_LANGUAGE "English"

!macro ForgetEndedSession
  ; Ended by this program (a window that only goes down when it is closed): not a crash to report.
  ; One whose window was frozen (two looks missed or more) stays to be told at the next launch.
  ClearErrors
  FileOpen $R7 "$APPDATA\rooftop-native\session_alive.json" r
  ${IfNot} ${Errors}
    FileRead $R7 $1
    FileClose $R7
    StrCpy $R5 0
    look_ui_missed:
      StrCpy $2 $1 14 $R5
      ${If} $2 == '"ui_missed":0,'
      ${OrIf} $2 == '"ui_missed":1,'
        Delete "$APPDATA\rooftop-native\session_alive.json"
      ${ElseIf} $2 != ""
        IntOp $R5 $R5 + 1
        Goto look_ui_missed
      ${EndIf}
  ${EndIf}
!macroend

Function .onInit
  ; When invoked by Rooftop's updater, install directly into the running binary's folder ONLY if
  ; that folder already contains Rooftop's own uninstaller (never override $INSTDIR to Downloads/Desktop).
  ReadEnvStr $0 "ROOFTOP_INSTALL_DIR"
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\Uninstall Rooftop.exe"
    StrCpy $INSTDIR $0
  ${Else}
    ; If upgrading from an Electron installation in a custom directory, reuse its exact InstallLocation
    ReadRegStr $0 HKCU "Software\gg.rooftop.Rooftop" "InstallLocation"
    ${If} $0 == ""
      ReadRegStr $0 HKCU "Software\${ELECTRON_GUID}" "InstallLocation"
      ${If} $0 != ""
        StrCpy $INSTDIR $0
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "Install"
  ; Parse --updated and --force-run flags up front (matching electron-updater NsisUpdater conventions)
  ${GetParameters} $R0
  StrCpy $R1 "0" ; is_updated
  StrCpy $R2 "0" ; is_force_run
  ClearErrors
  ${GetOptions} $R0 "--updated" $R3
  ${IfNot} ${Errors}
    StrCpy $R1 "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "--force-run" $R3
  ${IfNot} ${Errors}
    StrCpy $R2 "1"
  ${EndIf}

  ; While this name exists, a Rooftop opened by the user leaves the place to the version being installed
  ; (`installer_at_work` in the app). Only when this installer opens Rooftop itself at the end.
  StrCpy $R8 0
  ${If} $R2 == "1"
    System::Call 'kernel32::CreateMutex(p 0, i 0, t "Local\gg.rooftop.Rooftop.Installing")p.R8'
    ; What stays if this installer is stopped halfway; removed once the new version is in place.
    CreateDirectory "$LOCALAPPDATA\rooftop-native\updates"
    ClearErrors
    FileOpen $R7 "$LOCALAPPDATA\rooftop-native\updates\install-err.txt" w
    ${IfNot} ${Errors}
      FileWrite $R7 "nsis_interrupted$\r$\n"
      FileClose $R7
    ${EndIf}
  ${EndIf}

  ; When launched by Rooftop's updater (`ROOFTOP_REPLACES=<pid>`), wait silently via Win32 for that
  ; exact PID to finish quitting cleanly instead of flashing `taskkill` consoles or hitting close-to-tray.
  ReadEnvStr $R4 "ROOFTOP_REPLACES"
  IntOp $R4 $R4 + 0
  ${If} $R4 > 0
    System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i $R4)p.r0'
    ${If} $0 != 0
      System::Call 'kernel32::WaitForSingleObject(p $0, i 8000)i.r1'
      ${If} $1 != 0
        ; Keep process handle `$0` open during taskkill so Windows cannot recycle PID `$R4`.
        ; Never pass `/T`: this installer was spawned by `$R4`, so a tree kill would terminate the updater itself.
        nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /F /PID $R4'
        Pop $2
        nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /F /IM Rooftop.exe'
        Pop $2
        Sleep 500
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p $0)'
    ${EndIf}
  ${Else}
    ; Manual installer launch or legacy Electron upgrade: stop any running Rooftop without flashing cmd windows.
    nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /IM Rooftop.exe'
    Pop $0
    ; It leaves its call, saves and may wait for the server before it goes: 5 s at most. A row of the list
    ; starts with the name in quotes; without any, a sentence in the user's language comes instead.
    StrCpy $R5 0
    look_app_closed:
      nsExec::ExecToStack /TIMEOUT=5000 '"$SYSDIR\tasklist.exe" /FI "IMAGENAME eq Rooftop.exe" /FO CSV /NH'
      Pop $0
      Pop $1
      StrCpy $1 $1 11 1
      ${If} $0 != 0
        ; The list cannot be read: the app has its time without a look.
        Sleep 5000
      ${ElseIf} $1 == "Rooftop.exe"
      ${AndIf} $R5 < 20
        IntOp $R5 $R5 + 1
        Sleep 250
        Goto look_app_closed
      ${EndIf}
    ; Whatever was said above: the first taskkill may fail for an app whose window is hidden.
    nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /F /IM Rooftop.exe'
    Pop $0
    ${If} $0 == 0
      Sleep 350
      !insertmacro ForgetEndedSession
    ${EndIf}
  ${EndIf}

  SetOutPath "$INSTDIR"

  ; Remove ALL legacy Electron/Chromium runtime files when upgrading from Electron -> Rust
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\swiftshader"
  Delete "$INSTDIR\chrome_*.pak"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\dxcompiler.dll"
  Delete "$INSTDIR\dxil.dll"
  Delete "$INSTDIR\libEGL.dll"
  Delete "$INSTDIR\libGLESv2.dll"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\vulkan-1.dll"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"

  ; Best-effort prune of any leftover backups/staged binaries from earlier runs, then move the current binary aside
  ; into a unique backup filename (Windows allows renaming a mapped/AV-scanned exe even when Delete fails).
  Delete "$INSTDIR\Rooftop.exe.old"
  Delete "$INSTDIR\Rooftop.exe.old.*"
  Delete "$INSTDIR\Rooftop.exe.new.*"
  System::Call 'kernel32::GetTickCount()i.r6'
  StrCpy $R6 "Rooftop.exe.old.$R4.$6"
  StrCpy $R9 "Rooftop.exe.new.$R4.$6"

  ; Stage the new native Rust binary once onto the same NTFS volume before swapping it into Rooftop.exe.
  ; Extracting directly to Rooftop.exe inside a retry loop fails when AV scans a newly written exe mid-extract.
  SetOverwrite on
  ClearErrors
  File "/oname=$R9" "${BINARY_PATH}"
  ${If} ${Errors}
    Delete "$INSTDIR\$R9"
    CreateDirectory "$LOCALAPPDATA\rooftop-native\updates"
    ClearErrors
    FileOpen $R7 "$LOCALAPPDATA\rooftop-native\updates\install-err.txt" w
    ${IfNot} ${Errors}
      FileWrite $R7 "nsis_stage_failed$\r$\n"
      FileClose $R7
    ${EndIf}
    ${If} $R2 == "1"
    ${AndIf} ${FileExists} "$INSTDIR\Rooftop.exe"
      System::Call 'kernel32::SetPriorityClass(p -1, i 0x20)'
      ${If} $R8 != 0
        System::Call 'kernel32::CloseHandle(p R8)'
      ${EndIf}
      Exec '"$INSTDIR\Rooftop.exe"'
    ${EndIf}
    Abort "Failed to stage Rooftop.exe"
  ${EndIf}

  ${If} ${FileExists} "$INSTDIR\Rooftop.exe"
    Rename "$INSTDIR\Rooftop.exe" "$INSTDIR\$R6"
  ${EndIf}

  ; Atomically swap the staged binary into Rooftop.exe with retry in case AV or process teardown holds a brief handle.
  ; When a locked Rooftop.exe remains after $R6 exists, rename it to a unique per-retry backup ($R6.$R5) instead of
  ; relying solely on Delete (Windows permits renaming a mapped/AV-scanned exe even when Delete fails).
  StrCpy $R5 0
  retry_install_exe:
    ${If} ${FileExists} "$INSTDIR\Rooftop.exe"
      ${IfNot} ${FileExists} "$INSTDIR\$R6"
        Rename "$INSTDIR\Rooftop.exe" "$INSTDIR\$R6"
      ${Else}
        Rename "$INSTDIR\Rooftop.exe" "$INSTDIR\$R6.$R5"
        ${If} ${FileExists} "$INSTDIR\Rooftop.exe"
          Delete "$INSTDIR\Rooftop.exe"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ClearErrors
    Rename "$INSTDIR\$R9" "$INSTDIR\Rooftop.exe"
    ${If} ${Errors}
      IntOp $R5 $R5 + 1
      ${If} $R5 == 3
      ${OrIf} $R5 == 15
      ${OrIf} $R5 == 35
        ; Never kill by stale PID after CloseHandle (PID may already be reused by an unrelated process).
        nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /F /IM Rooftop.exe'
        Pop $0
      ${EndIf}
      ${If} $R5 < 60
        Sleep 300
        Goto retry_install_exe
      ${EndIf}
      Delete "$INSTDIR\$R9"
      ; Record a one-line diagnostic reason so the relaunched app reports why post-quit replacement failed.
      CreateDirectory "$LOCALAPPDATA\rooftop-native\updates"
      ClearErrors
      FileOpen $R7 "$LOCALAPPDATA\rooftop-native\updates\install-err.txt" w
      ${IfNot} ${Errors}
        FileWrite $R7 "nsis_replace_locked retries=$R5$\r$\n"
        FileClose $R7
      ${EndIf}
      ; Restore previous binary if all retries failed so installation is never left missing Rooftop.exe
      ${IfNot} ${FileExists} "$INSTDIR\Rooftop.exe"
      ${AndIf} ${FileExists} "$INSTDIR\$R6"
        Rename "$INSTDIR\$R6" "$INSTDIR\Rooftop.exe"
      ${EndIf}
      ; On silent updater relaunch (`--force-run`), bring back the restored app before aborting so the user is never stranded.
      ${If} $R2 == "1"
      ${AndIf} ${FileExists} "$INSTDIR\Rooftop.exe"
        System::Call 'kernel32::SetPriorityClass(p -1, i 0x20)'
        ${If} $R8 != 0
          System::Call 'kernel32::CloseHandle(p R8)'
        ${EndIf}
        Exec '"$INSTDIR\Rooftop.exe"'
      ${EndIf}
      Abort "Failed to replace Rooftop.exe"
    ${EndIf}
  ; Versions that do not know the name above, opened again by the user during the installation, still run
  ; from the file moved aside: they would keep the new version from opening. Ours is not started yet.
  ${If} $R2 == "1"
    nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /F /IM Rooftop.exe'
    Pop $0
    ${If} $0 == 0
      Sleep 500
    ${EndIf}
  ${EndIf}
  Delete "$INSTDIR\$R6"
  Delete "$INSTDIR\Rooftop.exe.old.*"
  Delete "$INSTDIR\Rooftop.exe.new.*"

  ; Install open-source license and third-party notices alongside the binary
  SetOutPath "$INSTDIR\licenses"
  File "${ROOT_DIR}\LICENSE"
  File "${ROOT_DIR}\NOTICE"
  File "${ROOT_DIR}\LICENSES\Apache-2.0.txt"
  File "${ROOT_DIR}\LICENSES\MIT.txt"
  File "${ROOT_DIR}\LICENSES\LGPL-2.1-or-later.txt"
  File "${ROOT_DIR}\clients\desktop\assets\fonts\OFL-1.1.txt"
  File "/oname=webrtc-sys-NOTICE.md" "${ROOT_DIR}\clients\desktop\patches\webrtc-sys\NOTICE.md"
  File "/oname=implib-LICENSE.txt" "${ROOT_DIR}\clients\desktop\patches\webrtc-sys\src\lazy_load_deps_for\LICENSE.txt"
  File "/oname=zed-xim-LICENSE.txt" "${ROOT_DIR}\clients\desktop\patches\zed-xim\LICENSE"
!ifdef THIRD_PARTY_LICENSES
  File "/oname=THIRD-PARTY-LICENSES.txt" "${THIRD_PARTY_LICENSES}"
!endif
  SetOutPath "$INSTDIR"

  ; Register rooftop:// custom protocol handler
  WriteRegStr HKCU "Software\Classes\rooftop" "" "URL:Rooftop Protocol"
  WriteRegStr HKCU "Software\Classes\rooftop" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\rooftop\DefaultIcon" "" "$INSTDIR\Rooftop.exe,0"
  WriteRegStr HKCU "Software\Classes\rooftop\shell\open\command" "" '"$INSTDIR\Rooftop.exe" "%1"'

  ; Register AppUserModelId so Windows 10/11 WinRT Toast notifications display with Rooftop's name and icon
  WriteRegStr HKCU "Software\Classes\AppUserModelId\gg.rooftop.Rooftop" "DisplayName" "Rooftop"
  WriteRegStr HKCU "Software\Classes\AppUserModelId\gg.rooftop.Rooftop" "IconUri" "$INSTDIR\Rooftop.exe"

  ; Remove legacy electron-builder Uninstall + InstallLocation registry entries so Add/Remove Programs has only one Rooftop entry
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ELECTRON_GUID}"
  DeleteRegKey HKCU "Software\${ELECTRON_GUID}"

  ; Write app metadata + Add/Remove Programs uninstall entry
  WriteRegStr HKCU "Software\gg.rooftop.Rooftop" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "DisplayName" "Rooftop"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "Publisher" "Solar Beam SAS"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "DisplayIcon" "$INSTDIR\Rooftop.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "UninstallString" '"$INSTDIR\Uninstall Rooftop.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "QuietUninstallString" '"$INSTDIR\Uninstall Rooftop.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop" "NoRepair" 1

  ; Shortcuts: always refresh Start Menu; only create Desktop shortcut on fresh install or if it already exists
  CreateShortcut "$SMPROGRAMS\Rooftop.lnk" "$INSTDIR\Rooftop.exe"
  ${If} $R1 != "1"
  ${OrIf} ${FileExists} "$DESKTOP\Rooftop.lnk"
    CreateShortcut "$DESKTOP\Rooftop.lnk" "$INSTDIR\Rooftop.exe"
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall Rooftop.exe"

  ; Restore NORMAL_PRIORITY_CLASS (0x20) before launching Rooftop so the app never inherits BELOW_NORMAL from silent extraction.
  ; Skip relaunch on silent quit-install (`--updated` without `--force-run`), matching electron-updater.
  ${If} $R1 != "1"
  ${OrIf} $R2 == "1"
    Delete "$LOCALAPPDATA\rooftop-native\updates\install-err.txt"
    System::Call 'kernel32::SetPriorityClass(p -1, i 0x20)'
    ${If} $R8 != 0
      System::Call 'kernel32::CloseHandle(p R8)'
    ${EndIf}
    Exec '"$INSTDIR\Rooftop.exe"'
  ${EndIf}
SectionEnd

Section "Uninstall"
  nsExec::Exec /TIMEOUT=5000 '"$SYSDIR\taskkill.exe" /F /IM Rooftop.exe'
  Pop $0
  Sleep 250
  ${If} $0 == 0
    !insertmacro ForgetEndedSession
  ${EndIf}
  Delete "$SMPROGRAMS\Rooftop.lnk"
  Delete "$DESKTOP\Rooftop.lnk"
  Delete "$INSTDIR\Rooftop.exe"
  Delete "$INSTDIR\Rooftop.exe.old"
  Delete "$INSTDIR\Uninstall Rooftop.exe"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Classes\rooftop"
  DeleteRegKey HKCU "Software\Classes\AppUserModelId\gg.rooftop.Rooftop"
  DeleteRegKey HKCU "Software\gg.rooftop.Rooftop"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\gg.rooftop.Rooftop"
SectionEnd
