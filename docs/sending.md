# Sending a message with files

One behaviour in the four apps. What differs is how each system draws it.

## What people see

A message appears in the conversation the moment it is sent, with its pictures, and the composer is free at once. Its state is written on the message, on each file when it is about one. No toast, no window.

| State | French | English | When |
|---|---|---|---|
| sending | Envoi… (and the percentage) | Sending… | on its way, silent retries of the first 10 s included |
| waiting, offline | En attente de connexion | Waiting for connection | this device has no connection |
| waiting, ours | Souci de notre côté, ça partira tout seul | Problem on our side, it will send by itself | the server cannot take the file (5xx, `scan_unavailable`) for more than 10 s |
| not sent | Pas envoyé · Réessayer | Not sent · Retry | still ours after 60 s, or refused for a reason that may pass. One tap on the item retries |
| refused | why, and what is accepted | the same | the file itself: `malware`, `active_content`, `archive_threat`, `file_too_large`, `file_type_unsupported`, `file_empty`. One tap removes that file, and the rest of the message leaves |

Offline never becomes « not sent »: it is nobody's failure, and it leaves when the connection is back. We never word our outage as theirs.

## Rules

- **Asked again**: no answer, 408, 429, 5xx, and 401 with a new ticket. Never a file refused for what it is (400, 413, 415, 422).
- **When**: 2 s, 4 s, 8 s… 60 s at most, each wait drawn between half and all of it, so that everyone does not come back at once. At once when the connection returns, when the app comes back to the front, or on a tap.
- **« Not sent » still leaves by itself** when the service is back. After 24 h it waits for a tap: nobody wants yesterday's message to go alone.
- **Kept on the device** with its files until the server has written it: a reload, a restart or a crash loses nothing. What was sealed for an encrypted conversation, or would be, is never on the disk in clear. Signing out erases it, and another account never sends it.
- **Once**: the nonce is made with the message and never changes. Files already on the server are not sent again, unless it no longer knows them.
- **Order**: messages with files of one conversation leave in the order they were written; one refused, not sent or stuck for more than 10 s does not hold the next ones. A text alone never waits for a file: a long video must not hold the conversation. Texts keep their order among themselves.
- **Fail closed**: a file nobody could check never goes through.

## Said aloud

The state is announced when it changes, politely, once: `aria-live="polite"` on the web, an announcement on iPhone, a live region on Android. The item reads as one: its name, its state, then what a tap does.

## Private messages in bubbles

The small window uses the same conversation, composer and delivery state as Messages. Closing the window keeps the avatar near the corner. Use the cross on the avatar to dismiss the shortcut. On a narrow web screen, swipe down to keep the conversation or use the cross in the panel to dismiss it.

On Android and iOS, up to five recent conversations are available during the current account session. Tap an avatar to reopen Messages in a panel. Long press to remove the shortcut on Android or choose Close on iOS. Removing a shortcut leaves the history intact.

## Feedback without a connection

On Android and iOS, a submitted report that cannot reach the server stays in app-private storage, excluded from backups. This includes the selected attachments and only the diagnostics approved at submission. The limit is five reports and 32 MiB in total, including encoded attachments. A full queue leaves the form open.

The app retries for the same signed-in account on reconnect or when reopened. Retries reuse the report ID. A permanent rejection ends retries and shows an error. Signing out clears pending feedback.
