; 亿方联芯助手 (InspireMTKTools) NSIS customization
;
; Fixed default directory: Program Files\InspireWorks\InspireMTKTools
; The user can still choose another directory on the installer page.
;
; perMachine=true makes electron-builder declare requireAdministrator (UAC) in
; the installer manifest. Keep this invariant enforced so a future config change
; cannot silently ship a non-elevated installer.

!ifndef INSTALL_MODE_PER_ALL_USERS
  !error "Windows installer must keep nsis.perMachine=true so the manifest declares requireAdministrator"
!endif

!macro preInit
  SetRegView 64
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\InspireWorks\InspireMTKTools"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\InspireWorks\InspireMTKTools"
!macroend
