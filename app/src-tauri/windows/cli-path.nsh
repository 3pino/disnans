; CLI（disnans.exe）をユーザーの PATH に追加・削除する。Tauri の NSIS インストーラーのフック。
;
; PATH の編集は `disnans.exe __path add|remove`（crates/cli/src/user_path.rs）が行う。
; NSIS の文字列は短く、PATH を扱えないため。失敗しても、インストールは失敗にしない。

; nsExec は、コンソールのプログラムをウィンドウなしで動かす。
!macro DISNANS_PATH Action Failed
  nsExec::Exec /TIMEOUT=30000 '"$INSTDIR\disnans.exe" __path ${Action}'
  Pop $0
  ${If} $0 != "0"
    DetailPrint "${Failed}"
  ${EndIf}
  ClearErrors
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro DISNANS_PATH add "CLI を PATH に追加できませんでした"
!macroend

; CLI のファイルを消す前に呼ばれる。更新では削除しない。
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    !insertmacro DISNANS_PATH remove "CLI を PATH から削除できませんでした"
  ${EndIf}
!macroend
