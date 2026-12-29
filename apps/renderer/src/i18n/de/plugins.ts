import type { PluginPermission, PluginRemoteErrorCode } from '@ssh-central/ipc-contracts';

/** Fehlercodes des Main-Process; jede Meldung nennt den naechsten Schritt. */
const errors: Record<`plugins.error.${PluginRemoteErrorCode}`, string> = {
  'plugins.error.invalidUrl':
    'Das ist kein gültiger GitHub-Link. Erwartet wird zum Beispiel https://github.com/owner/repo.',
  'plugins.error.notFoundOrPrivate':
    'Das Repo wurde nicht gefunden oder ist privat. Prüfe den Link. Für private Repos brauchst du einen GitHub-Token mit Zugriff auf dieses Repo.',
  'plugins.error.tokenRejected':
    'GitHub hat den gespeicherten Token abgelehnt. Er ist abgelaufen, widerrufen oder noch nicht genehmigt. Hinterlege einen gültigen Token.',
  'plugins.error.rateLimited':
    'GitHub nimmt gerade keine weiteren Anfragen an. Versuche es in etwa einer Stunde erneut.',
  'plugins.error.network': 'GitHub ist nicht erreichbar. Prüfe deine Internetverbindung und versuche es erneut.',
  'plugins.error.noRelease':
    'Dieses Repo hat noch kein stabiles Release. Installierbar wird es, sobald der Autor eines veröffentlicht.',
  'plugins.error.noAsset': 'Das Release enthält kein Plugin-ZIP. Bitte den Autor, es an das Release anzuhängen.',
  'plugins.error.ambiguousAsset':
    'Das Release enthält mehrere ZIP-Dateien und keine ist eindeutig das Plugin. Bitte den Autor, sie nach dem Muster <Plugin-ID>-<Version>.zip zu benennen.',
  'plugins.error.tooLarge':
    'Das Plugin-Paket ist zu groß (höchstens 50 MB, entpackt 200 MB und 5000 Dateien). Wende dich an den Autor.',
  'plugins.error.digestMissing':
    'GitHub liefert für diese Datei keine Prüfsumme, deshalb wird sie nicht installiert. Bitte den Autor, das ZIP neu hochzuladen.',
  'plugins.error.digestMismatch':
    'Die geladene Datei stimmt nicht mit der Prüfsumme überein und wurde verworfen. Versuche es erneut. Bleibt der Fehler, wende dich an den Autor.',
  'plugins.error.invalidPackage':
    'Das ZIP ist kein gültiges SSH-Central-Plugin. Prüfe den Link oder wende dich an den Autor.',
  'plugins.error.versionMismatch':
    'Release-Tag und Plugin-Version passen nicht zusammen. Bitte den Autor, das Release zu korrigieren.',
  'plugins.error.idMismatch':
    'Das Release enthält ein anderes Plugin als das installierte. Es wurde nichts geändert. Wende dich an den Autor.',
  'plugins.error.notNewer': 'Es gibt keine neuere Version. Das Plugin ist bereits aktuell.',
  'plugins.error.noSource': 'Für dieses Plugin ist keine Update-Quelle bekannt. Installiere es einmal per GitHub-Link.',
  'plugins.error.ticketExpired':
    'Die Vorschau ist abgelaufen oder das Plugin hat sich inzwischen geändert. Starte den Vorgang erneut.',
  'plugins.error.busy': 'Für dieses Plugin läuft bereits ein Vorgang. Warte kurz und versuche es erneut.',
  'plugins.error.loadFailed':
    'Die neue Version ließ sich nicht starten. Der vorherige Stand wurde wiederhergestellt. Melde den Fehler dem Autor, Einzelheiten stehen im App-Log.',
  'plugins.error.keystoreUnavailable':
    'Der Token kann auf diesem Gerät nicht sicher gespeichert werden. Richte einen System-Schlüsselbund ein (unter Linux z. B. GNOME Keyring oder KWallet) und versuche es erneut.',
  'plugins.error.unknown':
    'Es ist ein unerwarteter Fehler aufgetreten. Versuche es erneut. Einzelheiten stehen im App-Log.',
};

/** Berechtigungen in Alltagssprache. */
const permissions: Record<`plugins.permission.${PluginPermission}`, string> = {
  'plugins.permission.hosts': 'Deine Host-Liste lesen (Namen, Adressen, Benutzernamen, keine Passwörter)',
  'plugins.permission.exec': 'Befehle auf deinen Servern ausführen',
  'plugins.permission.terminal': 'Terminal-Sitzungen auf deinen Servern öffnen, mitlesen und steuern',
  'plugins.permission.sftp': 'Dateien auf deinen Servern lesen, ändern, übertragen und löschen',
  'plugins.permission.windows': 'Eigene Fenster öffnen und schließen',
  'plugins.permission.settings': 'App- und Tresor-Einstellungen lesen (keine Passwörter)',
};

/** Plugins (Deutsch). */
export const plugins = {
  'plugins.title': 'Plugins',
  'plugins.install': 'ZIP installieren',
  'plugins.empty': 'Noch keine Plugins installiert. Füge oben den GitHub-Link eines Plugins ein.',
  'plugins.tabsHint': 'Plugins können zusätzliche Tabs neben Hosts und Tresor hinzufügen.',
  'plugins.enabled': 'Aktiviert',
  'plugins.disabled': 'Deaktiviert',
  'plugins.permissions': 'Berechtigungen',
  'plugins.autoApprovePermissions': 'Berechtigungen automatisch erlauben',
  'plugins.requested': 'angefragt',
  'plugins.approved': 'Freigegeben',
  'plugins.approve': 'Freigeben',
  'plugins.deny': 'Ablehnen',
  'plugins.pendingApproval':
    'Nicht freigegeben: Der Plugin-Code wird erst nach deiner Zustimmung geladen und ausgeführt.',
  'plugins.trustWarning':
    'Plugins sind nativer Erweiterungscode. Sie laufen mit den Rechten der Anwendung und können auf alles zugreifen, was dein Benutzerkonto darf (Dateien, Netzwerk, entschlüsselter Tresor). Die Berechtigungen unten begrenzen nur die Plugin-API, nicht die Node-Rechte. Installiere nur Plugins aus vertrauenswürdigen Quellen.',
  'plugins.clearData': 'Daten löschen',
  'plugins.dataCleared': 'Plugin-Daten gelöscht.',
  'plugins.logs': 'Logs',
  'plugins.logsTitle': 'Plugin-Logs',
  'plugins.noLogs': 'Keine Log-Einträge.',
  'plugins.all': 'Alle',
  'plugins.link.label': 'GitHub-Link',
  'plugins.link.hint': 'Link des Plugin-Repos einfügen, zum Beispiel aus der Adresszeile.',
  'plugins.link.install': 'Installieren',
  'plugins.remote.preparing': 'Plugin wird geladen und geprüft …',
  'plugins.remote.committing': 'Wird installiert …',
  'plugins.remote.installed': '{name} {version} ist installiert und aktiviert.',
  'plugins.remote.updated': '{name} wurde auf {version} aktualisiert.',
  'plugins.remote.failed': '{name}: Installation fehlgeschlagen',
  'plugins.source': 'Quelle:',
  'plugins.source.none': 'Keine Update-Quelle bekannt.',
  'plugins.updates.check': 'Nach Updates suchen',
  'plugins.updates.none': 'Keine neuen Versionen gefunden.',
  'plugins.updates.available': 'Es gibt neue Versionen. Aktualisiere sie direkt beim jeweiligen Plugin.',
  'plugins.updates.partial': 'Nicht alle Plugins konnten geprüft werden. Der Grund steht beim jeweiligen Plugin.',
  'plugins.updates.misplaced':
    'Nicht aktualisierbar: Der Plugin-Ordner heißt nicht wie die Plugin-ID. Beende SSH Central, benenne den Ordner im Plugin-Verzeichnis in „{name}“ um und starte die App neu.',
  'plugins.updates.failed': 'Die Suche ist fehlgeschlagen. Versuche es erneut.',
  'plugins.update.action': 'Aktualisieren',
  'plugins.update.toVersion': 'Auf {version} aktualisieren',
  'plugins.update.running': 'Wird aktualisiert …',
  'plugins.preview.installTitle': 'Plugin installieren?',
  'plugins.preview.updateTitle': 'Update braucht neue Berechtigungen',
  'plugins.preview.release': 'Release ansehen',
  'plugins.preview.installed':
    'Bereits installiert: v{version}. Die Version wird ersetzt, gespeicherte Plugin-Daten bleiben erhalten.',
  'plugins.preview.replacesRepo':
    'Achtung, andere Quelle: Dieses Plugin ist bereits aus {old} installiert. Wenn du fortfährst, wird es durch den Code aus {new} ersetzt und bekommt Updates nur noch von dort. Erteilte Berechtigungen und Optionen werden zurückgesetzt, gespeicherte Daten und Secrets bleiben erhalten und sind für den neuen Code lesbar. Fahre nur fort, wenn du den Wechsel erwartest.',
  'plugins.preview.replacesUnknownSource':
    'Achtung, bisherige Quelle unbekannt: Dieses Plugin ist bereits installiert, aber nicht nachweislich aus {new}. Wenn du fortfährst, wird es durch den Code von dort ersetzt und bekommt Updates nur noch aus diesem Repo. Erteilte Berechtigungen und Optionen werden zurückgesetzt, gespeicherte Daten und Secrets bleiben erhalten und sind für den neuen Code lesbar. Fahre nur fort, wenn du weißt, dass es dasselbe Plugin ist.',
  'plugins.preview.permissions': 'Das Plugin möchte:',
  'plugins.preview.addedPermissions': 'Das Plugin möchte zusätzlich:',
  'plugins.preview.noPermissions': 'Keine besonderen Berechtigungen.',
  'plugins.preview.trust':
    'Plugins laufen mit allen Rechten deines Benutzerkontos, unabhängig von dieser Liste. Installiere nur Plugins, deren Autor du vertraust.',
  'plugins.preview.installAndEnable': 'Installieren und aktivieren',
  'plugins.notice.single': 'Plugin-Update verfügbar',
  'plugins.notice.singleBody': '{name} {version} ist verfügbar.',
  'plugins.notice.multiple': 'Mehrere Plugin-Updates verfügbar',
  'plugins.notice.show': 'Anzeigen',
  'plugins.notice.access': 'Plugin-Updates nicht prüfbar',
  'plugins.notice.tokenRejected': 'GitHub hat den gespeicherten Token abgelehnt. Betroffen: {names}',
  'plugins.notice.noAccess': 'Das Repo ist privat oder nicht mehr vorhanden. Betroffen: {names}',
  'plugins.token.title': 'GitHub-Token für private Plugins',
  'plugins.token.label': 'GitHub-Token',
  'plugins.token.replaceLabel': 'Neuer GitHub-Token',
  'plugins.token.open': 'Token einrichten',
  'plugins.token.create': 'Token auf GitHub erstellen',
  'plugins.token.hint':
    'Nur für Plugins aus privaten Repos nötig. Erstelle einen Fine-grained Token für ausgewählte Repos mit der Berechtigung „Contents: Read-only“.',
  'plugins.token.save': 'Token speichern',
  'plugins.token.remove': 'Token löschen',
  'plugins.token.statusSet': 'Hinterlegt',
  'plugins.token.statusUnset': 'Nicht hinterlegt',
  'plugins.token.statusUnknown': 'Status unbekannt',
  'plugins.token.saved': 'Token verschlüsselt gespeichert.',
  'plugins.token.savedNoAccess':
    'Token gespeichert, aber weiterhin kein Zugriff auf: {names}. Prüfe die Repo-Auswahl und die Berechtigung des Tokens.',
  'plugins.token.removed': 'Token gelöscht.',
  'plugins.token.invalid': 'Das ist kein gültiger Token. Kopiere ihn vollständig und ohne Leerzeichen.',
  ...errors,
  ...permissions,
  'plugins.tabCountOne': '1 Tab',
  'plugins.tabCountMany': '{count} Tabs',
  'plugins.installDialog.title': 'SSH-Central-Plugin installieren',
  'plugins.installDialog.fileType': 'SSH-Central-Plugin (ZIP)',
  'plugins.permissionRequest.title': 'Plugin-Berechtigung angefragt',
  'plugins.permissionRequest.body': 'Das Plugin „{name}“ möchte: {permission}. Erlauben?',
  'plugins.permissionRequest.allow': 'Erlauben',
  'plugins.permissionRequest.deny': 'Verweigern',
};
