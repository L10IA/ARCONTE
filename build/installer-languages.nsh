; Single source for the messages used in setup, update recovery and removal.
; Match electron-builder's SpanishInternational and English language files.
; Declare each group after its NSIS variables and constants are available.
!macro ArconteString _ID _ES _EN
  LangString ${_ID} 3082 "${_ES}"
  LangString ${_ID} 1033 "${_EN}"
!macroend

; Show the selector only for an interactive wizard. In particular, the
; recovery agent, uninstaller extraction and silent upgrades must not prompt.
; ARCONTE passes its own language when it opens the installer to update itself.
!macro ArconteLanguageDialog
  !ifdef MUI_INCLUDED
    ${IfNot} ${Silent}
      !define MUI_LANGDLL_WINDOWTITLE "ARCONTE · Idioma / Language"
      !define MUI_LANGDLL_INFO "Elige un idioma / Select a language"
      !define MUI_LANGDLL_ALLLANGUAGES
      ${StdUtils.GetParameter} $R8 "arconte-language" ""
      ${If} $R8 == "es"
        StrCpy $LANGUAGE 3082
      ${ElseIf} $R8 == "en"
        StrCpy $LANGUAGE 1033
      ${Else}
        !insertmacro MUI_LANGDLL_DISPLAY
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro ArconteRemoveStrings
  !insertmacro ArconteString ArconteRemoveFolderLink \
    "La carpeta $0 es un enlace. No se cambió nada." \
    "The folder $0 is a link. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveFileBusy \
    "El archivo $0 está en uso. No se cambió nada. Cierra ARCONTE y los programas que usen sus archivos, y vuelve a intentarlo." \
    "The file $0 is in use. Close ARCONTE and any programs using its files, then try again. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveUnknownStage \
    "El registro de una desinstalación anterior apunta a $0, que no es una carpeta de retirada de esta instalación. No se cambió nada." \
    "An earlier uninstall points to $0, which is not a staging folder for this installation. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveUnknownState \
    "La desinstalación anterior registrada en $0 quedó en un estado desconocido. No se cambió nada." \
    "The status of the previous uninstall recorded at $0 is unknown. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveNoRecord \
    "No se pudo registrar la retirada en el registro de Windows, así que no se movió ningún archivo. No se cambió nada." \
    "Windows could not record the uninstall. No files were moved."
  !insertmacro ArconteString ArconteRemoveNoStage \
    "No se pudo preparar la retirada en la carpeta de instalación. No se cambió nada." \
    "Unable to prepare the installation folder for removal. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveStageFile \
    "No se pudo preparar la retirada de $0." \
    "Unable to prepare $0 for removal."
  !insertmacro ArconteString ArconteRemoveRemoveFile \
    "No se pudo retirar el archivo $0." \
    "Unable to remove $0."
  !insertmacro ArconteString ArconteRemoveDuplicate \
    "Una desinstalación anterior quedó a medias y $0 existe tanto en la instalación como en $ArconteStage. No se cambió nada." \
    "An earlier uninstall was interrupted. The file $0 exists in both the installation folder and $ArconteStage. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveTitle \
    "Desinstalar ARCONTE" \
    "Uninstall ARCONTE"
  !insertmacro ArconteString ArconteRemovePending \
    "La recuperación de una actualización de ARCONTE sigue pendiente. La desinstalación no ha comenzado.$\r$\n$\r$\nCierra ARCONTE y los programas que estén usando sus archivos, y vuelve a ejecutar el instalador para completar la recuperación." \
    "Update recovery is still pending. Uninstallation has not started.$\r$\n$\r$\nClose ARCONTE and any programs using its files, then run the installer again to finish recovery."
  !insertmacro ArconteString ArconteRemoveChanged \
    "Había una actualización de ARCONTE sin terminar y se resolvió antes de desinstalar. La versión que quedó instalada no es la de este desinstalador, así que no se desinstaló nada.$\r$\n$\r$\nVuelve a desinstalar ARCONTE desde la configuración de Windows para retirar la versión instalada." \
    "An unfinished update was resolved before removal. The installed version differs from this uninstaller's version. Nothing was uninstalled.$\r$\n$\r$\nUninstall ARCONTE again from Windows Settings to remove the installed version."
  !insertmacro ArconteString ArconteRemoveFailed \
    "No se completó la desinstalación de ARCONTE.$\r$\n$\r$\n$ArconteRemoveError" \
    "ARCONTE could not be fully uninstalled.$\r$\n$\r$\n$ArconteRemoveError"
  !insertmacro ArconteString ArconteRemoveLinkedFolder \
    "La carpeta de instalación pasa por un enlace. No se cambió nada." \
    "The installation path contains a link. Nothing has changed."
  !insertmacro ArconteString ArconteRemoveRestoreFailed \
    "No se pudo devolver $ArconteRestoreError a su lugar desde $ArconteStage, donde sigue. Vuelve a ejecutar la desinstalación." \
    "Failed to restore $ArconteRestoreError. It remains in $ArconteStage. Run the uninstaller again."
  !insertmacro ArconteString ArconteRemoveDiscardFailed \
    "No se pudo eliminar $ArconteDiscardError. Los archivos retirados siguen en $ArconteStage. Cierra los programas que los usen y vuelve a ejecutar la desinstalación." \
    "Unable to delete $ArconteDiscardError. Removed files are still in $ArconteStage. Close any programs using them and run the uninstaller again."
  !insertmacro ArconteString ArconteRemoveRecovered \
    "$ArconteRemoveError Los archivos ya retirados se devolvieron a su lugar. Cierra ARCONTE y los programas que usen sus archivos, y vuelve a intentarlo." \
    "$ArconteRemoveError The files already removed were restored. Close ARCONTE and any programs using its files, then try again."
  !insertmacro ArconteString ArconteRemoveIncomplete \
    "$ArconteRemoveError Tampoco se pudo devolver $ArconteRestoreError a su lugar desde $ArconteStage, donde sigue. Vuelve a ejecutar la desinstalación." \
    "$ArconteRemoveError The file $ArconteRestoreError could not be restored either. It remains in $ArconteStage. Run the uninstaller again."
  !insertmacro ArconteString ArconteRemoveSaveFailed \
    "No se pudo registrar el avance de la desinstalación en el registro de Windows, así que no se eliminó ningún archivo. Los archivos retirados se devolvieron a su lugar." \
    "Windows could not record the uninstall progress. No files were deleted. The removed files were restored."
  !insertmacro ArconteString ArconteRemoveSaveRestoreFailed \
    "No se pudo registrar el avance de la desinstalación en el registro de Windows ni devolver $ArconteRestoreError a su lugar desde $ArconteStage, donde sigue. Vuelve a ejecutar la desinstalación." \
    "Windows could not record the uninstall progress or restore $ArconteRestoreError. It remains in $ArconteStage. Run the uninstaller again."
  !insertmacro ArconteString ArconteRemoveLeftovers \
    "ARCONTE se retiró de su carpeta, pero no se pudo eliminar $ArconteDiscardError. Los archivos retirados siguen en $ArconteStage. Cierra los programas que los usen y vuelve a ejecutar la desinstalación." \
    "ARCONTE was removed from its folder, but $ArconteDiscardError could not be deleted. Removed files are still in $ArconteStage. Close any programs using them and run the uninstaller again."
  !insertmacro ArconteString ArconteRemoveBarStartup \
    "No se pudo retirar el inicio automático de la barra superior." \
    "Unable to remove the top bar from Windows startup."
  !insertmacro ArconteString ArconteRemoveIntro \
    "Este asistente retirará ARCONTE de este equipo.$\r$\n$\r$\nLa desinstalación conserva tus tareas y tu historial por defecto. Revisa las opciones antes de continuar.$\r$\n$\r$\nPresiona Siguiente para comenzar." \
    "This wizard will remove ARCONTE from your computer.$\r$\n$\r$\nYour tasks and history are kept by default. Review your options before continuing.$\r$\n$\r$\nSelect Next to begin."
  !insertmacro ArconteString ArconteRemoveFinished \
    "ARCONTE se ha desinstalado" \
    "ARCONTE has been uninstalled"
  !insertmacro ArconteString ArconteRemoveDone \
    "La desinstalación ha terminado.$\r$\n$\r$\nPresiona Terminar para cerrar este asistente." \
    "Uninstallation is complete.$\r$\n$\r$\nSelect Finish to close this wizard."
!macroend

!macro ArconteSetupStrings
  !insertmacro ArconteString ArconteSetupDirectory \
    "Elige dónde instalar ARCONTE. La carpeta de destino debe estar vacía o ser la instalación existente de ARCONTE; si contiene otros archivos o pasa por un enlace, Siguiente queda desactivado. Tus proyectos se guardan por separado." \
    "Choose where to install ARCONTE. Select an empty folder or the existing ARCONTE installation. Next is unavailable if the folder contains other files or the path includes a link. Your projects are stored separately."
  !insertmacro ArconteString ArconteSetupWelcome \
    "Bienvenido a ARCONTE" \
    "Welcome to ARCONTE"
  !insertmacro ArconteString ArconteSetupIntro \
    "Tu trabajo sigue vivo.$\r$\n$\r$\nPrepara tu espacio de trabajo. El asistente te ayudará a elegir la carpeta, los accesos directos y la barra superior opcional.$\r$\n$\r$\nPresiona Siguiente para comenzar." \
    "Your work lives on.$\r$\n$\r$\nSet up your workspace. This wizard will help you choose a folder, shortcuts and the optional top bar.$\r$\n$\r$\nSelect Next to begin."
  !insertmacro ArconteString ArconteSetupFinished \
    "ARCONTE está listo" \
    "ARCONTE is ready"
  !insertmacro ArconteString ArconteSetupDone \
    "La instalación ha terminado.$\r$\n$\r$\nAbre ARCONTE para revisar los clientes disponibles y empezar a organizar tus tareas." \
    "Installation is complete.$\r$\n$\r$\nOpen ARCONTE to check which clients are available and start organizing your tasks."
  !insertmacro ArconteString ArconteSetupInstall \
    "Instalar ARCONTE" \
    "Install ARCONTE"
  !insertmacro ArconteString ArconteSetupUpdate \
    "Actualizar ARCONTE" \
    "Update ARCONTE"
  !insertmacro ArconteString ArconteSetupUnknown \
    "(ubicación sin registrar)" \
    "(location not registered)"
  !insertmacro ArconteString ArconteSetupCurrentOnly \
    "ARCONTE se instala solo para el usuario actual." \
    "ARCONTE can only be installed for the current user."
  !insertmacro ArconteString ArconteSetupInvalidPath \
    "No se puede instalar en $INSTDIR.$\r$\n$\r$\nElige una carpeta vacía y sin enlaces, o la instalación registrada de ARCONTE." \
    "Cannot install in $INSTDIR.$\r$\n$\r$\nChoose an empty folder without links or the registered ARCONTE installation."
  !insertmacro ArconteString ArconteSetupForeign \
    "La versión anterior de ARCONTE elimina su carpeta completa al actualizarse y esa carpeta contiene algo que no pertenece a la aplicación:$\r$\n$\r$\n$ArconteForeignEntry$\r$\n$\r$\nNo se cambió nada. Mueve tus archivos a otro lugar y vuelve a ejecutar el instalador." \
    "The previous version of ARCONTE removes its entire folder during an update. That folder contains an item that does not belong to the application.$\r$\n$\r$\n$ArconteForeignEntry$\r$\n$\r$\nNothing has changed. Move your files elsewhere and run the installer again."
  !insertmacro ArconteString ArconteSetupShortcuts \
    "Accesos directos y barra" \
    "Shortcuts and top bar"
  !insertmacro ArconteString ArconteSetupHint \
    "Elige cómo acceder a ARCONTE." \
    "Choose how to access ARCONTE."
  !insertmacro ArconteString ArconteSetupDesktop \
    "Crear acceso en el escritorio" \
    "Create a desktop shortcut"
  !insertmacro ArconteString ArconteSetupMenu \
    "Crear acceso en el menú Inicio" \
    "Create a Start menu shortcut"
  !insertmacro ArconteString ArconteSetupBar \
    "Instalar la barra superior de ARCONTE para Windows" \
    "Install the ARCONTE top bar for Windows"
  !insertmacro ArconteString ArconteSetupBarInfo \
    "Muestra avisos y solicitudes de permiso en la parte superior de la pantalla. Es opcional. Puedes usar ARCONTE sin la barra." \
    "See notifications and permission requests at the top of your screen. The bar is optional. You can use ARCONTE without it."
!macroend

!macro ArcontePanelStrings
  !insertmacro ArconteString ArcontePanelStage \
    "${ARCONTE_VISUAL_STAGE_LABEL}" \
    "In progress"
  !insertmacro ArconteString ArcontePanelMotto \
    "Tu trabajo" \
    "Your work"
  !insertmacro ArconteString ArcontePanelContinues \
    "sigue vivo." \
    "lives on."
  !insertmacro ArconteString ArcontePanelGather \
    "Un lugar para reunirlo." \
    "One place for your work."
  !insertmacro ArconteString ArcontePanelContext \
    "Un contexto para continuar." \
    "Keep your context."
  !insertmacro ArconteString ArcontePanelPlatform \
    "ARCONTE · Para Windows" \
    "ARCONTE · For Windows"
!macroend

!macro ArconteSummaryStrings
  !insertmacro ArconteString ArconteSummaryReady \
    "Todo listo para instalar" \
    "Ready to install"
  !insertmacro ArconteString ArconteSummaryHint \
    "Revisa las opciones antes de comenzar." \
    "Review your choices before you begin."
  !insertmacro ArconteString ArconteSummaryFor \
    "Instalar para" \
    "Install for"
  !insertmacro ArconteString ArconteSummaryUser \
    "Usuario actual" \
    "Current user"
  !insertmacro ArconteString ArconteSummaryNamed \
    "$1 · usuario actual" \
    "$1 · current user"
  !insertmacro ArconteString ArconteSummaryLocation \
    "Ubicación" \
    "Location"
  !insertmacro ArconteString ArconteSummaryBoth \
    "Escritorio y menú Inicio" \
    "Desktop and Start menu"
  !insertmacro ArconteString ArconteSummaryDesktop \
    "Solo en el escritorio" \
    "Desktop only"
  !insertmacro ArconteString ArconteSummaryStart \
    "Solo en el menú Inicio" \
    "Start menu only"
  !insertmacro ArconteString ArconteSummaryNone \
    "Ninguno" \
    "None"
  !insertmacro ArconteString ArconteSummaryShortcuts \
    "Accesos directos" \
    "Shortcuts"
  !insertmacro ArconteString ArconteSummarySpace \
    "Espacio necesario" \
    "Space required"
  !insertmacro ArconteString ArconteSummaryBar \
    "Barra superior" \
    "Top bar"
  !insertmacro ArconteString ArconteSummaryIncluded \
    "Incluida" \
    "Included"
  !insertmacro ArconteString ArconteSummaryExcluded \
    "Sin instalar" \
    "Not included"
  !insertmacro ArconteString ArconteSummaryBack \
    "Puedes volver atrás antes de pulsar Instalar." \
    "You can go back before selecting Install."
!macroend

!macro ArconteDataStrings
  !insertmacro ArconteString ArconteDataTitle \
    "Tus datos de ARCONTE" \
    "Your ARCONTE data"
  !insertmacro ArconteString ArconteDataSubtitle \
    "Puedes eliminar la base de Tareas. El resto se conserva." \
    "You can delete the Tasks database. All other data will be kept."
  !insertmacro ArconteString ArconteDataIntro \
    "Se conservarán tus datos al desinstalar.$\r$\n$\r$\nPuedes eliminar la base de la sección Tareas. Los proyectos y las conversaciones de la sección Proyectos con agente se conservan." \
    "Uninstalling ARCONTE keeps your data by default.$\r$\n$\r$\nYou can delete the Tasks database. Projects and conversations in Agent Projects will be kept."
  !insertmacro ArconteString ArconteDataDelete \
    "Eliminar la base de Tareas" \
    "Delete the Tasks database"
  !insertmacro ArconteString ArconteDataRetain \
    "Se conservan las carpetas de tus proyectos, tus repositorios y la configuración de otros programas.$\r$\n$\r$\nTambién se conservan las copias temporales y los respaldos de la base." \
    "Your project folders, repositories and settings for other programs will be kept.$\r$\n$\r$\nTemporary copies and database backups will also be kept."
  !insertmacro ArconteString ArconteDataConfirm \
    "Además de desinstalar ARCONTE, se eliminará únicamente la base local de la sección Tareas. ARCONTE no podrá deshacerlo.$\r$\n$\r$\nLos proyectos y las conversaciones de Proyectos con agente se conservan. También se conservan las carpetas de tus proyectos, tus repositorios, la configuración de otros programas y las copias temporales o respaldos de la base.$\r$\n$\r$\n¿Eliminar la base de Tareas?" \
    "In addition to uninstalling ARCONTE, this will delete only the local Tasks database. ARCONTE cannot undo this.$\r$\n$\r$\nProjects and conversations in Agent Projects will be kept, along with your project folders, repositories, settings for other programs, temporary database copies and backups.$\r$\n$\r$\nDelete the Tasks database?"
  !insertmacro ArconteString ArconteDataInvalid \
    "No se desinstaló nada. El indicador $3 no es una forma válida de pedir que se elimine la base de Tareas.$\r$\n$\r$\nPara eliminarla sin ventana hay que escribir, completo:$\r$\n--arconte-delete-data=${ARCONTE_DATA_PHRASE}" \
    "Nothing was uninstalled. The $3 option is not a valid request to delete the Tasks database.$\r$\n$\r$\nTo delete it silently, use this exact option:$\r$\n--arconte-delete-data=${ARCONTE_DATA_PHRASE}"
  !insertmacro ArconteString ArconteDataBusy \
    "Pediste eliminar la base de Tareas, pero otro programa la tiene abierta ($ArconteDataRoot\${ARCONTE_DATA_DATABASE}). No se cambió nada. Cierra ese programa y vuelve a ejecutar la desinstalación." \
    "You asked to delete the Tasks database, but another program has it open ($ArconteDataRoot\${ARCONTE_DATA_DATABASE}). Nothing has changed. Close that program and run the uninstaller again."
  !insertmacro ArconteString ArconteDataRemains \
    "ARCONTE ya se retiró de su carpeta, pero la base de Tareas no se pudo eliminar: otro programa tiene abierto $ArconteDataRoot\${ARCONTE_DATA_DATABASE}.$\r$\n$\r$\nEl desinstalador sigue instalado. Cierra ese programa, vuelve a ejecutar la desinstalación y vuelve a pedir que se elimine la base." \
    "ARCONTE has been removed from its folder. Another program still has $ArconteDataRoot\${ARCONTE_DATA_DATABASE} open, so the Tasks database could not be deleted.$\r$\n$\r$\nThe uninstaller is still installed. Close that program, run the uninstaller again and select the option to delete the database again."
  !insertmacro ArconteString ArconteDataUnknown \
    "ARCONTE se desinstaló. Lo que hay en la carpeta de datos no se reconoció como la base de Tareas de ARCONTE y se conservó tal como estaba:$\r$\n$\r$\n$LOCALAPPDATA\${ARCONTE_DATA_DIRECTORY}" \
    "ARCONTE was uninstalled. The contents of the following folder could not be identified as the ARCONTE Tasks database and were left unchanged.$\r$\n$\r$\n$LOCALAPPDATA\${ARCONTE_DATA_DIRECTORY}"
!macroend

!macro ArconteUpdateStrings
  !insertmacro ArconteString ArconteUpdateSyncFile \
    "No se pudo asegurar en disco $0." \
    "Unable to flush $0 to disk."
  !insertmacro ArconteString ArconteUpdateSync \
    "No se pudo asegurar en disco un archivo de la actualización." \
    "Unable to flush an update file to disk."
  !insertmacro ArconteString ArconteUpdateSave \
    "No se pudo guardar de forma duradera el estado de la actualización (error $1)." \
    "Unable to save the update status to disk (error $1)."
  !insertmacro ArconteString ArconteUpdatePhase \
    "No se pudo registrar la fase $0 de la actualización." \
    "Unable to record update phase $0."
  !insertmacro ArconteString ArconteUpdateCopyRegistry \
    "No se pudo copiar el registro de la instalación anterior ($1)." \
    "Unable to copy the previous installation's registry entries ($1)."
  !insertmacro ArconteString ArconteUpdateRemoveKey \
    "No se pudo retirar del registro la clave $0 de la versión nueva." \
    "Unable to remove registry key $0 for the new version."
  !insertmacro ArconteString ArconteUpdateRestoreRegistry \
    "No se pudo restaurar el registro de la instalación anterior ($1); su copia sigue en ${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1." \
    "Unable to restore the previous installation's registry entries ($1). The backup is still at ${ARCONTE_UPDATE_REGISTRY_KEY}\registry\$1."
  !insertmacro ArconteString ArconteUpdateBadJournal \
    "El registro de la actualización contiene una entrada no válida." \
    "The update log contains an invalid entry."
  !insertmacro ArconteString ArconteUpdateBusy \
    "El archivo $0 de la versión instalada está en uso. Cierra ARCONTE y vuelve a intentarlo." \
    "The installed file $0 is in use. Close ARCONTE and try again."
  !insertmacro ArconteString ArconteUpdateRead \
    "No se pudo leer $0 de la versión instalada." \
    "Unable to read $0 from the installed version."
  !insertmacro ArconteString ArconteUpdateHash \
    "El archivo $0 no tiene huella en este instalador." \
    "This installer has no checksum for $0."
  !insertmacro ArconteString ArconteUpdateMismatch \
    "El archivo $0 de la versión nueva falta o no coincide con el empaquetado." \
    "The new file $0 is missing or does not match the package."
  !insertmacro ArconteString ArconteUpdateLink \
    "La ruta de $0 en la versión instalada pasa por un enlace." \
    "The installed path for $0 contains a link."
  !insertmacro ArconteString ArconteUpdateUnexpected \
    "Apareció un archivo ajeno en $ArconteTxPrevious\$0 durante la actualización." \
    "An unrelated file appeared at $ArconteTxPrevious\$0 during the update."
  !insertmacro ArconteString ArconteUpdateChanged \
    "El archivo $0 cambió durante la actualización." \
    "The file $0 changed during the update."
  !insertmacro ArconteString ArconteUpdateBackup \
    "No se pudo apartar el archivo $0 de la versión instalada." \
    "Unable to set aside the installed file $0."
  !insertmacro ArconteString ArconteUpdateDisappeared \
    "El archivo $0 de la versión instalada desapareció durante la actualización." \
    "The installed file $0 disappeared during the update."
  !insertmacro ArconteString ArconteUpdateForeignBar \
    "Ya existe una barra ajena en esta ubicación. Elige otra carpeta para ARCONTE." \
    "A different top bar already exists here. Choose another folder for ARCONTE."
  !insertmacro ArconteString ArconteUpdateTargetLink \
    "La ruta de destino de $0 pasa por un enlace." \
    "The destination path for $0 contains a link."
  !insertmacro ArconteString ArconteUpdateForeign \
    "Hay un archivo ajeno en $ArconteTxTarget\$0." \
    "An unrelated file exists at $ArconteTxTarget\$0."
  !insertmacro ArconteString ArconteUpdatePlace \
    "No se pudo colocar el archivo $0 de la versión nueva." \
    "Unable to install the new file $0."
  !insertmacro ArconteString ArconteUpdateMissing \
    "Falta el archivo $0 de la versión nueva." \
    "The new file $0 is missing."
  !insertmacro ArconteString ArconteUpdateSkipLink \
    "La ruta de $0 pasa por un enlace; no se toca." \
    "The path for $0 contains a link and will be left alone."
  !insertmacro ArconteString ArconteUpdateRemove \
    "No se pudo retirar $0 de la versión nueva; puede estar en uso." \
    "Unable to remove $0 from the new version. The file may be in use."
  !insertmacro ArconteString ArconteUpdateRestoreLink \
    "La ruta de $0 pasa por un enlace; no se toca. La copia anterior, si se apartó, sigue en $ArconteTxOld\old." \
    "The path for $0 contains a link and will be left alone. Any previous copy set aside is still in $ArconteTxOld\old."
  !insertmacro ArconteString ArconteUpdateModified \
    "La copia apartada de $0 ya no es la original; se conserva en $ArconteTxOld\old." \
    "The backup of $0 has changed and will be kept in $ArconteTxOld\old."
  !insertmacro ArconteString ArconteUpdateConflict \
    "Hay un archivo ajeno en $ArconteTxPrevious\$0. La copia anterior se conserva en $ArconteTxOld\old; mueve el archivo ajeno y repite la recuperación." \
    "An unrelated file exists at $ArconteTxPrevious\$0. The earlier copy is in $ArconteTxOld\old. Move the unrelated file and retry recovery."
  !insertmacro ArconteString ArconteUpdateRestore \
    "No se pudo devolver $0 a su lugar; sigue en $ArconteTxOld\old." \
    "Unable to restore $0. It remains in $ArconteTxOld\old."
  !insertmacro ArconteString ArconteUpdateLost \
    "No se encuentra la copia anterior de $0." \
    "The previous copy of $0 could not be found."
  !insertmacro ArconteString ArconteUpdateRecord \
    "No se pudo registrar el archivo instalado $0." \
    "Unable to register the installed file $0."
  !insertmacro ArconteString ArconteUpdateBackupShortcut \
    "No se pudo copiar el acceso directo existente ($0)." \
    "Unable to copy the existing shortcut ($0)."
  !insertmacro ArconteString ArconteUpdateVerifyShortcut \
    "No se pudo comprobar el acceso directo $1; puede que esté en uso." \
    "Unable to check shortcut $1. It may be in use."
  !insertmacro ArconteString ArconteUpdateRemoveShortcut \
    "No se pudo retirar el acceso directo $1 de la versión nueva." \
    "Unable to remove shortcut $1 for the new version."
  !insertmacro ArconteString ArconteUpdateRestoreShortcut \
    "No se pudo restaurar el acceso directo $2; su copia sigue en $ArconteTxNew\links." \
    "Unable to restore shortcut $2. The backup remains in $ArconteTxNew\links."
  !insertmacro ArconteString ArconteUpdatePrepareRecovery \
    "No se pudo preparar el programa de recuperación de la actualización. No se cambió nada." \
    "Unable to prepare the update recovery tool. Nothing has changed."
  !insertmacro ArconteString ArconteUpdateCreateRecovery \
    "No se pudo crear el programa de recuperación de la actualización. No se cambió nada." \
    "Unable to create the update recovery tool. Nothing has changed."
  !insertmacro ArconteString ArconteUpdateVerifyRecovery \
    "La copia del programa de recuperación no coincide con este instalador. No se cambió nada." \
    "The recovery tool does not match this installer. Nothing has changed."
  !insertmacro ArconteString ArconteUpdateStart \
    "No se pudo iniciar la actualización. No se cambió nada." \
    "Unable to start the update. Nothing has changed."
  !insertmacro ArconteString ArconteUpdateRegister \
    "No se pudo registrar la actualización en el registro de Windows. No se cambió nada." \
    "Windows could not record the update. Nothing has changed."
  !insertmacro ArconteString ArconteUpdateSchedule \
    "No se pudo programar la recuperación de la actualización." \
    "Unable to schedule update recovery."
  !insertmacro ArconteString ArconteUpdateFolder \
    "No se pudo preparar la carpeta de la actualización en $ArconteTxTarget." \
    "Unable to prepare the update folder in $ArconteTxTarget."
  !insertmacro ArconteString ArconteUpdateSomeBusy \
    "Quedan archivos de la actualización anterior en $ArconteTxOld que no se pudieron eliminar ni apartar; puede que estén en uso." \
    "Some files from the previous update could not be deleted or moved from $ArconteTxOld. They may be in use."
  !insertmacro ArconteString ArconteUpdateRollback \
    "No se pudo registrar el fin de la reversión; se repetirá en la siguiente ejecución." \
    "Unable to record that rollback finished. Rollback will run again next time."
  !insertmacro ArconteString ArconteUpdateNotInstalled \
    "ARCONTE no se instaló" \
    "ARCONTE was not installed"
  !insertmacro ArconteString ArconteUpdateClean \
    "No quedó nada a medias." \
    "No partial installation remains."
  !insertmacro ArconteString ArconteUpdateFailed \
    "ARCONTE no se instaló. No quedó nada a medias.$\r$\n$\r$\n$ArconteTxError" \
    "ARCONTE was not installed. No partial installation remains.$\r$\n$\r$\n$ArconteTxError"
  !insertmacro ArconteString ArconteUpdateNotUpdated \
    "ARCONTE no se actualizó" \
    "ARCONTE was not updated"
  !insertmacro ArconteString ArconteUpdatePrevious \
    "Tu versión anterior sigue instalada." \
    "Your previous version is still installed."
  !insertmacro ArconteString ArconteUpdateRolledBack \
    "ARCONTE no se actualizó. La versión que tenías sigue instalada como estaba.$\r$\n$\r$\n$ArconteTxError" \
    "ARCONTE was not updated. Your previous version is still installed and unchanged.$\r$\n$\r$\n$ArconteTxError"
  !insertmacro ArconteString ArconteUpdatePending \
    "Recuperación pendiente" \
    "Recovery pending"
  !insertmacro ArconteString ArconteUpdateRetry \
    "Vuelve a ejecutar este instalador para continuar." \
    "Run this installer again to continue."
  !insertmacro ArconteString ArconteUpdateUnresolved \
    "ARCONTE no se actualizó y la versión anterior no se pudo restaurar por completo.$\r$\n$\r$\n$ArconteTxError$\r$\n$ArconteTxUndoError$\r$\n$\r$\nNo se borró nada. Vuelve a ejecutar este instalador para repetir la recuperación." \
    "ARCONTE was not updated and the previous version could not be fully restored.$\r$\n$\r$\n$ArconteTxError$\r$\n$ArconteTxUndoError$\r$\n$\r$\nNothing was deleted. Run this installer again to retry recovery."
  !insertmacro ArconteString ArconteUpdateNotSaved \
    "No se pudo confirmar en disco el estado de la actualización; no se tocó nada." \
    "Unable to confirm the update status on disk. Nothing has changed."
  !insertmacro ArconteString ArconteUpdateWrongPaths \
    "El registro de la actualización no corresponde a carpetas de esta instalación." \
    "The folders in the update log do not belong to this installation."
  !insertmacro ArconteString ArconteUpdateCleanup \
    "La actualización anterior de ARCONTE ya se resolvió, pero su limpieza sigue pendiente. Cierra ARCONTE y los programas que estén usando sus archivos, y vuelve a ejecutar este instalador para terminarla. Los archivos conservados se mantienen." \
    "The previous ARCONTE update was resolved, but cleanup is pending. Close ARCONTE and any programs using its files, then run this installer again to finish cleanup. Preserved files will be kept."
  !insertmacro ArconteString ArconteUpdateIncomplete \
    "La recuperación de una actualización de ARCONTE sigue pendiente. Cierra ARCONTE y los programas que estén usando sus archivos, y vuelve a ejecutar este instalador para completarla. Los archivos conservados se mantienen." \
    "ARCONTE update recovery is pending. Close ARCONTE and any programs using its files, then run this installer again to finish recovery. Preserved files will be kept."
  !insertmacro ArconteString ArconteUpdateUnknownMore \
    "Una actualización anterior dejó archivos que ARCONTE no pudo reconocer. Se conservaron sin cambiarlos en estas carpetas:$\r$\n$1$\r$\n$\r$\nHay más carpetas en la página siguiente." \
    "A previous update left files ARCONTE could not identify. They were kept unchanged in these folders.$\r$\n$1$\r$\n$\r$\nMore folders are listed on the next page."
  !insertmacro ArconteString ArconteUpdateUnknown \
    "Una actualización anterior dejó archivos que ARCONTE no pudo reconocer. Se conservaron sin cambiarlos en estas carpetas:$\r$\n$1$\r$\n$\r$\nARCONTE no necesita estas carpetas. Revisa su contenido antes de decidir si quieres eliminarlas." \
    "A previous update left files ARCONTE could not identify. They were kept unchanged in these folders.$\r$\n$1$\r$\n$\r$\nARCONTE does not need these folders. Review their contents before deciding whether to delete them."
  !insertmacro ArconteString ArconteUpdateUnregister \
    "No se pudo retirar el registro de la versión anterior." \
    "Unable to remove the registration for the previous version."
  !insertmacro ArconteString ArconteUpdateRegisterNew \
    "No se pudo registrar la versión nueva en Windows." \
    "Unable to register the new version with Windows."
  !insertmacro ArconteString ArconteUpdateDesktop \
    "No se pudo crear el acceso directo del escritorio." \
    "Unable to create the desktop shortcut."
  !insertmacro ArconteString ArconteUpdateMenu \
    "No se pudo crear el acceso directo del menú Inicio." \
    "Unable to create the Start menu shortcut."
  !insertmacro ArconteString ArconteUpdateBar \
    "No se pudo guardar la elección de la barra superior." \
    "Unable to save the top bar preference."
  !insertmacro ArconteString ArconteUpdateConfirm \
    "Confirmación pendiente" \
    "Confirmation pending"
  !insertmacro ArconteString ArconteUpdateChecking \
    "La actualización necesita terminar de comprobarse." \
    "The update still needs to be verified."
  !insertmacro ArconteString ArconteUpdateUnconfirmed \
    "No se pudo confirmar en disco la actualización de ARCONTE.$\r$\n$\r$\nNo se deshizo ni se borró nada: la versión nueva está colocada y la anterior sigue guardada en $ArconteTxOld\old. Vuelve a ejecutar este instalador, o inicia sesión de nuevo, para terminar de resolverlo." \
    "Unable to confirm the ARCONTE update on disk.$\r$\n$\r$\nNothing was rolled back or deleted. The new version is in place and the previous version is saved in $ArconteTxOld\old. Run this installer again or sign in to Windows again to finish recovery."
!macroend
