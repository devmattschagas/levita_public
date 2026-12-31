; Hooks do instalador NSIS do Levita (Tauri v2).
; Usa apenas nsExec/comandos nativos do Windows para evitar travamento por arquivo em uso
; e sem apagar dados antigos antes da migracao automatica em `dados.rs`.

!macro NSIS_HOOK_PREINSTALL
  ; Fecha eventual instancia aberta do Levita antes de atualizar/instalar.
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM Levita.exe /T'
  Pop $0
  Sleep 300
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Garante que o executavel nao fique preso ao desinstalar.
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM Levita.exe /T'
  Pop $0
  Sleep 300
!macroend
