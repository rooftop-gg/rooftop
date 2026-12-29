/**
 * What each version changed, in the words of the people it changed things for. The app shows it once after an update and
 * whenever it is asked, the site at /changelog, and tools/publish.sh refuses a version that has no entry here.
 * notes.json on the download host is this list as of the newest version, so an app can read what is coming before it has it.
 */
export type Change = 'new' | 'better' | 'fixed'
/** `title`: for a big version, one short line on top that says what it is for; the lines below stay grouped by change. */
export type Said = Partial<Record<Change, string[]>> & { title?: string }
/**
 * `on`: which apps each line is about, line for line with `fr` and `en`: 'all', or names among 'desktop' 'phones' 'web' 'windows' 'mac'
 * 'linux' 'android' 'ios', separated by spaces. An app shows its own lines only; the site shows every line and names its apps.
 */
export interface Release { version: string; date: string; at?: string; on?: Partial<Record<Change, string[]>>; fr: Said; en: Said; i18n?: Record<string, Said>; hero?: Hero }
export type Platform = 'web' | 'windows' | 'mac' | 'linux' | 'android' | 'ios'
/** The one thing a version is for, painted: what the window shows first after an update. `try`: where its button goes. */
export interface Hero { picture: string; try?: 'server'; fr: Headline; en: Headline }
export interface Headline { title: string; body: string; go: string }

/** How far an app's own update has gone. `none`: this app does not update itself (a page, a phone, a copy unpacked by hand). */
export const CHANGES: readonly Change[] = ['new', 'better', 'fixed']
export const CHANGE_WORDS: Record<'fr' | 'en', Record<Change, string>> = {
  fr: { new: 'Nouveautés', better: 'Améliorations', fixed: 'Correctifs' },
  en: { new: 'New', better: 'Improved', fixed: 'Fixed' },
}

/** Newest first. */
export const RELEASES: Release[] = [
  {
    version: '3906',
    date: '2026-12-29',
    at: '2026-12-29T07:41:36Z',
    on: {
      new: ["android", "web", "all", "all"],
      better: ["all", "desktop"],
      fixed: ["android", "android", "android", "ios", "ios", "web", "ios", "web", "web", "desktop", "ios"],
    },
    fr: {
      new: [
        "Watch Together : regarde YouTube et Twitch avec ton salon vocal, sans le son : Android le garde pour l'appel.",
        "Connexion par e-mail et mot de passe et choix des méthodes d'authentification dans l'admin.",
        "Sur la carte d'une personne : la bloquer même sans être amis, et ne plus entendre sa voix.",
        "Tu peux masquer des serveurs dans la vue « Tous » du Rattrapage d'Accueil (clic droit ou bouton Filtrer).",
      ],
      better: [
        "Le volume d'une personne se règle sur sa carte, quand vous êtes en vocal ensemble.",
        "Le mini-chat affiche désormais les polices, styles, réactions, réponses et Markdown du chat principal.",
      ],
      fixed: [
        "Un appel téléphonique terminé, les voix du vocal reviennent. Ton micro reste coupé : tu le rouvres toi-même.",
        "Un vocal qui n'arrive pas à se connecter le dit au bout d'une minute au plus, avec « Réessayer ».",
        "En appel, les boutons du bas, « Quitter » compris, restent entiers même avec un texte très grand.",
        "iPhone : le thème et la taille du texte choisis sur un autre appareil arrivent dès l'ouverture de l'app.",
        "iPhone : une apparence choisie sans réseau est gardée, puis enregistrée au retour de la connexion.",
        "L'accueil d'un serveur autonome affiche son propre nom et son icône au lieu de ROOFTOP.GG.",
        "Le volume choisi pour une personne est gardé après l'appel.",
        "Le statut Invisible s'affiche bien avec son icône creuse dans la barre utilisateur, au lieu d'En ligne.",
        "Inventaire & Loots et Réglages ne laissent plus l'Accueil transparaître sous une ambiance.",
        "Sur macOS, fin du Mode Jeu intempestif ; raccourcis fenêtre (Fn+Ctrl+C/F) et Cmd/Opt+Retour arrière actifs.",
        "Activer la caméra en cours de connexion n'échoue plus et les appels respectent le mode Ne pas déranger.",
      ],
    },
    en: {
      new: [
        "Watch Together: watch YouTube and Twitch in sync with your voice room. Without sound: Android keeps it for the call.",
        "Email and password sign-in and live login method toggles in Server Admin.",
        "On a person's card: block them even if you are not friends, and stop hearing their voice.",
        "Exclude specific servers from the \"All\" Home Catch-up view via right-click or the Filter button.",
      ],
      better: [
        "Set how loud you hear someone from their card, when you are in voice together.",
        "Mini-chat now matches the main chat with custom fonts, styles, Markdown, replies, and reactions.",
      ],
      fixed: [
        "When a phone call ends, the voices of your voice call come back. Your mic stays off until you turn it on.",
        "A voice call that cannot connect says so within a minute, with a “Retry” button.",
        "In a call, the bottom buttons, Leave included, stay whole even with very large text.",
        "iPhone: the theme and text size chosen on another device now apply as soon as the app opens.",
        "iPhone: a look chosen while offline is kept, then saved when the connection returns.",
        "Standalone server login and invite pages now show the server's own name and icon.",
        "The volume chosen for a person is kept after the call.",
        "Invisible status now shows its hollow indicator and label in the bottom bar instead of Online.",
        "Loot & Inventory and Settings no longer let Home bleed through behind active ambiances.",
        "macOS no longer triggers Game Mode, and now supports Fn+Ctrl+C/F window tiling and Cmd/Opt+Backspace.",
        "Toggling the camera while connecting no longer errors, and incoming calls respect iOS Do Not Disturb.",
      ],
    },
  },
  {
    version: '3904',
    date: '2026-12-29',
    at: '2026-12-29T06:53:05Z',
    on: {
      better: ["desktop web android"],
    },
    fr: {
      better: [
        "La Soundbox garde uniquement les 8 sons de départ Rooftop et vos sons personnalisés.",
      ],
    },
    en: {
      better: [
        "Soundbox now keeps only the 8 Rooftop starter sounds and your custom sounds.",
      ],
    },
  },
  {
    version: '3902',
    date: '2026-12-28',
    at: '2026-12-28T21:16:38Z',
    on: {
      fixed: ["web desktop"],
    },
    fr: {
      fixed: [
        "Le bouton YouTube de Rooftop Radio ouvre le nouveau direct.",
      ],
    },
    en: {
      fixed: [
        "The YouTube button in Rooftop Radio opens the new live stream.",
      ],
    },
  },
  {
    version: '3893',
    date: '2026-12-28',
    at: '2026-12-28T19:11:52Z',
    on: {
      better: ["desktop web"],
    },
    fr: {
      better: [
        "Nouvel assistant en 3 étapes pour créer un événement et l’ajouter en un clic à Google Agenda, Outlook ou Apple.",
      ],
    },
    en: {
      better: [
        "New 3-step event creation wizard with instant export to Google Calendar, Outlook, or Apple (.ics).",
      ],
    },
  },
  {
    version: '3887',
    date: '2026-12-28',
    at: '2026-12-28T18:56:05Z',
    on: {
      better: ["windows"],
    },
    fr: {
      better: [
        "Sans micro choisi, l'app prend celui que Windows réserve aux appels.",
      ],
    },
    en: {
      better: [
        "With no mic chosen, the app uses the one Windows keeps for calls.",
      ],
    },
  },
  {
    version: '3880',
    date: '2026-12-28',
    at: '2026-12-28T18:35:20Z',
    on: {
      fixed: ["desktop"],
    },
    fr: {
      fixed: [
        "Un micro qui n'envoie aucun son est remplacé aussitôt par un autre, et l'app te le dit.",
      ],
    },
    en: {
      fixed: [
        "A mic that sends no sound is replaced by another one right away, and the app tells you.",
      ],
    },
  },
  {
    version: '3874',
    date: '2026-12-28',
    at: '2026-12-28T18:01:02Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "En vocal, une courte coupure du réseau ne laisse plus sans son pendant de longues secondes.",
      ],
    },
    en: {
      fixed: [
        "In voice, a short network cut no longer leaves you without sound for long seconds.",
      ],
    },
  },
  {
    version: '3873',
    date: '2026-12-28',
    at: '2026-12-28T18:01:02Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Partage depuis une autre app : le bouton « Envoyer » est toujours entier à l'écran.",
      ],
    },
    en: {
      fixed: [
        "Sharing from another app: the Send button is always fully on screen.",
      ],
    },
  },
  {
    version: '3871',
    date: '2026-12-28',
    at: '2026-12-28T18:01:02Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Un lien vers un message arrive bien sur ce message, que l'app soit ouverte ou fermée.",
      ],
    },
    en: {
      fixed: [
        "A link to a message lands on that very message, whether the app was open or closed.",
      ],
    },
  },
  {
    version: '3870',
    date: '2026-12-28',
    at: '2026-12-28T18:01:02Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Un lien ou une notification ne s'ouvre plus derrière une page de réglages.",
      ],
    },
    en: {
      fixed: [
        "A link or a notification no longer opens behind a settings page.",
      ],
    },
  },
  {
    version: '3869',
    date: '2026-12-28',
    at: '2026-12-28T18:01:02Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Après une coupure du réseau, l'appel ne repasse au vert que quand le son est vraiment revenu.",
      ],
    },
    en: {
      fixed: [
        "After a network cut, a call only turns green again once the sound is really back.",
      ],
    },
  },
  {
    version: '3857',
    date: '2026-12-28',
    at: '2026-12-28T16:18:05Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Un lien vers un salon vocal ouvert pendant un appel montre tout de suite « Rejoindre », sans quitter l'appel.",
      ],
    },
    en: {
      fixed: [
        "A voice room link opened during a call shows “Join” right away, without leaving the call.",
      ],
    },
  },
  {
    version: '3856',
    date: '2026-12-28',
    at: '2026-12-28T16:18:05Z',
    on: {
      better: ["android"],
    },
    fr: {
      better: [
        "Quand le réseau coupe pendant un appel, l'écran affiche « Reconnexion… » au lieu de rester en vert.",
      ],
    },
    en: {
      better: [
        "When the network drops during a call, the screen shows “Reconnecting…” instead of staying green.",
      ],
    },
  },
  {
    version: '3855',
    date: '2026-12-28',
    at: '2026-12-28T15:58:59Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Entrer dans un salon vocal sur un serveur lent ne reste plus bloqué sur l'attente des clés de chiffrement.",
      ],
    },
    en: {
      fixed: [
        "Joining a voice room on a slow server no longer gets stuck waiting for the encryption keys.",
      ],
    },
  },
  {
    version: '3838',
    date: '2026-12-28',
    at: '2026-12-28T14:33:59Z',
    on: {
      better: ["android"],
      fixed: ["android", "android", "android", "android"],
    },
    fr: {
      better: [
        "Quand tu reçois un wizz, tu vois qui te l'envoie.",
      ],
      fixed: [
        "Un salon vocal ouvert depuis le widget ou un lien affiche son nom, plus une suite de lettres et de chiffres.",
        "Répondre depuis la notification demande l'accès au micro s'il manque, et l'appel continue de sonner en attendant.",
        "Un lien vers un salon verrouillé ne dit plus qu'il n'existe plus : il te prévient qu'il faut peut-être une clé.",
        "Les boutons de la barre d'appel ne se touchent plus, et celui qui retourne la caméra n'est plus coupé.",
      ],
    },
    en: {
      better: [
        "When you get a nudge, you see who sent it.",
      ],
      fixed: [
        "A voice room opened from the widget or a link shows its name, not a string of letters and numbers.",
        "Answering from the notification asks for the mic if needed, and the call keeps ringing meanwhile.",
        "A link to a locked room no longer claims it is gone: it tells you a key may be needed.",
        "The call bar's buttons no longer touch, and the one that flips the camera is no longer cut off.",
      ],
    },
  },
  {
    version: '3837',
    date: '2026-12-28',
    at: '2026-12-28T14:02:29Z',
    on: {
      better: ["android", "android", "android"],
      fixed: ["android", "android", "android"],
    },
    fr: {
      better: [
        "La notification d'un ami en vocal montre son salon avec « Rejoindre », sans quitter ton appel.",
        "Un lien vers un message ouvre ce message, et un salon supprimé est annoncé au lieu d'un chat vide.",
        "Quand un wizz ne peut pas partir, la raison s'affiche sous le bouton.",
      ],
      fixed: [
        "« Réessayer » après un salon vocal sans réponse ne rouvre plus un micro que tu avais coupé.",
        "Ton partage d'écran revient tout seul après une coupure de connexion.",
        "Rouvrir l'app depuis les applications récentes ne relance plus un ancien appel ni un ancien partage.",
      ],
    },
    en: {
      better: [
        "A friend's voice notification shows their room with “Join”, without leaving your call.",
        "A link to a message opens that message, and a deleted room is announced instead of an empty chat.",
        "When a nudge can't be sent, the reason shows under the button.",
      ],
      fixed: [
        "Trying an unanswered voice room again no longer reopens a mic you had cut.",
        "Your screen share comes back by itself after a connection drop.",
        "Reopening the app from recent apps no longer replays an old call or an old share.",
      ],
    },
  },
  {
    version: '3836',
    date: '2026-12-28',
    at: '2026-12-28T13:47:13Z',
    on: {
      fixed: ["ios", "ios"],
    },
    fr: {
      fixed: [
        "Changer de salon ou rappuyer très vite pour parler ne laisse plus ton micro muet.",
        "Après la dictée d'un retour, ton micro ne se rouvre que dans l'appel où il était ouvert.",
      ],
    },
    en: {
      fixed: [
        "Switching rooms or pressing to talk again very quickly no longer leaves your mic silent.",
        "After dictating feedback, your mic only reopens in the call where it was open.",
      ],
    },
  },
  {
    version: '3745',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Éteindre ta caméra ne laisse plus une image noire chez les autres.",
      ],
    },
    en: {
      fixed: [
        "Turning your camera off no longer leaves a black picture for the others.",
      ],
    },
  },
  {
    version: '3743',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Passer d'un salon vocal à un appel n'affiche plus d'avertissement d'Android.",
      ],
    },
    en: {
      fixed: [
        "Going from a voice room to a call no longer shows an Android warning.",
      ],
    },
  },
  {
    version: '3742',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Éteindre ta caméra ne laisse plus une image noire chez les autres.",
      ],
    },
    en: {
      fixed: [
        "Turning your camera off no longer leaves a black picture for the others.",
      ],
    },
  },
  {
    version: '3740',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Un serveur dont le logo ne charge pas montre ses initiales, jamais un portrait.",
      ],
    },
    en: {
      fixed: [
        "A server whose logo does not load shows its initials, never a portrait.",
      ],
    },
  },
  {
    version: '3739',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Dans une conversation, un appel manqué se lit « Appel manqué », et un appel terminé donne sa durée.",
      ],
    },
    en: {
      fixed: [
        "In a conversation, a missed call reads \"Missed call\", and a finished call gives its length.",
      ],
    },
  },
  {
    version: '3738',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Dans une conversation, un appel manqué se lit « Appel manqué », et un appel terminé donne sa durée.",
      ],
    },
    en: {
      fixed: [
        "In a conversation, a missed call reads \"Missed call\", and a finished call gives its length.",
      ],
    },
  },
  {
    version: '3733',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Déplacé dans un autre salon vocal, ton micro coupé reste coupé.",
      ],
    },
    en: {
      fixed: [
        "Moved to another voice room, your muted mic stays muted.",
      ],
    },
  },
  {
    version: '3732',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Le widget d'un salon où tu es déjà ouvre l'appel sans rallumer ton micro coupé.",
      ],
    },
    en: {
      fixed: [
        "The widget of a room you are already in opens the call without turning your muted mic back on.",
      ],
    },
  },
  {
    version: '3728',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Pendant un appel téléphonique, les voix de ton vocal restent coupées jusqu'à la fin.",
      ],
    },
    en: {
      fixed: [
        "During a phone call, the voices of your voice chat stay silent until it ends.",
      ],
    },
  },
  {
    version: '3726',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      better: ["phones"],
    },
    fr: {
      better: [
        "En appel, le nom du salon se lit mieux : Soundbox, wizz et réglages sont dans le nouveau menu « Outils ».",
      ],
    },
    en: {
      better: [
        "In a call, the room name is easier to read: Soundbox, nudge and settings are in the new Tools menu.",
      ],
    },
  },
  {
    version: '3720',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Le texte sous un ami dit la même chose que sa pastille : absent, occupé ou en ligne.",
      ],
    },
    en: {
      fixed: [
        "The words under a friend match the dot on their picture: away, busy or online.",
      ],
    },
  },
  {
    version: '3719',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Les serveurs en commun montrent leur logo ou leurs initiales, jamais un portrait.",
      ],
    },
    en: {
      fixed: [
        "Mutual servers show their logo or their initials, never a portrait.",
      ],
    },
  },
  {
    version: '3718',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Le lien d'un salon vocal montre qui s'y trouve, avec un bouton pour le rejoindre, au lieu d'une discussion vide.",
      ],
    },
    en: {
      fixed: [
        "A link to a voice room shows who is in it, with a button to join, instead of an empty chat.",
      ],
    },
  },
  {
    version: '3717',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Le texte sous un ami dit la même chose que sa pastille : absent, occupé ou en ligne.",
      ],
    },
    en: {
      fixed: [
        "The words under a friend match the dot on their picture: away, busy or online.",
      ],
    },
  },
  {
    version: '3716',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Les petits messages en bas de l'écran ont un seul cadre et ne couvrent plus la zone de saisie.",
      ],
    },
    en: {
      fixed: [
        "Short messages at the bottom of the screen have a single frame and no longer cover the text field.",
      ],
    },
  },
  {
    version: '3715',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Les serveurs en commun montrent leur logo ou leurs initiales, jamais un portrait.",
      ],
    },
    en: {
      fixed: [
        "Mutual servers show their logo or their initials, never a portrait.",
      ],
    },
  },
  {
    version: '3713',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      fixed: ["android"],
    },
    fr: {
      fixed: [
        "Le lien d'un salon vocal montre qui s'y trouve, avec un bouton pour le rejoindre, au lieu d'une discussion vide.",
      ],
    },
    en: {
      fixed: [
        "A link to a voice room shows who is in it, with a button to join, instead of an empty chat.",
      ],
    },
  },
  {
    version: '3706',
    date: '2026-12-28',
    at: '2026-12-28T15:59:21Z',
    on: {
      fixed: ["android", "web"],
    },
    fr: {
      fixed: [
        "En appel, un casque Bluetooth qui se connecte ne rouvre plus un micro coupé.",
        "Depuis l'accueil ou les réglages, ouvrir une mention ou un favori affiche bien le message.",
      ],
    },
    en: {
      fixed: [
        "In a call, a Bluetooth headset that connects no longer reopens a muted mic.",
        "From Home or Settings, opening a mention or a bookmark now shows the message.",
      ],
    },
  },
  {
    version: '3704',
    date: '2026-12-28',
    at: '2026-12-28T15:39:16Z',
    on: {
      new: ["desktop web"],
      fixed: ["ios"],
    },
    fr: {
      new: [
        "Planifiez des événements ou séries sur votre serveur, invitez vos membres et liez votre agenda Google ou Apple.",
      ],
      fixed: [
        "Appels sur iPhone : micro et caméra n'envoient rien avant que leur chiffrement marche, même après une coupure.",
      ],
    },
    en: {
      new: [
        "Schedule one-off or recurring server events, invite members, and sync with Google, Apple, or Outlook calendars.",
      ],
      fixed: [
        "Calls on iPhone: mic and camera send nothing until their encryption works, even after a lost connection.",
      ],
    },
  },
  {
    version: '3703',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "Appuie pour parler : ton micro ne s'ouvre que tant que tu tiens le bouton du vocal.",
      ],
    },
    en: {
      new: [
        "Hold to talk: your mic opens only while you hold the button in voice.",
      ],
    },
  },
  {
    version: '3702',
    date: '2026-12-27',
    at: '2026-12-27T07:44:19Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "Choisis en plein vocal où sort le son : haut-parleur, écouteur, casque ou Bluetooth.",
      ],
    },
    en: {
      new: [
        "Pick where the sound goes during a call: speaker, earpiece, headset or Bluetooth.",
      ],
    },
  },
  {
    version: '3701',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "Vois-toi avant d'allumer la caméra. L'effet miroir, pour toi seul, se règle au même endroit.",
      ],
    },
    en: {
      new: [
        "See yourself before turning on your camera. The mirror effect, for you alone, is set there too.",
      ],
    },
  },
  {
    version: '3700',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Floute ce qu'il y a derrière toi à la caméra, dans les réglages du vocal.",
      ],
    },
    en: {
      new: [
        "Blur what is behind you on camera, in the voice settings.",
      ],
    },
  },
  {
    version: '3699',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Appuie pour parler : ton micro ne s'ouvre que tant que tu tiens le bouton du vocal.",
      ],
    },
    en: {
      new: [
        "Hold to talk: your mic opens only while you hold the button in voice.",
      ],
    },
  },
  {
    version: '3698',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Choisis ton micro en plein vocal : celui du téléphone, du casque ou du Bluetooth.",
      ],
    },
    en: {
      new: [
        "Pick your mic during a call: the phone's, the headset's or the Bluetooth one.",
      ],
    },
  },
  {
    version: '3697',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "Règle d'un coup le volume de toutes les voix, dans les réglages du vocal.",
      ],
    },
    en: {
      new: [
        "Set the volume of every voice at once, in the voice settings.",
      ],
    },
  },
  {
    version: '3696',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Vois-toi avant d'allumer la caméra. L'effet miroir, pour toi seul, se règle au même endroit.",
      ],
    },
    en: {
      new: [
        "See yourself before turning on your camera. The mirror effect, for you alone, is set there too.",
      ],
    },
  },
  {
    version: '3695',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Règle d'un coup le volume de toutes les voix, dans les réglages du vocal.",
      ],
    },
    en: {
      new: [
        "Set the volume of every voice at once, in the voice settings.",
      ],
    },
  },
  {
    version: '3692',
    date: '2026-12-27',
    at: '2026-12-27T07:44:18Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Raccrocher pendant que la caméra s'ouvre termine bien l'appel, et un micro coupé entre-temps reste coupé.",
      ],
    },
    en: {
      fixed: [
        "Hanging up while the camera opens now ends the call, and a mic muted meanwhile stays muted.",
      ],
    },
  },
  {
    version: '3688',
    date: '2026-12-27',
    at: '2026-12-27T07:44:13Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "La qualité de ta caméra se choisit : 360p, 720p ou 1080p, même pendant l'appel.",
      ],
    },
    en: {
      new: [
        "Choose your camera quality: 360p, 720p or 1080p, even during a call.",
      ],
    },
  },
  {
    version: '3687',
    date: '2026-12-27',
    at: '2026-12-27T07:44:13Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "La qualité de ta caméra se choisit : 360p, 720p ou 1080p, même pendant l'appel.",
      ],
    },
    en: {
      new: [
        "Choose your camera quality: 360p, 720p or 1080p, even during a call.",
      ],
    },
  },
  {
    version: '3686',
    date: '2026-12-27',
    at: '2026-12-27T07:44:13Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "La durée du vocal compte depuis le début du vocal, et non plus depuis ton arrivée.",
      ],
    },
    en: {
      fixed: [
        "Voice duration now counts from when the call began, no longer from when you joined.",
      ],
    },
  },
  {
    version: '3685',
    date: '2026-12-27',
    at: '2026-12-27T07:44:13Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "La durée du vocal s'affiche dans l'appel et dans la barre réduite, depuis le début du vocal.",
      ],
    },
    en: {
      new: [
        "Voice duration shows in the call and in the small voice bar, counted from when the call began.",
      ],
    },
  },
  {
    version: '3684',
    date: '2026-12-28',
    at: '2026-12-28T10:40:57Z',
    on: {
      fixed: ["all"],
    },
    fr: {
      fixed: [
        "Après un retrait d’ami, les anciens MP restent lisibles. Sur un serveur commun, tu peux demander à écrire.",
      ],
    },
    en: {
      fixed: [
        "Read past DMs after unfriending someone and send message requests to members of shared servers who allow them.",
      ],
    },
  },
  {
    version: '3683',
    date: '2026-12-28',
    at: '2026-12-28T10:10:18Z',
    on: {
      fixed: ["all"],
    },
    fr: {
      fixed: [
        "À l’inscription, changer d’adresse e-mail décoche l’option de mémorisation.",
      ],
    },
    en: {
      fixed: [
        "Changing your email address during sign-up clears the remember email checkbox.",
      ],
    },
  },
  {
    version: '3682',
    date: '2026-12-28',
    at: '2026-12-28T10:09:10Z',
    on: {
      fixed: ["desktop"],
    },
    fr: {
      fixed: [
        "Sur l’accueil, le haut-parleur reste visible à côté du salon vocal sans chevaucher l’avatar.",
      ],
    },
    en: {
      fixed: [
        "On Home, the speaker icon stays beside the voice room name without covering the avatar.",
      ],
    },
  },
  {
    version: '3673',
    date: '2026-12-28',
    at: '2026-12-28T06:43:58Z',
    on: {
      better: ["all"],
    },
    fr: {
      better: [
        "Serveur auto-hébergé : connexion, SMTP, comptes locaux et santé se règlent directement dans Paramètres du serveur.",
      ],
    },
    en: {
      better: [
        "Self-hosted servers: login methods, SMTP, local accounts, and server health now live directly in Server settings.",
      ],
    },
  },
  {
    version: '3668',
    date: '2026-12-28',
    at: '2026-12-28T03:53:40Z',
    on: {
      new: ["phones"],
    },
    fr: {
      new: [
        "Partage d'écran en vocal et en appel depuis iOS (iOS 27+) et Android, chiffré de bout en bout.",
      ],
    },
    en: {
      new: [
        "Share your screen in voice rooms and calls from iOS (iOS 27+) and Android with end-to-end encryption.",
      ],
    },
  },
  {
    version: '3667',
    date: '2026-12-28',
    at: '2026-12-28T03:48:41Z',
    on: {
      fixed: ["desktop"],
    },
    fr: {
      fixed: [
        "Masque les mots de passe des serveurs auto-hébergés (bouton œil) et corrige l'accord « 1 membre ».",
      ],
    },
    en: {
      fixed: [
        "Mask self-hosted server passwords with a show/hide toggle and fix singular '1 member' grammar.",
      ],
    },
  },
  {
    version: '3666',
    date: '2026-12-28',
    at: '2026-12-28T03:42:54Z',
    on: {
      new: ["desktop"],
    },
    fr: {
      new: [
        "Connectez-vous à un serveur auto-hébergé dès l'écran de connexion, sans compte rooftop.gg.",
      ],
    },
    en: {
      new: [
        "Connect to a self-hosted server straight from the sign-in screen, no rooftop.gg account required.",
      ],
    },
  },
  {
    version: '3665',
    date: '2026-12-28',
    at: '2026-12-28T03:33:18Z',
    on: {
      new: ["phones"],
    },
    fr: {
      new: [
        "Volume (0 à 200 %) et coupure du son indépendants pour chaque partage d'écran sur iOS et Android.",
      ],
    },
    en: {
      new: [
        "Per-stream screen share volume (0 to 200%) and mute controls on iOS and Android, separate from voice.",
      ],
    },
  },
  {
    version: '3664',
    date: '2026-12-27',
    at: '2026-12-27T20:19:42Z',
    on: {
      better: ["ios"],
    },
    fr: {
      better: [
        "Suggestions @mention affichées en liste verticale lisible au-dessus du champ de message, dans les salons et groupes.",
      ],
    },
    en: {
      better: [
        "@mention suggestions now open as a vertical list above the message bar in channels and groups.",
      ],
    },
  },
  {
    version: '3662',
    date: '2026-12-27',
    at: '2026-12-27T19:53:44Z',
    on: {
      better: ["web"],
    },
    fr: {
      better: [
        "Sur un serveur auto-hébergé, la porte ouvre directement sur le mot de passe et /admin gagne un onglet Réglages.",
      ],
    },
    en: {
      better: [
        "On self-hosted servers, first-boot owner sign-in defaults to password and /admin adds a dedicated Settings tab.",
      ],
    },
  },
  {
    version: '3661',
    date: '2026-12-27',
    at: '2026-12-27T19:35:50Z',
    on: {
      better: ["phones"],
    },
    fr: {
      better: [
        "La fenêtre de feedback précise l'envoi à l'équipe Rooftop et attend un vrai texte ou média pour s'envoyer.",
      ],
    },
    en: {
      better: [
        "The mobile feedback sheet notes it goes to the Rooftop team and requires real text or media before sending.",
      ],
    },
  },
  {
    version: '3660',
    date: '2026-12-27',
    at: '2026-12-27T19:19:42Z',
    on: {
      better: ["phones"],
    },
    fr: {
      better: [
        "Pour éviter les appuis accidentels, le bouton « Envoyer un feedback » passe dans le menu « … ».",
      ],
    },
    en: {
      better: [
        "To prevent accidental taps, Send feedback is now in the … menu.",
      ],
    },
  },
  {
    version: '3658',
    date: '2026-12-27',
    at: '2026-12-27T18:58:20Z',
    on: {
      fixed: ["desktop web"],
    },
    fr: {
      fixed: [
        "Les modifications de messages apparaissent aussi dans les mentions et les résultats de recherche ouverts.",
      ],
    },
    en: {
      fixed: [
        "Message edits now appear in open mentions and search results too.",
      ],
    },
  },
  {
    version: '3657',
    date: '2026-12-27',
    at: '2026-12-27T18:58:19Z',
    on: {
      new: ["ios"],
      fixed: ["desktop"],
    },
    fr: {
      new: [
        "Accueil : le salon de tes amis en grand, et de quoi les appeler ou lancer un salon public ou privé.",
      ],
      fixed: [
        "Les GIF longs vont jusqu’à la dernière image avant de recommencer.",
      ],
    },
    en: {
      new: [
        "Home: your friends' live room up front, plus quick ways to call them or start a public or private room.",
      ],
      fixed: [
        "Long GIFs play to the last frame before looping.",
      ],
    },
  },
  {
    version: '3656',
    date: '2026-12-27',
    at: '2026-12-27T18:48:32Z',
    on: {
      new: ["android", "desktop"],
    },
    fr: {
      new: [
        "Accueil : le salon de tes amis en grand, et de quoi les appeler ou lancer un salon public ou privé.",
        "Connectez-vous au compte local d'un serveur auto-hébergé depuis l'app, isolé de rooftop.gg.",
      ],
    },
    en: {
      new: [
        "Home: your friends' live room up front, plus quick ways to call them or start a public or private room.",
        "Sign in to a self-hosted server's local account from the app, isolated from rooftop.gg.",
      ],
    },
  },
  {
    version: '3655',
    date: '2026-12-27',
    at: '2026-12-27T18:23:37Z',
    on: {
      new: ["all"],
      better: ["ios"],
    },
    fr: {
      new: [
        "Retrouvez vos mentions récentes, même déjà lues, et ouvrez le message en sélectionnant son extrait.",
      ],
      better: [
        "Accueil : rejoins d'un geste un ami en vocal, retrouve tes amis hors ligne et copie ton lien d'ami.",
      ],
    },
    en: {
      new: [
        "Find recent mentions even after reading them. Select a preview to jump to the original message.",
      ],
      better: [
        "Home: join a friend in voice with one tap, see your offline friends and copy your friend link.",
      ],
    },
  },
  {
    version: '3654',
    date: '2026-12-27',
    at: '2026-12-27T18:09:53Z',
    on: {
      new: ["all"],
      better: ["android"],
    },
    fr: {
      new: [
        "Les fichiers Markdown (.md) s'affichent désormais mis en forme dans la visionneuse, avec bascule vers le texte brut.",
      ],
      better: [
        "Accueil : rejoins d'un geste un ami en vocal, retrouve tes amis hors ligne et copie ton lien d'ami.",
      ],
    },
    en: {
      new: [
        "Attached Markdown (.md) files now render formatted in the file viewer, with a quick toggle to raw source.",
      ],
      better: [
        "Home: join a friend in voice with one tap, see your offline friends and copy your friend link.",
      ],
    },
  },
  {
    version: '3653',
    date: '2026-12-27',
    at: '2026-12-27T17:57:01Z',
    on: {
      new: ["all"],
    },
    fr: {
      new: [
        "Nouveau bouton Découvrir dans la barre de gauche pour parcourir, filtrer et rejoindre les serveurs publics.",
      ],
    },
    en: {
      new: [
        "New Discover button in the left rail to browse, filter, and join public servers in one full view.",
      ],
    },
  },
  {
    version: '3651',
    date: '2026-12-27',
    at: '2026-12-27T17:38:03Z',
    on: {
      new: ["android"],
      fixed: ["desktop web"],
    },
    fr: {
      new: [
        "La Soundbox Android a tout : tes sons, tes favoris, ton son d'entrée et son volume.",
      ],
      fixed: [
        "Dans Rôles > Permissions, les noms restent espacés du bord du tableau pendant le défilement.",
      ],
    },
    en: {
      new: [
        "The Android Soundbox has it all: your own sounds, favorites, your entrance sound and its volume.",
      ],
      fixed: [
        "In Roles > Permissions, names stay clear of the table edges as you scroll.",
      ],
    },
  },
  {
    version: '3650',
    date: '2026-12-27',
    at: '2026-12-27T16:53:40Z',
    on: {
      new: ["all"],
      fixed: ["android"],
    },
    fr: {
      new: [
        "Cliquez ou appuyez sur une @mention dans le chat pour ouvrir directement le profil de la personne.",
      ],
      fixed: [
        "Quelqu'un que tu as bloqué ou coupé ne te fait plus entendre ses sons de Soundbox.",
      ],
    },
    en: {
      new: [
        "Click or tap an @mention in chat to open the person’s profile directly.",
      ],
      fixed: [
        "Someone you blocked or muted can no longer make you hear their Soundbox sounds.",
      ],
    },
  },
  {
    version: '3648',
    date: '2026-12-27',
    at: '2026-12-27T07:44:10Z',
    on: {
      better: ["android"],
    },
    fr: {
      better: [
        "Les wizz et les sons s'écrivent maintenant en travers de la conversation, comme sur ordinateur.",
      ],
    },
    en: {
      better: [
        "Nudges and sounds are now written across the conversation, as on a computer.",
      ],
    },
  },
  {
    version: '3647',
    date: '2026-12-27',
    at: '2026-12-27T07:44:10Z',
    on: {
      better: ["ios"],
    },
    fr: {
      better: [
        "Les wizz et les sons s'écrivent maintenant en travers de la conversation, comme sur ordinateur.",
      ],
    },
    en: {
      better: [
        "Nudges and sounds are now written across the conversation, as on a computer.",
      ],
    },
  },
  {
    version: '3645',
    date: '2026-12-27',
    at: '2026-12-27T16:34:52Z',
    on: {
      fixed: ["desktop web"],
    },
    fr: {
      fixed: [
        "La recherche trouve les fichiers et préfixes, et peut chercher partout (tous les serveurs et MPs).",
      ],
    },
    en: {
      fixed: [
        "Search finds attachment filenames and prefixes, and can search everywhere across all servers and DMs.",
      ],
    },
  },
  {
    version: '3643',
    date: '2026-12-27',
    at: '2026-12-27T16:18:11Z',
    on: {
      new: ["android"],
      fixed: ["windows"],
    },
    fr: {
      new: [
        "Traduis ta réponse avant de l'envoyer : le globe à côté du message garde une langue pour chaque conversation.",
      ],
      fixed: [
        "Cliquer sur une notification ouvre le message qui vient d’arriver sans faire planter Rooftop.",
      ],
    },
    en: {
      new: [
        "Translate your reply before sending it: the globe next to the message keeps a language for each conversation.",
      ],
      fixed: [
        "Clicking a notification opens the new message without crashing Rooftop.",
      ],
    },
  },
  {
    version: '3642',
    date: '2026-12-27',
    at: '2026-12-27T07:44:10Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Traduis ta réponse avant de l'envoyer : le globe à côté du message garde une langue pour chaque conversation.",
      ],
    },
    en: {
      new: [
        "Translate your reply before sending it: the globe next to the message keeps a language for each conversation.",
      ],
    },
  },
  {
    version: '3641',
    date: '2026-12-27',
    at: '2026-12-27T16:08:49Z',
    on: {
      new: ["ios"],
      fixed: ["ios", "ios android"],
    },
    fr: {
      new: [
        "Infos d'une conversation : rejoins ton ami en vocal, invite-le, garde une note privée, vois vos amis en commun.",
      ],
      fixed: [
        "La colonne des serveurs et la liste des salons restent fixes tant que tout tient à l'écran.",
        "Le badge de notifications correspond aux messages visibles non lus, exclut les muets et se met à jour à l'ouverture.",
      ],
    },
    en: {
      new: [
        "Conversation info: join your friend in voice, invite them to a room, write a private note, see your mutual friends.",
      ],
      fixed: [
        "The server rail and channel list stay locked in place when everything fits on screen.",
        "Notification badges match only visible unread items, exclude muted chats, and refresh when opening the app.",
      ],
    },
  },
  {
    version: '3640',
    date: '2026-12-27',
    at: '2026-12-27T16:08:49Z',
    on: {
      new: ["android"],
      fixed: ["ios android", "android"],
    },
    fr: {
      new: [
        "Infos d'une conversation : rejoins ton ami en vocal, invite-le, garde une note privée, vois vos amis en commun.",
      ],
      fixed: [
        "Le wizz en vocal vise le bon salon, respecte les droits et le délai de 10 s, et ne vibre plus en cas de refus.",
        "Ouvrir un lien de salon mène directement au bon salon, clé privée comprise.",
      ],
    },
    en: {
      new: [
        "Conversation info: join your friend in voice, invite them to a room, write a private note, see your mutual friends.",
      ],
      fixed: [
        "Voice nudges target the active voice room, enforce permissions and the 10 s cooldown, and stay silent when refused.",
        "Opening a room link now navigates directly to the target channel, including private room keys.",
      ],
    },
  },
  {
    version: '3639',
    date: '2026-12-27',
    at: '2026-12-27T16:08:49Z',
    on: {
      new: ["ios"],
      fixed: ["desktop"],
    },
    fr: {
      new: [
        "Tes conversations à deux s'affichent en bulles, et un long message se replie : « Voir plus » montre la suite.",
      ],
      fixed: [
        "La position de défilement dans les conversations est conservée quand tu changes de serveur ou de message privé.",
      ],
    },
    en: {
      new: [
        "Chats between two now show as bubbles, and a long message folds: \"Show more\" reveals the rest.",
      ],
      fixed: [
        "Conversation scroll position stays where you left it when switching servers or DMs.",
      ],
    },
  },
  {
    version: '3638',
    date: '2026-12-27',
    at: '2026-12-27T15:51:33Z',
    on: {
      new: ["android"],
      fixed: ["desktop"],
    },
    fr: {
      new: [
        "Tes conversations à deux s'affichent en bulles, et un long message se replie : « Voir plus » montre la suite.",
      ],
      fixed: [
        "Les clips instantanés sont désactivés par défaut pour les nouveaux profils. Tu peux les activer dans les réglages.",
      ],
    },
    en: {
      new: [
        "Chats between two now show as bubbles, and a long message folds: \"Show more\" reveals the rest.",
      ],
      fixed: [
        "Instant clips are off by default for new profiles. You can turn them on in settings.",
      ],
    },
  },
  {
    version: '3637',
    date: '2026-12-27',
    at: '2026-12-27T15:07:12Z',
    on: {
      fixed: ["all"],
    },
    fr: {
      fixed: [
        "Les notifications lues sur ordinateur s'effacent aussitôt sur téléphone, même en arrière-plan.",
      ],
    },
    en: {
      fixed: [
        "Notifications read on desktop now clear automatically on mobile, even while the phone app is parked.",
      ],
    },
  },
  {
    version: '3635',
    date: '2026-12-27',
    at: '2026-12-27T15:07:10Z',
    on: {
      new: ["ios"],
      better: ["desktop"],
    },
    fr: {
      new: [
        "Watch Together arrive sur iPhone : regarde YouTube et Twitch avec ton salon, synchronisé, avec la file d'attente.",
      ],
      better: [
        "La recherche de messages s'ancre sous son bouton avec portée visible, filtres guidés et clavier.",
      ],
    },
    en: {
      new: [
        "Watch Together comes to iPhone: watch YouTube and Twitch in sync with your room, queue included.",
      ],
      better: [
        "Message search now anchors under its header button with scope badge, guided filters, and keyboard nav.",
      ],
    },
  },
  {
    version: '3634',
    date: '2026-12-27',
    at: '2026-12-27T15:06:54Z',
    on: {
      fixed: ["desktop"],
    },
    fr: {
      fixed: [
        "La barre d'actions au survol ne passe plus devant la recherche, les menus ni les fenêtres ouvertes.",
      ],
    },
    en: {
      fixed: [
        "Message hover actions no longer paint above search, menus, or open dialogs.",
      ],
    },
  },
  {
    version: '3632',
    date: '2026-12-27',
    at: '2026-12-27T07:44:02Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Colle le lien d'un salon de ton propre serveur : l'app ouvre ce salon, même privé.",
      ],
    },
    en: {
      fixed: [
        "Paste the link of a room on your own server: the app opens that room, private ones included.",
      ],
    },
  },
  {
    version: '3631',
    date: '2026-12-27',
    at: '2026-12-27T13:26:11Z',
    on: {
      new: ["ios", "desktop web"],
    },
    fr: {
      new: [
        "Réglages d'un salon : choisis ce que chaque rôle peut faire, donne ou reprends une clé, crée un nouveau lien.",
        "En appel, glisse entre deux écrans ou caméras pour agrandir l'un plus que l'autre ; double-clic pour réinitialiser.",
      ],
    },
    en: {
      new: [
        "Room settings: choose what each role may do, give a key or take it back, and make a new link.",
        "In a call, drag between two screens or cameras to make one larger than the other; double-click to reset.",
      ],
    },
  },
  {
    version: '3630',
    date: '2026-12-27',
    at: '2026-12-27T13:26:08Z',
    on: {
      new: ["android"],
      fixed: ["desktop"],
    },
    fr: {
      new: [
        "Réglages d'un salon : choisis ce que chaque rôle peut faire, donne ou reprends une clé, crée un nouveau lien.",
      ],
      fixed: [
        "Un clic sur une notification (comme Redémarrer) ne traverse plus vers la fenêtre derrière.",
      ],
    },
    en: {
      new: [
        "Room settings: choose what each role may do, give a key or take it back, and make a new link.",
      ],
      fixed: [
        "Clicking a notification (such as Restart) no longer passes through to the window behind it.",
      ],
    },
  },
  {
    version: '3629',
    date: '2026-12-27',
    at: '2026-12-27T07:44:01Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Un lien de salon ouvre maintenant ce salon, même privé, au lieu de s'arrêter au serveur.",
      ],
    },
    en: {
      fixed: [
        "A room link now opens that room, private ones included, instead of stopping at the server.",
      ],
    },
  },
  {
    version: '3626',
    date: '2026-12-27',
    at: '2026-12-27T07:44:01Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "La Soundbox arrive sur iPhone : joue tes sons en vocal et en appel, et choisis ton son d'entrée.",
      ],
    },
    en: {
      new: [
        "The Soundbox comes to iPhone: play your sounds in voice rooms and calls, and pick your entrance sound.",
      ],
    },
  },
  {
    version: '3625',
    date: '2026-12-27',
    at: '2026-12-27T09:11:41Z',
    on: {
      better: ["desktop", "all", "all"],
    },
    fr: {
      better: [
        "Enregistrements d'appel desktop en audio 48 kHz avec barre de progression, pause et vitesse de lecture.",
        "Alerte d'enregistrement visible sur iPhone, Android, Web et desktop, avec exclusion de ta voix en 1 clic.",
        "Menu Outils allégé pour les enregistrements et clips.",
      ],
    },
    en: {
      better: [
        "Desktop call recordings now capture 48 kHz audio with seek bar, pause, and playback speed controls.",
        "Recording alerts now appear on iOS, Android, Web, and desktop with 1-tap voice exclusion.",
        "Cleaner Tools menu for call recording and clip options.",
      ],
    },
  },
  {
    version: '3623',
    date: '2026-12-27',
    at: '2026-12-27T07:44:01Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "Dans le Lobby, un guide court ouvre ton profil, un nouveau salon ou ton avis. Un geste le masque ou le rouvre.",
      ],
    },
    en: {
      new: [
        "In the Lobby, a short guide opens your profile, a new room or your feedback. Hide it or bring it back with one tap.",
      ],
    },
  },
  {
    version: '3622',
    date: '2026-12-27',
    at: '2026-12-27T07:44:01Z',
    on: {
      new: ["android"],
    },
    fr: {
      new: [
        "Dans le Lobby, un guide court ouvre ton profil, un nouveau salon ou ton avis. Un geste le masque ou le rouvre.",
      ],
    },
    en: {
      new: [
        "In the Lobby, a short guide opens your profile, a new room or your feedback. Hide it or bring it back with one tap.",
      ],
    },
  },
  {
    version: '3619',
    date: '2026-12-27',
    at: '2026-12-27T07:44:01Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "La carte d'un serveur montre sa description, ses chiffres et son site, et ses règles s'affichent à l'arrivée.",
      ],
    },
    en: {
      new: [
        "A server's card shows its description, numbers and site, and its rules appear when you arrive.",
      ],
    },
  },
  {
    version: '3618',
    date: '2026-12-27',
    at: '2026-12-27T08:15:35Z',
    on: {
      new: ["android"],
      fixed: ["web", "mac", "ios"],
    },
    fr: {
      new: [
        "La carte d'un serveur montre sa description, ses chiffres et son site, et ses règles s'affichent à l'arrivée.",
      ],
      fixed: [
        "Le statut Invisible s'affiche bien sur votre carte profil, l'accueil et mobile, sans double barre dans l'Inventaire.",
        "Sur macOS, les menus Fenêtre et Édition > Coller restent actifs partout avec leurs raccourcis et le collage d'images.",
        "Les appels entrants filtrés par Temps d'écran ou le verrouillage d'app sur iOS n'affichent plus de bannière.",
      ],
    },
    en: {
      new: [
        "A server's card shows its description, numbers and site, and its rules appear when you arrive.",
      ],
      fixed: [
        "Invisible status now shows cleanly on your profile card, Home, and mobile, with no duplicate dock in Inventory.",
        "macOS Window menus and Edit > Paste now stay enabled everywhere with key shortcuts and image paste intact.",
        "Incoming calls filtered by iOS Screen Time or App Lock now follow system settings without fallback banners.",
      ],
    },
  },
  {
    version: '3617',
    date: '2026-12-27',
    at: '2026-12-27T07:58:36Z',
    on: {
      better: ["phones"],
    },
    fr: {
      better: [
        "Fil d'accueil mobile : masque certains serveurs de la vue « Tous » via le bouton Filtrer ou un appui long.",
      ],
    },
    en: {
      better: [
        "Mobile Home feed: exclude specific servers from the All view via the Filter button or a long press.",
      ],
    },
  },
  {
    version: '3615',
    date: '2026-12-27',
    at: '2026-12-27T07:43:59Z',
    on: {
      new: ["ios"],
    },
    fr: {
      new: [
        "iPhone : choisis une ambiance (Nuit, Crépuscule, Pluie, Matin) dans Apparence, la même sur tous tes appareils.",
      ],
    },
    en: {
      new: [
        "iPhone: pick an ambiance (Night, Dusk, Rain, Morning) in Appearance, the same on all your devices.",
      ],
    },
  },
  {
    version: '3614',
    date: '2026-12-27',
    at: '2026-12-27T07:36:15Z',
    on: {
      better: ["all"],
    },
    fr: {
      better: [
        "L'onglet Jeux est retiré pour recentrer Rooftop sur le vocal et le chat ; tes badges collector déjà gagnés restent.",
      ],
    },
    en: {
      better: [
        "Removed the Games tab to focus Rooftop on voice, screen share, and chat. Earned collector badges stay on your profile.",
      ],
    },
  },
  {
    version: '3613',
    date: '2026-12-27',
    at: '2026-12-27T07:25:33Z',
    on: {
      fixed: ["desktop", "web", "ios"],
    },
    fr: {
      fixed: [
        "Bureau : ouverture des liens d'ami au lancement et reprise de la mise à jour Windows bloquée par l'antivirus.",
        "Vocal Web : plus de fausse alerte quand le micro ou la salle est coupé pendant la connexion.",
        "iOS : gestion propre du trousseau chiffré lorsque l'appareil est verrouillé.",
      ],
    },
    en: {
      fixed: [
        "Desktop: opening friend links on cold launch and retrying Windows silent updates locked by antivirus.",
        "Web voice: no false error when leaving a room or muting while the microphone is still publishing.",
        "iOS: clean handling of the encrypted Keychain when the device is locked.",
      ],
    },
  },
  {
    version: '3610',
    date: '2026-12-27',
    at: '2026-12-27T07:09:26Z',
    on: {
      better: ["desktop"],
    },
    fr: {
      better: [
        "Le survol et le défilement dans les grands serveurs sont plus fluides et consomment moins de GPU.",
      ],
    },
    en: {
      better: [
        "Hovering and scrolling in large servers are smoother and use less GPU.",
      ],
    },
  },
  {
    version: '3602',
    date: '2026-12-26',
    at: '2026-12-26T22:55:47Z',
    on: {
      fixed: ["all", "all"],
    },
    fr: {
      fixed: [
        "Cliquer sur une réponse, une notification ou un lien de message centre désormais la vue sur le bon message.",
        "Les réactions sous les messages ne sont plus coupées et le menu se ferme aussitôt après avoir réagi.",
      ],
    },
    en: {
      fixed: [
        "Clicking a reply, notification, or message link now loads the right page and centers the target message.",
        "Message reactions no longer clip below messages and the reaction menu closes right after you react.",
      ],
    },
  },
  {
    version: '3600',
    date: '2026-12-26',
    at: '2026-12-26T22:03:08Z',
    on: {
      better: ["phones"],
      fixed: ["all", "ios"],
    },
    fr: {
      better: [
        "Le rattrapage mobile retrouve les filtres par serveur et non lus, les icônes et les aperçus d'images.",
      ],
      fixed: [
        "Les messages envoyés depuis un autre appareil ne disparaissent plus lors de la reprise d'un salon ou d'un MP.",
        "Sur iPhone, les guillemets restent droits à la saisie et les appels entrants basculent sur le bandeau interne.",
      ],
    },
    en: {
      better: [
        "Mobile catch-up now includes server and unread filters, server icons, avatars, and image previews.",
      ],
      fixed: [
        "Messages sent from another device no longer go missing when syncing a channel or conversation.",
        "On iPhone, typed quotes stay verbatim and incoming calls fall back cleanly when system alerts fail.",
      ],
    },
  },
  {
    version: '3598',
    date: '2026-12-26',
    at: '2026-12-26T21:47:59Z',
    on: {
      better: ["all"],
    },
    fr: {
      better: [
        "L'app est allégée : les options inutilisées (sondages, fils, transferts, bio, région vocale manuelle) sont retirées.",
      ],
    },
    en: {
      better: [
        "Cleaner app: unused options (polls, threads, message forwarding, legacy bio, manual voice region) were removed.",
      ],
    },
  },
  {
    version: '3597',
    date: '2026-12-26',
    at: '2026-12-26T21:37:05Z',
    on: {
      better: ["desktop ios android"],
    },
    fr: {
      better: [
        "Passer entre tes serveurs récents est instantané sans reconnexion, tout en coupant les connexions en veille mobile.",
      ],
    },
    en: {
      better: [
        "Switching between recent servers is instant with no reconnect, while idle mobile background sockets close cleanly.",
      ],
    },
  },
  {
    version: '3595',
    date: '2026-12-26',
    at: '2026-12-26T20:47:13Z',
    on: {
      fixed: ["windows"],
    },
    fr: {
      fixed: [
        "Le partage d'écran sur Windows reprend automatiquement sans écran noir lors d'un changement de résolution.",
      ],
    },
    en: {
      fixed: [
        "Screen sharing on Windows now recovers automatically without a black screen during resolution switches.",
      ],
    },
  },
  {
    version: '3593',
    date: '2026-12-26',
    at: '2026-12-26T20:47:13Z',
    on: {
      better: ["desktop web", "desktop web"],
    },
    fr: {
      better: [
        "La bannière d'un serveur réserve désormais sa hauteur au chargement sans décaler la colonne des salons.",
        "Les boutons micro, casque et paramètres du dock partagent désormais une hauteur et des proportions harmonisées.",
      ],
    },
    en: {
      better: [
        "Server banners now reserve their height with a smooth loading placeholder so the channel list never shifts.",
        "The bottom dock's mic, headset, and settings buttons now share unified height, spacing, and proportions.",
      ],
    },
  },
  {
    version: '3590',
    date: '2026-12-26',
    at: '2026-12-26T18:51:38Z',
    on: {
      better: ["desktop web ios android"],
      fixed: ["desktop web ios android"],
    },
    fr: {
      better: [
        "Les images du chat chargent en douceur sans cadre brut et les photos lourdes sont compressées à l'envoi.",
      ],
      fixed: [
        "Les liens de profil s'ouvrent sans erreur hors-ligne et le bouton de profil indique qu'il copie ton lien d'ami.",
      ],
    },
    en: {
      better: [
        "Chat images now load smoothly with clean aspect-matched placeholders, and large photos compress smartly on upload.",
      ],
      fixed: [
        "Personal profile links now open without offline errors, and profile cards clearly label the friend link button.",
      ],
    },
  },
  {
    version: '3589',
    date: '2026-12-26',
    at: '2026-12-26T17:09:23Z',
    on: {
      fixed: ["desktop"],
    },
    fr: {
      fixed: [
        "Ce que tu écris dans une conversation chiffrée ne part plus vers le serveur pour être traduit.",
      ],
    },
    en: {
      fixed: [
        "What you write in an encrypted conversation is no longer sent to the server to be translated.",
      ],
    },
  },
  {
    version: '3588',
    date: '2026-12-26',
    at: '2026-12-26T16:48:43Z',
    on: {
      fixed: ["web"],
    },
    fr: {
      fixed: [
        "Ce que tu écris dans une conversation chiffrée ne part plus vers le serveur pour être traduit.",
      ],
    },
    en: {
      fixed: [
        "What you write in an encrypted conversation is no longer sent to the server to be translated.",
      ],
    },
  },
  {
    version: '3587',
    date: '2026-12-26',
    at: '2026-12-26T15:05:07Z',
    on: {
      fixed: ["desktop", "desktop", "desktop web"],
    },
    fr: {
      fixed: [
        "Le statut de présence d'un membre reste désormais identique partout entre amis, serveurs, profil et dock.",
        "La barre d'actions au survol d'un message ne se chevauche plus et ne s'active plus derrière une fenêtre ouverte.",
        "Les GIF conservent désormais leurs proportions d'origine dans le chat et dans le sélecteur de GIF.",
      ],
    },
    en: {
      fixed: [
        "A member's presence status now stays consistent across friends, servers, profile cards, and the DM dock.",
        "Message hover toolbars no longer overlap across lines or bleed through behind open modals and overlays.",
        "GIFs now preserve their original aspect ratio both inside chat messages and in the GIF picker.",
      ],
    },
  },
  {
    version: '3586',
    date: '2026-12-26',
    at: '2026-12-26T14:09:56Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Les GIF et images animées se décodent désormais image par image en arrière-plan sans figer l'app.",
      ],
    },
    en: {
      fixed: [
        "GIFs and animated images now load and decode frame by frame in the background without freezing the app.",
      ],
    },
  },
  {
    version: '3585',
    date: '2026-12-26',
    at: '2026-12-26T14:09:54Z',
    on: {
      better: ["android"],
      fixed: ["android"],
    },
    fr: {
      better: [
        "Les messages et mentions @ qui vous notifient sont désormais clairement surlignés dans le chat.",
      ],
      fixed: [
        "Le curseur se place désormais après le pseudo inséré lors de la sélection d'une mention @.",
      ],
    },
    en: {
      better: [
        "Messages and @mentions that notify you are now clearly highlighted in chat.",
      ],
      fixed: [
        "The cursor now lands right after the inserted name when picking an @mention.",
      ],
    },
  },
  {
    version: '3581',
    date: '2026-12-26',
    at: '2026-12-26T12:44:21Z',
    on: {
      better: ["phones"],
    },
    fr: {
      better: [
        "Messages mobile : aperçu du dernier message (même chiffré), heure, brouillons, swipe Épingler/Muet/Lu.",
      ],
    },
    en: {
      better: [
        "Mobile Messages: last message previews (including encrypted DMs), timestamps, drafts, and Pin/Mute/Read swipes.",
      ],
    },
  },
  {
    version: '3576',
    date: '2026-12-26',
    at: '2026-12-26T12:22:59Z',
    on: {
      fixed: ["mac"],
    },
    fr: {
      fixed: [
        "Visionneuse Mac : le nom du fichier ne passe plus sous les boutons de fermeture, réduction et plein écran.",
      ],
    },
    en: {
      fixed: [
        "Mac viewer: the file name bar now stays clear of the window close, minimize, and fullscreen buttons.",
      ],
    },
  },
  {
    version: '3574',
    date: '2026-12-26',
    at: '2026-12-26T12:22:59Z',
    on: {
      fixed: ["desktop"],
    },
    fr: {
      fixed: [
        "Les raccourcis vocaux acceptent désormais Alt, Ctrl, Maj, Verr. Maj, les touches AZERTY, flèches et pavé numérique.",
      ],
    },
    en: {
      fixed: [
        "Voice shortcuts now accept Alt, Ctrl, Shift, Caps Lock, international layout keys, arrows, and numpad keys.",
      ],
    },
  },
  {
    version: '3573',
    date: '2026-12-26',
    at: '2026-12-26T12:22:59Z',
    on: {
      better: ["desktop web"],
    },
    fr: {
      better: [
        "La réduction du bruit en micro ouvert filtre mieux le bruit ambiant, y compris sur AirPods et casques Bluetooth.",
      ],
    },
    en: {
      better: [
        "Open-mic noise suppression now filters background noise much better, including on AirPods and Bluetooth headsets.",
      ],
    },
  },
  {
    version: '3572',
    date: '2026-12-26',
    at: '2026-12-26T12:22:59Z',
    on: {
      fixed: ["mac"],
    },
    fr: {
      fixed: [
        "Fermer l'app sur Mac pendant un appel vocal quitte proprement, sans plantage.",
      ],
    },
    en: {
      fixed: [
        "Quitting the Mac app during a voice call now shuts down cleanly without crashing.",
      ],
    },
  },
  {
    version: '3557',
    date: '2026-12-26',
    at: '2026-12-26T10:51:18Z',
    on: {
      better: ["web"],
    },
    fr: {
      better: [
        "Les gros fichiers et clips vidéo publics s'envoient directement vers le stockage objet le plus proche.",
      ],
    },
    en: {
      better: [
        "Large public files and video clips now upload directly to the nearest object storage edge.",
      ],
    },
  },
  {
    version: '3554',
    date: '2026-12-26',
    at: '2026-12-26T10:36:59Z',
    on: {
      better: ["desktop web"],
    },
    fr: {
      better: [
        "À la première connexion, tu arrives sur l'accueil sans fenêtre bloquante, avec vocal et ajout de serveur en 1 clic.",
      ],
    },
    en: {
      better: [
        "On first sign-in, you land straight on Home with no popup, with 1-click voice invite and server join right there.",
      ],
    },
  },
  {
    version: '3552',
    date: '2026-12-26',
    at: '2026-12-26T10:21:04Z',
    on: {
      fixed: ["ios"],
    },
    fr: {
      fixed: [
        "Une conversation courte s'ouvre avec ses messages, et plus jamais vide.",
      ],
    },
    en: {
      fixed: [
        "A short conversation opens with its messages, and no longer empty.",
      ],
    },
  },
  {
    version: '3550',
    date: '2026-12-26',
    at: '2026-12-26T10:08:07Z',
    on: {
      better: ["android"],
      fixed: ["ios"],
    },
    fr: {
      better: [
        "En arrière-plan hors appel, l'app met sa connexion en veille pour économiser la batterie et éviter d'être fermée.",
      ],
      fixed: [
        "Au réveil d'un iPhone verrouillé, le chiffrement des messages attend que le téléphone soit déverrouillé sans erreur.",
      ],
    },
    en: {
      better: [
        "When in the background outside calls, the app now rests its connection to save battery and avoid system kills.",
      ],
      fixed: [
        "When waking on a locked iPhone, message encryption now waits cleanly for unlock instead of reporting an error.",
      ],
    },
  },
  {
    version: '3549',
    date: '2026-12-26',
    at: '2026-12-26T10:08:05Z',
    on: {
      fixed: ["windows", "desktop"],
    },
    fr: {
      fixed: [
        "Un partage d'écran noir sous Windows bascule bien plus vite vers le décodage de secours au lieu de rester bloqué.",
        "Le changement automatique de micro ne propose plus à tort ta webcam quand tu utilises déjà un casque ou un micro USB.",
      ],
    },
    en: {
      fixed: [
        "Black screen shares on Windows now switch to software decoding much faster instead of staying stuck.",
        "Silent mic detection no longer mistakenly suggests your webcam when you already use a headset or USB mic.",
      ],
    },
  },
  {
    version: '3548',
    date: '2026-12-26',
    at: '2026-12-26T10:08:04Z',
    on: {
      better: ["all", "web"],
    },
    fr: {
      better: [
        "Les pseudos acceptent accents et alphabets du monde entier, et la saisie d'email tolère les espaces en trop.",
        "L'écran de code de connexion rappelle tout de suite de vérifier le dossier spam si le mail tarde.",
      ],
    },
    en: {
      better: [
        "Usernames now support accented and international letters, and sign-in cleans up extra spaces in email addresses.",
        "The sign-in code screen now reminds you right away to check your spam folder if the email takes a moment.",
      ],
    },
  },
  {
    version: '3547',
    date: '2026-12-26',
    at: '2026-12-26T09:48:09Z',
    on: {
      better: ["all"],
    },
    fr: {
      better: [
        "Les appels et salons vocaux en mode Auto choisissent le relais le plus proche et basculent seuls en cas de panne.",
      ],
    },
    en: {
      better: [
        "Calls and Auto voice rooms now pick the nearest relay automatically and fail over if a node goes down.",
      ],
    },
  },
  {
    version: '3546',
    date: '2026-12-26',
    at: '2026-12-26T09:21:55Z',
    on: {
      new: ["desktop web"],
      better: ["desktop web"],
    },
    fr: {
      new: [
        "Une notification en un clic prévient quand un ami rejoint un vocal (une par soirée max, désactivable).",
      ],
      better: [
        "L'accueil sans ami propose un seul bouton pour ouvrir un salon vocal privé et copier le lien Web.",
      ],
    },
    en: {
      new: [
        "A one-click alert notifies you when a friend joins voice (at most once per evening, can be turned off).",
      ],
      better: [
        "Home with zero friends shows one button to open a private voice room and copy its Web invite link.",
      ],
    },
  },
  {
    version: '3544',
    date: '2026-12-26',
    at: '2026-12-26T09:13:37Z',
    on: {
      better: ["desktop web"],
    },
    fr: {
      better: [
        "Un appel enregistré s'ouvre dans ta bibliothèque de clips. Tes anciens résumés sont gardés dans un fichier texte.",
      ],
    },
    en: {
      better: [
        "A recorded call now opens in your clip library. Summaries you already had are kept in a text file.",
      ],
    },
  },
  {
    version: '3542',
    date: '2026-12-26',
    at: '2026-12-26T08:50:25Z',
    on: {
      new: ["all"],
    },
    fr: {
      new: [
        "Choix de la région vocale par salon sur ordinateur, iPhone et Android avec bascule en direct.",
      ],
    },
    en: {
      new: [
        "Per-room voice region selector on Desktop, iOS, and Android with live call migration.",
      ],
    },
  },
  {
    version: '3540',
    date: '2026-12-26',
    at: '2026-12-26T08:32:02Z',
    on: {
      better: ["all"],
    },
    fr: {
      better: [
        "Le style d'écriture s'affiche directement dans la zone de saisie, sans barre d'aperçu au-dessus.",
      ],
    },
    en: {
      better: [
        "Your writing style now appears directly inside the text box, with no separate preview bar above it.",
      ],
    },
  },
  {
    version: '3536',
    date: '2026-12-26',
    at: '2026-12-26T07:47:10Z',
    on: {
      new: ["phones", "phones", "phones", "ios"],
      better: ["phones"],
      fixed: ["android", "android"],
    },
    fr: {
      new: [
        "Transfère un message vers un salon, un ami ou un groupe.",
        "Décris une image ou cache-la en spoiler avant de l'envoyer.",
        "Une seule fenêtre pour créer un salon texte, un salon vocal ou une catégorie.",
        "Les infos d'un groupe : ses membres, ses médias, le renommer, y ajouter un ami.",
      ],
      better: [
        "Ton coffre s'ouvre sous tes yeux, avec le badge gagné.",
      ],
      fixed: [
        "Partager depuis une autre appli envoie vraiment le message, en un geste.",
        "Les badges portent leur vrai nom dans l'inventaire.",
      ],
    },
    en: {
      new: [
        "Forward a message to a room, a friend or a group.",
        "Describe an image or hide it as a spoiler before you send it.",
        "One window to create a text room, a voice room or a category.",
        "A group's info: its members, its media, rename it, add a friend.",
      ],
      better: [
        "Your crate opens before your eyes, with the badge you won.",
      ],
      fixed: [
        "Sharing from another app really sends the message, in one go.",
        "Badges carry their real name in your inventory.",
      ],
    },
  },
  {
    version: '3535',
    date: '2026-12-26',
    at: '2026-12-26T07:47:10Z',
    on: {
      new: ["desktop web", "desktop web"],
      better: ["desktop web", "desktop web", "desktop"],
      fixed: ["desktop", "web"],
    },
    fr: {
      new: [
        "Une seule fenêtre pour créer un salon texte, un salon vocal ou une catégorie.",
        "Sur la capture d'un feedback, entoure un détail ou masque une partie privée avant de l'envoyer.",
      ],
      better: [
        "Quitter un groupe ou en retirer quelqu'un demande maintenant une confirmation.",
        "La description d'une image s'écrit à côté de sa vignette, avant l'envoi.",
        "Quand aucune conversation n'est ouverte, Messages montre tes amis.",
      ],
      fixed: [
        "Le sujet d'un salon annulé ne revient plus dans le salon suivant.",
        "Sur petit écran, un nouveau salon reste dans la catégorie choisie.",
      ],
    },
    en: {
      new: [
        "One window to create a text room, a voice room or a category.",
        "On a feedback screenshot, circle a detail or hide a private part before you send it.",
      ],
      better: [
        "Leaving a group or removing someone from it now asks you to confirm.",
        "Write an image's description next to its thumbnail, before you send it.",
        "When no conversation is open, Messages shows your friends.",
      ],
      fixed: [
        "The topic of a room you gave up no longer comes back in the next one.",
        "On a small screen, a new room stays in the category you picked.",
      ],
    },
  },
  {
    version: '3534',
    date: '2026-12-26',
    at: '2026-12-26T07:37:07Z',
    on: {
      new: ["web"],
    },
    fr: {
      new: [
        "Clips vidéo sur le navigateur : active le tampon, coupe un partage d'écran et envoie-le dans le salon ou sur ton PC.",
      ],
    },
    en: {
      new: [
        "Video clips in the browser: turn on the local buffer, trim a screen share, and save it or send it straight into chat.",
      ],
    },
  },
  {
    version: '3532',
    date: '2026-12-26',
    at: '2026-12-26T06:50:30Z',
    on: {
      new: ["desktop"],
      better: ["web desktop"],
    },
    fr: {
      new: [
        "Clips vidéo sur les partages d'écran : active le tampon, coupe un extrait et envoie-le dans le salon ou sur ton PC.",
      ],
      better: [
        "L'envoi des fichiers et vidéos chiffrés volumineux est plus rapide et allège le serveur.",
      ],
    },
    en: {
      new: [
        "Video clips for screen shares: turn on the local buffer, trim a moment, and save it or send it straight into chat.",
      ],
      better: [
        "Sending large encrypted files and videos is faster and puts less load on the server.",
      ],
    },
  },
  {
    version: '3521',
    date: '2026-12-25',
    at: '2026-12-25T23:59:46Z',
    on: {
      better: ["all"],
      fixed: ["android"],
    },
    fr: {
      better: [
        "Les messages avec fichiers apparaissent aussitôt, réessaient seuls si le réseau coupe et ne se perdent plus.",
      ],
      fixed: [
        "Activer le chiffrement dans une conversation privée ne ferme plus l'application sur Android.",
      ],
    },
    en: {
      better: [
        "Messages with files appear at once, retry automatically if the connection drops, and are never lost.",
      ],
      fixed: [
        "Turning on encryption in a private conversation no longer closes the Android app.",
      ],
    },
  },
  {
    version: '3520',
    date: '2026-12-25',
    at: '2026-12-25T23:43:45Z',
    on: {
      better: ["all"],
      fixed: ["desktop phones"],
    },
    fr: {
      better: [
        "Nouveautés : notes de version en direct dans les 11 langues, cache hors ligne et filtres unifiés sur toutes les apps.",
      ],
      fixed: [
        "La fenêtre Nouveautés ne s'ouvre plus toute seule après une mise à jour sans nouveauté visible pour ton appareil.",
      ],
    },
    en: {
      better: [
        "What's new: live release notes in all 11 languages, offline cache, and unified filters across every app.",
      ],
      fixed: [
        "What's new no longer pops up after an update that has no new visible changes for your device.",
      ],
    },
  },
  {
    version: '3514',
    date: '2026-12-25',
    on: {
      new: ['all', 'desktop phones', 'phones', 'android'],
      better: ['desktop phones', 'desktop phones', 'all', 'android'],
      fixed: ['all', 'android', 'web'],
    },
    fr: {
      new: [
        'Une seule visionneuse pour les images, vidéos, PDF et fichiers texte avec zoom fluide.',
        'Ajoute un serveur auto-hébergé dans la barre de gauche avec ses propres identifiants isolés.',
        'Prends une photo ou une vidéo directement depuis le chat avec l’appareil photo.',
        'Vérifie et lance les mises à jour Google Play directement depuis la page À propos.',
      ],
      better: [
        'Un cache local sur l’appareil rend le démarrage et les changements de salon instantanés.',
        'Les messages écrits hors ligne restent en attente et partent automatiquement au retour du réseau.',
        'Modifie ton profil, ton avatar et ton style directement dans la nouvelle carte Mon profil.',
        'Ouvre les jeux depuis la manette de l’accueil et consulte le détail des badges agrandis.',
      ],
      fixed: [
        'Le bouton GIF se masque automatiquement quand un serveur externe désactive les GIFs.',
        'Les coffres vides n’affichent plus une ligne inutile et le badge Early Adopter s’affiche une seule fois.',
        'Un serveur autonome ouvre directement ses salons avec son icône dans la barre gauche.',
      ],
    },
    en: {
      new: [
        'One unified viewer for photos, videos, PDFs, and text files with smooth zoom.',
        'Pin any self-hosted server directly in the left rail with isolated credentials.',
        'Capture and send photos or videos directly from chat with the native camera.',
        'Check for and install Google Play updates directly from the About screen.',
      ],
      better: [
        'A local disk cache makes startup and channel switching instant, even on high-latency networks.',
        'Messages written offline stay queued and send automatically as soon as your connection returns.',
        'Edit your name, avatar, and style in one place inside the new My profile card.',
        'Open games from the Home gamepad button and inspect larger badges with unlock details.',
      ],
      fixed: [
        'The GIF button now hides automatically on self-hosted servers with GIFs turned off.',
        'Empty crates no longer show a redundant line and the Early Adopter notice appears only once.',
        'Standalone servers now open straight into their rooms with their own icon in the left rail.',
      ],
    },
  },
  {
    version: '3412',
    date: '2026-12-25',
    on: {
      better: ['phones', 'web desktop', 'desktop', 'all'],
      fixed: ['all', 'phones', 'android', 'web desktop', 'linux'],
    },
    fr: {
      better: [
        'Ajouter un serveur et régler l’apparence ou la langue tient sur une seule page.',
        'Les bulles de messages privés passent sur plusieurs lignes pour les messages longs.',
        'La fenêtre bureau rouvre à sa dernière place, taille et écran.',
        'Les nouveautés affichent directement les vrais changements sans carte vide.',
      ],
      fixed: [
        'Quelqu’un qui reste silencieux en vocal ne déclenche plus de fausse alerte audio.',
        'Un serveur public calme n’affiche plus zéro membre en ligne par erreur.',
        'Les badges apparaissent de nouveau sur les fiches profil Android.',
        'Le tableau Rôles et permissions garde son en-tête et sa colonne de gauche fixes au défilement.',
        'Éteindre l’ordinateur avec Rooftop ouvert n’est plus signalé comme un plantage.',
      ],
    },
    en: {
      better: [
        'Adding a server and adjusting appearance or language now fit on one page.',
        'Floating private message bubbles now wrap long messages across multiple lines.',
        'The desktop window reopens at its last position, size, and display.',
        'What’s new goes straight to real changes with no blank top card.',
      ],
      fixed: [
        'Someone staying quiet in voice no longer triggers a false audio alert.',
        'A quiet public server no longer shows zero members online by mistake.',
        'Badges appear again on Android member profiles.',
        'The Roles and permissions table keeps its header and left column fixed while scrolling.',
        'Shutting down the computer while Rooftop is open is no longer reported as a crash.',
      ],
    },
  },
  {
    version: '3306',
    date: '2026-12-24',
    on: { new: ['web desktop', 'phones'], better: ['all', 'all', 'android'], fixed: ['windows', 'windows', 'windows', 'ios'] },
    fr: {
      new: [
        'Depuis l’accueil, ouvre un salon vocal et copie son lien d’invitation en un clic.',
        'Renomme un appareil, déconnecte les autres et choisis qui peut t’écrire, depuis ton téléphone.',
      ],
      better: [
        'Mon compte tient sur une seule page, avec les mêmes rubriques dans le même ordre sur toutes les apps.',
        'Les salons vocaux n’affichent plus de ligne de statut.',
        'Boutons plus lisibles, noms longs coupés proprement et micro du casque utilisé en vocal.',
      ],
      fixed: [
        'Sur Windows, une vidéo reçue en noir passe toute seule sur un autre décodage.',
        'Sur Windows, un micro refusé est réessayé avec d’autres réglages.',
        'Un écran partagé qui se figeait sur Windows reprend tout seul.',
        'L’app ne te déconnecte plus quand le serveur refuse un accès expiré.',
      ],
    },
    en: {
      new: [
        'From home, open a voice room and copy its invite link in one click.',
        'Rename a device, sign out the others and choose who can message you, right from your phone.',
      ],
      better: [
        'Your account is now a single page, with the same sections in the same order on every app.',
        'Voice rooms no longer show a status line.',
        'More readable buttons, long names cut cleanly, and your headset mic is used in voice.',
      ],
      fixed: [
        'On Windows, a video that arrives black now switches to another decoder on its own.',
        'On Windows, a mic that is refused is tried again with other settings.',
        'A shared screen that froze on Windows now recovers on its own.',
        'The app no longer signs you out when the server refuses an expired pass.',
      ],
    },
  },
  {
    version: '3232',
    date: '2026-12-23',
    on: { new: ['phones'], better: ['all', 'phones'], fixed: ['desktop', 'desktop', 'desktop', 'phones', 'ios'] },
    fr: {
      new: [
        'L’image et la bannière d’un salon s’affichent dans la liste et en haut de la conversation.',
      ],
      better: [
        'Feedback dicté : les mots s’affichent pendant que tu parles et rien n’est envoyé deux fois.',
        'Les images marquées spoiler restent cachées jusqu’à ce que tu les touches.',
      ],
      fixed: [
        'Un partage d’écran ou une caméra ne démarre plus en noir quand la carte graphique est saturée.',
        'Un fichier envoyé pendant une coupure n’est plus perdu.',
        'Changer d’appel privé quitte le précédent tout de suite, et un enregistrement s’arrête avec son appel.',
        'Un message chiffré coupé par le réseau repart une seule fois à la reconnexion.',
        'Toucher une notification ne ferme plus l’app.',
      ],
    },
    en: {
      new: [
        'A room’s picture and banner now show in the list and at the top of its conversation.',
      ],
      better: [
        'Dictated feedback: words appear as you speak and nothing is sent twice.',
        'Images marked as spoilers stay hidden until you tap them.',
      ],
      fixed: [
        'A screen share or camera no longer starts black when the graphics card is full.',
        'A file sent while the connection drops is no longer lost.',
        'Switching private calls leaves the previous one at once, and a recording stops with its call.',
        'An encrypted message cut off by the network is sent again just once when you reconnect.',
        'Tapping a notification no longer closes the app.',
      ],
    },
  },
  {
    version: '3092',
    date: '2026-12-23',
    on: { better: ['all', 'desktop', 'desktop', 'web desktop'], fixed: ['all', 'web'] },
    fr: {
      better: [
        'Les appels se réparent seuls après une coupure, et une mise à jour du serveur ne s’entend presque plus.',
        'Un message se supprime sans confirmation, avec cinq secondes pour annuler.',
        'La croix ferme Rooftop sans poser de question. Réduire reste un choix dans les réglages.',
        'Changer de salon vocal se fait en un clic, sans confirmation.',
      ],
      fixed: [
        'Si l’horloge de ton appareil est décalée, tu entends les autres et ils t’entendent.',
        'Sur Firefox, un appel coupé reprend en quelques secondes.',
      ],
    },
    en: {
      better: [
        'Calls repair themselves after a drop, and a server update can barely be heard anymore.',
        'Messages are deleted without a prompt, with five seconds to undo.',
        'The close button quits Rooftop without asking. Minimizing is still an option in settings.',
        'Switching voice rooms takes one click, with no confirmation.',
      ],
      fixed: [
        'If your device clock is off, you can still hear others and be heard.',
        'On Firefox, a dropped call comes back within seconds.',
      ],
    },
  },
  {
    version: '3062',
    date: '2026-12-22',
    on: { new: ['all', 'web desktop', 'web desktop', 'web desktop', 'ios'], better: ['phones'], fixed: ['web'] },
    fr: {
      new: [
        'Rooftop parle arabe et chinois traditionnel.',
        'Choisis tes sons de notification sur chaque appareil, avec un pack neutre et un pack rétro.',
        'Offre la clé d’un salon privé à un ami depuis le menu du salon.',
        'Les liens X affichent galeries, citations et vidéos directement dans la discussion.',
        'Connecte-toi avec une clé d’accès, sans code par e-mail.',
      ],
      better: [
        'Les vidéos lourdes passent, et un fichier qui n’est pas parti peut être renvoyé.',
      ],
      fixed: [
        'Un serveur de plusieurs milliers de membres ne fige plus l’app web.',
      ],
    },
    en: {
      new: [
        'Rooftop now speaks Arabic and Traditional Chinese.',
        'Pick your notification sounds on each device, with a neutral pack and a retro pack.',
        'Give a friend the key to a private room from the room’s menu.',
        'X links show galleries, quotes and playable videos right in the chat.',
        'Sign in with a passkey, with no email code.',
      ],
      better: [
        'Heavy videos now fit, and a file that did not send can be tried again.',
      ],
      fixed: [
        'A server with thousands of members no longer freezes the web app.',
      ],
    },
  },
  {
    version: '2996',
    date: '2026-12-22',
    on: { new: ['phones'], better: ['web phones'], fixed: ['phones'] },
    fr: {
      new: [
        'Glisse entre les onglets ou depuis le bord gauche pour revenir, et ouvre le feedback en un clic.',
      ],
      better: [
        'Appels qui reprennent le son seuls après coupure, collage natif amélioré et profil plus fluide.',
      ],
      fixed: [
        'Badges non lus figés, notifications déjà lues et alertes d’appel entrant sur Android 14 à 16.',
      ],
    },
    en: {
      new: [
        'Swipe between tabs or from the left edge to go back, and open feedback in one tap everywhere.',
      ],
      better: [
        'Calls recover audio automatically after a drop, smoother profile view, and native clipboard paste.',
      ],
      fixed: [
        'Fixed stuck unread badges, lingering read notifications, and incoming call alerts on Android 14 to 16.',
      ],
    },
  },
  {
    version: '2982',
    date: '2026-12-22',
    on: { new: ['phones'], better: ['phones'], fixed: ['web android'] },
    fr: {
      new: [
        'Dossiers de serveurs, liens cliquables et messages épinglés sur Android et iOS.',
      ],
      better: [
        'Appels et discussions chiffrées sans bascule en clair, clés Android exclues du cloud.',
      ],
      fixed: [
        'Plantage à l’entrée d’un appel vocal sur Android et reprise micro sur le Web.',
      ],
    },
    en: {
      new: [
        'Server folders, clickable links, and pinned messages on Android and iOS.',
      ],
      better: [
        'Encrypted calls and chats never fall back to clear text, and Android keys stay off cloud backups.',
      ],
      fixed: [
        'Fixed the Android crash when joining voice calls and improved Web mic recovery.',
      ],
    },
  },
  {
    version: '2874',
    date: '2026-12-22',
    on: { new: ['phones'], better: ['all'], fixed: ['phones'] },
    fr: {
      new: [
        'Sur Android et iOS, la barre d’onglets affiche ton avatar et ta pastille de présence en direct.',
      ],
      better: [
        'Tes appareils synchronisent l’ordre de tes serveurs et le tri par date de tes MP et discussions de groupe.',
      ],
      fixed: [
        'Sur mobile, les MP et salons affichent les bons avatars, couleurs personnalisées et badges officiels.',
      ],
    },
    en: {
      new: [
        'Your circular avatar and live presence dot now appear in the bottom tab bar on Android and iOS.',
      ],
      better: [
        'Your custom server order and chronological sorting of DMs and group chats now sync across all your devices.',
      ],
      fixed: [
        'Custom avatars, profile colors, and official badges now render accurately across mobile DMs and channels.',
      ],
    },
  },
  {
    version: '2863',
    date: '2026-12-22',
    on: { new: ['phones', 'phones'], better: ['android'], fixed: ['web mac phones'] },
    fr: {
      new: [
        'Partage direct vers tes amis, groupes et salons depuis les autres applis sur Android et iOS.',
        'Widget vocal sur écran d’accueil, mode image dans l’image en appel et signalement avec capture annotable.',
      ],
      better: [
        'Messages consécutifs du même auteur regroupés sur Android et réponses rapides depuis les notifications.',
      ],
      fixed: [
        'Taper une notification ouvre désormais directement le bon salon, fil ou appel sur mobile, Web et macOS.',
      ],
    },
    en: {
      new: [
        'Direct share to friends, groups, and channels from other apps on Android and iOS.',
        'Home screen voice widget, picture-in-picture during calls, and bug reports with annotated screenshots.',
      ],
      better: [
        'Consecutive messages from the same author now group cleanly on Android alongside quick-reply notifications.',
      ],
      fixed: [
        'Tapping a notification now opens the exact channel, DM, or call across mobile, Web, and macOS.',
      ],
    },
  },
  {
    version: '2845',
    date: '2026-12-22',
    on: { fixed: ['linux'] },
    fr: {
      fixed: [
        "Sur Linux, si ton micro s'ouvre mais ne capte rien, Rooftop passe tout seul sur un autre micro qui marche.",
      ],
    },
    en: {
      fixed: [
        'On Linux, if your mic opens but picks up nothing, Rooftop now switches on its own to another working mic.',
      ],
    },
  },
  {
    version: '2842',
    date: '2026-12-22',
    on: { new: ['phones', 'phones', 'phones'] },
    fr: {
      new: [
        'Les apps iPhone et Android prennent en charge le chiffrement optionnel des discussions et salons privés.',
        'Tu peux activer le chiffrement, vérifier le code de sécurité et ouvrir ton coffre depuis ton téléphone.',
        'Les photos et fichiers des discussions chiffrées sur mobile sont chiffrés avant envoi et déchiffrés sur place.',
      ],
    },
    en: {
      new: [
        'iOS and Android apps now support optional encryption for direct messages, group chats, and private channels.',
        'You can enable encryption, check safety codes, and unlock your key vault right from your phone.',
        'Photos and files in encrypted mobile chats are encrypted on your device before upload and decrypted locally.',
      ],
    },
  },
  {
    version: '2836',
    date: '2026-12-21',
    fr: {
      better: [
        'Tes messages privés sont synchronisés sur tous tes appareils dès la connexion, sans clé à restaurer.',
        'Tu peux activer le chiffrement de bout en bout en un clic dans les infos de chaque conversation privée.',
        'Les appels vocaux et vidéo restent chiffrés de bout en bout par défaut pour tout le monde.',
      ],
    },
    en: {
      better: [
        'Direct messages sync across all your devices right after sign in, with no key recovery required.',
        'You can enable end-to-end encryption in one click from the info panel of any private conversation.',
        'Voice and video calls remain end-to-end encrypted by default for everyone.',
      ],
    },
  },
  {
    version: '2822',
    date: '2026-12-21',
    on: { fixed: ['android', 'android', 'android'] },
    fr: {
      fixed: [
        'Sur Android, le clavier remonte désormais la discussion sans jamais masquer les derniers messages.',
        'La recherche, les GIFs, la traduction et le formulaire de retour restent visibles au dessus du clavier.',
        'La saisie rapide du code de connexion sur Android ne perd plus de chiffres et supporte le remplissage auto.',
      ],
    },
    en: {
      fixed: [
        'On Android, opening the keyboard now lifts the conversation without covering the latest messages.',
        'Search, GIFs, translation, and feedback sheets stay fully visible above the keyboard on Android.',
        'Fast login code entry on Android no longer drops digits and properly supports autofill suggestions.',
      ],
    },
  },
  {
    version: '2821',
    date: '2026-12-21',
    fr: {
      fixed: [
        'Un nouvel appareil rejoint désormais automatiquement tes conversations chiffrées dès sa connexion.',
        "Les messages chiffrés avant l'ajout de l'appareil affichent un texte clair et un bouton vers le coffre.",
      ],
    },
    en: {
      fixed: [
        'New devices now join your existing encrypted conversations automatically as soon as they connect.',
        'Messages encrypted before a device joined now show a clear notice with a button to unlock the key vault.',
      ],
    },
  },
  {
    version: '2818',
    date: '2026-12-21',
    on: { fixed: ['android', 'all'] },
    fr: {
      fixed: [
        'Le champ du code de connexion Android expose bien le vrai champ autofill pour les suggestions clavier.',
        "Le code à 6 chiffres dans l'e-mail de connexion reste collé pour faciliter le collage et la détection mobile.",
      ],
    },
    en: {
      fixed: [
        'Android login code boxes now expose the real editable autofill node for keyboard OTP suggestions.',
        'Login emails keep all 6 digits contiguous for cleaner mobile notification parsing and double-tap copy.',
      ],
    },
  },
  {
    version: '2792',
    date: '2026-12-21',
    on: { new: ['ios', 'ios', 'ios'], fixed: ['ios'] },
    fr: {
      title: 'Application iPhone 100 % native en SwiftUI',
      new: [
        'Rooftop sur iPhone passe en SwiftUI natif avec appels vocaux chiffrés de bout en bout et notifications push.',
        'Écran Serveurs en deux colonnes sur iPhone avec rail vertical, catégories, création de salon et découverte.',
        'Code de connexion rempli automatiquement par iOS, onglet Drops et badges et les 32 portraits officiels.',
      ],
      fixed: [
        'Vrais logos, avatars, badges haute définition et coffres synchronisés sur iPhone avec garde-fou automatique.',
      ],
    },
    en: {
      title: '100% native SwiftUI iPhone app',
      new: [
        'Rooftop on iPhone is now 100% native SwiftUI with end-to-end encrypted voice calls and push notifications.',
        'Two-pane Servers screen on iPhone with vertical rail, categories, channel creation, and server discovery.',
        'Automatic iOS login code autofill, Drops and badges inventory, and all 32 official default portraits.',
      ],
      fixed: [
        'Official logos, avatars, crisp badges, and crates synced on iPhone with an automated parity guardrail.',
      ],
    },
  },
  {
    version: '2791',
    date: '2026-12-21',
    on: { new: ['android', 'android'], fixed: ['android', 'android'] },
    fr: {
      new: [
        'Interface Android traduite en japonais et réglage de la taille du texte directement dans le profil.',
        'Sélecteur de destination au partage natif Android et bouton pour coller le code de connexion en un tap.',
      ],
      fixed: [
        'Les notifications Android ouvrent désormais le bon salon ou MP, et les touches volume règlent bien la voix.',
        'Contraste de la barre système corrigé dès le démarrage et membres hors ligne mieux distingués.',
      ],
    },
    en: {
      new: [
        'Japanese UI on Android and text size scaling directly inside Profile settings.',
        'Native Android share destination picker and one-tap paste with autofill on the login code screen.',
      ],
      fixed: [
        'Android notifications now open the matching channel or DM, and volume keys adjust live voice audio.',
        'Fixed status bar contrast from the launch frame and dimmed offline members for clearer scanning.',
      ],
    },
  },
  {
    version: '2790',
    date: '2026-12-21',
    on: { better: ['android', 'android'] },
    fr: {
      better: [
        'Vrais logos, polices Barlow et Anton, 32 avatars illustrés, jaquettes de jeux, coffres 3D et badges sur Android.',
        'Saisie du code de connexion en 6 cases et contraste corrigé de la barre système sur Android.',
      ],
    },
    en: {
      better: [
        'Official brand marks, Barlow and Anton fonts, 32 illustrated avatars, game art, 3D crates, and badges on Android.',
        'Six-box login code entry and fixed dark and light status bar contrast on Android.',
      ],
    },
  },
  {
    version: '2789',
    date: '2026-12-21',
    fr: {
      better: [
        'Permissions et modération désormais dictées en direct par le serveur sur web, bureau et mobile.',
      ],
      fixed: [
        'Les admins peuvent renommer, verrouiller ou supprimer le salon texte #Lobby ; seul le vocal Lobby reste protégé.',
        'Les admins du Hub peuvent renommer un membre et gérer les catégories sans refus erroné.',
        "Plus de faux message de confirmation avant la réponse du serveur lors de la sauvegarde d'un salon.",
      ],
    },
    en: {
      better: [
        'Moderation and room permissions now come straight from the server in real time across web, desktop, and mobile.',
      ],
      fixed: [
        'Admins can rename, lock, or delete the text #Lobby channel while keeping the voice Lobby room protected.',
        'Hub admins can rename members and manage categories without false permission refusals.',
        'Room and member edits now wait for server confirmation before showing a saved toast.',
      ],
    },
  },
  {
    version: '2787',
    date: '2026-12-21',
    on: { new: ['android'], fixed: ['android'] },
    fr: {
      title: 'Rooftop Android passe en 100 % natif',
      new: [
        'Nouvelle application Android 100 % native avec les 6 thèmes officiels et appels vocaux chiffrés de bout en bout.',
      ],
      fixed: [
        'Suppression de la permission de capture écran inutilisée et rétablissement des liens directs rooftop://.',
      ],
    },
    en: {
      title: 'Rooftop Android is now 100% native',
      new: [
        'Brand new 100% native Android app with all 6 official themes and end-to-end encrypted voice calls.',
      ],
      fixed: [
        'Removed the unused screen-capture foreground permission and restored direct rooftop:// links.',
      ],
    },
  },
  {
    version: '2786',
    date: '2026-12-21',
    on: { new: ['android', 'android', 'android'], fixed: ['android', 'android'] },
    fr: {
      title: 'Rooftop Android passe en 100 % natif',
      new: [
        'Nouvelle application Android entièrement native, fluide et réactive, avec les 6 thèmes officiels.',
        'Appels vocaux et vidéo natifs chiffrés de bout en bout, avec Bluetooth, haut-parleur et code de confidentialité.',
        'Envoi natif de photos, vidéos, fichiers et GIFs avec zoom pincé, panneau des membres et traducteur intégré.',
      ],
      fixed: [
        "Le clavier ne masque plus la saisie dans les salons, les messages privés et l'édition du profil.",
        'Création de serveur, réponses par glissement, coffres et jeux dédiés, et brouillon de feedback sauvegardé.',
      ],
    },
    en: {
      title: 'Rooftop Android is now 100% native',
      new: [
        'Brand new 100% native Android app with smooth performance and all 6 official themes.',
        'Native end-to-end encrypted voice and video calls with Bluetooth, speakerphone, and privacy code.',
        'Native photo, video, file, and GIF sharing with pinch-to-zoom, online members panel, and built-in translator.',
      ],
      fixed: [
        'The keyboard no longer hides your message input in channels, direct messages, or profile editing.',
        'Server creation, swipe-to-reply, dedicated Loot and Games screens, and auto-saved feedback drafts.',
      ],
    },
  },
  {
    version: '2729',
    date: '2026-12-21',
    fr: {
      better: [
        "Écran de connexion repensé avec logo Rooftop, saisie du code en 6 cases, détection de fautes d'e-mail et lien webmail.",
        "Codes de connexion envoyés dans les 8 langues avec messages d'erreur clairs et délai de grâce en cas de renvoi.",
        "Mémorisation de l'e-mail sur choix explicite et protection renforcée des adresses en mode Streamer.",
      ],
    },
    en: {
      better: [
        'Redesigned sign-in screen with Rooftop logo, 6-box code entry, email typo hints, and one-click webmail shortcut.',
        'Sign-in emails now match all 8 languages, with clearer error messages and a 60s grace window on resend.',
        'Remembering your email on a device is now opt-in, with stricter email privacy in Streamer Mode.',
      ],
    },
  },
  {
    version: '2724',
    date: '2026-12-21',
    fr: {
      fixed: [
        "Si ton micro par défaut s'ouvre mais ne capte rien, Rooftop passe tout seul sur un autre micro qui marche.",
      ],
    },
    en: {
      fixed: [
        'If your default mic opens but picks up nothing, Rooftop now switches on its own to another working mic.',
      ],
    },
  },
  {
    version: '2716',
    date: '2026-12-21',
    fr: {
      new: [
        "Chinois simplifié (简体中文) : Rooftop est désormais disponible en chinois simplifié sur Web, mobile et ordinateur.",
      ],
      better: [
        "Connexion e-mail : choix rapide d'adresse récente, effacement en un clic, changement d'e-mail et renvoi du code.",
      ],
    },
    en: {
      new: [
        "Simplified Chinese (简体中文): Rooftop is now available in Simplified Chinese on Web, mobile, and desktop.",
      ],
      better: [
        "Email sign-in: quick recent-email picker, one-click clear, change email, and code resend.",
      ],
    },
  },
  {
    version: '2712',
    date: '2026-12-21',
    on: { new: ['all', 'all', 'all'], better: ['desktop', 'all'] },
    fr: {
      new: [
        "Profils : clique sur un membre pour voir sa fiche (bannière, avatar, bio, badges, serveurs et amis communs).",
        "Bots : badge BOT dédié et statut actif dédié dans la liste des membres, les salons et les fiches profil.",
        "Jeux : le catalogue se met à jour en direct depuis le serveur sans mise à jour de l'application.",
      ],
      better: [
        "Paramètres serveur : nouvelle présentation à deux colonnes plus claire et organisée sur ordinateur.",
        "Badges : tous tes badges s'affichent désormais partout, y compris dans les infos de messages privés.",
      ],
    },
    en: {
      new: [
        "Profiles: click any member to open their profile card (banner, avatar, bio, badges, mutual servers and friends).",
        "Bots: dedicated BOT badge and active bot status across the members list, chat, and profile cards.",
        "Games: the games catalog now updates live from the server without requiring an app update.",
      ],
      better: [
        "Server settings: redesigned two-column desktop layout with clearer navigation and grouped cards.",
        "Badges: all profile badges now appear consistently everywhere, including DM info panels.",
      ],
    },
  },
  {
    version: '2696',
    date: '2026-12-21',
    fr: {
      better: [
        "Jeux intégrés : consentement micro explicite par jeu, indicateur rouge en direct et révocation en un clic.",
        "Jeux intégrés : coupure du micro hors premier plan et blocage des téléchargements et fenêtres intrusives.",
      ],
    },
    en: {
      better: [
        "Embedded games: explicit per-game microphone consent, live red capture indicator, and one-click revocation.",
        "Embedded games: background microphone cutoff plus automatic blocking of downloads and intrusive popups.",
      ],
    },
  },
  {
    version: '2692',
    date: '2026-12-21',
    on: { better: ['all', 'phones'], fixed: ['desktop', 'windows', 'windows'] },
    fr: {
      better: [
        "Interface : barre du bas allégée, barre du haut mieux équilibrée sur grand écran et palette sombre adoucie.",
        "Mobile : changement d'onglet instantané entre Accueil, Serveurs, Messages et Profil sans rechargement visuel.",
      ],
      fixed: [
        "Performances : arrêt des rafraîchissements GPU continus au repos et du ralentissement du curseur sur Windows.",
        "Windows 2K/HiDPI : rendu net à l'échelle native après restauration de la fenêtre ou changement de DPI.",
        "Audio Windows : format natif système conservé et fermeture audio propre sans bloquer le son du PC.",
      ],
    },
    en: {
      better: [
        "Interface: cleaner bottom bar, balanced wide-screen top bar, and a softer default dark palette.",
        "Mobile: instant tab switching across Home, Servers, Messages, and Profile with zero visual reload.",
      ],
      fixed: [
        "Performance: removed idle GPU redraw loops and Windows cursor stutter in text and voice.",
        "Windows 2K/HiDPI: crisp native-pixel rendering after restore from tray or display scaling changes.",
        "Windows audio: native system mix format and clean stream teardown so system sound stays reliable.",
      ],
    },
  },
  {
    version: '2686',
    date: '2026-12-21',
    fr: {
      new: [
        "Minichat : avatar, pseudo, heure, cartes d'invitation lisibles, sélecteur d'émojis et bouton wizz.",
      ],
      better: [
        "Liste des salons : même police et même couleur pour texte et vocal (gris lu, blanc gras non lu).",
        "Saisie : suivi fluide des longs textes sans espace et frappe plus réactive sur les messages longs.",
      ],
      fixed: [
        "Minichat : les bulles ne s'écrasent plus verticalement quand une conversation compte beaucoup de messages.",
        "Traduction : les caractères hindi (हिन्दी) s'affichent désormais proprement sur toutes les plateformes.",
      ],
    },
    en: {
      new: [
        "Minichat: avatars, usernames, timestamps, readable invite cards, emoji picker, and nudge button.",
      ],
      better: [
        "Channel list: matching font weight and colors for text and voice rooms (grey read, bold white unread).",
        "Composer: smooth tracking on long unbroken lines and snappier typing across long messages.",
      ],
      fixed: [
        "Minichat: message bubbles no longer collapse vertically when a conversation has many messages.",
        "Translation: Hindi (हिन्दी) characters now render crisply across all platforms.",
      ],
    },
  },
  {
    version: '2579',
    date: '2026-12-21',
    fr: {
      better: [
        "Messages privés : réglés sur Amis uniquement par défaut pour éviter le spam ; modifiable dans Réglages > Compte.",
      ],
    },
    en: {
      better: [
        "Direct messages: now default to Friends only to prevent unsolicited spam; changeable anytime in Settings > Account.",
      ],
    },
  },
  {
    version: '2577',
    date: '2026-12-21',
    on: { new: ['all', 'all'], better: ['all', 'desktop'], fixed: ['ios'] },
    fr: {
      new: [
        "Clic droit sur un serveur ou un salon : couper les notifications pour une durée choisie ou jusqu'à réactivation.",
        "Réponses : aperçu miniature des images citées et mentions cliquables directement dans la citation.",
      ],
      better: [
        "Envoi d'images et de fichiers : progression fluide en temps réel au lieu de sauts par paliers.",
        "Bureau : barres de défilement fines au survol dans les listes de salons, membres et messages.",
      ],
      fixed: [
        "iPhone : les messages restent visibles au-dessus du clavier, et les liens d'invitation ouvrent le serveur.",
      ],
    },
    en: {
      new: [
        "Right-click a server or channel to mute notifications for a set duration or until unmuted.",
        "Replies: inline image thumbnails for quoted pictures and clickable mentions inside the quote.",
      ],
      better: [
        "Image and file uploads: smooth real-time progress instead of fixed percentage jumps.",
        "Desktop: subtle overlay scrollbars on hover across channel, member, and message lists.",
      ],
      fixed: [
        "iPhone: messages stay visible above the keyboard while typing, and invite links open the server directly.",
      ],
    },
  },
  {
    version: '2571',
    date: '2026-12-21',
    on: { fixed: ['mac linux'] },
    fr: {
      fixed: [
        "Jeux intégrés : finalisation de l'accès micro avec consentement et révocation en un clic sur macOS et Linux.",
      ],
    },
    en: {
      fixed: [
        "Embedded games: finalized microphone consent and one-click revocation for inline play on macOS and Linux.",
      ],
    },
  },
  {
    version: '2569',
    date: '2026-12-21',
    on: { better: ['mac linux'] },
    fr: {
      better: [
        "Jeux : autorisation micro explicite sur macOS et Linux, révocable en un clic depuis la barre du jeu.",
      ],
    },
    en: {
      better: [
        "Games: explicit microphone consent on macOS and Linux, with one-click revocation from the game bar.",
      ],
    },
  },
  {
    version: '2567',
    date: '2026-12-21',
    on: { fixed: ['web desktop', 'mac linux', 'desktop'] },
    fr: {
      fixed: [
        "Partage d'écran 1440p60 : l'option apparaît dès le premier lancement sur les écrans 1440p et 4K (desktop et web).",
        "Partage d'écran macOS et Linux : la résolution réelle des écrans Retina, HiDPI et Wayland est désormais détectée.",
        "Jeux intégrés : GuessReverse fonctionne désormais en direct dans l'application sur Windows, macOS et Linux.",
      ],
    },
    en: {
      fixed: [
        "1440p60 screen share: 1440p is now available on 1440p and 4K screens before your first share (desktop & web).",
        "macOS & Linux screen share: physical display resolution is now detected on Retina, HiDPI, and Wayland setups.",
        "Embedded games: GuessReverse now runs inline smoothly on Windows, macOS, and Linux.",
      ],
    },
  },
  {
    version: '2563',
    date: '2026-12-21',
    fr: {
      new: [
        "Muselière vocale : les modérateurs peuvent remplacer la voix d'un membre par 6 animaux pendant 10 secondes.",
        "Indicateurs en direct : badge, bandeau avec décompte, retour audio et suivi dans le journal de modération.",
      ],
    },
    en: {
      new: [
        "Voice muzzle: moderators can replace a member's voice with one of 6 animals for 10 seconds.",
        "Live feedback: seat badge, countdown banner, self audio feedback and entries in the room moderation log.",
      ],
    },
  },
  {
    version: '2556',
    date: '2026-12-21',
    fr: {
      better: [
        "Le nouveau pack de sons Rooftop est activé par défaut ; les anciens sons restent disponibles sous Classique.",
      ],
    },
    en: {
      better: [
        "The new Rooftop sound pack is now enabled by default, with the original cues still available under Classic.",
      ],
    },
  },
  {
    version: '2555',
    date: '2026-12-21',
    fr: {
      new: [
        "Nouveau jeu : GuessReverse rejoint le catalogue avec un badge indiquant son accès au micro.",
      ],
      better: [
        "Jeux : l'accès au micro est réservé aux jeux vérifiés, et un jeu peut être désactivé à distance si besoin.",
      ],
    },
    en: {
      new: [
        "New game: GuessReverse joins the catalog with a visible badge whenever microphone access is allowed.",
      ],
      better: [
        "Games: microphone access is limited to reviewed titles, and any game can be disabled remotely if needed.",
      ],
    },
  },
  {
    version: '2550',
    date: '2026-12-21',
    fr: {
      better: [
        "Pack de sons Rooftop refait : sons plus courts et plus doux, en gardant le wizz d'origine.",
      ],
    },
    en: {
      better: [
        "Redesigned the Rooftop sound pack with shorter, softer cues while keeping the original wizz.",
      ],
    },
  },
  {
    version: '2549',
    date: '2026-12-21',
    fr: {
      better: [
        "Ambiances : flou bokeh progressif et voile directionnel côté texte pour garder le chat parfaitement lisible.",
      ],
    },
    en: {
      better: [
        "Ambiances: added progressive bokeh blur and a left-to-right reading scrim to keep chat text crisp and legible.",
      ],
    },
  },
  {
    version: '2547',
    date: '2026-12-21',
    fr: {
      fixed: [
        "Ambiances : le fond s'affiche maintenant sur toute l'application (messages privés, salons, accueil, jeux et loots).",
        "Barre d'état : le bouton Ambiances a été retiré ; le réglage reste dans Réglages > Apparence avec aperçu en direct.",
      ],
    },
    en: {
      fixed: [
        "Ambiances: backdrop now spans the whole app (DMs, rooms, home, games and loot) with no solid boxes covering chat.",
        "Status bar: removed the Ambiances button; Ambiances lives cleanly in Settings > Appearance with live chat preview.",
      ],
    },
  },
  {
    version: '2545',
    date: '2026-12-21',
    on: { fixed: ['android', 'ios', 'all', 'all', 'mac'] },
    fr: {
      fixed: [
        "Android : les messages ne passent plus sous la barre de navigation en bas, même après fermeture du clavier.",
        "iOS : la flèche retour en haut d'un salon ramène sur la page du serveur au lieu de l'accueil.",
        "Salons : supprimer un salon te garde dans le serveur au lieu de te renvoyer sur l'accueil.",
        "Partage d'écran : passer en 1080p60 fonctionne depuis le menu qualité, avec détection corrigée de l'encodeur matériel.",
        "Audio macOS : la sortie audio repart proprement après une mise en veille sans fausse alerte.",
      ],
    },
    en: {
      fixed: [
        "Android: messages no longer overlap the bottom navigation bar, including after dismissing the keyboard.",
        "iOS: the back arrow at the top of a channel returns to the server page instead of Home.",
        "Channels: deleting a channel keeps you inside the server instead of jumping back to Home.",
        "Screen share: switching to 1080p60 works cleanly from the quality menu with improved hardware encoder detection.",
        "macOS audio: speaker output recovers cleanly after sleep/wake without false outage alerts.",
      ],
    },
  },
  {
    version: '2539',
    date: '2026-12-21',
    fr: {
      new: [
        "Ambiances : 4 décors Rooftop (Nuit, Crépuscule, Pluie, Matin clair) + image perso avec contraste auto sur le chat.",
        "Aperçu en direct : ouvre Ambiances en bas à droite pour changer fond, intensité et accent sans quitter ton salon.",
      ],
    },
    en: {
      new: [
        "Ambiances: 4 Rooftop scenes (Night, Dusk, Rain, Morning light) plus custom images with automatic chat contrast.",
        "Live preview: open Ambiances at the bottom right to adjust scene, intensity and accent right over your chat.",
      ],
    },
  },
  {
    version: '2529',
    date: '2026-12-21',
    fr: {
      new: [
        "Packs de sons : choisis entre les sons actuels et le pack Rooftop, plus doux, dans Réglages > Sons.",
      ],
      fixed: [
        "Appels vocaux : les redémarrages gardent le salon intact, préservent le compteur et évitent les faux sons.",
      ],
    },
    en: {
      new: [
        "Sound packs: choose between the classic cues and the calmer Rooftop pack in Settings > Sounds.",
      ],
      fixed: [
        "Voice calls: server restarts keep everyone in the room, preserve the timer, and stop false join cues.",
      ],
    },
  },
  {
    version: '2507',
    date: '2026-12-21',
    fr: {
      new: [
        "Badges vérifiés : Support Rooftop affiche Officiel avec bandeau anti-arnaque, et l'équipe un badge Team Rooftop.",
      ],
      fixed: [
        "Messages privés : les liens (y compris en www.) sont cliquables et le texte peut être copié dans les fenêtres DM.",
      ],
    },
    en: {
      new: [
        "Verified badges: Support Rooftop shows Official with an anti-scam notice, and staff carry a Rooftop Team badge.",
      ],
      fixed: [
        "Private messages: links (including www.) are now clickable and text can be selected and copied in floating DM windows.",
      ],
    },
  },
  {
    version: '2488',
    date: '2026-12-21',
    on: { better: ['web desktop', 'all'] },
    fr: {
      better: [
        "Menus : sur bureau et web, les sous-menus s'ouvrent sur le côté au survol sans masquer le menu parent.",
        "Rôles : le badge du rôle se met à jour en direct dans le menu parent quand tu actives un interrupteur.",
      ],
    },
    en: {
      better: [
        "Menus: desktop and web submenus now open as side flyouts on hover while keeping the parent menu visible.",
        "Roles: the role badge in the parent menu updates live beside the submenu as you toggle switches.",
      ],
    },
  },
  {
    version: '2481',
    date: '2026-12-21',
    fr: {
      new: [
        "Langues : Rooftop parle maintenant portugais (Brésil et Portugal), allemand et japonais, et l'espagnol est complet.",
        "Langue : choix dans une liste déroulante, dans les réglages comme sur l'écran de connexion.",
      ],
    },
    en: {
      new: [
        "Languages: Rooftop now speaks Portuguese (Brazil and Portugal), German and Japanese, and Spanish is complete.",
        "Language: pick it from a dropdown, in Settings and on the sign-in screen.",
      ],
    },
  },
  {
    version: '2475',
    date: '2026-12-20',
    on: { better: ['all', 'web desktop'] },
    fr: {
      better: [
        "Menu membre : un sous-menu Rôles avec interrupteurs reste ouvert pour ajuster plusieurs rôles d'un coup.",
        "Modération : suppression du doublon « Nommer / Retirer modo » sur bureau et web quand Rôles le gère.",
      ],
    },
    en: {
      better: [
        "Member menu: a stay-open Roles submenu with toggle switches lets you adjust multiple roles at once.",
        "Moderation: removed the duplicate Make/Remove mod row on desktop and web when Roles covers it.",
      ],
    },
  },
  {
    version: '2465',
    date: '2026-12-20',
    on: { new: ['all', 'desktop'], fixed: ['all', 'all', 'desktop', 'all'] },
    fr: {
      new: [
        "Emojis : catalogue complet Unicode 16 (1 906 emojis en 9 catégories) avec barre d'accès rapide et touche Entrée.",
        "Desktop : réactions rapides en 1 clic au survol d'un message et sélecteur ouvert juste à côté du clic.",
      ],
      fixed: [
        "Vocal : créer un salon sur un autre serveur ne déconnecte plus l'appel vocal en cours.",
        "Serveurs privés : les droits staff Rooftop sont strictement limités au Hub officiel.",
        "Desktop : revenir sur Rooftop par Alt+Tab après une mention garde ta position dans le chat.",
        "Feedback : la capture automatique ne prend plus que la fenêtre Rooftop, jamais le reste de ton écran.",
      ],
    },
    en: {
      new: [
        "Emoji: full Unicode 16 catalog (1,906 emojis across 9 categories) with category dock and Enter to pick.",
        "Desktop: 1-click quick reactions on message hover and picker anchored directly beside your click.",
      ],
      fixed: [
        "Voice: creating a channel on another server no longer disconnects your active voice call.",
        "Private servers: Rooftop staff permissions are strictly limited to the official Hub.",
        "Desktop: Alt+Tabbing back after an unread mention keeps your current scroll position.",
        "Feedback: automatic screenshots capture only the Rooftop window, never the rest of your screen.",
      ],
    },
  },
  {
    version: '2450',
    date: '2026-12-20',
    on: { better: ['all'], fixed: ['desktop'] },
    fr: {
      better: [
        "Vidéos du chat : aperçus générés par le serveur et affichés immédiatement sur bureau, web et mobile.",
      ],
      fixed: [
        "Sécurité vidéo : plus aucun décodeur vidéo lancé automatiquement à l'ouverture d'un salon sur bureau.",
      ],
    },
    en: {
      better: [
        "Chat videos: previews are generated by the server and shown immediately on desktop, web, and mobile.",
      ],
      fixed: [
        "Video security: desktop no longer runs an external video decoder automatically when opening a channel.",
      ],
    },
  },
  {
    version: '2448',
    date: '2026-12-20',
    on: { new: ['desktop', 'all'], better: ['web desktop'] },
    fr: {
      new: [
        "Desktop : attribue et retire un rôle dans Paramètres du serveur, Rôles, Membres avec recherche.",
        "Menu du serveur : accès direct à Gérer les rôles pour les membres autorisés.",
      ],
      better: [
        "Rôles : hiérarchie stricte sur bureau, web et serveur, et pastilles Rôles en haut du clic droit.",
      ],
    },
    en: {
      new: [
        "Desktop: assign and remove roles from Server settings, Roles, Members with live search.",
        "Server menu: direct Manage roles shortcut for members with role permissions.",
      ],
      better: [
        "Roles: strict hierarchy checks on desktop, web, and server, with role pills at the top of right click.",
      ],
    },
  },
  {
    version: '2439',
    date: '2026-12-20',
    on: { new: ['phones', 'phones'], better: ['phones', 'phones', 'web desktop'] },
    fr: {
      new: [
        "Mobile : une nouvelle barre d'écriture en pilule unique avec tiroir '+' calé sur la hauteur du clavier.",
        "iOS et Android : une capture d'écran propose un raccourci discret en haut pour envoyer un feedback.",
      ],
      better: [
        "Mobile : la touche Entrée passe à la ligne sur le clavier tactile, et envoie sur un clavier Bluetooth.",
        "Mobile : suivi natif du clavier, retours haptiques légers et geste vers le bas pour fermer le clavier.",
        "Desktop et web : taper commence directement à écrire dans le salon, et les réponses restent propres à chaque salon.",
      ],
    },
    en: {
      new: [
        "Mobile: redesigned single-pill chat composer with a '+' drawer matched to your keyboard height.",
        "iOS and Android: taking a screenshot offers a subtle top shortcut to send feedback with the image.",
      ],
      better: [
        "Mobile: Return inserts a newline on touch keyboards, while Enter sends on external Bluetooth keyboards.",
        "Mobile: smooth native keyboard tracking, subtle haptics, and swipe-down to dismiss the keyboard.",
        "Desktop and web: typing focuses the chat input automatically, and reply drafts stay scoped per channel.",
      ],
    },
  },
  {
    version: '2434',
    date: '2026-12-20',
    fr: {
      new: [
        "Rooftop parle espagnol : choisis Español sur l'écran d'accueil ou dans Réglages, Apparence.",
      ],
    },
    en: {
      new: [
        "Rooftop now speaks Spanish: pick Español on the welcome screen or in Settings, Appearance.",
      ],
    },
  },
  {
    version: '2429',
    date: '2026-12-20',
    on: { fixed: ['windows mac', 'all', 'all', 'desktop', 'all', 'web phones'] },
    fr: {
      fixed: [
        "Vidéos du chat : le bouton plein écran fonctionne désormais sur Windows et macOS.",
        "Recherche : cliquer un résultat dans un salon texte saute directement au bon message.",
        "Modération : l'exclusion de salon n'apparaît plus hors vocal et les bannis quittent la liste des membres.",
        "Chat : fin des carrés vides sur les symboles et écritures non latines sous Windows, et marges GIF corrigées.",
        "GIFs : la recherche se remet à zéro après l'envoi d'un GIF.",
        "Web et mobile : fin du faux message de limite d'amis sur iOS et du bouton de sujet tronqué dans l'en-tête.",
      ],
    },
    en: {
      fixed: [
        "Chat videos: the fullscreen button now expands playback properly on Windows and macOS.",
        "Search: clicking a match in a text channel now jumps straight to that message.",
        "Moderation: room kick only appears for active voice members, and room-banned users leave the member list.",
        "Chat: fixed missing-glyph boxes on Windows symbols and non-Latin scripts, and removed vertical gaps around GIFs.",
        "GIF picker: clears the previous search automatically after sending a GIF.",
        "Web and mobile: stopped false friend-limit banners on iOS and fixed truncated topic buttons in channel headers.",
      ],
    },
  },
  {
    version: '2423',
    date: '2026-12-20',
    on: { new: ['all'], better: ['all', 'all', 'web'], fixed: ['web'] },
    fr: {
      new: [
        "Agents IA : changement d'icône, de bannière et d'émojis personnalisés sur vos serveurs via l'API et MCP.",
      ],
      better: [
        "Vocal : retour du bandeau de rappel d'appel en cours sur desktop, web et mobile.",
        "Modération : protection renforcée sur les profils et l'annuaire des serveurs publics.",
        "Site : démarrage plus rapide, les sons et notes de version se chargent après le premier écran.",
      ],
      fixed: [
        "Appels web : un micro coupé ou débranché en plein appel est repris automatiquement dès qu'il revient.",
      ],
    },
    en: {
      new: [
        "AI agents: manage server icons, banners, and custom emojis through the HTTP API and MCP.",
      ],
      better: [
        "Voice: restored the active-call return strip across desktop, web, and mobile.",
        "Moderation: stronger automated protection for profiles and the public server directory.",
        "Web: faster initial load by deferring sounds and release notes until after the first screen.",
      ],
      fixed: [
        "Web calls: microphones cut, unplugged, or reconnected mid-call now recover automatically.",
      ],
    },
  },
  {
    version: '2413',
    date: '2026-12-20',
    on: { better: ['all', 'all'], fixed: ['all', 'all', 'desktop', 'windows', 'all'] },
    fr: {
      better: [
        "Watch : les playlists YouTube chargent jusqu'à 100 titres et l'historique permet de relancer un morceau.",
        "Le clic droit sur ton pseudo en bas à gauche ouvre le menu, et les styles (Aa) marchent sur les listes et citations.",
      ],
      fixed: [
        "Fini le clignotement des images, les pics CPU/RAM/réseau et les lags sur les gros serveurs.",
        "Saisie : plus de clignotement multiligne, flèche haut dans @mentions, émoji sur la même ligne après coller.",
        "Linux : taper des accents ne fait plus planter l'app. Liste des membres : statuts absent/occupé bien affichés.",
        "Windows : démarrage et installeur nets en HiDPI, mises à jour plus fiables.",
        "Micro et partage d'écran plus fiables en appel.",
      ],
    },
    en: {
      better: [
        "Watch: YouTube playlists load up to 100 tracks and room history lets you queue played tracks again.",
        "Right-clicking your name bottom-left opens your menu, and message styles (Aa) reach lists and quotes.",
      ],
      fixed: [
        "Fixed image flickering, CPU/RAM/network spikes and lag on large servers.",
        "Composer: fixed multi-line flicker, Up-arrow in @mentions, and emoji staying inline after pasting.",
        "Linux: accented characters no longer crash the app. Members list now shows away and busy statuses.",
        "Windows: explicit HiDPI startup and crisp installer, plus more reliable updates.",
        "More reliable microphone fallback and screen sharing in voice calls.",
      ],
    },
  },
  {
    version: '2397',
    date: '2026-12-20',
    on: { better: ['all'], fixed: ['web', 'android'] },
    fr: {
      fixed: [
        "Site : après une petite coupure réseau, l'appel se reconnecte tout seul en quelques secondes.",
        "Android : en appel, les touches de volume règlent enfin le son des autres.",
      ],
      better: [
        "Le salon AFK a une icône de haut-parleur barré.",
      ],
    },
    en: {
      fixed: [
        "Web: after a short network cut, the call reconnects by itself within seconds.",
        "Android: in a call, the volume keys now set the others' sound.",
      ],
      better: [
        "The AFK room has a crossed-out speaker icon.",
      ],
    },
  },
  {
    version: '2379',
    date: '2026-12-20',
    on: { new: ['all', 'all'], better: ['all', 'all'], fixed: ['all', 'phones'] },
    fr: {
      new: [
        "Tableau des rôles façon Discord : les rôles en colonnes, les droits en lignes, partout.",
        "/delete N efface les N derniers messages d'un salon, pour qui peut gérer les messages.",
      ],
      better: [
        "Serveur officiel : seul le staff crée des salons et passe au-dessus de leur créateur. Les modos peuvent bannir.",
        "Le journal de modération se lit ligne par ligne, avec l'heure, l'auteur et l'action.",
      ],
      fixed: [
        "Le clic gauche sur un membre ouvre sa fiche, et le panneau des membres garde ton choix.",
        "Téléphone : le bouton Fermer et les réactions du menu d'un message ne sont plus coupés.",
      ],
    },
    en: {
      new: [
        "Discord-style roles table: roles as columns, rights as rows, everywhere.",
        "/delete N clears a channel's last N messages, for whoever may manage messages.",
      ],
      better: [
        "Official server: only staff create rooms, and staff stand above a room's maker. Mods can ban.",
        "The moderation log reads line by line, with time, author and action.",
      ],
      fixed: [
        "Left-clicking a member opens their card, and the members panel keeps your choice.",
        "Phone: a message menu's Close button and reactions are no longer cut off.",
      ],
    },
  },
  {
    version: '2321',
    date: '2026-12-20',
    fr: {
      fixed: [
        "Après une longue coupure : plus de faux message d'échec du micro alors que ta voix est bien revenue.",
        "Après une longue coupure : arrêter ton partage d'écran ou ta caméra les retire bien du salon.",
      ],
    },
    en: {
      fixed: [
        "After a long cut: no more false microphone error when your voice is already back.",
        "After a long cut: stopping your screen share or camera properly removes it from the room.",
      ],
    },
  },
  {
    version: '2318',
    date: '2026-12-20',
    on: { fixed: ['all', 'desktop', 'web desktop'] },
    fr: {
      fixed: [
        "Réglages en grande police : les onglets de gauche s'adaptent à la taille du texte et ne se chevauchent plus.",
        "Page Réglages sur ordinateur : le contenu reste centré au lieu d'être décalé sur la droite avec un grand vide.",
        "Aperçu de l'overlay et réglages web : la pastille d'angle ne recouvre plus son libellé et le pied reste dégagé.",
      ],
    },
    en: {
      fixed: [
        "Settings with large text: sidebar tabs now grow cleanly with your font size and no longer overlap each other.",
        "Desktop Settings layout: content stays centered instead of shifting flush right with a wide empty gap on the left.",
        "Overlay preview and web Settings: corner labels stay clear of the preview badge and the footer never gets covered.",
      ],
    },
  },
  {
    version: '2316',
    date: '2026-12-20',
    on: { fixed: ['all', 'linux', 'windows'] },
    fr: {
      fixed: [
        "Caméra au format 4:3 : ton image garde ses proportions, elle n'arrive plus écrasée chez les autres.",
        "Partage d'écran sur Linux : changer la taille de la fenêtre partagée ne risque plus de fermer l'app.",
        "Partage d'écran sur Windows : un logiciel en plein écran n'est plus pris pour un jeu.",
      ],
    },
    en: {
      fixed: [
        "4:3 cameras: your picture keeps its proportions and no longer looks squashed to others.",
        "Screen share on Linux: resizing the shared window can no longer close the app.",
        "Screen share on Windows: a full screen program is no longer mistaken for a game.",
      ],
    },
  },
  {
    version: '2314',
    date: '2026-12-20',
    fr: {
      better: [
        "Modération : l'historique des anciens pseudos est visible et recherchable dans l'espace d'administration.",
      ],
      fixed: [
        "Les messages modérés disparaissent désormais en direct dans les salons et les messages privés ouverts.",
        "Rouvrir un salon ou un message privé recharge la version à jour sans afficher d'anciens messages supprimés.",
      ],
    },
    en: {
      better: [
        "Moderation: previous handles are now visible and searchable inside the admin panel.",
      ],
      fixed: [
        "Moderated messages now vanish live across open channels and direct messages.",
        "Reopening a channel or direct message now refreshes cleanly without leaving deleted messages behind.",
      ],
    },
  },
  {
    version: '2309',
    date: '2026-12-20',
    on: { fixed: ['desktop', 'all'] },
    fr: {
      fixed: [
        "App bureau : les messages supprimés pendant une coupure ou un redémarrage disparaissent bien dès la reconnexion.",
        "Modération en direct : les salons publics du serveur officiel sont mieux protégés contre le spam et les abus.",
      ],
    },
    en: {
      fixed: [
        "Desktop app: messages deleted during a disconnect or server restart now clear cleanly right on reconnect.",
        "Live moderation: public channels on the official server have stronger protection against spam and abuse.",
      ],
    },
  },
  {
    version: '2302',
    date: '2026-12-20',
    fr: {
      new: [
        "Tu peux désormais quitter le serveur officiel Rooftop depuis son menu et le rejoindre depuis Ajouter un serveur.",
      ],
    },
    en: {
      new: [
        "You can now leave the official Rooftop server from its server menu and rejoin anytime from Add a server.",
      ],
    },
  },
  {
    version: '2296',
    date: '2026-12-20',
    fr: {
      new: [
        "Copier un message en un clic : un bouton Copier apparaît au survol avec confirmation immédiate.",
        "Navigation à la souris : les boutons précédent et suivant parcourent tes salons, serveurs et MP.",
      ],
      better: [
        "Copier une image : clic droit direct sur chaque image et bouton Copier dédié en plein écran.",
      ],
    },
    en: {
      new: [
        "One click message copy: hover a message to copy it directly with instant check confirmation.",
        "Mouse back and forward: switch between visited channels, servers, and direct messages effortlessly.",
      ],
      better: [
        "Copy images anywhere: right click any chat image or fullscreen preview, or tap Copy in the viewer.",
      ],
    },
  },
  {
    version: '2288',
    date: '2026-12-20',
    on: { fixed: ['web', 'all', 'all'] },
    fr: {
      fixed: [
        "Salon texte sur le web : la barre du haut garde le titre à gauche et regroupe les boutons à droite.",
        "Messages et images : les longs textes passent à la ligne et les captures larges ne sont plus rognées.",
        "Changement de pseudo : le nouveau nom se met à jour en direct dans le chat, les amis, les groupes et les serveurs.",
      ],
    },
    en: {
      fixed: [
        "Web text channels: the top bar now keeps the title on the left and clusters action buttons on the right.",
        "Messages and images: long lines wrap inside their box and wide screenshots no longer get cropped.",
        "Username changes: updating your display name or handle now syncs live across chat, friends, groups, and servers.",
      ],
    },
  },
  {
    version: '2284',
    date: '2026-12-20',
    on: { better: ['web desktop', 'all'], fixed: ['all'] },
    fr: {
      better: [
        "Caméras en salon vocal : tu peux agrandir plusieurs caméras côte à côte en même temps, sur ordinateur comme sur le web.",
        "Grille vidéo en serveur : deux caméras actives occupent désormais la scène en grand format confortable dès le départ.",
      ],
      fixed: [
        "Agrandir une caméra ne masque plus le bouton pour agrandir la suivante dans la barre du bas.",
      ],
    },
    en: {
      better: [
        "Server voice cameras: you can now enlarge multiple cameras side by side at the same time on both desktop and web.",
        "Server video grid: two active cameras now fill the stage comfortably right away in grid view.",
      ],
      fixed: [
        "Enlarging one camera no longer hides the expand control for the next camera in the bottom bar.",
      ],
    },
  },
  {
    version: '2281',
    date: '2026-12-20',
    on: { better: ['desktop'], fixed: ['all', 'all'] },
    fr: {
      fixed: [
        "Jeux : les salons vocaux de partie affichent uniquement le nom du jeu, chez tes amis et partout dans l'app.",
        "Jeux en plein écran : la confirmation de changement de vocal s'affiche bien par dessus le jeu et se ferme au départ.",
      ],
      better: [
        "Liens directs vers un jeu : l'application de bureau s'ouvre directement sur le jeu demandé depuis le site.",
      ],
    },
    en: {
      fixed: [
        "Games: match voice rooms now show the game name alone everywhere, including friend presence and switch prompts.",
        "Fullscreen games: the voice switch confirmation now shows over fullscreen games and closes when you leave.",
      ],
      better: [
        "Direct game links: the desktop app now opens straight into the requested game from the website.",
      ],
    },
  },
  {
    version: '2279',
    date: '2026-12-20',
    fr: {
      new: [
        "Vocal et appels : compteur de durée en direct dans chaque salon actif, la barre vocale et le panneau de connexion.",
      ],
    },
    en: {
      new: [
        "Voice and calls: live duration timer in every active room, the voice dock, and connection details.",
      ],
    },
  },
  {
    version: '2275',
    date: '2026-12-20',
    on: { fixed: ['web linux'] },
    fr: {
      fixed: [
        "Linux : Regarder ensemble affiche la vidéo même quand le premier navigateur trouvé se ferme au lancement.",
      ],
    },
    en: {
      fixed: [
        "Linux: Watch Together now shows the video even when the first browser found closes right after starting.",
      ],
    },
  },
  {
    version: '2273',
    date: '2026-12-20',
    fr: {
      fixed: [
        "Messages : la liste des conversations à gauche défile à nouveau normalement.",
        "Streams : la barre reste dans chaque vignette et l'aperçu au survol s'ouvre à côté du pseudo.",
        "Messages privés : le menu d'édition s'affiche près de la bulle et les aperçus restent au dessus de la saisie.",
        "Jeux et vocal : le texte des récompenses reste cadré, l'invite Werewolf libère le chat et déplacer un membre marche.",
      ],
      better: [
        "Barres de défilement sombres et fines dans l'application et dans les jeux intégrés.",
      ],
    },
    en: {
      fixed: [
        "Messages: the conversation list on the left scrolls smoothly again.",
        "Streams: control bars stay inside each tile and hover previews open beside the streamer name so you can click them.",
        "Direct messages: edit actions appear right beside each bubble and chat heads stay cleanly above the input bar.",
        "Games and voice: reward labels stay inside their box, the Werewolf join bar clears chat, and dragging members works.",
      ],
      better: [
        "Slim, dark scrollbars across the app and inside embedded games.",
      ],
    },
  },
  {
    version: '2267',
    date: '2026-12-20',
    on: { better: ['all'], fixed: ['all', 'windows', 'all'] },
    fr: {
      fixed: [
        "Serveurs : limite de 5 serveurs par compte et raccourci direct dans le menu pour supprimer son serveur privé.",
        "Windows : un micro déconnecté ne crée plus de fausse erreur de format et évite les micros virtuels de secours.",
        "Partage d'écran : un flux bloqué en connexion se relance tout seul et propose un bouton Réessayer.",
      ],
      better: [
        "Transcription : traitement en parallèle, saut des silences et délais étendus pour un résultat bien plus rapide.",
      ],
    },
    en: {
      fixed: [
        "Servers: cap of 5 servers per account and a direct shortcut in the server menu to delete your private server.",
        "Windows: a briefly disconnected mic no longer raises a false format error or picks a virtual backup mic.",
        "Screen share: a stream stuck while connecting now recovers automatically and offers a Retry button.",
      ],
      better: [
        "Transcription: parallel chunk processing, silence skipping, and safer timeouts make transcripts much faster.",
      ],
    },
  },
  {
    version: '2264',
    date: '2026-12-20',
    fr: {
      new: [
        "Jeux : Out 4 Blood et les jeux du catalogue peuvent créer et rejoindre un salon vocal éphémère de partie.",
      ],
    },
    en: {
      new: [
        "Games: Out 4 Blood and catalog games can now create and join an ephemeral match voice room.",
      ],
    },
  },
  {
    version: '2263',
    date: '2026-12-20',
    on: { better: ['linux'], fixed: ['linux'] },
    fr: {
      better: [
        "Linux avec carte Nvidia : les écrans partagés et caméras s'affichent avec une image de retard en moins.",
      ],
      fixed: [
        "Linux avec carte Nvidia : regarder un écran partagé ne fait plus planter Rooftop.",
      ],
    },
    en: {
      better: [
        "Linux with an Nvidia card: shared screens and cameras show up one picture sooner.",
      ],
      fixed: [
        "Linux with an Nvidia card: watching a shared screen no longer crashes Rooftop.",
      ],
    },
  },
  {
    version: '2261',
    date: '2026-12-20',
    on: { new: ['all'], fixed: ['mac linux'] },
    fr: {
      new: [
        "Jeux : les réglages locaux des jeux (graphismes, son, touches) sont désormais sauvegardés durablement par machine.",
      ],
      fixed: [
        "Jeux sur Linux et macOS : fermer puis relancer un jeu rapidement conserve bien son profil local.",
      ],
    },
    en: {
      new: [
        "Games: local per machine game settings (graphics, audio, keybinds) are now persisted reliably by Rooftop.",
      ],
      fixed: [
        "Games on Linux and macOS: closing and reopening a game quickly now keeps its local profile intact.",
      ],
    },
  },
  {
    version: '2260',
    date: '2026-12-20',
    fr: {
      new: [
        "Votre agent IA peut désormais créer et configurer vos serveurs : catégories, salons texte, vocaux et rôles.",
        "Nouvelle permission Serveurs dans les réglages Agent IA, désactivée par défaut et révocable en un clic.",
      ],
      better: [
        "Les serveurs créés par un agent IA sont privés par défaut, et un agent ne peut jamais supprimer un serveur.",
      ],
    },
    en: {
      new: [
        "Your AI agent can now create and configure Rooftop servers: categories, text and voice channels, and roles.",
        "New Servers permission in AI Agent settings, off by default and revocable in one click.",
      ],
      better: [
        "Servers created by an AI agent stay private by default, and an agent can never delete a server.",
      ],
    },
  },
  {
    version: '2254',
    date: '2026-12-20',
    fr: {
      new: [
        "Bouton Wizz direct à côté de la Soundbox dans la barre vocale, avec notification instantanée pour le salon.",
        "Les propriétaires d'un serveur hébergé peuvent désormais le supprimer depuis les paramètres du serveur.",
      ],
      better: [
        "Les salons vocaux et les salons texte sont maintenant complètement séparés, sans chat intégré dans les vocaux.",
      ],
      fixed: [
        "Tous les salons texte d'un serveur s'affichent de nouveau dans la liste, et les boutons + restent toujours visibles.",
      ],
    },
    en: {
      new: [
        "Direct Wizz button right next to the Soundbox in the voice bar, with an instant alert for everyone in voice.",
        "Hosted server owners can now delete their server directly from Server Settings.",
      ],
      better: [
        "Voice channels and text channels are now completely separate, with no embedded text chat inside voice rooms.",
      ],
      fixed: [
        "Every text channel on a server is visible in the channel list again, and category + buttons stay visible.",
      ],
    },
  },
  {
    version: '2245',
    date: '2026-12-20',
    fr: {
      new: [
        "Les badges Out 4 Blood et Werewolf arrivent désormais dans des coffres à ouvrir dans Inventaire & Loots.",
      ],
      better: [
        "Ouvrir un coffre de jeu affiche la vraie animation du badge gagné et débloque son style de chat.",
        "L'onglet Jeux indique quand un coffre est prêt et mène directement à Inventaire & Loots.",
      ],
    },
    en: {
      new: [
        "Out 4 Blood and Werewolf badges now drop as crates to crack open in Loot & Inventory.",
      ],
      better: [
        "Opening a game crate reveals the matching animated badge and unlocks its chat style.",
        "The Games tab shows when a crate is waiting and jumps straight to Loot & Inventory.",
      ],
    },
  },
  {
    version: '2240',
    date: '2026-12-20',
    on: { better: ['all'], fixed: ['desktop'] },
    fr: {
      better: [
        "Sélecteur d'emojis : ajout du drapeau du Portugal.",
      ],
      fixed: [
        "Ordinateur : tous les drapeaux pays s'affichent maintenant en couleur (dont le Portugal) au lieu de deux lettres.",
      ],
    },
    en: {
      better: [
        "Emoji picker: added the Portugal flag.",
      ],
      fixed: [
        "Computer: all country flags now render in full color (including Portugal) instead of letter codes.",
      ],
    },
  },
  {
    version: '2238',
    date: '2026-12-20',
    on: { better: ['desktop'] },
    fr: {
      better: [
        "Ordinateur : Rooftop s'ouvre maintenant sur tes messages, comme sur le web et le téléphone.",
      ],
    },
    en: {
      better: [
        "Computer: Rooftop now opens on your messages, as on the web and the phone.",
      ],
    },
  },
  {
    version: '2236',
    date: '2026-12-20',
    on: { better: ['all', 'all'], fixed: ['desktop', 'web'] },
    fr: {
      better: [
        "Une seule interface partout : la barre des serveurs reste à gauche, même en se connectant. Fini les anciens onglets.",
        "Werewolf : la partie reste visible derrière la liste des amis à inviter.",
      ],
      fixed: [
        "Ordinateur : on peut de nouveau élargir le chat d'un salon en tirant son bord.",
        "Web : fermer les réglages ouverts depuis l'Accueil ramène sur l'Accueil.",
      ],
    },
    en: {
      better: [
        "One interface everywhere: the server bar on the left stays, even while connecting. The old tabs are gone.",
        "Werewolf: the game stays visible behind the list of friends to invite.",
      ],
      fixed: [
        "Computer: you can widen a room's chat again by dragging its edge.",
        "Web: closing the settings opened from Home brings you back to Home.",
      ],
    },
  },
  {
    version: '2232',
    date: '2026-12-20',
    fr: {
      new: [
        "Jeux : les jeux du catalogue peuvent désormais ouvrir l'overlay d'invitation d'amis en un clic.",
      ],
    },
    en: {
      new: [
        "Games: catalog games can now open the in-game friend invite overlay in one click.",
      ],
    },
  },
  {
    version: '2230',
    date: '2026-12-20',
    fr: {
      new: [
        "Nouveau badge Werewolf en pixel-art animé (Loup et Pleine Lune) + style d'écriture Werewolf à débloquer en jouant.",
      ],
    },
    en: {
      new: [
        "New animated pixel-art Werewolf badge (Wolf and Full Moon) + Werewolf chat style unlocked via achievements.",
      ],
    },
  },
  {
    version: '2222',
    date: '2026-12-20',
    on: { better: ['desktop', 'all'] },
    fr: {
      better: [
        "Jeux : utilise automatiquement le GPU dédié sur les ordinateurs portables compatibles (Windows, Linux et macOS).",
        "Jeux : appuyer brièvement sur Échap ne quitte plus le plein écran, il faut maintenir Échap 3 secondes pour sortir.",
      ],
    },
    en: {
      better: [
        "Games: automatically prefers the dedicated GPU on hybrid laptops across Windows, Linux, and macOS.",
        "Games: tapping Escape no longer drops fullscreen, hold Escape for 3 seconds to exit cleanly.",
      ],
    },
  },
  {
    version: '2219',
    date: '2026-12-20',
    on: { fixed: ['ios', 'linux', 'desktop', 'all'] },
    fr: {
      fixed: [
        "iOS : couper ou réactiver le micro, remettre le son et les appels de salon répondent de façon fiable.",
        "Linux : basculer la sortie audio vers des écouteurs ou un casque Bluetooth ne coupe plus le son.",
        "Bureau : l'application se reconnecte automatiquement au bon serveur après une mise à jour.",
        "Partage d'écran : le flux 1080p à 60 images par seconde reste fluide et plus net côté spectateur.",
      ],
    },
    en: {
      fixed: [
        "iOS: muting, unmuting, restoring sound, and voice channel calls now respond reliably.",
        "Linux: switching audio output to Bluetooth earbuds or headphones no longer goes silent.",
        "Desktop: the app now reconnects automatically to the right server after an update.",
        "Screen share: 1080p 60 fps streams now keep their full framerate and look sharper for viewers.",
      ],
    },
  },
  {
    version: '2189',
    date: '2026-12-20',
    on: { better: ['mac linux'], fixed: ['mac linux'] },
    fr: {
      fixed: [
        "Jeux : Werewolf se lance directement dans Rooftop sur Linux et macOS, avec ton pseudo et le vocal de proximité.",
      ],
      better: [
        "Jeux : les sauvegardes locales et réglages des jeux intégrés sont conservés entre deux lancements sur Linux et macOS.",
      ],
    },
    en: {
      fixed: [
        "Games: Werewolf now launches directly inside Rooftop on Linux and macOS, with your profile and proximity voice.",
      ],
      better: [
        "Games: local saves and settings for embedded games now persist across launches on Linux and macOS.",
      ],
    },
  },
  {
    version: '2184',
    date: '2026-12-20',
    fr: {
      better: [
        "Inventaire & Loots : les badges collector s'animent en couleur même avant déblocage pour mieux voir leur aperçu.",
        "Jeux : la carte Out 4 Blood affiche l'aperçu animé du badge à débloquer.",
      ],
    },
    en: {
      better: [
        "Loot & Inventory: collectible badges now spin in full color even before unlock so you can preview them live.",
        "Games: the Out 4 Blood card now previews the animated badge reward.",
      ],
    },
  },
  {
    version: '2183',
    date: '2026-12-19',
    on: { better: ['desktop'], fixed: ['desktop'] },
    fr: {
      fixed: [
        "Bureau : sur un serveur public où tu as seulement parlé, le menu dit « Retirer de la liste ».",
      ],
      better: [
        "Bureau : meilleurs noms pour les lecteurs d'écran sur plusieurs boutons et menus.",
      ],
    },
    en: {
      fixed: [
        "Desktop: on a public server you only talked in, the menu now says « Remove from list ».",
      ],
      better: [
        "Desktop: better screen reader names on several buttons and menus.",
      ],
    },
  },
  {
    version: '2166',
    date: '2026-12-19',
    fr: {
      fixed: [
        "Un lien de salon à clé reçu dans le chat ouvre bien le salon.",
      ],
    },
    en: {
      fixed: [
        "A link to a key room received in chat now opens the room.",
      ],
    },
  },
  {
    version: '2160',
    date: '2026-12-19',
    fr: {
      better: [
        "Nouveau badge Out 4 Blood en pixel-art animé (O4B et zombie) dans les membres, le profil et l'inventaire.",
      ],
    },
    en: {
      better: [
        "New animated pixel-art Out 4 Blood badge (O4B and zombie) in the member list, profile cards and inventory.",
      ],
    },
  },
  {
    version: '2157',
    date: '2026-12-19',
    on: { new: ['all', 'phones', 'all', 'all'] },
    fr: {
      new: [
        "Pendant un stream, le chat s'affiche par-dessus l'image, et tu peux écrire sans quitter le plein écran.",
        "Partage une capture ou un fichier depuis ton téléphone vers un salon, un ami ou un groupe.",
        "Envoyer à… : transfère un message vers un salon, un ami ou un groupe.",
        "Nouvel onglet Accès d'un salon : tout le monde, rôles choisis, ou salon à clé.",
      ],
    },
    en: {
      new: [
        "During a stream, chat shows over the picture and you can type without leaving fullscreen.",
        "Share a screenshot or file from your phone to a room, a friend or a group.",
        "Send to…: forward a message to a room, a friend or a group.",
        "New Access tab for rooms: everyone, chosen roles, or a key room.",
      ],
    },
  },
  {
    version: '2018',
    date: '2026-12-19',
    on: { better: ['all', 'all'], fixed: ['all', 'all', 'phones', 'phones', 'all', 'all', 'phones', 'phones', 'all', 'all', 'all', 'windows'] },
    fr: {
      fixed: [
        "Watch Together continue de jouer quand tu regardes un autre serveur en restant en vocal.",
        "Un serveur que tu viens de quitter ne te montre plus en vocal.",
        "Sur téléphone, glisser un message pour répondre marche du premier coup.",
        "Sur téléphone, le menu d'un appui long sur un message reste ouvert.",
        "La police choisie s'applique aussi aux messages en couleur.",
        "Messages : « En ligne » ne mélange plus les groupes, et les groupes s'affichent bien.",
        "Sur téléphone, la liste des salons d'un serveur prend tout l'écran.",
        "Sur téléphone, la colonne des serveurs ne recouvre plus l'Accueil.",
        "Modération d'un salon texte seul : plus d'erreur en double.",
        "Après une mise à jour, Rooftop se reconnecte bien à ton serveur.",
        "La fenêtre Partager montre bien les écrans et fenêtres proposés.",
        "Sur Windows, le bouton Réduire marche à chaque clic.",
      ],
      better: [
        "Cliquer sur un salon vocal ouvre directement son écran.",
        "Les amis hors ligne sont plus grisés.",
      ],
    },
    en: {
      fixed: [
        "Watch Together keeps playing while you look at another server and stay in voice.",
        "A server you just left no longer shows you in voice.",
        "On phones, swiping a message to reply works on the first try.",
        "On phones, the long-press menu on a message stays open.",
        "Your chosen font now applies to colored messages too.",
        "Messages: Online no longer mixes in groups, and group rows look right.",
        "On phones, a server's room list fills the screen.",
        "On phones, the server column no longer covers Home.",
        "Moderation of a text-only room: no more double error.",
        "After an update, Rooftop reconnects to your server.",
        "The Share window shows the screens and windows properly.",
        "On Windows, the Minimize button works on every click.",
      ],
      better: [
        "Clicking a voice room now opens its screen.",
        "Offline friends are more faded.",
      ],
    },
  },
  {
    version: '2009',
    date: '2026-12-19',
    on: { new: ['desktop', 'all'], better: ['all'], fixed: ['all', 'all'] },
    fr: {
      new: [
        "Sur ordinateur, tes messages privés s'ouvrent en petites fenêtres en bas à droite.",
        "Un nouveau serveur naît avec deux catégories : Salons texte et Salons vocaux.",
      ],
      better: [
        "Plus de limite de 3 salons, et le Modérateur peut gérer les salons sur les nouveaux serveurs.",
      ],
      fixed: [
        "Le chat d'un salon vocal reste à lui, même si un autre salon porte le même nom.",
        "La page Jeux ne recouvre plus la colonne : micro et retour restent accessibles.",
      ],
    },
    en: {
      new: [
        "On desktop, your DMs open as small windows in the bottom right corner.",
        "A new server starts with two categories: Text rooms and Voice rooms.",
      ],
      better: [
        "No more 3-room limit, and Moderators can manage rooms on new servers.",
      ],
      fixed: [
        "A voice room's chat stays its own, even when another room has the same name.",
        "The Games page no longer covers the sidebar: mic and Back stay reachable.",
      ],
    },
  },
  {
    version: '1956',
    date: '2026-12-19',
    fr: {
      new: [
        "Chaque serveur a sa fiche : bannière, logo, description, liens et règles.",
        "Les règles d'un serveur s'affichent une fois à l'arrivée.",
      ],
    },
    en: {
      new: [
        "Each server has its card: banner, logo, description, links and rules.",
        "A server's rules show once when you arrive.",
      ],
    },
  },
  {
    version: '1912',
    date: '2026-12-19',
    on: { new: ['all'], fixed: ['all', 'desktop'] },
    fr: {
      fixed: [
        "Les messages n'ont plus de cadre coloré autour d'eux, et les couleurs de style restent lisibles.",
        "Sur ordinateur, sélectionner quelques mots d'un message avec une liste ou une citation copie bien ces mots.",
      ],
      new: [
        "Un lien de partie Out 4 Blood collé dans le chat devient une carte : un clic sur Rejoindre et tu y es.",
      ],
    },
    en: {
      fixed: [
        "Messages no longer have a colored frame around them, and style colors stay readable.",
        "On desktop, selecting a few words of a message with a list or a quote copies just those words.",
      ],
      new: [
        "An Out 4 Blood party link pasted in the chat becomes a card: click Join and you are in the game.",
      ],
    },
  },
  {
    version: '1868',
    date: '2026-12-19',
    on: { fixed: ['all', 'all', 'phones'] },
    fr: {
      fixed: [
        "L'image d'un lien d'invitation reprend le style actuel de l'appli.",
        "Plus de bouton vide dans l'en-tête d'un salon.",
        "Sur téléphone, l'onglet Serveurs affiche bien les salons du serveur.",
      ],
    },
    en: {
      fixed: [
        "An invite link's picture now has the app's current look.",
        "No more empty button in a room's header.",
        "On phones, the Servers tab shows the server's rooms.",
      ],
    },
  },
  {
    version: '1844',
    date: '2026-12-19',
    on: { fixed: ['web'] },
    fr: {
      fixed: [
        "Sur le site, les panneaux du Lobby ne couvrent plus les messages d'un salon texte et « Masquer » marche.",
      ],
    },
    en: {
      fixed: [
        "On the website, the Lobby panels no longer cover a text channel's messages and « Hide » works.",
      ],
    },
  },
  {
    version: '1832',
    date: '2026-12-19',
    on: { fixed: ['mac'] },
    fr: {
      fixed: [
        "La version Mac de l'appli de bureau se construit de nouveau.",
      ],
    },
    en: {
      fixed: [
        'The Mac desktop app builds again.',
      ],
    },
  },
  {
    version: '1813',
    date: '2026-12-19',
    on: { fixed: ['phones', 'phones', 'web desktop', 'all', 'all', 'all', 'all'] },
    fr: {
      fixed: [
        'Les cartes de déploiement et les bots ne font plus sonner le téléphone à chaque message.',
        'Un message modifié ne refait jamais sonner le téléphone.',
        "La taille de police s'applique à tous les textes, sur le bureau et le site.",
        "Un lien Rooftop partagé montre un vrai aperçu, avec le nom et l'image du serveur.",
        "Un wizz en message privé affiche le pseudo de l'ami, plus « Rooftop ».",
        "Le zoom d'un document reste le même d'une page à l'autre.",
        "Dans un salon du serveur Rooftop, son créateur s'affiche « Créateur », pas « Propriétaire ».",
      ],
    },
    en: {
      fixed: [
        'Deploy cards and bots no longer ring your phone on every message.',
        'An edited message never rings your phone again.',
        'The font size setting applies to every text, on desktop and web.',
        "A shared Rooftop link shows a real preview, with the server's name and picture.",
        "A nudge in a private message shows your friend's name, not « Rooftop ».",
        'A document keeps its zoom from page to page.',
        'In a Rooftop server room, its maker reads « Creator », not « Owner ».',
      ],
    },
  },
  {
    version: '1756',
    date: '2026-12-19',
    on: { new: ['all'], better: ['all', 'windows'], fixed: ['all', 'all', 'phones'] },
    fr: {
      new: [
        'Surnoms locaux et notes privées disponibles sur tes amis depuis leur fiche et les messages privés.',
      ],
      better: [
        'L’icône Inventaire devient un coffre au trésor dans la barre latérale.',
        'Sur PC portable Windows, les jeux intégrés comme Out 4 Blood demandent désormais la carte graphique dédiée.',
      ],
      fixed: [
        'Les emojis placés en début de nom de salon restent visibles dans toute l’interface.',
        'Les gestionnaires créent des salons texte et vocaux permanents sans limite ni propriétaire personnel.',
        'Les webhooks restent silencieux par défaut sur mobile, tout en notifiant immédiatement les mentions.',
      ],
    },
    en: {
      new: [
        'Set local nicknames and private notes on friends directly from their profile and direct messages.',
      ],
      better: [
        'The Inventory icon in the sidebar is now a treasure chest.',
        'On Windows laptops, embedded games like Out 4 Blood now request the discrete high performance GPU.',
      ],
      fixed: [
        'Leading emojis in channel names no longer disappear in the sidebar or headers.',
        'Channel managers can create permanent text and voice channels with no room cap or personal owner.',
        'Automated webhook posts stay quiet on mobile by default while explicit mentions still alert immediately.',
      ],
    },
  },
  {
    version: '1729',
    date: '2026-12-19',
    on: { new: ['all', 'all'], better: ['web', 'phones'], fixed: ['all', 'phones', 'all'] },
    fr: {
      new: [
        'Le rattrapage sur l’accueil affiche un aperçu des photos envoyées dans tes salons.',
        'La barre des serveurs indique en direct les salons vocaux actifs sur chaque serveur.',
      ],
      better: [
        'La version web sur ordinateur adopte l’interface épurée de l’application bureau et une seule bio courte.',
        'L’onglet Serveurs sur mobile ouvre directement les salons du serveur actif avec un retour clair hors ligne.',
      ],
      fixed: [
        'Les messages non lus et mentions restent visibles sur les salons jamais ouverts, sans doublon de catégories.',
        'Sur mobile, les notifications ouvrent le bon salon, le bouton retour ferme les vues et les photos passent devant.',
        'Les emojis ajourés s’affichent proprement sans fond blanc.',
      ],
    },
    en: {
      new: [
        'Home catch up now shows inline previews of photos shared in your channels.',
        'The server rail shows live indicators when people are in voice on each server.',
      ],
      better: [
        'Desktop web now matches the clean desktop app layout with a single short bio in your profile.',
        'The mobile Servers tab opens directly into server channels and handles offline states cleanly.',
      ],
      fixed: [
        'Unread channels and mentions stay visible in unopened channels, and custom categories no longer duplicate headers.',
        'On mobile, notification taps open the right chat, Android back closes overlays, and photos float above tabs.',
        'Hollow emojis now render cleanly with transparent backgrounds.',
      ],
    },
  },
  {
    version: '1681',
    date: '2026-12-19',
    fr: {
      new: [
        'L’accueil affiche désormais un rattrapage unifié de tes salons texte et vocal actifs sur tous tes serveurs.',
      ],
      better: [
        'Filtre le rattrapage par serveur ou sur les messages non lus et ouvre chaque salon ou rejoins un vocal en un clic.',
        'L’accueil a été épuré en retirant les listes de salons redondantes au profit de tes amis et de tes discussions.',
      ],
    },
    en: {
      new: [
        'Home now shows a unified catch-up of active text and voice channels across all your servers.',
      ],
      better: [
        'Filter catch-up by server or unread messages, and jump into any channel or live voice room in one click.',
        'Home is cleaner with redundant room grids removed so your friends and active conversations stay front and center.',
      ],
    },
  },
  {
    version: '1667',
    date: '2026-12-19',
    on: { new: ['phones'], better: ['all', 'phones'], fixed: ['phones'] },
    fr: {
      new: [
        'Les salons vocaux et appels sur Android et iPhone utilisent désormais le mode appel natif du téléphone.',
      ],
      better: [
        'Le volume matériel, les contrôles sur écran verrouillé, AirPods et Bluetooth suivent maintenant la voix.',
        'La musique se met en pause pendant un appel vocal, et un appel téléphonique met le vocal en attente.',
      ],
      fixed: [
        'Le mode appel sur mobile ne reste plus actif quand vous parcourez simplement vos messages ou serveurs.',
      ],
    },
    en: {
      new: [
        'Voice rooms and calls on Android and iPhone now run through the phone native system call mode.',
      ],
      better: [
        'Hardware call volume, lock screen controls, AirPods, and Bluetooth headsets now control your voice call.',
        'Background music pauses during voice calls and incoming phone calls automatically put voice on hold.',
      ],
      fixed: [
        'Mobile call mode no longer stays active while you are only browsing chat or servers outside voice.',
      ],
    },
  },
  {
    version: '1647',
    date: '2026-12-19',
    on: { better: ['all', 'all', 'phones'], fixed: ['all'] },
    fr: {
      better: [
        'L’entrée et le changement de salon vocal sont plus rapides grâce au chargement parallèle du micro et de la voix.',
        'L’indicateur vocal affiche Connexion ou Reconnexion tant que le serveur vocal n’est pas réellement prêt.',
        'Les boutons micro et casque sur téléphone sont plus grands et répondent sur toute leur surface tactile.',
      ],
      fixed: [
        'Le bouton micro indique désormais clairement si le micro est coupé ou bloqué au lieu d’échouer en silence.',
      ],
    },
    en: {
      better: [
        'Joining and switching voice rooms is faster with microphone capture and voice transport starting in parallel.',
        'The voice status now shows Connecting or Reconnecting until the media connection is genuinely live.',
        'Voice dock buttons on phones are taller and respond across their entire touch surface.',
      ],
      fixed: [
        'The microphone button now reflects an unavailable mic honestly and surfaces a clear error instead of failing silently.',
      ],
    },
  },
  {
    version: '1646',
    date: '2026-12-19',
    on: { new: ['phones'], better: ['phones', 'phones'], fixed: ['all'] },
    fr: {
      new: [
        'Ajoute un bouton pour vérifier et relancer les mises à jour dans Paramètres sur Android et iPhone.',
      ],
      better: [
        'Les mises à jour mobiles prêtes s’appliquent seules à la réouverture quand tu n’es pas en appel.',
        'Le bandeau de mise à jour sur Android et iPhone reste sous la barre système avec des boutons plus larges.',
      ],
      fixed: [
        'Le texte des bulles de notification dans l’overlay en jeu n’est plus coupé en bas ni sur les côtés.',
      ],
    },
    en: {
      new: [
        'Adds a check and restart button for updates under Settings on Android and iPhone.',
      ],
      better: [
        'Ready mobile updates now apply automatically when returning to the app outside of a call.',
        'The mobile update banner on Android and iPhone sits below the system bar with larger touch targets.',
      ],
      fixed: [
        'Notification cards in the in game overlay no longer clip text along the bottom or side edges.',
      ],
    },
  },
  {
    version: '1638',
    date: '2026-12-19',
    fr: {
      new: [
        'Nouveau journal du serveur dans les paramètres du serveur pour suivre exclusions, bans, déplacements et réglages.',
      ],
      better: [
        'Les exclusions, bans et déplacements ne polluent plus le chat public et restent visibles dans le journal de modération.',
        'Les icônes texte (#) et vocal restent toujours affichées devant un salon qui a une image personnalisée.',
      ],
    },
    en: {
      new: [
        'New Server Audit Log in Server Settings to review kicks, bans, voice moves, and role or room changes.',
      ],
      better: [
        'Kicks, bans, and voice moves no longer clutter public room chat and are recorded in the moderation audit log.',
        'Text (#) and voice icons now stay visible alongside custom channel pictures in the sidebar and header.',
      ],
    },
  },
  {
    version: '1636',
    date: '2026-12-19',
    on: { new: ['mac linux', 'all', 'all', 'all', 'all'], better: ['all'] },
    fr: {
      title: 'Jeux intégrés sur Mac et Linux, plein écran et succès',
      new: [
        'Joue directement dans Rooftop sur Mac et Linux comme sur Windows, sans ouvrir de fenêtre navigateur.',
        'Passe tes jeux en vrai plein écran avec le bouton dédié, la touche F11 ou le bouton du jeu.',
        "Débloque les succès d'Out 4 Blood pour gagner le badge de profil O4B et le style d'écriture Out 4 Blood.",
        'Rejoins la partie en cours d’un ami en un clic depuis un lien partagé dans le chat.',
        'Personnalise un salon avec sa propre couleur de fond et une bannière en haut de la conversation.',
      ],
      better: [
        'Ta partie reste ouverte en arrière plan quand tu passes répondre dans tes salons ou messages privés.',
      ],
    },
    en: {
      title: 'Built in games on Mac and Linux, fullscreen and achievements',
      new: [
        'Play directly inside Rooftop on Mac and Linux just like on Windows, with no separate browser window.',
        'Switch games to true fullscreen with the stage button, F11, or the game’s own fullscreen button.',
        'Unlock Out 4 Blood achievements to earn the O4B profile badge and the Out 4 Blood writing style.',
        'Jump straight into a friend’s active game lobby from a link shared in chat.',
        'Customize any room with its own background tint and a header banner above the conversation.',
      ],
      better: [
        'Your active game stays running when you switch back to rooms or direct messages.',
      ],
    },
  },
  {
    version: '1625',
    date: '2026-12-19',
    on: { new: ['all', 'all', 'all'], better: ['all', 'all', 'all', 'all', 'all', 'all'], fixed: ['all', 'windows', 'all', 'all', 'all', 'all', 'all'] },
    fr: {
      title: 'Grand nettoyage retours communauté',
      new: [
        'Coupe toutes les notifications pour 15 min, 1 h, 2 h ou 8 h tout en restant visible En ligne.',
        "Survole un membre en direct dans la barre latérale pour voir un aperçu instantané de son partage d'écran.",
        "Colle une playlist ou un Mix YouTube dans Regarder ensemble pour charger jusqu'à 25 vidéos dans la file.",
      ],
      better: [
        "L'overlay en jeu est plus léger et lisible par défaut, avec un réglage d'opacité étendu dès 15 %.",
        "La taille des polices s'applique à tous les textes de l'application, dans le chat comme dans les menus.",
        "Survole une réaction pour voir qui l'a ajoutée, et clique un avatar pour écrire ou ajouter en ami.",
        "La visionneuse garde ton zoom d'une page à l'autre, défile à la molette ou aux flèches et se ferme au clic dehors.",
        'Organise salons, catégories et membres au glisser déposer, avec les groupes placés sous tes amis en ligne.',
        'Ton avatar apparaît dans tes messages privés et les liens partagés affichent maintenant un aperçu riche.',
      ],
      fixed: [
        'Regarder ensemble lit à nouveau les vidéos YouTube sans erreur, et tous les membres peuvent lancer Radio ou Vidéo.',
        "Sous Windows, Alt+Tab reste fluide pendant un partage d'écran et un partage s'arrête dès que la fenêtre se ferme.",
        'Le sélecteur de partage retrouve toutes tes fenêtres ouvertes, y compris Rooftop.',
        "Changer de salon vocal ne bloque plus un partage d'écran sur une reconnexion en boucle.",
        'Les grandes photos en message privé affichent leur miniature cliquable, et les longues adresses reviennent à la ligne.',
        "Coller un fichier copié joint le vrai fichier au lieu de son chemin, et la traduction reste discrète sous le message.",
        "Les badges non lus distinguent bien le vocal des groupes, et l'audio Windows récupère plus vite après une coupure.",
      ],
    },
    en: {
      title: 'Community feedback polish',
      new: [
        'Silence all notifications for 15 min, 1 h, 2 h, or 8 h while staying visible Online.',
        'Hover a live member in the sidebar to see an instant preview of their screen share.',
        'Paste a YouTube playlist or Mix link in Watch Together to queue up to 25 videos at once.',
      ],
      better: [
        'The in-game overlay is lighter and cleaner by default, with opacity adjustable down to 15%.',
        'Font scaling now applies across the entire app, from chat messages to sidebars and menus.',
        'Hover a reaction to see who added it, and click any avatar in chat to send a message or add a friend.',
        'The viewer keeps your zoom across document pages, pans with wheel or arrow keys, and closes on backdrop click.',
        'Drag and drop rooms, categories, and members more smoothly, with groups placed below online friends.',
        'Your avatar now appears in direct messages and shared links display a rich preview image.',
      ],
      fixed: [
        'Watch Together plays YouTube videos reliably again, and all signed-in members can start Radio or Watch.',
        'On Windows, Alt+Tab stays responsive while streaming and window sharing stops as soon as the app closes.',
        'The screen share picker now lists all open windows, including Rooftop itself.',
        'Switching voice rooms no longer leaves screen shares stuck in a reconnecting loop.',
        'Large photos in direct messages now show clickable thumbnails, and long links wrap cleanly inside bubbles.',
        'Pasting a copied file attaches the real file instead of its path, and message translations stay tucked below.',
        'Unread indicators clearly mark voice chat messages and groups, and Windows audio recovers faster from dropouts.',
      ],
    },
  },
  {
    version: '1614',
    date: '2026-12-19',
    on: { better: ['web desktop', 'all'] },
    fr: {
      better: [
        'Les membres avec le rôle Admin accèdent maintenant aux paramètres du serveur, salons et webhooks sur web et bureau.',
        'Un Admin peut modérer les Modérateurs sans jamais toucher au Propriétaire, au transfert ni à la suppression.',
      ],
    },
    en: {
      better: [
        'Members with the Admin role now see server settings, channel creation, and webhooks on both web and desktop.',
        'Admins can moderate Moderators while ownership transfer, server deletion, and the Owner stay protected.',
      ],
    },
  },
  {
    version: '1611',
    date: '2026-12-19',
    on: { fixed: ['desktop', 'all'] },
    fr: {
      fixed: [
        "Sur l'app de bureau aussi, parler au micro empêche le déplacement automatique en salon AFK.",
        'Le sujet tapé en créant un salon est maintenant enregistré.',
      ],
    },
    en: {
      fixed: [
        'On the desktop app too, talking into your mic keeps the AFK auto-move from moving you.',
        'The topic typed when creating a room is now saved.',
      ],
    },
  },
  {
    version: '1607',
    date: '2026-12-19',
    fr: {
      title: 'Coffres Collector et Inventaire de badges',
      new: [
        'Nouvel onglet Inventaire & Loots pour ouvrir tes coffres Rooftop en 3D et suivre ta progression en vocal.',
        "Collection de badges : débloque le badge animé Early Adopter '26 dans ton coffre, puis équipe-le ou masque-le.",
      ],
      fixed: [
        "Le déplacement automatique en salon AFK ne déplace plus une personne tant qu'elle parle au micro.",
      ],
    },
    en: {
      title: 'Collector Lootboxes and Badge Inventory',
      new: [
        'New Loot & Inventory tab to crack open your 3D Rooftop lootboxes and track live voice progress.',
        "Collectible badges: unbox the animated Early Adopter '26 badge from your crate and equip or hide it anytime.",
      ],
      fixed: [
        'AFK auto-move no longer moves members out of a voice room while they are actively speaking.',
      ],
    },
  },
  {
    version: '1566',
    date: '2026-12-19',
    fr: {
      better: [
        'La carte Out 4 Blood affiche désormais sa bannière 16:9 et son icône officielles (os et sang séché) dans Jeux.',
      ],
    },
    en: {
      better: [
        'The Out 4 Blood card now shows its official 16:9 banner and icon in the Games tab and game header bar.',
      ],
    },
  },
  {
    version: '1564',
    date: '2026-12-19',
    fr: {
      fixed: [
        "Changer d'onglet pour discuter ne réinitialise plus une partie en cours dans Jeux (un point vert signale la partie).",
      ],
    },
    en: {
      fixed: [
        'Switching tabs to chat no longer resets a running game in Games (a green dot marks the active session on the rail).',
      ],
    },
  },
  {
    version: '1555',
    date: '2026-12-18',
    fr: {
      better: [
        'Out 4 Blood se charge maintenant directement depuis o4b.io, sans passer par Wavedash ni connexion obligatoire.',
      ],
    },
    en: {
      better: [
        'Out 4 Blood now loads directly from o4b.io, skipping Wavedash so you can jump in as a guest with no login.',
      ],
    },
  },
  {
    version: '1549',
    date: '2026-12-18',
    on: { better: ['all', 'all'], fixed: ['all', 'desktop'] },
    fr: {
      better: [
        'Le panneau de la plateforme est renommé Staff pour ne plus le confondre avec le rôle Admin.',
        'Le changement de rôle serveur depuis Staff distingue désormais Membre, Modo, Admin et Propriétaire.',
      ],
      fixed: [
        "Les fondateurs s'affichent bien en Propriétaire sur le serveur Rooftop au lieu de Modérateur.",
        "Appli de bureau : les membres avec le rôle Admin peuvent désormais ouvrir l'éditeur de rôles.",
      ],
    },
    en: {
      better: [
        'Renamed the platform panel to Staff so it is no longer confused with the server Admin role.',
        'Changing a server role from Staff now cleanly separates Member, Mod, Admin, and Owner.',
      ],
      fixed: [
        'Platform owners now appear as Owner on the Rooftop server instead of Moderator.',
        'Desktop app: members with the Admin role can now open the server role editor.',
      ],
    },
  },
  {
    version: '1547',
    date: '2026-12-18',
    on: { new: ['web desktop', 'all'], better: ['all'] },
    fr: {
      new: [
        'Onglet Jeux sous Messages avec Out 4 Blood (intégré sur Windows et web Chromium, fenêtre dédiée ailleurs).',
        "Transférer la propriété d'un serveur à un autre membre depuis son menu, avec confirmation.",
      ],
      better: [
        "Les liens d'invitation affichent l'icône du serveur et les membres en ligne, en vocal et au total.",
      ],
    },
    en: {
      new: [
        'Games tab below Messages with Out 4 Blood (inline on Windows and Chromium web, dedicated window elsewhere).',
        'Transfer server ownership to another member from their menu, with confirmation.',
      ],
      better: [
        'Invite links now show the server icon along with online, voice, and total member counts.',
      ],
    },
  },
  {
    version: '1540',
    date: '2026-12-18',
    on: { fixed: ['all', 'desktop'] },
    fr: {
      fixed: [
        "Partage d'écran : bascule automatique en encodage logiciel si l'encodeur matériel n'envoie aucune image.",
        "Appli de bureau : évite les mélanges d'événements lors d'un changement rapide de serveur.",
      ],
    },
    en: {
      fixed: [
        'Screen share: automatically switches to software encoding if the hardware encoder sends no video frames.',
        'Desktop app: prevents stale network events from mixing in when switching servers quickly.',
      ],
    },
  },
  {
    version: '1536',
    date: '2026-12-18',
    on: { fixed: ['all', 'desktop'] },
    fr: {
      fixed: [
        "Les groupes n'affichent plus leur nombre de membres comme des messages non lus.",
        'Appli de bureau : un salon vocal avec des messages non lus ressort dans la liste, en gras.',
      ],
    },
    en: {
      fixed: [
        'Groups no longer show their member count as unread messages.',
        'Desktop app: a voice room with unread messages stands out in the list, in bold.',
      ],
    },
  },
  {
    version: '1535',
    date: '2026-12-18',
    on: { new: ['all', 'all'], better: ['all'], fixed: ['all', 'all', 'desktop', 'all'] },
    fr: {
      new: [
        'Tape # dans le chat pour choisir un salon à mentionner et cliquer dessus, y compris dans les listes et citations.',
        'Marque un serveur ou une catégorie comme lu au clic droit, et passe au salon non lu avec Alt+Maj+Haut ou Bas.',
      ],
      better: [
        'Les salons non lus s’affichent en gras avec barre latérale blanche et restent marqués non lus en remontant.',
      ],
      fixed: [
        'Le badge de la cloche correspond exactement à la boîte de réception et ouvre directement l’onglet concerné.',
        'Les archives ZIP contenant des images vectorielles saines ne sont plus bloquées à l’envoi.',
        'Tous les emojis du sélecteur s’affichent correctement sur ordinateur, sans carré manquant.',
        'Les liens raccourcis ne coupent plus les emojis et les liens YouTube avec minutage gèrent les espaces.',
      ],
    },
    en: {
      new: [
        'Type # in chat to pick a channel mention and jump to it, including inside bullet lists and quotes.',
        'Right click a server or category to mark it read, and jump between unread channels with Alt+Shift+Up or Down.',
      ],
      better: [
        'Unread text channels now show in bold with a left bar and stay unread while you are scrolled up.',
      ],
      fixed: [
        'The notification bell badge now matches the inbox rows and opens straight to the tab with unread items.',
        'ZIP archives containing clean vector images are no longer blocked when uploading.',
        'All picker emojis now display properly in the desktop app with no missing glyphs.',
        'Shortened links no longer split emojis, and YouTube timestamp links handle surrounding spaces.',
      ],
    },
  },
  {
    version: '1524',
    date: '2026-12-18',
    fr: {
      new: [
        'Barre de recherche instantanée dans les emojis (FR et EN) avec plus de 330 emojis classés par catégories.',
        'La recherche de GIF se met à jour en direct pendant que tu tapes, sans devoir appuyer sur Entrée.',
        'L’image personnalisée d’un salon s’affiche désormais dans la barre latérale et en haut du salon.',
        'Option explicite Écriture réservée aux modos (lecture seule) dans la modération des salons.',
      ],
      fixed: [
        'Les salons texte n’affichent plus les réglages micro ou vocal dans leurs paramètres de modération.',
        'Enregistrer une image de salon ne renvoie plus d’erreur serveur pour les propriétaires et modérateurs.',
        'Les salons en mode Vocal calme ne déplacent plus les membres en AFK automatiquement.',
        'Les arrivées et départs vocaux ne polluent plus le fil de chat, et l’alignement des réglages vidéo est corrigé.',
      ],
    },
    en: {
      new: [
        'Instant emoji search bar (FR and EN) with over 330 categorized emojis plus custom server emoji filtering.',
        'GIF search now updates live as you type without needing to press Enter or click Search.',
        'Custom channel pictures now appear directly in the left sidebar and in the channel header.',
        'Explicit Mods only posting (read only) toggle added in channel moderation settings.',
      ],
      fixed: [
        'Text channels no longer show microphone or voice controls in their moderation settings.',
        'Saving a custom channel image no longer fails for server owners and moderators.',
        'Quiet voice channels no longer auto move listeners to the AFK channel.',
        'Voice join and leave lines no longer flood room chat, and video settings alignment is fixed.',
      ],
    },
  },
  {
    version: '1515',
    date: '2026-12-18',
    fr: {
      new: [
        'Filtre directement le fil d’actualité par serveur depuis l’accueil sans changer de page.',
        'Un lien Traduire apparaît automatiquement sous les messages reçus dans une langue étrangère.',
        'Définis un salon vocal comme salon AFK directement depuis ses propres réglages.',
      ],
      better: [
        'La barre de contrôle de Regarder ensemble passe sous la vidéo, comme sur YouTube ou Twitch.',
        'Modifier est désormais tout en haut du clic droit sur tes messages, et le nom du salon tout en haut des réglages.',
        'Les groupes apparaissent directement dans tes messages récents et les pseudos en MP sont plus lisibles.',
        'Cliquer sur un ami en ligne sur l’accueil lance désormais un appel privé direct plutôt qu’un salon serveur.',
      ],
    },
    en: {
      new: [
        'Filter the Home feed by server directly from the top of the feed without leaving Home.',
        'An inline Translate link now appears beneath received messages written in a foreign language.',
        'Toggle any voice channel as the server AFK channel directly inside its own channel settings.',
      ],
      better: [
        'The Watch Together control bar now sits below the video player, matching YouTube and Twitch.',
        'Edit is now at the top of your message menu, and channel name is at the top of channel settings.',
        'Group DMs now appear directly in Recent Messages, and direct message display names are larger.',
        'Clicking an online friend on Home now starts a direct private call instead of creating a server room.',
      ],
    },
  },
  {
    version: '1508',
    date: '2026-12-18',
    on: { new: ['all', 'all'], fixed: ['windows'] },
    fr: {
      new: [
        'Sélectionne et copie du texte sur plusieurs messages d’affilée dans les salons, fils et messages privés.',
        'Coller du texte enrichi conserve le gras, l’italique, les listes à puces, les liens et les sauts de paragraphe.',
      ],
      fixed: [
        'Les mises en veille d’écran HDMI hors appel sur Windows ne déclenchent plus de fausses alertes audio.',
      ],
    },
    en: {
      new: [
        'Select and copy text across multiple consecutive messages in rooms, threads, and direct messages.',
        'Pasting rich text now preserves bold, italic, bullet and numbered lists, links, and paragraph spacing.',
      ],
      fixed: [
        'HDMI monitor sleep outside calls on Windows no longer triggers false audio incident reports.',
      ],
    },
  },
  {
    version: '1501',
    date: '2026-12-18',
    fr: {
      better: [
        'Bascule en un clic entre Radio et YouTube ou Twitch depuis le même tiroir, sans devoir couper la source en cours.',
        'Le sélecteur emoji et GIF s’ouvre en panneau flottant près du champ de texte avec chargement instantané du cache.',
        'Réactive un salon muet ou en pause en un clic, et supprime un salon directement depuis son menu clic droit.',
        'La barre latérale gauche est légèrement élargie pour laisser plus de place à ton pseudo et ton humeur.',
      ],
      fixed: [
        'La Radio et le mode Regarder ensemble restent actifs quand tu parcours un autre serveur tout en restant en vocal.',
        'Écrire une très longue ligne ou plusieurs lignes dans le chat ne fait plus sauter le champ de saisie.',
        'Les réglages d’un salon AFK expliquent désormais clairement son fonctionnement sans bloquer l’enregistrement.',
      ],
    },
    en: {
      better: [
        'Switch between Radio and YouTube or Twitch in one click from the same drawer without stopping playback first.',
        'The emoji and GIF picker now opens as a floating popover near the composer with instant cached loading.',
        'Unmute a muted or snoozed channel in one click, and delete a channel directly from its right click menu.',
        'The left sidebar is slightly wider so your display name and mood have more breathing room in the dock.',
      ],
      fixed: [
        'Radio and Watch Together stay active when you browse another server while remaining seated in voice.',
        'Typing a very long unbroken line or multiple lines in chat no longer causes the composer to jump.',
        'AFK voice channel settings now clearly explain how AFK works without failing to save.',
      ],
    },
  },
  {
    version: '1486',
    date: '2026-12-18',
    on: { new: ['phones', 'phones', 'phones'], better: ['phones', 'phones'], fixed: ['ios', 'phones'] },
    fr: {
      new: [
        'Onglet Serveurs sur mobile avec rail des serveurs, catégories repliables, recherche en salon et tiroir des membres.',
        'Gestes mobiles ajoutés : glisser sur un message pour répondre, basculer Vocal et Chat, et maintenir pour vocal.',
        'Sélecteur haut parleur, écouteur ou Bluetooth dans le dock vocal mobile, plus Soundbox et infos de connexion.',
      ],
      better: [
        'Chat affiché sous ou à côté d’un direct sur mobile, avec plein écran iPhone et mini lecteur déplaçable.',
        'Picker emoji et GIF en tiroir bas tactile, cibles agrandies, clavier fluide et pastille sur l’icône mobile.',
      ],
      fixed: [
        'Les réglages de volume par personne, par direct et sur la Radio fonctionnent désormais de 0 à 100 % sur iOS.',
        'La barre basse mobile ne recouvre plus les modales, visionneuses ou appels, et le bouton Retour les ferme.',
      ],
    },
    en: {
      new: [
        'Mobile Servers tab with server rail, collapsible categories, in channel message search, and members drawer.',
        'Mobile gestures added: swipe a message to reply, swipe between Voice and Chat, and hold to record voice notes.',
        'Speaker, earpiece, or Bluetooth audio route toggle in the mobile voice dock, plus Soundbox and connection info.',
      ],
      better: [
        'Chat now opens beside or below live streams on mobile, with iPhone fullscreen fallback and draggable PiP.',
        'Emoji and GIF picker opens as a mobile bottom sheet with larger touch targets, smooth keyboard, and app badges.',
      ],
      fixed: [
        'Per person, stream, and Radio volume controls from 0 to 100% now work cleanly on iOS.',
        'The mobile bottom bar no longer covers modals, viewers, or incoming calls, and Android back closes them.',
      ],
    },
  },
  {
    version: '1477',
    date: '2026-12-18',
    fr: {
      new: [
        'Groupes de messages privés réactivés jusqu’à 10 amis avec nom, icône, ajout ou retrait et transfert de gestion.',
        'Recherche plein texte dans tes messages privés, messages épinglés, marquer comme non lu et amis ou serveurs communs.',
        'Épingler, fermer ou couper les notifs d’un message privé, plus section Bloqués avec déblocage en un clic.',
        'Statut Invisible persistant, humeur avec emoji et expiration, et boîte Demandes de messages privés.',
      ],
      better: [
        'Les appels privés affichent leur durée ou l’état appel manqué avec rappel rapide, et respectent le mode occupé.',
      ],
    },
    en: {
      new: [
        'Group direct messages are back for up to 10 friends with custom name, icon, member controls, and owner transfer.',
        'Full text search in direct messages, pinned DM messages, mark as unread, plus mutual friends and mutual servers.',
        'Pin, close, or mute individual direct message threads, plus a synced Blocked list with one click unblock.',
        'Persistent Invisible status, custom mood emoji with expiry timer, and a Message Requests inbox with privacy controls.',
      ],
      better: [
        'Private calls now show call duration or missed call status with quick call back, and respect Do Not Disturb.',
      ],
    },
  },
  {
    version: '1465',
    date: '2026-12-18',
    fr: {
      better: [
        'Bouton Chat bien visible dans le salon et sur la barre du direct pour ouvrir le chat même en plein écran.',
      ],
      fixed: [
        'Quand un modérateur coupe puis rétablit ton micro, ton état vocal se synchronise proprement sans contournement.',
      ],
    },
    en: {
      better: [
        'Clear Chat toggle button in the room header and live stream toolbar so you can chat even in fullscreen.',
      ],
      fixed: [
        'Moderator mute and unmute now stay strictly enforced and cleanly restore your mic state when lifted.',
      ],
    },
  },
  {
    version: '1460',
    date: '2026-12-18',
    fr: {
      title: 'Reconnexions silencieuses et clic droit sur les membres',
      fixed: [
        'Plus de salves d’alertes « Vient de se connecter » après une brève coupure ou un redémarrage du serveur.',
        'Le clic droit ouvre désormais le menu d’actions sur la liste des membres à droite et les pastilles d’auditeurs.',
      ],
    },
    en: {
      title: 'Silent reconnects and member list right click',
      fixed: [
        'Brief drops and server restarts no longer trigger bursts of “Just came online” alerts.',
        'Right clicking now opens the member action menu in the right member list and on listener chips.',
      ],
    },
  },
  {
    version: '1455',
    date: '2026-12-18',
    on: { new: ['all', 'all', 'all'], better: ['all'], fixed: ['desktop'] },
    fr: {
      title: 'Rôles unifiés, lecteur PDF intégré et liens unifiés',
      new: [
        'Rôles et permissions unifiés avec couleurs calibrées sur fond noir, badges et membres regroupés par rang.',
        'Préréglages d’accès rapides par salon (ouvert, annonces, privé, calme) et exceptions par rôle ou membre.',
        'Lecteur PDF intégré en plein écran pour ouvrir vos fichiers directement depuis le chat ou les messages privés.',
      ],
      better: [
        'Les liens de serveurs ouvrent désormais l’application moderne avec une page d’expiration dédiée.',
      ],
      fixed: [
        'Découpe propre et lissée des coins arrondis dans les panneaux et listes défilantes de l’application bureau.',
      ],
    },
    en: {
      title: 'Unified roles, built-in PDF viewer, and unified links',
      new: [
        'Unified roles and permissions with dark-mode calibrated colors, badges, and members grouped by rank.',
        'Quick channel access presets (open, announcements, private, calm) and per-role or member overrides.',
        'Built-in fullscreen PDF viewer to open files directly from server channels and direct messages.',
      ],
      better: [
        'Hosted server links now open the modern unified app directly, with a dedicated expiry page for closed rooms.',
      ],
      fixed: [
        'Crisp antialiased rounded-corner clipping on scrolled panels and lists across the desktop app.',
      ],
    },
  },
  {
    version: '1439',
    date: '2026-12-18',
    fr: {
      title: 'Barre épurée et changement de serveur instantané',
      new: [
        'Badge LIVE visible directement dans la colonne vocale quand un membre partage son écran.',
        'Salons vocaux temporaires isolés pour inviter des proches sans compte.',
      ],
      better: [
        'Barre du haut plus fine et épurée : recherche centrée, Guide et Admin déplacés dans le menu profil.',
        'Changement de serveur quasi instantané grâce à la mise en mémoire des serveurs récents.',
      ],
      fixed: [
        'Bordures continues autour du cadre principal et coins arrondis propres sur le bloc profil flottant.',
      ],
    },
    en: {
      title: 'Cleaner top bar and instant server switching',
      new: [
        'LIVE badge shown directly in the voice sidebar when a member shares their screen.',
        'Isolated temporary voice rooms to invite friends without an account.',
      ],
      better: [
        'Slimmer, cleaner top bar with centered search; Guide and Admin moved into the profile menu.',
        'Near-instant server switching using an in-memory snapshot of recently visited servers.',
      ],
      fixed: [
        'Continuous borders around the main frame and clean rounded corners on the floating profile dock.',
      ],
    },
  },
  {
    version: '1430',
    date: '2026-12-18',
    on: { new: ['web desktop'], fixed: ['all'] },
    fr: {
      title: 'Confirmation vocale et rechargement du chat',
      new: [
        'Demande de confirmation avant de changer de salon vocal pendant un appel (bureau et navigateur).',
      ],
      fixed: [
        'Le chat vocal ne reste plus bloqué sur le chargement après un passage sur un autre serveur en appel.',
      ],
    },
    en: {
      title: 'Voice switch confirmation and chat reload',
      new: [
        'Confirmation prompt before switching to another voice channel during a call (desktop and web).',
      ],
      fixed: [
        'The voice channel chat no longer stays stuck loading after visiting another server during a call.',
      ],
    },
  },
  {
    version: '1426',
    date: '2026-12-17',
    on: { new: ['all', 'all', 'all'], better: ['all', 'windows'], fixed: ['all', 'all'] },
    fr: {
      title: 'Mises à jour au démarrage en un seul redémarrage',
      new: [
        'Vérification et installation automatiques au lancement avec barre de progression et option Plus tard.',
        'Bouton discret en haut à droite dès qu’une mise à jour est prête, en cours ou en échec.',
        'Récapitulatif regroupé dans Quoi de neuf quand tu sautes plusieurs versions d’un coup.',
      ],
      better: [
        'Contrôle anti-cache avant chaque redémarrage et en fin d’appel pour passer directement à la dernière version.',
        'Marge de reprise doublée pour l’installeur Windows pendant l’analyse antivirus.',
      ],
      fixed: [
        'La barre du bas n’affiche plus À jour avant qu’une première vérification ait réussi.',
        'Les clics répétés sur une mise à jour différée ou prête ne téléchargent plus une ancienne version.',
      ],
    },
    en: {
      title: 'Startup updates in a single restart',
      new: [
        'Automatic check and install on launch with a progress bar and a Skip for now option.',
        'Compact top-right button whenever an update is ready, downloading, deferred, or failed.',
        'Packed summary inside What’s new when jumping across multiple releases at once.',
      ],
      better: [
        'Fresh no-cache check before restarting and after voice calls to jump straight to the latest build.',
        'Doubled Windows installer retry window during real-time antivirus scans.',
      ],
      fixed: [
        'The bottom bar no longer shows Up to date before the first check succeeds.',
        'Clicking a deferred or staged update no longer installs an older release.',
      ],
    },
  },
  {
    version: '1417',
    date: '2026-12-17',
    on: { new: ['all'], fixed: ['web'] },
    fr: {
      new: [
        'Les arrivées, départs, déplacements, expulsions et bannissements apparaissent discrètement dans le chat du salon.',
      ],
      fixed: [
        'Sur navigateur, tu peux désormais ouvrir et fermer chaque partage d’écran à la demande sans qu’il se rouvre au retour.',
      ],
    },
    en: {
      new: [
        'Voice joins, leaves, moves, kicks, and bans now appear as discreet system lines inside the room chat.',
      ],
      fixed: [
        'On the web browser, you can now open and close each screen share on demand without streams reopening on rejoin.',
      ],
    },
  },
  {
    version: '1413',
    date: '2026-12-17',
    fr: {
      new: [
        'Glisser déposer sur la barre des serveurs à gauche pour réorganiser tes serveurs dans ton ordre préféré.',
        'Mode Streamer avec détection automatique OBS, bandeau discret, masquage des infos sensibles et sons coupés.',
        'Consentement vocal pour les clips dans tes paramètres et raccourci clavier global pour capturer un clip instantané.',
        'Mini lecteur vidéo flottant intégré quand tu quittes un salon en direct et option pour masquer les gens sans caméra.',
        'Flou d’arrière plan caméra gratuit, aperçu caméra rapide dans la barre vocale et raccourci global pour l’overlay.',
      ],
      better: [
        'Fenêtre détachée du direct enrichie avec barre auto masquée, mode toujours au premier plan et curseur de volume.',
        'Notifications de messages affichées dans l’overlay en jeu quand tu reçois un message ou une mention.',
        'Encodage vidéo matériel H.264 par défaut pour éviter les écrans noirs et options dédiées dans les paramètres.',
      ],
      fixed: [
        'Les diagnostics audio d’un retour incluent désormais la sortie audio active, sa fréquence et son nombre de canaux.',
      ],
    },
    en: {
      new: [
        'Drag and drop server icons in the left rail to reorder your servers however you want.',
        'Streamer Mode with automatic OBS detection, discreet top banner, masked sensitive info, and muted alert sounds.',
        'Clips voice consent toggle in settings and a global hotkey to save an instant clip anytime.',
        'Floating in app mini video player when browsing away from a live stage plus a toggle to hide non video participants.',
        'Free camera background blur, quick live camera preview in the voice dock, and a global hotkey to toggle the overlay.',
      ],
      better: [
        'Popout stream window upgraded with auto hiding toolbar, Always on Top toggle, and inline volume slider.',
        'Incoming chat messages and mentions now appear as transient pills inside the in game overlay.',
        'Hardware H.264 video encoding is now the safe default with dedicated hardware and AV1 toggles in settings.',
      ],
      fixed: [
        'Feedback audio diagnostics now include the active output device, sample rate, and channel count.',
      ],
    },
  },
  {
    version: '1398',
    date: '2026-12-17',
    fr: {
      new: [
        'Barre utilisateur permanente en bas à gauche avec profil, micro, casque, paramètres et carte vocale.',
        'Fenêtre Infos de connexion cliquable affichant ping, perte de paquets, jitter, codecs et débit.',
        'Modération vocale enrichie avec sourdine serveur, limite de participants, débit audio et statut vocal.',
        'Délai de relâchement PTT réglable, raccourci Push to Mute et salon AFK avec déplacement automatique.',
        'Favoris Soundbox et son d’entrée personnalisé à ton arrivée dans un salon vocal.',
      ],
      fixed: [
        'Un salon privé créé sur un serveur personnel est désormais immédiatement accessible à son créateur et aux admins.',
        'La barre Radio et Watch précise la prise en charge YouTube et Twitch et autorise le staff du Lobby.',
      ],
    },
    en: {
      new: [
        'Permanent bottom left user bar with profile, mic, headset, settings, and stacked voice card.',
        'Clickable Connection Info popover showing live ping, packet loss, jitter, codecs, and bitrate.',
        'Upgraded voice controls with server deafen, user limit, audio bitrate selector, and voice channel status.',
        'Configurable PTT release delay, Push to Mute hotkey, and server AFK channel with auto move.',
        'Soundbox favorites and customizable personal entrance sound when joining voice.',
      ],
      fixed: [
        'Private channels created on a personal server are now immediately accessible to their creator and admins.',
        'The Radio and Watch URL bar clarifies YouTube and Twitch support and allows hub staff in Lobby.',
      ],
    },
  },
  {
    version: '1382',
    date: '2026-12-17',
    fr: {
      new: [
        'Catégories de salons repliables avec glisser déposer et duplication de salon en un clic.',
        'Fils de discussion sous n’importe quel message dans un panneau latéral dédié.',
        'Sondages natifs en temps réel dans les salons avec barres de progression et choix multiples.',
        'Emojis personnalisés par serveur et autocomplétion par raccourci dans la barre de saisie.',
        'Messages vocaux asynchrones avec vitesse de lecture 1x, 1,5x et 2x.',
        'Boîte de réception unifiée (Non lus, Mentions, Favoris) et raccourcis Alt+Flèches et Maj+Échap.',
      ],
      better: [
        'Vocabulaire harmonisé partout dans l’application autour du terme Serveur.',
      ],
    },
    en: {
      new: [
        'Collapsible channel categories with drag and drop plus one click channel cloning.',
        'Discussion threads under any message in a dedicated side panel.',
        'Native real time polls in server channels with progress bars and multiple choice support.',
        'Custom server emojis and shortcode autocomplete right inside the message composer.',
        'Async voice messages with 1x, 1.5x, and 2x playback speed.',
        'Unified Inbox (Unread, Mentions, Bookmarks) plus Alt+Arrows and Shift+Esc shortcuts.',
      ],
      better: [
        'Consistent Server wording across the entire desktop, web, and mobile interface.',
      ],
    },
  },
  {
    version: '1369',
    date: '2026-12-17',
    on: { new: ['web desktop'], fixed: ['web'] },
    fr: {
      new: [
        "Écran d'arrivée au premier lancement : rejoindre un serveur, créer le tien ou ouvrir un serveur auto hébergé.",
      ],
      fixed: [
        'Ouvrir le Lobby depuis un autre serveur sur Web ramène maintenant directement dans le Lobby principal.',
      ],
    },
    en: {
      new: [
        'First launch choice on Web and desktop: join a server, create your own, or open a self hosted server.',
      ],
      fixed: [
        'Opening the Lobby from another server on Web now returns directly to the main Lobby.',
      ],
    },
  },
  {
    version: '1365',
    date: '2026-12-17',
    on: { new: ['all', 'all', 'desktop', 'all', 'all', 'all'], better: ['desktop', 'all', 'all'], fixed: ['all', 'all', 'all'] },
    fr: {
      new: [
        'Réorganise les salons texte et vocaux par glisser déposer dans la barre latérale.',
        'Markdown enrichi avec titres, listes, souligné, citations et blocs de code colorés avec bouton Copier.',
        'Lecture vidéo directement dans le fil sur l’application bureau.',
        'Marque un message comme non lu et transfère un message vers un autre salon ou DM.',
        'Spoiler et texte alternatif sur les fichiers, horodatages dynamiques, liens salons et messages silencieux.',
        'Recherche enrichie avec filtres mentions, épinglés, vidéo, audio, tri chronologique et autocomplétion.',
      ],
      better: [
        'Brouillons mémorisés par salon et copie d’image directe dans le presse papiers.',
        'Interface simplifiée sans profils secondaires ni bot de modération automatique.',
        'Jusqu’à 10 fichiers par message au lieu de 4.',
      ],
      fixed: [
        'Les salons texte autonomes gèrent désormais les épingles, le sujet persistant, le mode lent et les réglages.',
        'La barre vocale du haut ne saute plus en passant entre Accueil, Messages et un serveur.',
        'Le texte indicatif de la barre de saisie reste stable sur une ligne quand le curseur clignote.',
      ],
    },
    en: {
      new: [
        'Reorder text and voice channels with drag and drop in the sidebar.',
        'Rich Markdown with headings, lists, underline, multiline quotes, and highlighted code blocks with a Copy button.',
        'Inline video playback right inside chat on the desktop app.',
        'Mark any message as unread and forward messages to another channel or DM.',
        'Attachment spoilers and alt text, dynamic timestamps, clickable channel links, and silent messages.',
        'Upgraded search with mentions, pinned, video, and audio filters, sort order, and autocomplete.',
      ],
      better: [
        'Per channel saved drafts and direct image copying to the clipboard on desktop.',
        'Cleaner interface with secondary profile switching and the automatic moderation bot removed.',
        'Up to 10 attachments per message instead of 4.',
      ],
      fixed: [
        'Standalone text channels now support pins, persistent topics, slow mode, and full channel settings.',
        'The top voice bar no longer jumps when switching between Home, Messages, and a server.',
        'The composer placeholder stays steady on one line without shifting as the cursor blinks.',
      ],
    },
  },
  {
    version: '1350',
    date: '2026-12-17',
    fr: {
      fixed: [
        'Le bouton Lobby et les salons texte ouverts au retour sur un espace répondent dès le premier clic.',
        'Le texte indicatif de la barre de saisie du Lobby ne se tronque plus et ne clignote plus.',
      ],
    },
    en: {
      fixed: [
        'Opening Lobby or returning to a text channel across spaces now responds on the first click.',
        'The Lobby message box placeholder stays on one clean line without clipping or flickering.',
      ],
    },
  },
  {
    version: '1348',
    date: '2026-12-17',
    fr: {
      better: [
        'Reconnexion vocale plus rapide après une coupure réseau ou un changement de salon.',
        'Nivellement automatique du volume des voix entrantes et de tous les sons de la soundbox.',
      ],
      fixed: [
        'Le micro et les sons du salon sont coupés dès le lancement de la dictée de feedback.',
        'Support Rooftop affiche maintenant son logo officiel dans toutes ses bulles de messages.',
      ],
    },
    en: {
      better: [
        'Faster voice reconnection after a network drop or room switch.',
        'Automatic loudness leveling for incoming voices and all soundbox clips.',
      ],
      fixed: [
        'Room mic and incoming sounds are now muted right as voice feedback dictation starts.',
        'Support Rooftop now shows its official logo in every message bubble.',
      ],
    },
  },
  {
    version: '1346',
    date: '2026-12-17',
    on: { better: ['windows', 'all', 'windows mac'], fixed: ['all', 'all', 'all'] },
    fr: {
      better: [
        "Les notifications système affichent l'avatar de l'expéditeur et se remplacent par discussion sur Windows.",
        "Lire un salon ou un message privé efface automatiquement ses notifications déjà présentes dans le système.",
        "La barre des tâches Windows clignote et le dock macOS rebondit quand un message privé, mention ou appel arrive.",
      ],
      fixed: [
        "Les alertes d'amis en ligne ou en vocal sont désactivées par défaut (réglage séparé des demandes d'amis).",
        'Les wizz passent en priorité normale (sans percer Ne Pas Déranger) et les arrivées en vocal ne forcent plus le son.',
        'Correction du formatage des titres de salons et de la déduplication des mentions reçues depuis un autre espace.',
      ],
    },
    en: {
      better: [
        'System notifications now show the sender avatar and replace previous alerts per conversation on Windows.',
        'Opening or reading a channel or direct message now automatically clears its alerts from your notification center.',
        'The Windows taskbar flashes and the macOS dock bounces when a direct message, mention, or call arrives.',
      ],
      fixed: [
        'Friend online and voice join alerts are now off by default, separated from friend request notifications.',
        'Nudges now use normal urgency (not bypassing Do Not Disturb) and voice joins no longer force OS chimes.',
        'Fixed channel name spacing in notification titles and deduplicated mentions arriving from other spaces.',
      ],
    },
  },
  {
    version: '1343',
    date: '2026-12-17',
    on: { fixed: ['windows', 'windows'] },
    fr: {
      fixed: [
        'Si ton casque Bluetooth se déconnecte en appel sous Windows, ton micro bascule et revient automatiquement.',
        'Amélioration de la stabilité audio Windows avec les casques Bluetooth et à la veille des écrans.',
      ],
    },
    en: {
      fixed: [
        'If your Bluetooth headset disconnects mid call on Windows, your mic switches and recovers automatically.',
        'Improved Windows audio stability with Bluetooth headsets and when monitors go to sleep.',
      ],
    },
  },
  {
    version: '1336',
    date: '2026-12-17',
    fr: {
      new: [
        'Un bouton globe dans la zone de saisie traduit ton brouillon avant envoi, avec langue mémorisée par discussion.',
      ],
      better: [
        "Ta présence en ligne s'affiche dans tous tes espaces dès que l'app est ouverte, sans devoir ouvrir chaque espace.",
      ],
      fixed: [
        "Si une mise à jour échoue au redémarrage, l'app affiche un message clair au lieu de la reproposer en boucle.",
      ],
    },
    en: {
      new: [
        'A globe button in the message box translates your draft before sending, remembering the language per chat.',
      ],
      better: [
        'Your online status now appears across all your spaces while the app is open, without opening each space.',
      ],
      fixed: [
        'If an update fails to install on restart, the app now shows a clear error instead of prompting in a loop.',
      ],
    },
  },
  {
    version: '1334',
    date: '2026-12-17',
    fr: {
      new: [
        'Accueil et Messages sont maintenant réunis dans la barre verticale à gauche pour alléger la barre du haut.',
        "Cette barre gauche s'affiche pour tous les comptes connectés, même avec un seul espace.",
        "Un bouton + permet de créer un espace privé ou public ou de rejoindre un espace avec un lien d'invitation.",
      ],
    },
    en: {
      new: [
        'Home and Messages now live together in the left vertical rail to keep the top bar cleaner.',
        'The left rail is now shown for every signed-in account, even when you only have one space.',
        'A new + button lets you create a private or public space or join one using an invite link.',
      ],
    },
  },
  {
    version: '1332',
    date: '2026-12-17',
    fr: {
      fixed: [
        "Le menu @mention s'ouvre maintenant aussi dans les salons texte et les salons consultés hors vocal.",
        "Dans un espace privé, le menu @mention ne propose que les membres actifs (sans bots ni comptes externes).",
        "Les mentions d'un autre espace comptent sur le badge de l'app, et flèche haut édite aussi en salon texte.",
      ],
    },
    en: {
      fixed: [
        'The @mention autocomplete menu now opens in standalone text channels and rooms viewed while outside voice.',
        'In private spaces, @mention suggestions list only active members of that space, excluding bots and outsiders.',
        'Mentions from another space now count toward the app badge, and pressing Up edits your last message in text channels.',
      ],
    },
  },
  {
    version: '1330',
    date: '2026-12-17',
    fr: {
      fixed: [
        "Les icônes d'espaces dans le rail sont découpées proprement en rond ou arrondi sans bordure ni coins qui dépassent.",
        "Les pastilles vocales vertes et badges rouges dans le rail n'affichent plus de fin contour coloré autour de la découpe.",
        "Les messages non lus restent visibles sur le rail, y compris en MP, en vocal sur un autre espace et sur un salon privé.",
      ],
    },
    en: {
      fixed: [
        'Space icons in the rail now clip cleanly to circles and squircles with no border or overflowing square corners.',
        'Green voice dots and red badges in the rail no longer show a thin colored fringe around their dark cutout.',
        'Unread activity stays visible in the rail, including in messages, while in voice elsewhere, and in private rooms.',
      ],
    },
  },
  {
    version: '1327',
    date: '2026-12-17',
    fr: {
      better: [
        "Dans le rail d'espaces, cliquer sur un salon vocal te connecte sans quitter le salon texte ouvert au centre.",
        "La vue vocale s'affiche bord à bord sans contrôles en double, avec le chat lié repliable et sans cinquième colonne.",
        "Survole un salon vocal pour ouvrir directement son chat dédié au centre, ou reclique dessus pour voir la scène.",
        "Le rail affiche les vraies icônes de tes espaces, dont le logo Rooftop pour le Hub.",
      ],
    },
    en: {
      better: [
        'In the space rail, clicking a voice channel joins voice without leaving the text channel open in the center.',
        'The voice stage fills edge to edge without duplicate controls, with a collapsible paired chat and no fifth column.',
        'Hover a voice channel to open its dedicated chat in the center, or click it again to jump to the voice stage.',
        'The space rail now displays real server icons, including the Rooftop mark for the Hub.',
      ],
    },
  },
  {
    version: '1325',
    date: '2026-12-17',
    fr: {
      new: [
        "Un rail vertical à gauche apparaît dès deux espaces pour passer entre tes messages et tes espaces en un clic.",
        "La colonne des salons classe tes discussions en sections pliables texte et vocal avec un dock vocal compact en bas.",
        "Un panneau pliable à droite affiche les membres en ligne et hors ligne dans chaque espace.",
      ],
    },
    en: {
      new: [
        'A left vertical rail appears once you join two spaces, switching between messages and spaces in one click.',
        'The channel sidebar groups rooms into collapsible text and voice sections with a compact voice dock below.',
        'A collapsible right panel lists online and offline members inside each space.',
      ],
    },
  },
  {
    version: '1322',
    date: '2026-12-17',
    on: { new: ['all', 'all'], fixed: ['windows'] },
    fr: {
      new: [
        "Crée des salons texte seuls dans un espace privé, affichés en plein écran sans quitter ton appel vocal.",
        "Un sélecteur discret avec badges non lus et mentions apparaît dès que tu rejoins au moins deux espaces.",
      ],
      fixed: [
        "Les mises à jour sous Windows patientent plus longtemps avant de remplacer le fichier, pour éviter les blocages.",
      ],
    },
    en: {
      new: [
        'Create standalone text-only channels in private spaces, opened full width without leaving your voice call.',
        'A compact switcher with live unread and mention badges appears as soon as you belong to two or more spaces.',
      ],
      fixed: [
        'Windows updates now retry longer before replacing the app file, avoiding locks right after download.',
      ],
    },
  },
  {
    version: '1318',
    date: '2026-12-17',
    fr: {
      better: [
        "Tes retours indiquent ce qui a coupé ou rallumé ton micro, pour qu'on corrige plus vite ce genre de souci.",
      ],
    },
    en: {
      better: [
        'Your feedback now shows what muted or unmuted your mic, so we can fix that kind of issue faster.',
      ],
    },
  },
  {
    version: '1315',
    date: '2026-12-16',
    on: { better: ['all', 'desktop'] },
    fr: {
      better: [
        "Nouveau fil d'accueil avec avatars, salons en direct, filtres rapides et défilement fluide.",
        "Les mises à jour passent directement à la dernière version disponible en un seul redémarrage.",
      ],
    },
    en: {
      better: [
        'Redesigned Home feed with author avatars, live voice cards, quick filters, and smooth scrolling.',
        'Desktop updates now jump straight to the latest available release in a single restart.',
      ],
    },
  },
  {
    version: '1313',
    date: '2026-12-16',
    fr: {
      fixed: [
        "Pendant le guide d'accueil, la page défile automatiquement vers l'élément mis en avant.",
      ],
    },
    en: {
      fixed: [
        'During the Home guide, the page now scrolls automatically to the highlighted element.',
      ],
    },
  },
  {
    version: '1311',
    date: '2026-12-16',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        "Au redémarrage de l'app, tu reviens exactement où tu étais avant de quitter (accueil, salon ou message).",
      ],
    },
    en: {
      fixed: [
        'Restarting the desktop app now always brings you back to the exact screen you left (Home, room, or DM).',
      ],
    },
  },
  {
    version: '1309',
    date: '2026-12-16',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        "Si tu redémarres l'app depuis l'accueil, tu restes sur l'accueil au lieu d'arriver dans un salon.",
      ],
    },
    en: {
      fixed: [
        'Restarting the desktop app from Home now keeps you on Home instead of opening a room.',
      ],
    },
  },
  {
    version: '1307',
    date: '2026-12-16',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        'Affinage de la détection audio sur ordinateur pour éviter les fausses alertes quand un micro est déjà utilisé.',
      ],
    },
    en: {
      fixed: [
        'Refined desktop audio health detection to avoid false alerts when a microphone is already busy.',
      ],
    },
  },
  {
    version: '1305',
    date: '2026-12-16',
    fr: {
      better: [
        'Bascule automatique sur une autre sortie audio si ton casque Bluetooth ou USB se déconnecte pendant un appel.',
        'Détection fiable des coupures audio, freezes de partage d’écran et reconnexions sur ordinateur, web et mobile.',
      ],
    },
    en: {
      better: [
        'Automatically switches to another working audio output if your Bluetooth or USB headset drops during a call.',
        'Reliable detection of sustained audio drops, screen share freezes, and reconnect loops across desktop, web, and mobile.',
      ],
    },
  },
  {
    version: '1303',
    date: '2026-12-16',
    on: { better: ['web desktop', 'all'] },
    fr: {
      better: [
        'Accès rapide #Lobby toujours visible juste sous le bandeau principal sur ordinateur et web.',
        'Actus des salons plus compactes : maximum 3 cartes (2 par salon) et filtrage des messages très courts.',
      ],
    },
    en: {
      better: [
        'Keep the #Lobby quick access pill visible right below the hero banner on desktop and web.',
        'More compact room highlights capped to 3 cards (max 2 per room) with very short noise filtered out.',
      ],
    },
  },
  {
    version: '1301',
    date: '2026-12-16',
    fr: {
      new: [
        'Salon #Lobby accessible en un clic depuis l’accueil en mode aperçu, sans activer votre micro automatiquement.',
        'Guide rapide repliable dans #Lobby (profil, salon privé ou public, feedback vocal) et espace questions rapides.',
      ],
    },
    en: {
      new: [
        'Open the #Lobby room in one click from Home in preview mode without turning on your mic automatically.',
        'Collapsible quick guide in #Lobby covering profile, private or public rooms, voice feedback, and quick questions.',
      ],
    },
  },
  {
    version: '1298',
    date: '2026-12-16',
    fr: {
      new: [
        'Actus de tes salons directement sur l’accueil (ordinateur, web et mobile) avec réactions en un clic.',
        'Tri intelligent des actualités : salons privés et favoris conservés, salons publics inactifs retirés après 20 jours.',
      ],
    },
    en: {
      new: [
        'Room activity highlights right on Home across desktop, web, and mobile with one-click reactions.',
        'Smart activity ranking keeps private and favorite rooms while fading out public rooms inactive for 20 days.',
      ],
    },
  },
  {
    version: '1295',
    date: '2026-12-16',
    on: { better: ['all', 'all'], fixed: ['desktop', 'all'] },
    fr: {
      better: [
        'Les amis actuellement en vocal ressortent en premier dans la barre de présence avec un badge dédié.',
        'Suivi des incidents audio intégré directement dans le panneau d’administration de l’application.',
      ],
      fixed: [
        'Le bouton Guide pointe bien sur vos amis en direct et vos salons aux étapes 2 et 3 sur ordinateur.',
        'Les comptes système ne s’affichent plus dans la liste de vos amis hors ligne.',
      ],
    },
    en: {
      better: [
        'Friends currently in voice stand out first in the presence bar with a dedicated live badge.',
        'Audio friction tracking integrated directly inside the in-app admin panel.',
      ],
      fixed: [
        'The interactive Guide spotlight now correctly highlights live friends and rooms on desktop.',
        'System accounts no longer appear in your offline friends list.',
      ],
    },
  },
  {
    version: '1293',
    date: '2026-12-16',
    on: { new: ['desktop'] },
    fr: {
      new: [
        'Bouton Guide et visite guidée interactive en 5 étapes sur l’application ordinateur, en parité avec le web.',
      ],
    },
    en: {
      new: [
        'Guide button and interactive 5-step onboarding tour on the desktop app, matching the web experience.',
      ],
    },
  },
  {
    version: '1290',
    date: '2026-12-16',
    fr: {
      new: [
        'Remonte les messages sans molette : attrape la barre de défilement à droite, ou utilise Page préc. et Page suiv.',
      ],
    },
    en: {
      new: [
        'Scroll back through chat without a wheel: grab the scrollbar on the right, or use Page Up and Page Down.',
      ],
    },
  },
  {
    version: '1288',
    date: '2026-12-16',
    on: { new: ['all', 'web'], fixed: ['all', 'all', 'all'] },
    fr: {
      new: [
        'Barre de recherche par mot-clé en haut des Paramètres (Ctrl+F) pour retrouver une option en un instant.',
        'Visite guidée interactive en 5 étapes et bouton Guide de retour sur l’accueil web.',
      ],
      fixed: [
        'Changer la taille de police dans les Paramètres ne fait plus sauter l’écran.',
        'Expulser ou bannir un membre du vocal coupe immédiatement ses sons Soundbox en cours.',
        'Dictée vocale des feedbacks plus fiable sur les micros calmes avec reprise automatique.',
      ],
    },
    en: {
      new: [
        'Keyword search bar at the top of Settings (Ctrl+F) to find any option instantly.',
        'Interactive 5-step onboarding tour and Guide button restored on Web Home.',
      ],
      fixed: [
        'Changing font size in Settings no longer jumps the scroll position.',
        'Kicking or banning someone from voice immediately stops their active Soundbox clips.',
        'More reliable voice feedback dictation on quiet microphones with automatic recovery.',
      ],
    },
  },
  {
    version: '1285',
    date: '2026-12-16',
    on: { better: ['all', 'web desktop'] },
    fr: {
      better: [
        'Application allégée : retrait de la roulette russe, de la muselière et des effets de voix.',
        'Meilleure détection des erreurs de partage d’écran, de sortie audio et de mise à jour sur ordinateur et web.',
      ],
    },
    en: {
      better: [
        'Streamlined app: removed Russian roulette, muzzle, and voice effects.',
        'Improved detection of screen share, audio output, and update errors across desktop and web.',
      ],
    },
  },
  {
    version: '1278',
    date: '2026-12-16',
    on: { better: ['all', 'web'] },
    fr: {
      better: [
        'Suivi des appels avec partage d’écran actif dans les indicateurs d’usage du serveur.',
        'Mesure anonymisée des grandes étapes d’arrivée sur le web pour améliorer l’entrée dans les salons.',
      ],
    },
    en: {
      better: [
        'Track active screen share calls inside server usage indicators.',
        'Privacy friendly web onboarding funnel metrics to keep improving how people join voice rooms.',
      ],
    },
  },
  {
    version: '1277',
    date: '2026-12-16',
    fr: {
      better: [
        'Option dans Réglages > Apparence pour désactiver et masquer complètement la traduction du chat.',
      ],
    },
    en: {
      better: [
        'Option in Settings > Appearance to disable and completely hide chat translation controls.',
      ],
    },
  },
  {
    version: '1276',
    date: '2026-12-16',
    fr: {
      fixed: [
        'Feedback s’ouvre en mode texte par défaut sans couper le micro ni le son du salon.',
        'Arrêter la dictée vocale dans Feedback rétablit immédiatement le son et le micro du salon.',
      ],
      better: [
        'Bouton Dicter dédié dans Feedback avec indication claire quand le salon passe en sourdine.',
      ],
    },
    en: {
      fixed: [
        'Feedback now opens in text mode by default without muting or deafening your voice room.',
        'Stopping voice dictation inside Feedback immediately restores your room audio and microphone.',
      ],
      better: [
        'Dedicated Dictate toggle in Feedback with a clear notice while the voice room is deafened.',
      ],
    },
  },
  {
    version: '1275',
    date: '2026-12-16',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        'La barre du haut reste bien alignée et lisible quand on réduit la fenêtre sur ordinateur.',
      ],
    },
    en: {
      fixed: [
        'Top bar stays cleanly aligned and readable when narrowing the desktop window.',
      ],
    },
  },
  {
    version: '1273',
    date: '2026-12-16',
    fr: {
      new: [
        'Traduction directe des messages dans les salons et discussions privées, en conservant le style d’écriture.',
      ],
      better: [
        'Choix automatique de la langue de traduction selon ton appareil, modifiable dans Réglages > Apparence.',
      ],
    },
    en: {
      new: [
        'Direct in-bubble chat translation in rooms and direct messages, preserving each author’s writing style.',
      ],
      better: [
        'Automatic translation language detection from your device, customizable in Settings > Appearance.',
      ],
    },
  },
  {
    version: '1271',
    date: '2026-12-16',
    fr: {
      fixed: [
        'Reprise automatique du casque audio après branchement, changement de sortie système ou installation de pilote.',
        'Tous les micros et sorties audio apparaissent maintenant dans les menus rapides du vocal, sans coupure à 6 appareils.',
      ],
      better: [
        'Réglages audio : affichage de la sortie active, bouton Tester le son et bip de confirmation au changement d’appareil.',
      ],
    },
    en: {
      fixed: [
        'Headsets now recover automatically after unplugging, system output switches, or driver installs.',
        'All microphones and output devices now appear in quick voice menus instead of stopping at 6 devices.',
      ],
      better: [
        'Audio settings now show the active output device, a Test sound button, and a confirmation tone on switch.',
      ],
    },
  },
  {
    version: '1269',
    date: '2026-12-16',
    on: { better: ['web'] },
    fr: {
      better: [
        'Accueil navigateur aligné sur l’app desktop : rail d’amis, salon en vedette, Favoris, Récents et filtres directs.',
      ],
    },
    en: {
      better: [
        'Browser Home now matches the desktop app: presence rail, spotlight room, Favorites, Recent, and direct filters.',
      ],
    },
  },
  {
    version: '1267',
    date: '2026-12-15',
    on: { fixed: ['web'] },
    fr: {
      fixed: [
        'La fenêtre Quoi de neuf s’ouvre à nouveau sur navigateur depuis l’accueil, les salons, les réglages et mobile.',
      ],
    },
    en: {
      fixed: [
        'What’s new opens reliably again in the browser from Home, rooms, settings, and mobile.',
      ],
    },
  },
  {
    version: '1266',
    date: '2026-12-15',
    on: { new: ['all'], better: ['all', 'web desktop', 'web'], fixed: ['desktop', 'web'] },
    fr: {
      new: [
        'Salons privés : choisis Public ou Privé à la création ou dans les réglages, accessibles sur lien d’invitation.',
      ],
      better: [
        'Caméra : vrai plein écran sur web et desktop, bascule mobile fiable et image nette par défaut.',
        'Passage du navigateur à l’app sans double présence en vocal, et protection des pseudos de comptes.',
        'Bouton Soundbox dans la barre vocale web comme sur desktop, et mises à jour serveur silencieuses.',
      ],
      fixed: [
        'Les GIFs et WebP animés rejouent leur animation dans l’application desktop.',
        'Correction des chevauchements web entre bandeau d’invitation, titre du salon et barre d’amis.',
      ],
    },
    en: {
      new: [
        'Private rooms: pick Public or Private on creation or in settings, accessible only by invite link.',
      ],
      better: [
        'Camera: true fullscreen on web and desktop, reliable mobile camera flip, and crisp default quality.',
        'Seamless browser to app handoff with no duplicate session in voice, plus handle protection.',
        'Soundbox button in the web voice dock to match desktop, and silent server updates.',
      ],
      fixed: [
        'Animated GIFs and WebP images animate properly again in the desktop app.',
        'Fixed web overlaps between the invite banner, room header, and friends rail.',
      ],
    },
  },
  {
    version: '1265',
    date: '2026-12-15',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        'L’application desktop entend de nouveau tout le monde en vocal après une reconnexion ou un changement de salon.',
      ],
    },
    en: {
      fixed: [
        'The desktop app now reliably plays remote voices again after reconnecting or switching voice rooms.',
      ],
    },
  },
  {
    version: '1262',
    date: '2026-12-15',
    on: { fixed: ['desktop', 'all', 'all'] },
    fr: {
      fixed: [
        'L’envoi de feedback sur desktop réessaie sur coupure réseau, ne duplique plus la capture et garde ton texte.',
        'Reprendre ton propre @pseudo depuis ton profil efface un ancien surnom de serveur bloqué.',
        'Sur le Hub partagé, un modérateur ne peut plus renommer un autre membre ni réécrire son statut global.',
      ],
    },
    en: {
      fixed: [
        'Desktop feedback uploads now retry network drops, stop duplicating the first image, and keep your draft on error.',
        'Switching back to your verified @handle in Profile now clears any stuck server-side nickname lock.',
        'On the shared Hub, place moderators can no longer rename other accounts or overwrite their global status.',
      ],
    },
  },
  {
    version: '1261',
    date: '2026-12-15',
    on: { better: ['desktop', 'all'], fixed: ['phones', 'ios', 'phones', 'all'] },
    fr: {
      better: [
        'Sur l’app desktop, les amis hors ligne apparaissent dans la barre du haut sans défiler sous les salons.',
        'Les mentions @ dans un salon ne ciblent et ne proposent que les personnes ayant déjà rejoint ce salon.',
      ],
      fixed: [
        'Sur téléphone, le bouton Feedback est visible en haut de l’écran sur Accueil, Messages et Profil.',
        'Sur iOS, lancer Rooftop hors vocal ne coupe plus la musique en arrière-plan (Spotify, Apple Music).',
        'Sur mobile, les écrans ne glissent plus sur les côtés pendant la navigation.',
        'L’annonce vocale de redémarrage serveur ne parle plus que lorsque tu es en vocal.',
      ],
    },
    en: {
      better: [
        'On desktop, offline friends now appear in the top rail instead of below every room.',
        'Room @mentions now suggest and notify only people who have already joined that room.',
      ],
      fixed: [
        'On phones, the Feedback button now sits right in the top bar across Home, Messages, and Profile.',
        'On iOS, launching Rooftop outside a voice call no longer pauses background music (Spotify, Apple Music).',
        'On mobile, screens no longer drift or slide sideways while navigating.',
        'Server restart voice countdowns now speak only when you are in a voice call.',
      ],
    },
  },
  {
    version: '1259',
    date: '2026-12-15',
    fr: {
      new: [
        'Messages privés en bulles gauche/droite dans une colonne centrée, avec bouton Voir plus sur les messages longs.',
        'Panneau d’infos repliable à droite dans les MP (profil, médias, fichiers et liens récents), ouvert sur grand écran.',
      ],
      better: [
        'Bouton Inviter dans un salon directement dans l’en-tête des messages privés, à côté d’Appeler.',
      ],
    },
    en: {
      new: [
        'Direct messages now use left/right bubbles in a centered reading column, with Show more on long messages.',
        'Collapsible right info panel in DMs (profile, shared media, files, and recent links), auto-open on wide screens.',
      ],
      better: [
        'Invite to room button sits directly in the DM header right beside Call, even when the info panel is closed.',
      ],
    },
  },
  {
    version: '1257',
    date: '2026-12-15',
    fr: {
      new: [
        'Enregistrement d’appel léger (Ogg/Opus) avec notes rapides, repères et liens partagés du salon.',
        'Recaps IA par intervenant : synthèse, décisions, actions et transcript dans le Studio post-appel.',
      ],
      better: [
        'Privé par défaut : enregistrements et recaps locaux, partage manuel limité au salon d’origine.',
      ],
    },
    en: {
      new: [
        'Lightweight call recording (Ogg/Opus) with live quick notes, bookmarks, and shared room links.',
        'Per-speaker AI recaps: summary, decisions, action items, and transcript in the post-call Studio.',
      ],
      better: [
        'Private by default: recordings and recaps stay local, with opt-in sharing to the original room.',
      ],
    },
  },
  {
    version: '1251',
    date: '2026-12-15',
    fr: {
      new: [
        'Suivi des salons synchronisé : suis tes salons préférés pour voir leur actu sur ton accueil.',
        'Guide interactif en 5 flèches à la première visite, avec invitation en 1 clic et rappel du bouton Guide.',
      ],
      better: [
        'Connexion sans mot de passe épurée : un seul bloc centré, validation automatique du code à 6 chiffres.',
        'Accueil repensé : onglets Pour toi / Découvrir, amis hors ligne en haut, actu des salons avec réactions.',
      ],
    },
    en: {
      new: [
        'Synced room following: follow your favorite rooms to see their updates right on Home.',
        '5-step interactive spotlight onboarding with one-click friend invite and a subtle Guide button reminder.',
      ],
      better: [
        'Streamlined passwordless sign-in: single centered flow with automatic 6-digit code submission.',
        'Cleaner Home feed: For you / Discover tabs, offline friends in the top rail, and room updates with reactions.',
      ],
    },
  },
  {
    version: '1250',
    date: '2026-12-15',
    on: { better: ['all', 'desktop'], fixed: ['all', 'all'] },
    fr: {
      better: [
        'Vie privée : les métadonnées EXIF et GPS sont retirées automatiquement de tes images à l’envoi.',
        'Sécurité : mises à jour desktop vérifiées par SHA-512 obligatoire, sessions révoquées bloquées partout.',
      ],
      fixed: [
        'Suppression de compte : toutes les traces liées au profil, à l’usage et aux retours sont effacées.',
        'Serveurs privés : les salons privés ne sont plus exposés hors membres.',
      ],
    },
    en: {
      better: [
        'Privacy: EXIF and GPS metadata are stripped automatically from your images on upload.',
        'Security: mandatory SHA-512 verification on desktop updates and stricter session and token isolation.',
      ],
      fixed: [
        'Account deletion: all profile, usage, and feedback records are now completely erased.',
        'Private servers: private rooms are no longer exposed outside members.',
      ],
    },
  },
  {
    version: '1245',
    date: '2026-12-15',
    fr: {
      fixed: [
        'Radio & Watch Together : boutons d’arrêt et de changement pour tout le salon masqués tant que tu n’écoutes pas.',
      ],
    },
    en: {
      fixed: [
        'Radio & Watch Together: room-wide stop and switch controls stay hidden until you tune in.',
      ],
    },
  },
  {
    version: '1244',
    date: '2026-12-15',
    on: { better: ['all'], fixed: ['windows'] },
    fr: {
      better: [
        'Permissions plateforme : séparation Owner (droits complets sur le hub, ban global et rôles) vs Équipe.',
      ],
      fixed: [
        'Windows : plus de grésillements audio en Alt-Tab (opt-out EcoQoS et priorité temps réel MMCSS Pro Audio).',
      ],
    },
    en: {
      better: [
        'Platform permissions: clearer Owner (full hub room rights, global ban & team roles) vs Team separation.',
      ],
      fixed: [
        'Windows: fixed audio crackling on Alt-Tab via EcoQoS opt-out and MMCSS Pro Audio real-time priority.',
      ],
    },
  },
  {
    version: '1243',
    date: '2026-12-15',
    fr: {
      better: [
        'Feedback vocal : les mots dictés apparaissent en direct dans la zone de texte.',
        'Feedback vocal : salon vocal mis en sourdine (micro et son) avec un bandeau clair pendant la dictée.',
      ],
      fixed: [
        'Feedback vocal : plus d’envoi automatique prématuré ni d’annulation involontaire à la voix.',
      ],
    },
    en: {
      better: [
        'Voice feedback: spoken words now appear live directly in the text box as you speak.',
        'Voice feedback: the voice room is muted and deafened with a clear banner while dictating.',
      ],
      fixed: [
        'Voice feedback: no more premature auto-send or accidental voice-command submit/cancel.',
      ],
    },
  },
  {
    version: '1242',
    date: '2026-12-15',
    fr: {
      new: [
        'Salons : bouton Transférer avec confirmation pour céder la propriété du salon à un membre.',
      ],
      better: [
        'Invités : droits limités à parler, écrire et réagir (sans sujet, muselière, wizz ni création de salon).',
        'Modération : tous les modos d’un salon peuvent désormais débannir dans leur salon.',
      ],
      fixed: [
        'Modération : option Nommer modo masquée sur les salons sans propriétaire.',
      ],
    },
    en: {
      new: [
        'Rooms: Transfer button with confirmation so owners can hand room ownership to a member.',
      ],
      better: [
        'Guests: limited to talking, writing, and reacting (no topic edit, muzzle, wizz, or room creation).',
        'Moderation: any room moderator can now unban members in their room.',
      ],
      fixed: [
        'Moderation: hide Make mod on ownerless rooms.',
      ],
    },
  },
  {
    version: '1241',
    date: '2026-12-14',
    on: { fixed: ['all', 'phones', 'ios', 'mac', 'windows'] },
    fr: {
      fixed: [
        'Notifications : le vrai pseudo du profil actif s’affiche pour les @mentions, messages de salon et MP.',
        'iOS et Android : les pushs reprennent dès le passage en arrière-plan et ouvrent directement le bon salon ou MP.',
        'iOS : l’interrupteur des notifications affiche le vrai statut système et le trousseau partagé reste synchronisé.',
        'macOS : notifications système natives avec ouverture du bon salon ou MP au clic et vrai diagnostic de test.',
        'Windows : enregistrement automatique de l’application et de son icône pour des toasts système fiables.',
      ],
    },
    en: {
      fixed: [
        'Notifications: show the active profile display name on @mentions, room messages, and DMs.',
        'iOS and Android: pushes resume as soon as the app backgrounds and open the exact room or DM on tap.',
        'iOS: Settings reflects real system permission state and keeps the shared push key synced.',
        'macOS: native system notifications with click-to-open routing and real delivery diagnostics.',
        'Windows: automatic app identity and icon registration for reliable native toast notifications.',
      ],
    },
  },
  {
    version: '1237',
    date: '2026-12-14',
    on: { new: ['web desktop', 'all'], better: ['web'], fixed: ['desktop'] },
    fr: {
      new: [
        'Menu Changer de salon : favoris en tête et présence vocale en direct (web et desktop).',
        'Bouton Gérer mis en avant dans l’en-tête du salon pour les admins.',
      ],
      better: [
        'Web desktop : vue salon unifiée en 2 colonnes, en vocal comme hors vocal.',
      ],
      fixed: [
        'Desktop : Regarder ensemble et la musique continuent quand tu ouvres Messages ou Réglages.',
      ],
    },
    en: {
      new: [
        'Room switcher dropdown: favorites on top with live voice presence on web and desktop.',
        'Prominent Manage button in the room header for room admins.',
      ],
      better: [
        'Web desktop: unified 2-column room layout whether you are in voice or not.',
      ],
      fixed: [
        'Desktop: Watch Together and music keep playing when you switch to Messages or Settings.',
      ],
    },
  },
  {
    version: '1236',
    date: '2026-12-14',
    on: { new: ['phones', 'phones'], fixed: ['android', 'phones', 'phones'] },
    fr: {
      new: [
        'Mobile : en mode paysage dans un salon, le vocal/vidéo et le chat s’affichent côte à côte.',
        'Mobile : bannière discrète dans les réglages lorsqu’une nouvelle version est disponible.',
      ],
      fixed: [
        'Android : choisir une photo d’avatar fonctionne à nouveau, avec un badge caméra visible.',
        'Mobile : en-tête de salon aligné sur une ligne, réglages sans défilement horizontal.',
        'Mobile : Regarder ensemble continue sans coupure quand tu ouvres Profil.',
      ],
    },
    en: {
      new: [
        'Mobile: in landscape inside a room, voice/video and chat now appear side by side.',
        'Mobile: compact banner in settings when a newer app version is available.',
      ],
      fixed: [
        'Android: picking a custom avatar photo works again, with a visible camera badge.',
        'Mobile: room header stays on one clean row and settings no longer scroll horizontally.',
        'Mobile: Watch Together keeps playing smoothly when you open Profile.',
      ],
    },
  },
  {
    version: '1235',
    date: '2026-12-14',
    on: { fixed: ['windows'] },
    fr: {
      fixed: [
        'Windows : en mode maximisé, fermer, agrandir et réduire atteignent le coin tout en haut à droite.',
      ],
    },
    en: {
      fixed: [
        'Windows: when maximized, close, maximize, and minimize reach the very top-right corner of the screen.',
      ],
    },
  },
  {
    version: '1234',
    date: '2026-12-14',
    fr: {
      better: [
        'Support Rooftop dispose de sa propre section Support dans Messages, séparée de tes amis et de l’Accueil.',
      ],
    },
    en: {
      better: [
        'Support Rooftop now lives in its own Support section inside Messages, separate from your friends and Home.',
      ],
    },
  },
  {
    version: '1233',
    date: '2026-12-14',
    fr: {
      fixed: [
        'Support Rooftop et CLI : les routes API inconnues renvoient une erreur 404 JSON claire au lieu de rediriger.',
      ],
    },
    en: {
      fixed: [
        'Support Rooftop & CLI: unknown API routes return a clear 404 JSON error instead of redirecting silently.',
      ],
    },
  },
  {
    version: '1232',
    date: '2026-12-14',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        "Appli de bureau : un écran partagé s'affiche en entier, plus coupé en bas ni élargi.",
      ],
    },
    en: {
      fixed: [
        'Desktop app: a shared screen shows whole, no longer cut at the bottom or zoomed.',
      ],
    },
  },
  {
    version: '1231',
    date: '2026-12-14',
    fr: {
      fixed: [
        'Vocal : plus d’erreur micro dans un salon sans parole, et micro activé dès que tu peux parler.',
      ],
    },
    en: {
      fixed: [
        'Voice: no more mic error in listen-only or muted rooms, and the mic turns on once speaking is allowed.',
      ],
    },
  },
  {
    version: '1230',
    date: '2026-12-13',
    fr: {
      better: [
        'Roulette russe : une voix compte « 3, 2, 1 » avant le tir.',
        'Roulette russe : un message s’affiche si le tir est refusé ou si le serveur ne répond pas.',
      ],
    },
    en: {
      better: [
        'Russian roulette: a voice counts « 3, 2, 1 » before the shot.',
        'Russian roulette: a message shows when the spin is refused or the server does not answer.',
      ],
    },
  },
  {
    version: '1229',
    date: '2026-12-13',
    fr: {
      title: 'Roulette russe en vocal',
      new: [
        'Roulette russe : dans les outils du vocal, le barillet tourne puis une personne au hasard est exclue, toi compris.',
        'Le tir s’entend dans tout l’appel et le résultat s’écrit dans le chat du salon. Un tir toutes les 30 s par salon.',
      ],
    },
    en: {
      title: 'Russian roulette in voice',
      new: [
        'Russian roulette: in the voice tools, the cylinder spins and one random person in the call is kicked, you included.',
        'The whole call hears the shot and the result is written in the room chat. One spin every 30 s per room.',
      ],
    },
  },
  {
    version: '1228',
    date: '2026-12-13',
    fr: {
      better: [
        'Profil : ton pseudo affiché se modifie sans toucher à ton @identifiant (déplacé dans Compte).',
      ],
    },
    en: {
      better: [
        'Profile: editing your profile updates your display name without changing @handle (moved to Account).',
      ],
    },
  },
  {
    version: '1227',
    date: '2026-12-13',
    fr: {
      better: [
        'Accueil : la barre de présence distingue tes amis en vocal (cartes vertes) de ceux en ligne.',
      ],
    },
    en: {
      better: [
        'Home: the presence rail now clearly separates friends in voice (green capsules) from online friends.',
      ],
    },
  },
  {
    version: '1226',
    date: '2026-12-13',
    fr: {
      new: [
        'Messages : compte officiel « Support Rooftop » pour recevoir nos réponses à tes retours et y répondre directement.',
      ],
    },
    en: {
      new: [
        'Messages: official "Support Rooftop" account to receive replies to your feedback and respond directly.',
      ],
    },
  },
  {
    version: '1225',
    date: '2026-12-13',
    fr: {
      better: [
        'Accueil : la rubrique « Tes salons » devient « Favoris » (salons ★ uniquement) avec une ligne « Récents » séparée.',
      ],
    },
    en: {
      better: [
        'Home: "Your rooms" is now "Favorites" (starred rooms only) with a separate compact "Recent" strip.',
      ],
    },
  },
  {
    version: '1224',
    date: '2026-12-13',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        'Appli de bureau : le périphérique de sortie audio choisi est bien restauré au redémarrage.',
      ],
    },
    en: {
      fixed: [
        'Desktop app: the chosen audio output device is now properly restored on restart.',
      ],
    },
  },
  {
    version: '1223',
    date: '2026-12-13',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        'Appli de bureau : la croix demande « Quitter » ou « Réduire », et peut retenir ton choix.',
      ],
    },
    en: {
      fixed: [
        'Desktop app: the close button asks « Quit » or « Minimize », and can remember your choice.',
      ],
    },
  },
  {
    version: '1222',
    date: '2026-12-13',
    fr: {
      new: [
        'Effet de voix dans le menu du micro : Cathédrale, Radio 50, Talkie-walkie, Robot, Hélium, à cocher.',
      ],
    },
    en: {
      new: [
        'Voice effects in the mic menu: Cathedral, Radio 50, Walkie-talkie, Robot, Helium, to tick.',
      ],
    },
  },
  {
    version: '1221',
    date: '2026-12-13',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        "Appli de bureau : un salon lu hors vocal avec une Radio ou un Watch n'affiche plus trois panneaux.",
      ],
    },
    en: {
      fixed: [
        "Desktop app: a room read out of voice with a Radio or Watch on no longer shows three panels.",
      ],
    },
  },
  {
    version: '1220',
    date: '2026-12-13',
    on: { fixed: ['desktop', 'linux'] },
    fr: {
      title: 'Réouverture fiable depuis la zone de notification sur Wayland',
      fixed: [
        'Linux (Wayland) : rouvrir Rooftop après fermeture dans le tray réaffiche bien la fenêtre.',
        'Linux : les échecs de création de fenêtre GPU sont désormais journalisés avec le détail exact.',
      ],
    },
    en: {
      title: 'Reliable Wayland window restore from the system tray',
      fixed: [
        'Linux (Wayland): reopening Rooftop after closing to the system tray restores the window cleanly.',
        'Linux: window creation failures now log the exact underlying graphics error.',
      ],
    },
  },
  {
    version: '1219',
    date: '2026-12-13',
    fr: {
      title: 'Sons de chat actifs, notifications de mentions et tags @ style Discord',
      new: [
        'Tags @ style Discord : pastilles cliquables, ligne ambre quand on te tag, @here et @everyone.',
        'Autocomplétion @ enrichie : avatars, pastille En vocal / Hôte / Mod et support des groupes.',
      ],
      fixed: [
        'Chat en salon actif : le son des nouveaux messages se joue bien dans le salon où tu te trouves.',
        "Notifications @mention : son, carte cliquable en app, badge @N sur l'Accueil et overlay en jeu.",
      ],
    },
    en: {
      title: 'Active room chat sounds, reliable mention alerts and Discord-style @ tags',
      new: [
        'Discord-style @ mentions: clickable member pills, warm amber highlight bar, @here and @everyone.',
        'Upgraded @ autocomplete: avatars, In voice / Host / Mod badges and group DM support.',
      ],
      fixed: [
        'Active room chat sound: incoming messages now play a crisp cue in the room you are actually in.',
        'Mention notifications: sound cue, clickable in-app alert card, Home @N room badge and game overlay.',
      ],
    },
  },
  {
    version: '1218',
    date: '2026-12-13',
    on: { new: ['linux', 'linux'], better: ['all'] },
    fr: {
      title: 'Audio PipeWire natif et micros Bluetooth sur Linux',
      new: [
        'Linux : détection native de tous les micros et casques Bluetooth (PipeWire) dans les réglages et le dock.',
        'Linux : flux voix et dictée en PipeWire 48 kHz natif (avec repli automatique ALSA si PipeWire est absent).',
      ],
      better: [
        'Rafraîchissement instantané des micros et sorties à l’ouverture des menus du dock et des réglages.',
      ],
    },
    en: {
      title: 'Native PipeWire audio and Bluetooth microphones on Linux',
      new: [
        'Linux: native PipeWire discovery for Bluetooth headsets and microphones in Settings and the voice dock.',
        'Linux: direct 48 kHz PipeWire voice capture, playback, and dictation (ALSA fallback when PipeWire is absent).',
      ],
      better: [
        'Refresh audio input and output lists immediately when opening dock menus or Settings dropdowns.',
      ],
    },
  },
  {
    version: '1217',
    date: '2026-12-13',
    on: { new: ['all'], better: ['linux', 'all'] },
    fr: {
      title: 'Watch intégré sur Linux, activités sur demande et compte à rebours serveur',
      new: [
        'Redémarrage serveur : bandeau de compte à rebours en direct et annonces vocales (10 s à 1 s + retour en ligne).',
      ],
      better: [
        'Watch Together sur Linux : lecteur YouTube et Twitch intégré dans la scène Rooftop sans fenêtre externe ni coupure.',
        'Activités sur demande : Watch Together et Radio ne se lancent jamais tout seuls pour les autres ni hors vocal.',
      ],
    },
    en: {
      title: 'Inline Watch on Linux, opt-in activities, and server reboot countdown',
      new: [
        'Server restart notice: live countdown banner and voice announcements (10 s to 1 s plus back online) for everyone.',
      ],
      better: [
        'Watch Together on Linux: YouTube and Twitch now render inline inside Rooftop with no external window or cutoff.',
        'Strictly opt-in activities: Watch Together and Radio never auto-start for other members or while peeking a room.',
      ],
    },
  },
  {
    version: '1216',
    date: '2026-12-13',
    fr: {
      title: 'Bandeau vocal et radio unifié en une seule barre flottante',
      better: [
        'Vocal + Radio : une seule capsule flottante sombre en haut au lieu de deux barres vertes empilées.',
        'Identité et mouvement : égaliseurs animés émeraude (vocal) et violet (radio) et apparition fluide.',
      ],
    },
    en: {
      title: 'Unified floating voice and radio bar with equalizer motion',
      better: [
        'Voice + Radio: one sleek floating obsidian capsule at the top instead of two stacked green bars.',
        'Visual identity and motion: animated emerald (voice) and violet (radio) equalizers with smooth slide-in.',
      ],
    },
  },
  {
    version: '1215',
    date: '2026-12-13',
    on: { better: ['all', 'all'], fixed: ['web'] },
    fr: {
      title: 'Muselière limitée à 10 secondes avec retour audio et décompte',
      better: [
        'Muselière : dure 10 secondes puis se retire automatiquement, avec décompte en direct sur la scène et l’overlay.',
        'Retour pour la personne muselée : tu entends aussi l’animal en parlant, avec bandeau, micro ambre et son de fin.',
      ],
      fixed: [
        'Web : les cris d’animal jouent bien en continu pendant la parole après le son de pose.',
      ],
    },
    en: {
      title: '10-second muzzle with live countdown and self audio feedback',
      better: [
        'Muzzle: expires automatically after 10 seconds with a live countdown across the stage, menu, and overlay.',
        'Self feedback: the muzzled person hears their chosen animal while speaking, with amber mic cue and end chime.',
      ],
      fixed: [
        'Web: fixed muzzle vocalizations stalling after the initial placement cue.',
      ],
    },
  },
  {
    version: '1214',
    date: '2026-12-13',
    on: { fixed: ['windows', 'linux', 'all'] },
    fr: {
      title: 'Watch Together sans coupure à 44 secondes sur Windows et Linux',
      fixed: [
        'Watch Together (Windows) : lecteur natif Edge WebView2 intégré, fini la coupure son et image à 44 s sur YouTube.',
        'Watch Together (Linux) : fenêtre lecteur synchronisée supervisée sans coupure à 44 s et arrêt audio propre.',
        'Watch Together : reprise auto sur erreur YouTube, puis message clair (Réessayer / YouTube) au lieu du noir.',
      ],
    },
    en: {
      title: 'Watch Together without the 44-second YouTube cutoff on Windows and Linux',
      fixed: [
        'Watch Together (Windows): native embedded Edge WebView2 player fixes the 44-second YouTube audio/video cutoff.',
        'Watch Together (Linux): supervised synced player window avoids the 44-second cutoff and stops audio cleanly.',
        'Watch Together: one-shot recovery on YouTube errors plus a clear Retry / Open on YouTube card instead of black.',
      ],
    },
  },
  {
    version: '1210',
    date: '2026-12-13',
    fr: {
      title: 'Tes salons, favoris, recherche et renommage direct du profil',
      new: [
        'Accueil : tes salons favoris et récents apparaissent d’abord dans « Tes salons », à part de « Salons à découvrir ».',
        'Favoris synchronisés : épingle un salon en favori en 1 clic depuis l’accueil ou son en-tête, sur tous tes appareils.',
        'Recherche directe dans « Salons à découvrir » pour filtrer les salons par nom, sujet, tag ou participant.',
      ],
      better: [
        'Profil : renomme ton profil principal et tes alts en 1 clic en haut de page, sans défiler.',
      ],
    },
    en: {
      title: 'Your rooms, favorites, discover search and top-of-page profile rename',
      new: [
        'Home: your favorited and recent rooms appear first in « Your rooms », separated from « Discover rooms ».',
        'Synced favorites: star or unstar any room in 1 click from Home or the room header across all devices.',
        'Inline search inside « Discover rooms » to filter rooms live by name, topic, tag, or active member.',
      ],
      better: [
        'Profile: rename your main profile and alts in 1 click right at the top of the page without scrolling.',
      ],
    },
  },
  {
    version: '1208',
    date: '2026-12-12',
    fr: {
      title: 'Kick libre en vocal et verrouillage par salon',
      new: [
        'Kick en vocal : chaque membre du vocal peut exclure un participant en 1 clic (10 s d’attente, sauf invités).',
        'Réglages du salon : le propriétaire et les modos peuvent limiter le kick aux modos (le ban reste réservé aux modos).',
      ],
    },
    en: {
      title: 'Open voice kick and per-room mod lock',
      new: [
        'Voice kick: any signed-in member in the call can kick a participant in 1 click (10 s cooldown, never guests).',
        'Room settings: room owners and mods can restrict kick to mods only anytime; bans always stay mods-only.',
      ],
    },
  },
  {
    version: '1207',
    date: '2026-12-12',
    fr: {
      title: 'Sons sniper (kick) et bombe (ban)',
      new: [
        'Kick : un tir de sniper retentit lors d’une expulsion de salon ou de serveur, pour la cible, le modo et le vocal.',
        'Ban : un compte à rebours de bombe suivi d’une explosion se joue lors d’un bannissement (salon, serveur ou global).',
      ],
    },
    en: {
      title: 'Sniper kick and bomb ban sound effects',
      new: [
        'Kick: a sniper rifle shot plays on room or server kicks for the target, the moderator, and everyone in the call.',
        'Ban: an accelerating bomb countdown and explosion plays on room, server, or global bans.',
      ],
    },
  },
  {
    version: '1205',
    date: '2026-12-12',
    on: { better: ['all', 'all'], fixed: ['all', 'all', 'windows', 'windows'] },
    fr: {
      title: 'Soundbox plus réactive, radio, casque coupé, feedback et caméra',
      better: [
        'Soundbox : délai réduit entre les sons (0,5 s en appel), alertes placées au-dessus des cartes et erreurs explicites.',
        'Image du salon modifiable en 1 clic depuis l’en-tête du salon ou son menu contextuel.',
      ],
      fixed: [
        'Couper le casque coupe désormais aussi le son des lives Watch Together (YouTube et Twitch) et des clips en cours.',
        'La dictée vocale du bouton Feedback continue de fonctionner même lorsque ton micro est coupé dans la conversation.',
        'La radio de fond sur Windows ne reste plus bloquée en flux interrompu sur les connexions IPv6/NAT64.',
        'Détection caméra fiabilisée sur Windows et rafraîchissement disponible directement dans les réglages.',
      ],
    },
    en: {
      title: 'Snappier Soundbox, radio, deafen mute, feedback mic and camera',
      better: [
        'Soundbox: faster trigger rate (0.5 s in calls), alerts placed right above member cards and clear upload error toasts.',
        'Room picture can now be changed in 1 click from the room header or room context menu.',
      ],
      fixed: [
        'Deafening now also mutes Watch Together live streams (YouTube and Twitch) and active soundboard clips.',
        'Voice dictation in the Feedback dialog keeps working even when your mic is muted in a call.',
        'Background radio on Windows no longer fails with interrupted stream errors on IPv6/NAT64 connections.',
        'More reliable camera detection on Windows, with a manual refresh button right in Audio and Video settings.',
      ],
    },
  },
  {
    version: '1204',
    date: '2026-12-12',
    fr: {
      title: 'Téléchargements, Soundbox (24 sons) et image de salon',
      new: [
        'Image du salon : les propriétaires et modérateurs peuvent ajouter, changer ou retirer la photo d’un salon.',
      ],
      better: [
        'Soundbox : la limite passe de 12 à 24 sons personnalisés, avec le compteur affiché dans la fenêtre.',
      ],
      fixed: [
        'Les téléchargements de fichiers partagés (audio, vidéo, documents) fonctionnent sur tous les appareils.',
        'L’ajout de sons à la Soundbox affiche clairement la limite et évite les faux messages de succès.',
      ],
    },
    en: {
      title: 'File downloads, 24-sound Soundbox and room picture',
      new: [
        'Room picture: room owners and moderators can add, change or remove a room’s image from room settings.',
      ],
      better: [
        'Soundbox: custom sound limit raised from 12 to 24, with a live counter in the Soundbox panel.',
      ],
      fixed: [
        'Downloading shared files (audio, video, documents) now works reliably on every device.',
        'Adding custom sounds to the Soundbox now shows a clear limit notice instead of silent failures.',
      ],
    },
  },
  {
    version: '1202',
    date: '2026-12-12',
    fr: {
      title: 'Watch Together : fin du son fantôme en arrière-plan',
      fixed: [
        'Watch Together ferme toujours son lecteur vidéo en quittant Rooftop, lors d’une mise à jour ou en tray.',
        'Les anciens lecteurs vidéo restés bloqués en arrière-plan après un arrêt brutal sont nettoyés au démarrage.',
      ],
    },
    en: {
      title: 'Watch Together: no more phantom background audio',
      fixed: [
        'Watch Together now always stops its video player when quitting Rooftop, updating or hiding to the tray.',
        'Stale Watch Together players left behind after an unexpected exit are cleaned up automatically on launch.',
      ],
    },
  },
  {
    version: '1200',
    date: '2026-12-12',
    fr: {
      title: 'Admin : rang Owner, suppression de comptes, logs et avatars',
      new: [
        'Hiérarchie Owner intouchable : suppression définitive de comptes (messages conservés anonymisés) et purge des logs.',
        'Les avatars des membres s’affichent dans la liste, les fiches et l’onglet Équipe de la console d’administration.',
      ],
      better: [
        'Moindre privilège par défaut : les nouveaux membres de l’équipe démarrent en Modérateur au lieu d’Admin complet.',
      ],
    },
    en: {
      title: 'Admin: Owner tier, account deletion, log purge and avatars',
      new: [
        'Untouchable Owner tier: permanently delete accounts (keeping anonymized messages) and delete or clear audit logs.',
        'Member avatars now appear across the user list, account details and Team tab inside the admin console.',
      ],
      better: [
        'Least-privilege defaults: new team members start as Moderator instead of full admin.',
      ],
    },
  },
  {
    version: '1198',
    date: '2026-12-12',
    on: { new: ['all', 'all'], fixed: ['all', 'web windows'] },
    fr: {
      title: 'Administration intégrée au client, rôles et permissions',
      new: [
        'Console d’administration dans l’app (bureau, web, mobile) : shadowbans, bans, isolations, alts et journal d’audit.',
        'Édition directe des rôles et permissions de l’équipe (profils rapides ou à la carte) et des rôles de chaque serveur.',
      ],
      fixed: [
        'Un shadowban levé manuellement protège désormais le compte contre tout redéclenchement automatique par Auto-Shield.',
        'Watch Together stabilisé sur Windows et adapté automatiquement aux petits écrans sur le web.',
      ],
    },
    en: {
      title: 'In-client admin console, roles and permissions',
      new: [
        'Built-in admin console on desktop, web and mobile to manage shadowbans, bans, isolations, alts and the audit log.',
        'Manage team roles and granular permissions (quick presets or per-permission) plus server roles right in the client.',
      ],
      fixed: [
        'Lifting a shadowban manually now protects the account from being re-shadowbanned automatically by Auto-Shield.',
        'Watch Together is more reliable on Windows and adapts cleanly to smaller screens on the web.',
      ],
    },
  },
  {
    version: '1195',
    date: '2026-12-12',
    fr: {
      title: 'Muselière : choix de l’animal pour tous et sons dédiés',
      new: [
        'Choisis l’animal (chien, chat, canard, chèvre, vache, poule) au moment de museler : tout le salon entend le même.',
        'Un son distinct avertit tout le salon vocal quand une muselière est mise (avec son animal) ou retirée.',
      ],
    },
    en: {
      title: 'Muzzle: pick the animal for everyone with on/off sounds',
      new: [
        'Pick the animal (dog, cat, duck, goat, cow, chicken) right when muzzling: everyone in the room hears the same one.',
        'Distinct on/off cues alert everyone in voice the moment a muzzle is placed (with its animal) or removed.',
      ],
    },
  },
  {
    version: '1191',
    date: '2026-12-12',
    on: { new: ['all', 'all'], fixed: ['windows', 'windows'] },
    fr: {
      title: 'Multi-écrans pour les streams et Windows stabilisé',
      new: [
        'Détache un stream dans sa fenêtre ou en Picture-in-Picture, change d’écran en un clic et regarde jusqu’à 9 streams.',
        'Sélecteur d’écran avec carte proportionnelle de tes moniteurs, résolution, taux en Hz et badge Principal.',
      ],
      fixed: [
        'Fini les plantages et blocages complets sur Windows au démarrage, à la réception de messages ou en Watch Together.',
        'Le badge de la barre des tâches et l’icône système ne bloquent plus la fenêtre principale sur Windows.',
      ],
    },
    en: {
      title: 'Multi-screen stream pop-out and Windows stability',
      new: [
        'Pop out any stream to its own window or Picture-in-Picture, switch monitors in one click, and watch up to 9 streams.',
        'Screen picker shows a proportional multi-monitor map with resolution, refresh rate in Hz, and Main display badge.',
      ],
      fixed: [
        'Fixed Windows crashes and complete freezes on startup, unread badge updates, and Watch Together.',
        'Taskbar badge and system tray updates no longer stall or block the main window on Windows.',
      ],
    },
  },
  {
    version: '1189',
    date: '2026-12-12',
    on: { better: ['phones'], fixed: ['web desktop', 'ios', 'desktop'] },
    fr: {
      title: 'Caméra fiable partout et écriture rapide sur téléphone',
      better: [
        'Sur téléphone, barre « Écrire » en bas du salon vocal, bouton Envoyer dédié et clavier sans zoom.',
      ],
      fixed: [
        'Caméra réparée sur Windows, macOS, Linux et web (formats NV12/YUYV/MJPEG, permissions et bascule logicielle auto).',
        'Sons et soundbox rétablis sur iPhone, même en mode silencieux et pendant un appel vocal.',
        'Mise à jour bureau : si le fichier téléchargé a disparu du cache, Rooftop le retélécharge au lieu de bloquer.',
      ],
    },
    en: {
      title: 'Reliable camera everywhere and effortless phone messaging',
      better: [
        'On phones, quick-compose bar right above voice controls, dedicated Send button, and zoom-free iOS keyboard.',
      ],
      fixed: [
        'Fixed camera capture on Windows, macOS, Linux, and web (NV12/YUYV/MJPEG formats, permissions, and software fallback).',
        'Restored app sounds and soundbox playback on iPhone, including in silent mode and during voice calls.',
        'Desktop updater now re-downloads automatically if a cached update file goes missing instead of failing.',
      ],
    },
  },
  {
    version: '1188',
    date: '2026-12-12',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        "Appli de bureau sous Linux : la caméra s'ouvre (elle prenait la mauvaise entrée de la webcam).",
      ],
    },
    en: {
      fixed: [
        "Desktop app on Linux: the camera opens (it picked the webcam's wrong node).",
      ],
    },
  },
  {
    version: '1182',
    date: '2026-12-12',
    fr: {
      title: 'Indicateurs clairs pour la muselière',
      new: [
        'Chaque membre muselé affiche un badge animal, qui a mis la muselière et une bannière dédiée.',
        'Le chat du salon et les alertes en direct indiquent qui a mis ou retiré la muselière sur qui.',
      ],
    },
    en: {
      title: 'Clear indicators for who muzzled whom',
      new: [
        'Muzzled members now show an animal badge, who placed the muzzle, and a live notice banner for them.',
        'Room chat pills and live toasts announce who placed or removed a muzzle on whom.',
      ],
    },
  },
  {
    version: '1180',
    date: '2026-12-12',
    fr: {
      title: 'Couper ou arrêter la musique en 1 clic',
      fixed: [
        'Quitter un salon vocal arrête la radio du salon et couper pour soi reste actif même si la station change.',
        'Boutons explicites Couper et Arrêter sur la radio, Watch Together, le mini-lecteur et le bouton Radio / Watch.',
      ],
    },
    en: {
      title: 'Mute or stop room music in 1 click',
      fixed: [
        'Leaving a voice room stops its radio, and muting for yourself stays off even when the station changes.',
        'Clear Mute and Stop buttons on Radio, Watch Together, the mini player, and the Radio / Watch menu.',
      ],
    },
  },
  {
    version: '1179',
    date: '2026-12-12',
    on: { new: ['all', 'all'], better: ['desktop'] },
    fr: {
      title: 'Radios de fond en direct dans chaque salon',
      new: [
        'Radios 24/7 sans pub (Lofi, Synthwave, FIP, Jazz, Classique, Radio Paradise) ou flux HTTPS Icecast/MP3/AAC.',
        'La musique continue en fond sur Accueil, Messages et en jeu avec un mini-lecteur volume et pause persistant.',
      ],
      better: [
        "Sur desktop, la radio est mixée en stéréo avec annulation d'écho et baisse douce quand un ami parle.",
      ],
    },
    en: {
      title: 'Live background radio streams in every room',
      new: [
        '24/7 ad-free stations (Lofi, Synthwave, FIP, Jazz, Classical, Radio Paradise) or custom HTTPS Icecast/MP3/AAC.',
        'Music keeps playing in the background on Home, Messages, and games with a persistent mini player and volume.',
      ],
      better: [
        'On desktop, radio mixes in stereo with echo cancellation and gentle automatic ducking when friends speak.',
      ],
    },
  },
  {
    version: '1177',
    date: '2026-12-12',
    on: { fixed: ['desktop'] },
    fr: {
      fixed: [
        "Appli de bureau : « Masquer le chat » marche aussi sur un salon où tu n'es pas en vocal.",
      ],
    },
    en: {
      fixed: [
        'Desktop app: « Hide chat » now works in a room you are not in voice in.',
      ],
    },
  },
  {
    version: '1176',
    date: '2026-12-12',
    on: { new: ['all', 'desktop'], better: ['web'] },
    fr: {
      new: [
        'Lecture audio directe en un clic dans le chat (MP3, WAV, OGG, OPUS, WEBA, M4A, AAC, FLAC, AIFF) avec forme d’onde.',
        'Barre de progression cliquable et glissable, volume dédié et pré-écoute avant envoi sur l’application desktop.',
      ],
      better: [
        'Sur le web, cliquer sur la carte d’un son lance ou met en pause la lecture, avec support WAV, OPUS et AIFF.',
      ],
    },
    en: {
      new: [
        'Click any audio attachment in chat to play it directly (MP3, WAV, OGG, OPUS, WEBA, M4A, AAC, FLAC, AIFF).',
        'Interactive waveform scrubbing, dedicated audio volume control, and pre-send preview on the desktop app.',
      ],
      better: [
        'On web, clicking an audio card header plays or pauses immediately, with WAV, OPUS, and AIFF support.',
      ],
    },
  },
  {
    version: '1173',
    date: '2026-12-12',
    fr: {
      new: [
        "Watch Together : regarde des vidéos ou lives YouTube synchronisés en salon avec file d'attente partagée.",
        'Radios & ambiances en 1 clic : Lofi Girl, Synthwave, Chillhop, Jazz Café, Dark Ambient et Piano Classique.',
        "Mode écoute / musique : active l'entrée muette dans un salon pour que chacun rejoigne micro coupé au calme.",
      ],
    },
    en: {
      new: [
        'Watch Together: watch synced YouTube videos or live streams together in any room with a shared queue.',
        'One-click YouTube music and focus presets: Lofi Girl, Synthwave, Chillhop, Jazz Cafe, Dark Ambient, and Piano.',
        'Listening / music room mode: enable mute-on-join so everyone enters quietly with their mic muted by default.',
      ],
    },
  },
  {
    version: '1172',
    date: '2026-12-12',
    on: { new: ['web desktop'], better: ['all', 'all', 'web'] },
    fr: {
      new: [
        'Séparation vocal / discussion ajustable par glisser-déposer (double-clic pour réinitialiser) sur desktop et web.',
      ],
      better: [
        'Profil : 12 avatars affichés d’abord avec « Voir tous les avatars (32) », coche sur l’avatar actif et blocs regroupés.',
        'Libellés clarifiés : « Créer » pour un nouveau salon, « Couleur de la carte de profil », aperçu vocal et absence auto.',
        'Connexion web : champ e-mail avec libellé accessible et accès « Entrer sans compte » mieux mis en avant.',
      ],
    },
    en: {
      new: [
        'Resizable voice / chat split handle on desktop and web (double-click to reset) with minimum widths kept.',
      ],
      better: [
        'Profile: 12 avatars shown first with Show all avatars (32), checkmark on active avatar, and Presence moved after style.',
        'Clearer labels: Create button for new rooms, Profile card colour, Room preview badge, and auto-away Busy note.',
        'Web sign-in: accessible email label and clearer Enter without an account option with instant guest room wording.',
      ],
    },
  },
  {
    version: '1171',
    date: '2026-12-12',
    fr: {
      better: [
        "Départ de salon vocal : retour du souffle de bougie qui s'éteint quand tu quittes ou qu'un ami part.",
      ],
    },
    en: {
      better: [
        'Voice room leave: restored the soft blown-out candle cue when you leave a room or a friend drops out.',
      ],
    },
  },
  {
    version: '1168',
    date: '2026-12-12',
    on: { fixed: ['windows', 'all', 'desktop'] },
    fr: {
      fixed: [
        'Redémarrage de mise à jour sur Windows : plus de fenêtres noires, de double clic ni d’icône fantôme.',
        'Envoi de PDF : les factures et PDF légitimes avec fichiers intégrés passent désormais.',
        'Les fichiers refusés par le filtre de sécurité affichent maintenant une raison claire sur desktop.',
      ],
    },
    en: {
      fixed: [
        'Windows update restart: no more flashing consoles, duplicate launches, or ghost tray icons.',
        'PDF uploads: legitimate invoices and PDFs with embedded files are now accepted.',
        'Files blocked by the security scan now display a clear reason on desktop.',
      ],
    },
  },
  {
    version: '1167',
    date: '2026-12-12',
    fr: {
      new: [
        'Recherche universelle (Ctrl+K) : trouve un ami ou un joueur en vocal et clique sur Rejoindre en un clic.',
        "Bouton Rejoindre direct sur chaque ami en vocal dans la liste d'amis et en haut de sa conversation privée.",
        "Filtres Découvrir sur l'accueil : trie les salons ouverts par Gaming, Pro, Casual ou Streams.",
      ],
      fixed: [
        'Hub partagé : les notifications passent par défaut aux @mentions uniquement pour éviter le spam des salons publics.',
        "Accueil : la carte mise en avant n'affiche plus de salons d'inconnus, uniquement tes amis ou ton salon actif.",
      ],
    },
    en: {
      new: [
        'Universal search (Ctrl+K): find any friend or person live in voice and jump in with a single Join button.',
        'Direct Join button on every friend currently in voice in the friends list and right in their DM header.',
        'Home discovery filters: browse open rooms by Gaming, Pro, Casual, or Streams.',
      ],
      fixed: [
        'Shared Hub: room notifications now default to @mentions only so public rooms stop spamming everyone.',
        'Home spotlight: no longer highlights rooms of strangers, only your friends or your active room.',
      ],
    },
  },
  {
    version: '1166',
    date: '2026-12-12',
    on: { better: ['linux', 'all'] },
    fr: {
      better: [
        'Redimensionnement de la fenêtre fluide au pixel près sur Linux Wayland, sans latence ni saut au relâchement.',
        'Tous les bords et les 4 coins redimensionnent la fenêtre (hors plein écran), avec format compact dès 640 × 520.',
      ],
    },
    en: {
      better: [
        'Smooth, pixel-accurate window resizing on Linux Wayland with zero drag lag or snap-on-release.',
        'All four edges and four corners resize the window (outside fullscreen), down to a compact 640 × 520 size.',
      ],
    },
  },
  {
    version: '1165',
    date: '2026-12-12',
    fr: {
      fixed: [
        "Onglet Messages : n'ouvre plus de salon par erreur et affiche un écran dédié tant qu'aucun ami n'est choisi.",
      ],
    },
    en: {
      fixed: [
        'Messages tab: no longer opens a room by mistake and shows a dedicated screen until you pick a friend.',
      ],
    },
  },
  {
    version: '1164',
    date: '2026-12-12',
    fr: {
      fixed: [
        "Micro ouvert : le son du casque (voix des amis, jeux, vidéos) n'est plus amplifié ni renvoyé dans le salon.",
        "Reprise de parole : plus de saturation ni de pics de volume après une pause d'écoute.",
      ],
    },
    en: {
      fixed: [
        "Open mic: headset sound (friends' voices, games, videos) is no longer amplified or leaked back into the room.",
        'Resuming speech: eliminated brief volume spikes and harsh limiting right after a silent listening pause.',
      ],
    },
  },
  {
    version: '1162',
    date: '2026-12-12',
    fr: {
      better: [
        "Entrée en salon vocal : nouvelle sonnette de porte chaleureuse quand tu entres ou qu'un ami arrive.",
      ],
    },
    en: {
      better: [
        'Voice room entry: new warm house doorbell chime when you step into a room or a friend arrives.',
      ],
    },
  },
  {
    version: '1160',
    date: '2026-12-12',
    fr: {
      new: [
        'Muselière : choisis ton animal dans Notifications & Sons (chien, chat, canard, chèvre, vache, poule) avec aperçu.',
      ],
    },
    en: {
      new: [
        'Muzzle: pick your animal in Notifications & Sounds (dog, cat, duck, goat, cow, chicken) with instant preview.',
      ],
    },
  },
  {
    version: '1158',
    date: '2026-12-12',
    fr: {
      better: [
        'Voix plus naturelles : gain micro plus doux, fins de mots préservées et suppression des crépitements.',
        'Écoute plus fluide : les voix des autres ne coupent plus et restent stables sur les longs appels.',
      ],
      fixed: [
        "Partage d'écran : le son ne se coupe plus lorsqu'on change la source audio en cours de partage.",
        'Push-to-talk et mute : plus de bref écho à la reprise de parole.',
      ],
    },
    en: {
      better: [
        'More natural voices: calmer mic leveling, intact word endings, and no peak roughness.',
        'Smoother playback: remote voices no longer stutter or drop syllables during long calls.',
      ],
      fixed: [
        'Screen sharing: sound no longer goes silent after switching audio sources mid-share.',
        'Push-to-talk and mute: eliminated the brief echo right after unmuting or pressing PTT.',
      ],
    },
  },
  {
    version: '1156',
    date: '2026-12-12',
    fr: {
      better: [
        'Muselière : 6 nouveaux aboiements de chien réalistes, rythme naturel sans répétition et lecture web corrigée.',
      ],
    },
    en: {
      better: [
        'Muzzle: 6 new realistic dog barks, natural cadence with no back-to-back repeats, and fixed web playback.',
      ],
    },
  },
  {
    version: '1154',
    date: '2026-12-12',
    fr: {
      new: [
        'Nouvel onglet Notifications & Sons : réglages par type, aperçu en direct, mode double écran et salons personnalisés.',
      ],
      fixed: [
        'Messages en salon et DM : sons et notifications système fiables, y compris hors vocal, chat replié ou autre espace.',
        "Zone de saisie en salon : passe automatiquement sur deux lignes pour garder toute la largeur d'écriture.",
      ],
    },
    en: {
      new: [
        'New Notifications & Sounds tab: per-event controls, live sound previews, dual-monitor mode, and custom room overrides.',
      ],
      fixed: [
        'Room and DM messages: reliable sounds and OS notifications, including folded chat, out-of-voice, and other spaces.',
        'Room message box: switches cleanly to two rows in narrow panes so typing always keeps full width.',
      ],
    },
  },
  {
    version: '1152',
    date: '2026-12-11',
    fr: {
      fixed: [
        "Salon supprimé en plein vocal : l'appli te déconnecte proprement sans rester bloquée ni afficher d'erreur brute.",
      ],
    },
    en: {
      fixed: [
        'Deleted room during voice: the app disconnects cleanly without staying stuck or showing raw server error codes.',
      ],
    },
  },
  {
    version: '1151',
    date: '2026-12-11',
    fr: {
      better: [
        "Partage d'écran : « Mettre en grand » remplace le mode cinéma, et 30 / 60 images/s disent ce qu'ils gardent.",
      ],
    },
    en: {
      better: [
        'Screen share: « Make it big » replaces theater mode, and 30 / 60 fps say what they keep.',
      ],
    },
  },
  {
    version: '1150',
    date: '2026-12-11',
    on: { fixed: ['desktop', 'all', 'all'] },
    fr: {
      fixed: [
        "Appli de bureau alignée sur le site : nom de l'ami qui appelle, appel refusé à rejoindre, caméra plus en miroir.",
        'Mentions « @Jean Pierre » complètes, bannir demande confirmation, refus affichés en alerte et journal lisible.',
        "Pause dans un salon : le temps qui reste et l'heure de fin à la place de la zone de saisie.",
      ],
    },
    en: {
      fixed: [
        "Desktop app matches the web: caller's name shown, a declined call can be joined, camera no longer mirrored.",
        'Full « @Jean Pierre » mentions, banning asks to confirm, refusals shown as alerts and a readable log.',
        'Paused in a room: time left and end time replace the message box.',
      ],
    },
  },
  {
    version: '1149',
    date: '2026-12-11',
    on: { better: ['all', 'all'], fixed: ['all', 'desktop'] },
    fr: {
      title: 'Studio RP & écriture plus clair, avatar vocal synchronisé',
      better: [
        'Studio unifié avec aperçu direct en vocal et dans le chat, styles rapides en 1 clic et menu Aa complet.',
        'Décorations inline (« abc », ✦ abc ✦, // abc, » abc) collées au texte et fond discret avec barre à gauche.',
      ],
      fixed: [
        "Changer d'alt met à jour l'avatar, le pseudo, la couleur et la petite phrase en direct sur ta tuile vocale.",
        "Les décorations ne sautent plus à la ligne et ne s'étirent plus à droite dans l'app desktop.",
      ],
    },
    en: {
      title: 'Clearer RP & writing studio and live voice avatar sync',
      better: [
        'Unified studio with live voice and chat preview, 1-click quick styles, and a complete Aa composer popover.',
        'Inline decorations (« abc », ✦ abc ✦, // abc, » abc) hug the text with a soft wash and left color bar.',
      ],
      fixed: [
        'Switching alts now updates your avatar, display name, color, and phrase live on your voice stage tile.',
        'Decorations stay on the same line instead of wrapping or stretching to the right edge on desktop.',
      ],
    },
  },
  {
    version: '1147',
    date: '2026-12-11',
    fr: {
      title: 'Profils RP et écriture expressive façon mIRC / MSN',
      new: [
        "Crée jusqu'à 3 alts RP en plus de ton profil par défaut : pseudo, avatar, phrase, bio, couleur et teinte de fond.",
        'Change de profil en un clic en haut à droite, lie un alt à un serveur, ou écris vite avec un préfixe (k:).',
        'Écriture expressive : 5 polices, couleurs alternées, dégradé, pilule, souligné coloré, cadres et RP (*action*).',
        'Confort lecteur : contraste auto sur thème sombre ou clair, badge @compte vérifié et mode Vue sobre à tout moment.',
      ],
    },
    en: {
      title: 'RP profiles and expressive mIRC / MSN chat styles',
      new: [
        'Create up to 3 RP alts alongside your default profile: display name, avatar, phrase, bio, main color, and tint.',
        'Switch profiles in one click from the top pill, bind an alt per server, or post fast with a prefix (like k:).',
        'Expressive writing: 5 fonts, alternating colors, gradient, pill, colored underline, frames, and RP (*action*).',
        'Reader comfort: automatic dark and light contrast, verified @handle badge, and Sober View at any time.',
      ],
    },
  },
  {
    version: '1144',
    date: '2026-12-11',
    fr: {
      fixed: [
        'Ton statut revient en haut à droite : pastille sur ton avatar, ta phrase au survol, et un clic pour le changer.',
      ],
    },
    en: {
      fixed: [
        'Your status is back at the top right: a dot on your avatar, your line on hover, and one click to change it.',
      ],
    },
  },
  {
    version: '1143',
    date: '2026-12-11',
    fr: {
      better: [
        "Accès direct aux réglages et à la suppression d'un salon depuis l'accueil, avec nettoyage automatique de son chat.",
      ],
    },
    en: {
      better: [
        'Direct room settings and deletion right from Home, automatically cleaning up its chat.',
      ],
    },
  },
  {
    version: '1142',
    date: '2026-12-11',
    fr: {
      fixed: [
        "Chaque salon a de nouveau son propre chat : son historique, ses wizz et tout ce qui s'y passe restent chez lui.",
      ],
    },
    en: {
      fixed: [
        'Every room has its own chat again: its history, its nudges and everything that happens stay in it.',
      ],
    },
  },
  {
    version: '1141',
    date: '2026-12-11',
    on: { better: ['phones', 'phones'] },
    fr: {
      better: [
        "Barre d'onglets du bas conservée dans les salons et conversations sur téléphone pour naviguer en un clic.",
        "L'onglet Profil sur téléphone affiche ta photo de profil et ton statut en direct.",
      ],
    },
    en: {
      better: [
        "Keep the bottom tab bar visible inside rooms and private chats on phone for one-tap switching.",
        "Show your own profile picture and live status dot inside the mobile Profile tab.",
      ],
    },
  },
  {
    version: '1140',
    date: '2026-12-11',
    fr: {
      better: [
        "Les 8 sons Rooftop de la Soundbox ont été refaits dans la signature sonore de l'app, plus douce et homogène.",
      ],
      fixed: [
        "Une voix boostée rallume bien l'indicateur de parole.",
      ],
    },
    en: {
      better: [
        "All 8 Rooftop Soundbox clips redesigned to match the app's warm sound identity.",
      ],
      fixed: [
        'A boosted voice lights up as speaking again.',
      ],
    },
  },
  {
    version: '1137',
    date: '2026-12-11',
    fr: {
      new: [
        "Muselière : clic droit sur quelqu'un, et quand il parle tu entends un chien aboyer. Rien ne change pour lui.",
      ],
    },
    en: {
      new: [
        'Muzzle: right-click someone and a dog barks whenever they speak, for you alone. Nothing changes for them.',
      ],
    },
  },
  {
    version: '1135',
    date: '2026-12-11',
    fr: {
      fixed: [
        "Feedback : ce que tu tapes ne part plus dans le chat du salon, et les images jointes s'agrandissent au clic.",
      ],
    },
    en: {
      fixed: [
        'Feedback: what you type no longer lands in the room chat, and attached images open bigger on click.',
      ],
    },
  },
  {
    version: '1134',
    date: '2026-12-11',
    fr: {
      better: [
        "Changer la taille ou les images/s pendant un partage d'écran s'applique tout de suite, sans fenêtre de choix.",
      ],
    },
    en: {
      better: [
        'Changing size or frame rate while sharing your screen applies right away, with no picker.',
      ],
    },
  },
  {
    version: '1133',
    date: '2026-12-11',
    fr: {
      fixed: [
        'Plus de bande noire vide sous la barre du haut : salon, messages et réglages commencent juste dessous.',
      ],
    },
    en: {
      fixed: [
        'No more empty black strip under the top bar: rooms, messages and settings start right below it.',
      ],
    },
  },
  {
    version: '1132',
    date: '2026-12-11',
    on: { new: ['phones', 'phones'], better: ['phones'], fixed: ['phones'] },
    fr: {
      new: [
        "Onglets mobile en bas de l'écran (Accueil, Messages, Profil) avec en-tête contextuel, recherche et ajout d'ami.",
        "Onglets Vocal et Chat dans chaque salon sur téléphone, avec compteur de non-lus et plein écran pour le clavier.",
      ],
      better: [
        "Messages sur téléphone : tri Récents ou En ligne, et conversations privées en plein écran sans barre redondante.",
      ],
      fixed: [
        "Barre d'onglets Profil sur téléphone corrigée, suppression du double dock vocal et respect des encoches iPhone.",
      ],
    },
    en: {
      new: [
        "Mobile bottom tabs (Home, Messages, Profile) with contextual header, quick search, and add-friend actions.",
        "Voice and Chat tabs inside live rooms on phone, with unread badge and full-height chat above the keyboard.",
      ],
      better: [
        "Mobile Messages now supports Recent and Online sorting, with full-screen private chats.",
      ],
      fixed: [
        "Fixed clipped Profile tabs on phone, removed the duplicate voice dock on Messages, and fixed iPhone safe areas.",
      ],
    },
  },
  {
    version: '1131',
    date: '2026-12-11',
    fr: {
      better: [
        "Marges, espacements et bordures uniformisés entre la barre haute, les salons, les messages et le pied de fenêtre.",
        "Barre d'état inférieure restaurée avec latence vocale, mises à jour, Feedback et numéro de version.",
        "Salons sur l'Accueil : image carrée arrondie, sujet visible et un seul bouton Rejoindre (clic carte pour ouvrir).",
        "Icônes Soundbox, Outils et Pièce jointe redessinées avec des contours nets, et textes français harmonisés.",
      ],
    },
    en: {
      better: [
        "Unified margins, spacing, and hairline borders across top bar, rooms, messages, settings, and bottom status bar.",
        "Restored the bottom status bar with live voice telemetry, update status, Feedback, and version pill.",
        "Home room cards now feature rounded-square covers, room topics, and a single Join button (click card to open).",
        "Redesigned Soundbox, Audio Tools, and Attachment icons with crisp clean paths.",
      ],
    },
  },
  {
    version: '1130',
    date: '2026-12-11',
    fr: {
      new: [
        "Barre supérieure fixe sans décalage entre Accueil, Messages, Salon et Profil, avec recherche rapide Ctrl K.",
        "Bandeau vert dédié en haut pour revenir dans ton salon vocal en un clic, avec micro, casque et raccrocher.",
        "Nouvel Accueil : présence des amis, carte Hero en direct, lancement avec tes amis dispo et découverte.",
        "Messages triés par Récents ou présence (En vocal, En ligne, Hors ligne), et un seul bouton Profil.",
      ],
    },
    en: {
      new: [
        "Fixed top bar with zero layout shift across Home, Messages, Rooms, and Profile, plus universal Ctrl K search.",
        "Dedicated emerald return banner whenever you browse away from voice, with quick mute, deafen, and hang up.",
        "Redesigned Home: live friends rail, Hero spotlight, room launch with free friends, and filterable discovery.",
        "Messages sorted by Recent or Presence (In voice, Online, Offline), and one single Profile button at top right.",
      ],
    },
  },
  {
    version: '1129',
    date: '2026-12-11',
    on: { new: ['all', 'all', 'all', 'phones'] },
    fr: {
      new: [
        "Fini les serveurs et espaces : Rooftop se concentre sur l'Accueil, les Salons et ton Profil.",
        "Nouvel Accueil vivant : tes amis en vocal, tes amis en ligne, lancer un salon et découvrir des salons ouverts.",
        "Dans un salon, plein écran : vocal et partage d'écran à gauche, chat à droite sur ordinateur, en vertical sur mobile.",
        "Navigation mobile à trois onglets en bas (Accueil, Messages, Profil), masqués automatiquement en salon.",
      ],
    },
    en: {
      new: [
        "No more servers or spaces: Rooftop focuses strictly on Home, Rooms, and your Profile.",
        "Living Home feed: friends in voice, online friends, instant room launch, and open rooms to discover.",
        "Immersive rooms with no sidebar: voice and streams on the left, chat on the right on desktop, stacked on mobile.",
        "Three bottom tabs on mobile (Home, Messages, Profile) that hide automatically once you enter a room.",
      ],
    },
  },
  {
    version: '1128',
    date: '2026-12-11',
    fr: {
      new: [
        "Webhooks entrants par salon : connecte GitHub, tes builds ou tout outil compatible Discord en un lien.",
        "Cartes riches dans le chat pour tes intégrations, avec domaine visible et sécurité renforcée.",
      ],
    },
    en: {
      new: [
        "Incoming webhooks per room: connect GitHub, your builds, or any Discord webhook tool with one link.",
        "Rich integration cards in chat with visible link domains and strict security by default.",
      ],
    },
  },
  {
    version: '1127',
    date: '2026-12-11',
    on: { new: ['all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'desktop', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'desktop'], better: ['all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'all', 'phones', 'desktop', 'all', 'all', 'all', 'all'], fixed: ['all', 'all', 'all', 'all', 'web'] },
    fr: {
      new: [
        "Espaces : crée celui de ton groupe, public ou privé, puis copie son lien pour inviter tes potes.",
        "Lien d'espace : il s'ouvre dans l'appli. Un pote sans compte entre comme invité, avec un prénom.",
        "Changer d'espace : clique sur le nom de l'espace, en haut de la colonne.",
        "Page Espaces : cherche un espace par son nom, ou rejoins ceux où le plus de monde parle.",
        "Accueil : tes potes en vocal, rangés par salon, avec un bouton Rejoindre pour chaque groupe.",
        "Ctrl+K : tape quelques lettres pour aller dans un salon, chez un pote ou dans un espace.",
        "Loupe : cherche dans les messages, avec des filtres comme de:Velka ou dans:général.",
        "Épinglés : jusqu'à 50 par salon. « 3 épinglés » en haut du salon ouvre la liste.",
        "Copier le lien du message : ce lien ouvre le salon pile sur ce message.",
        "Mise en forme : gras, italique, code et spoiler dans tes messages.",
        "Couper un salon : 15 min, 1 h, 8 h ou jusqu'à demain 8 h. Le son revient tout seul.",
        "Qualité du stream : choisis la taille, jusqu'à 1440p, et 30 ou 60 images par seconde.",
        "Repartager : dans l'appli de bureau, relance ton dernier partage d'écran en un clic.",
        "Onglet Modération : dans les réglages du salon, les signalements et le journal des modos.",
        "Pause : un modo peut faire taire quelqu'un de 10 min à 1 semaine. Il lit, mais n'écrit plus.",
        "Mode lent : chacun attend de 10 s à 5 min entre deux messages, sauf les modos.",
        "Bloquer : depuis la carte d'une personne. Tu ne vois plus ses messages et tu ne l'entends plus.",
        "Qualité du spectateur : choisis parmi les tailles que le streamer envoie vraiment.",
        "Marquer comme lu : sur un salon, ou Tout marquer comme lu d'un coup.",
        "Bannir et effacer : retire quelqu'un et ses messages des dernières 24 h.",
        "Invités refusés : le propriétaire d'un salon peut le fermer aux invités sans compte.",
        "Lecteurs d'écran : l'appli de bureau lit les salons, les messages et les boutons à voix haute.",
      ],
      better: [
        "La barre au-dessus du salon disparaît : tu gagnes de la place pour les gens et le texte.",
        "La recherche est au milieu de la barre du haut : « Rechercher dans Mon serveur ».",
        "Inviter est dans le salon, à côté de son nom. « Inviter des potes » quitte la barre du haut.",
        "Replier la colonne ou le texte : un bouton à chaque bout de la barre du haut.",
        "La barre du haut est la même partout : maison, Espaces, Messages.",
        "Un message qui te mentionne n'a plus de fond coloré. Seul ton @pseudo ressort.",
        "La carte verte « Mon serveur · Général » n'a plus de croix. Pour partir, Raccrocher.",
        "Regarder un autre espace ne coupe plus ton vocal. Tu restes avec ton groupe.",
        "On rejoint le vocal avec le bouton Rejoindre, plus par double clic. « Revenir dans » reste 8 s.",
        "Un message qui n'est pas parti reste grisé et repart tout seul. Sinon, un bouton Réessayer s'affiche.",
        "Ton dernier message lu est le même sur tous tes appareils. Le salon s'ouvre au premier non lu.",
        "Quand tu réponds à quelqu'un, il est prévenu. « @ prévenir » dans la barre de réponse l'évite.",
        "Ton téléphone ne sonne plus quand tu es devant l'ordinateur, sauf pour les appels.",
        "Dans l'appli de bureau, un salon de 10 000 messages défile sans ralentir.",
        "En stream, le son suit ce que tu montres. Une fenêtre envoie son son, un écran entier celui du PC.",
        "Messages remplace Amis. Tes potes en vocal sont en haut, ceux hors ligne en gris en bas.",
        "Il n'y a plus de salons privés dans un espace. Ceux qui sont dans l'espace voient tous ses salons.",
        "Si le propriétaire part, le plus ancien modo reprend le salon.",
      ],
      fixed: [
        "Mentionner « @Jean Pierre » ne prévient plus Jean à sa place.",
        "Un micro coupé par un modo reste coupé, même si la personne part et revient.",
        "Un texte trop long n'est plus coupé. Le compteur s'affiche et propose de l'envoyer en fichier.",
        "Le correcteur d'orthographe est de retour dans la zone de saisie.",
        "Dans le web, cliquer sur une réaction ou sur Répondre marche de nouveau à chaque fois.",
      ],
    },
    en: {
      new: [
        "Spaces: create one for your group, public or private, then copy its link to invite friends.",
        "Space links: they open in the app. A friend without an account gets in as a guest, with a name.",
        "Switch spaces: click the space name at the top of the sidebar.",
        "Spaces page: search for a space by name, or join the ones where the most people are talking.",
        "Home: your friends in voice, grouped by room, with a Join button for each group.",
        "Ctrl+K: type a few letters to jump to a room, a friend, or a space.",
        "Search: look through messages with filters like from:Velka or in:general.",
        "Pins: up to 50 per room. « 3 pinned » at the top of the room opens the list.",
        "Copy message link: that link opens the room right on that message.",
        "Formatting: bold, italic, code, and spoilers in your messages.",
        "Mute a room: 15 min, 1 h, 8 h, or until 8 am tomorrow. Sound comes back by itself.",
        "Stream quality: pick the size, up to 1440p, and 30 or 60 frames per second.",
        "Reshare: in the desktop app, restart your last screen share in one click.",
        "Moderation tab: in the room settings, reports and the log of what mods did.",
        "Pause: a mod can silence someone for 10 min up to 1 week. They can read, but not write.",
        "Slow mode: everyone waits 10 s to 5 min between two messages, except mods.",
        "Block: from someone's card. You no longer see their messages or hear their voice.",
        "Viewer quality: pick from the sizes the streamer really sends.",
        "Mark as read: on one room, or Mark all as read at once.",
        "Ban and delete: remove someone and their messages from the last 24 h.",
        "No guests: a room owner can close it to guests without an account.",
        "Screen readers: the desktop app reads rooms, messages and buttons out loud.",
      ],
      better: [
        "The bar above the room is gone: more space for people and text.",
        "Search sits in the middle of the top bar: « Search in My server ».",
        "Invite sits in the room, next to its name. « Invite friends » leaves the top bar.",
        "Fold the sidebar or the text: one button at each end of the top bar.",
        "The top bar is the same everywhere: home, Spaces, Messages.",
        "A message that mentions you no longer has a colored background. Only your @name stands out.",
        "The green « My server · General » card has no cross anymore. To leave, Hang up.",
        "Looking at another space no longer cuts your voice. You stay with your group.",
        "You join voice with the Join button, no more double click. « Back to » stays for 8 s.",
        "A message that did not go out stays grey and retries by itself. If not, a Retry button shows up.",
        "Your last read message is the same on all your devices. A room opens at the first unread one.",
        "When you reply to someone, they are notified. « @ notify » in the reply bar turns it off.",
        "Your phone stays quiet while you are at your computer, except for calls.",
        "In the desktop app, a room with 10,000 messages scrolls without slowing down.",
        "When streaming, sound follows what you show. A window sends its own sound, a full screen the PC's.",
        "Messages replaces Friends. Friends in voice are on top, offline ones in grey at the bottom.",
        "There are no more private rooms inside a space. Whoever is in the space sees all its rooms.",
        "If the owner leaves, the oldest mod takes over the room.",
      ],
      fixed: [
        "Mentioning « @Jean Pierre » no longer notifies Jean instead.",
        "A mic muted by a mod stays muted, even if the person leaves and comes back.",
        "Text that is too long is no longer cut. A counter shows up and offers to send it as a file.",
        "Spellcheck is back in the message box.",
        "On the web, clicking a reaction or Reply works every time again.",
      ],
    },
  },
  {
    version: '908',
    date: '2026-12-11',
    fr: {
      fixed: [
        "La détection micro reste active pendant les discussions ou partages de jeu, et récupère vite après une toux.",
        "Seuil manuel plus lisible en thème clair, menu micro aligné et bouton Réactiver si le micro est coupé.",
      ],
    },
    en: {
      fixed: [
        "Quiet mics stay detected while friends talk or stream a game and recover immediately after a cough or bump.",
        "Sharper manual threshold contrast on Paper theme, aligned mic menu options, and one-click unmute in Settings.",
      ],
    },
  },
  {
    version: '907',
    date: '2026-12-11',
    fr: {
      better: [
        "Sensibilité micro automatique activée par défaut : chaque voix est détectée sans régler de seuil.",
        "Réglages micro simplifiés à l'essentiel, avec les options avancées repliées par défaut.",
      ],
      fixed: [
        "Les micros faibles, casques et interfaces XLR ne sont plus coupés et remontent à un volume clair.",
        "Le test micro des réglages reste actif en défilant et suit les changements de micro système.",
      ],
    },
    en: {
      better: [
        "Automatic mic sensitivity is now on by default so every voice is detected without tuning a threshold.",
        "Simplified microphone settings to the essentials, with advanced overrides tucked away by default.",
      ],
      fixed: [
        "Quiet headsets, dynamic mics, and XLR interfaces are no longer cut off and level up cleanly.",
        "The Settings mic test now works when scrolling or outside calls and tracks system mic changes.",
      ],
    },
  },
  {
    version: '906',
    date: '2026-12-11',
    on: { new: ['all'], better: ['all', 'all'], fixed: ['linux'] },
    fr: {
      new: [
        "Ajout manuel de plusieurs images au feedback (jusqu'à 6 captures, collage Ctrl+V, glisser-déposer ou capture).",
      ],
      better: [
        "Toutes les notifications partagent désormais le même format de carte soigné, aligné et fermable en un clic.",
        "Après une mise à jour, Rooftop vous remet automatiquement dans votre salon vocal avec vos réglages exacts.",
      ],
      fixed: [
        "La capture d'écran automatique du feedback fonctionne maintenant sur Linux Wayland sans blocage.",
      ],
    },
    en: {
      new: [
        "Attach multiple manual images to feedback (up to 6 screenshots via file picker, Ctrl+V paste, drag-drop, or capture).",
      ],
      better: [
        "Every in-app notification now shares one unified, aligned card design with a consistent icon badge and close button.",
        "After an update restart, Rooftop automatically reconnects you to your voice room with your exact call state.",
      ],
      fixed: [
        "Automatic feedback screenshots now capture reliably on Linux Wayland instead of failing silently.",
      ],
    },
  },
  {
    version: '905',
    date: '2026-12-11',
    fr: {
      better: [
        "La fenêtre de feedback affiche un aperçu clair de la capture d'écran avec zoom et reprise avant l'envoi.",
      ],
      fixed: [
        "Taper un commentaire après un appel reste bien dans la carte de note au lieu de basculer dans le salon.",
      ],
    },
    en: {
      better: [
        "The feedback window shows a clear screenshot preview with expand and retake controls before sending.",
      ],
      fixed: [
        "Typing a post-call rating comment now stays inside the rating card instead of jumping to room chat.",
      ],
    },
  },
  {
    version: '903',
    date: '2026-12-10',
    on: { new: ['desktop'], better: ['all', 'all', 'all'], fixed: ['all'] },
    fr: {
      new: [
        "Options de démarrage et de barre système : ouvrir réduit, fermer ou réduire en arrière-plan.",
      ],
      better: [
        "Démarrage instantané grâce au cache local et aux aperçus de chargement.",
        "Vrais curseurs de volume au clic ou au glisser dans le menu contextuel.",
        "Les bulles de la boîte à sons flottent au-dessus du groupe avec le nom du joueur sans masquer les visages.",
      ],
      fixed: [
        "Couper le son affiche bien le micro et le casque barrés dans la colonne de gauche et le salon.",
      ],
    },
    en: {
      new: [
        "Startup and system tray controls: start minimized, close to tray, or minimize to tray.",
      ],
      better: [
        "Instant startup with local caching and smooth loading placeholders.",
        "Real draggable volume sliders (click or drag) in the context menu.",
        "Soundbox labels float above the group with who played them, keeping seats and faces clear.",
      ],
      fixed: [
        "Muting sound now shows both crossed mic and crossed headphones in the sidebar and room list.",
      ],
    },
  },
  {
    version: '882',
    date: '2026-12-10',
    on: { new: ['all', 'all'], fixed: ['linux', 'all'] },
    fr: {
      new: [
        "108 emojis dessinés dans la DA Rooftop, intégrés au picker, aux réactions, au chat et à la saisie.",
        "ModBot Basic activable gratuitement sur tous les salons, séparé de ModBot Premium (IA, vision, voix).",
      ],
      fixed: [
        "Tous les emojis s'affichent en couleur sur Linux, sans contours blancs monochromes.",
        "Les boutons lecture et pause des clips et enregistrements utilisent les icônes Rooftop.",
      ],
    },
    en: {
      new: [
        "108 custom emojis drawn in Rooftop's art style across the picker, reactions, chat, and input.",
        "ModBot Basic is now free on all rooms, separate from ModBot Premium (AI, vision, voice, recaps).",
      ],
      fixed: [
        "All emojis render in full colour on Linux instead of monochrome white outlines.",
        "Play and pause controls in clips and recordings now use Rooftop icons.",
      ],
    },
  },
  {
    version: '879',
    date: '2026-12-10',
    fr: {
      new: [
        "Nouveau son Wizz « Rhodes Crépuscule » (plus franc et calé sur la DA audio de Rooftop).",
        "24 couleurs de carte de profil avec barre arc-en-ciel et aperçu au survol.",
        "Pastille REC avec chrono en haut de la fenêtre pour savoir qui enregistre et revenir au salon en un clic.",
      ],
      better: [
        "Les bulles de la boîte à sons s'animent au-dessus des sièges sans décaler la scène.",
        "Clic droit « Message privé » accessible depuis la barre latérale, le chat et les fiches membres.",
      ],
      fixed: [
        "Votre propre avatar s'allume bien dès que vous parlez, y compris dans l'aperçu du salon.",
      ],
    },
    en: {
      new: [
        "New Twilight Rhodes Wizz sound, punchier and tuned to Rooftop's audio palette.",
        "24 profile card colours with a rainbow picker bar and hover preview.",
        "Top-bar REC pill with timer showing active recorders and jumping back to the call in one click.",
      ],
      better: [
        "Soundbox bubbles animate cleanly above seats without shifting the stage layout.",
        "Right-click private message available across the sidebar, chat, and member views.",
      ],
      fixed: [
        "Your own avatar reliably lights up when you speak, including in the room peek.",
      ],
    },
  },
  {
    version: '855',
    date: '2026-12-10',
    fr: {
      better: [
        "Nouveaux sons de base : Wizz Marimba & Verre Fumé, notif DM Toc-Toc et entrée/sortie de salon Pop Tactile.",
      ],
    },
    en: {
      better: [
        "New default sounds: Smoked Glass Marimba nudge, Glass Knock DM alert, and Tactile Pop room join/leave cues.",
      ],
    },
  },
  {
    version: '852',
    date: '2026-12-10',
    fr: {
      new: [
        "Raccourcis clavier globaux dans Réglages > Audio & Vidéo pour couper/rétablir le micro et la sourdine, même en jeu.",
      ],
      better: [
        "Combinaisons (Ctrl, Maj, Alt, boutons souris), protection de la touche Push-to-Talk et rappel dans les infobulles.",
      ],
    },
    en: {
      new: [
        "Global keyboard shortcuts in Settings > Audio & Video to toggle mute and deafen from anywhere, even in-game.",
      ],
      better: [
        "Supports chords (Ctrl, Shift, Alt, mouse buttons), protects your push-to-talk key, and shows shortcuts in tooltips.",
      ],
    },
  },
  {
    version: '848',
    date: '2026-12-10',
    fr: {
      fixed: [
        "L'heure des messages et les séparateurs Aujourd'hui / Hier suivent désormais votre fuseau horaire dans tous les pays.",
      ],
    },
    en: {
      fixed: [
        "Message times and Today / Yesterday dividers now follow your local timezone and daylight saving rules worldwide.",
      ],
    },
  },
  {
    version: '846',
    date: '2026-12-10',
    on: { new: ['all', 'linux'], better: ['all', 'all', 'all'], fixed: ['all', 'linux'] },
    fr: {
      new: [
        "6 nouvelles ambiances de carte profil dans Réglages : Rose, Turquoise, Sunset, Indigo, Prune et Or (12 au total).",
        "Sur Linux, choix de la fenêtre puis sélection ou changement de l'audio d'une app en direct sans couper la vidéo.",
      ],
      better: [
        "Votre aperçu de partage d'écran est désormais en HD nette, même avec votre jeu au premier plan.",
        "Mode 4K net enrichi d'un palier 1080p fluide pour garder une image propre sur toutes les connexions.",
        "Mentions @ compatibles avec les pseudos contenant des espaces et cartes LIVE entièrement cliquables.",
      ],
      fixed: [
        "Les partages d'écran ne se figent plus et ne disparaissent plus après une micro-coupure réseau.",
        "Capture audio des jeux et apps sous Linux fiable, et bouton muet masqué lorsque le partage est sans son.",
      ],
    },
    en: {
      new: [
        "6 new profile card ambiance gradients in Settings: Rose, Teal, Sunset, Indigo, Plum, and Gold (12 total).",
        "On Linux, pick your window or screen first, then choose or switch per-app stream audio live without stopping video.",
      ],
      better: [
        "Your own screen-share preview now stays crisp in HD, even while your game runs in the foreground.",
        "Sharp 4K mode adds a smooth 1080p middle tier so viewers keep a crisp picture on any connection.",
        "@mentions now work with spaced nicknames, and active LIVE stream cards are clickable across the whole card.",
      ],
      fixed: [
        "Screen shares no longer freeze or vanish for viewers after a brief network reconnect.",
        "Linux game and app audio capture now binds reliably, and the mute toggle stays hidden when sharing without audio.",
      ],
    },
  },
  {
    version: '842',
    date: '2026-12-09',
    on: { new: ['all', 'all', 'all', 'all'], better: ['all', 'all', 'desktop'], fixed: ['all', 'all', 'mac'] },
    fr: {
      new: [
        "Nouveau choix de partage d'écran : onglets Jeux, Fenêtres et Écrans avec aperçus en direct et recherche.",
        "Partage audio par fenêtre ou jeu : capturez le son d'une seule app sans diffuser celui du reste du PC.",
        "Modes Cinéma et Plein écran pour regarder un stream en grand tout en gardant les participants visibles.",
        "Carte rapide d'avis après un vocal pour noter votre appel et faire remonter un souci en un clic.",
      ],
      better: [
        "Les lives apparaissent en cartes LIVE cliquables (avatar, spectateurs, bouton Regarder) et se ferment avec ✕.",
        "Grille de streams jusqu'à 3 colonnes, participants affichés en dessous et indicateur de qualité en ambre.",
        "Compteur rouge des mentions @ non lues sur chaque salon et notifications bureau réservées aux mentions.",
      ],
      fixed: [
        "Les salons en sourdine restent totalement silencieux, même lorsqu'on vous mentionne avec @.",
        "Le label de votre partage affiche désormais la résolution et la fréquence d'images réellement envoyées.",
        "Son des apps macOS (processus enfants inclus) et sortie du plein écran avec Échap désormais fiables.",
      ],
    },
    en: {
      new: [
        "New screen-share picker with Games, Windows, and Screens tabs, live thumbnails, search, and last source on top.",
        "Per-app share audio: capture sound from a single window or game without leaking the rest of your computer.",
        "Theater and native Fullscreen stream views keep room participants in sight, with hover controls and Escape to exit.",
        "Quick post-voice rating card to score call quality and share feedback in one click after a session.",
      ],
      better: [
        "Active streams appear as clickable LIVE cards (avatar, viewer count, Watch button) and close with an ✕ button.",
        "Adaptive stream grid (up to 3 columns) with participant tiles underneath and an amber badge if quality drops.",
        "Red unread @mention badges beside each room and desktop notification toasts limited to direct mentions.",
      ],
      fixed: [
        "Muted rooms now stay completely silent with no badge or alert, even when someone tags you with @.",
        "Your own stream badge now displays the real resolution and frame rate being sent instead of fixed defaults.",
        "macOS window audio now captures helper processes reliably, and Escape cleanly exits fullscreen stream view.",
      ],
    },
  },
  {
    version: '788',
    date: '2026-12-09',
    on: { new: ['all', 'all', 'all', 'all'], better: ['all', 'all', 'all'], fixed: ['all', 'web'] },
    fr: {
      new: [
        "Navigation repensée : onglets Salons et Amis séparés à gauche, colonnes repliables et entrée directe sur Rooftop.",
        "Édition et suppression de vos messages dans les salons et messages privés (les modérateurs peuvent nettoyer un salon).",
        "ModBot : écoute vocale Premium, lien /recap partageable et résumé envoyé aux participants en message privé.",
        "32 nouveaux avatars prédéfinis disponibles dans les réglages du profil, dont la mascotte chat Rooftop.",
      ],
      better: [
        "Double-clic sur un salon pour entrer directement en vocal, avec affichage en temps réel des personnes présentes.",
        "Réglages de salon simplifiés en deux onglets (Salon et Membres) et gestion des modérateurs déplacée dans Compte.",
        "Mentions @ plus pertinentes (personnes du salon et amis) et sons de la Soundbox sans bruit dans le chat.",
      ],
      fixed: [
        "Les liens d'invitation ouvrent désormais directement le bon salon ou ajoutent votre ami après connexion.",
        "Affichage en temps réel des spectateurs d'un partage d'écran dans le navigateur comme dans l'app bureau.",
      ],
    },
    en: {
      new: [
        "Redesigned navigation: separate Rooms and Friends tabs on the left, collapsible columns, and direct entry to Rooftop.",
        "Edit and delete your own messages in rooms and direct messages, and room leaders can remove messages in their room.",
        "ModBot: Premium voice listening, shareable /recap links, and automatic participant summaries in direct messages.",
        "32 preset anime avatars now available in profile settings, including the Rooftop cat mascot.",
      ],
      better: [
        "Double-click a room to join voice right away, with live occupants shown directly under each room.",
        "Simplified room settings into two tabs (Room and Members) and moved server mods and bans into Account settings.",
        "Smarter @ mentions focused on room members and friends, and Soundbox clips no longer clutter the room chat.",
      ],
      fixed: [
        "Invite links now land directly in the target room or complete adding your friend right after sign-in.",
        "Live screen-share viewer list now works consistently in the browser just like in the desktop app.",
      ],
    },
  },
  {
    version: '655',
    date: '2026-12-09',
    fr: {
      new: [
        "ModBot : timeouts (/bot mute 10m), historique privé (/bot logs), assistant @ModBot et anti-raid auto.",
        "ModBot : modération des images et option de modération vocale dans les réglages du salon.",
      ],
      fixed: [
        "Partage d'écran et caméra ne bloquent plus avec un faux message vocal après un changement de salon.",
      ],
    },
    en: {
      new: [
        "ModBot: temporary timeouts (/bot mute 10m), private logs (/bot logs), @ModBot assistant, and auto anti-raid.",
        "ModBot: automatic image moderation and optional voice moderation switch in room settings.",
      ],
      fixed: [
        "Screen sharing and camera no longer hit a false 'Join a voice room' error after switching rooms.",
      ],
    },
  },
  {
    version: '645',
    date: '2026-12-08',
    fr: {
      fixed: [
        "Correction d'un crash immédiat à l'ouverture d'un salon ou d'un message privé lors de l'affichage du chat.",
      ],
    },
    en: {
      fixed: [
        "Fixed an immediate crash when opening a room or direct message with chat text.",
      ],
    },
  },
  {
    version: '643',
    date: '2026-12-08',
    on: { new: ['all', 'all', 'all', 'all'], better: ['all', 'all'], fixed: ['web phones', 'all', 'all'] },
    fr: {
      new: [
        "Liste cliquable des spectateurs d'un partage d'écran avec avatars et statut en direct.",
        "Recherche dans la Soundbox, coupe rapide du son et barre de volume glissable.",
        "Bouton flottant pour revenir en bas du chat avec le compteur de messages non lus.",
        "Partage de fichiers 3D dans le chat et onglet dédié Agent IA dans les Réglages.",
      ],
      better: [
        "Épinglage rapide des serveurs depuis Explorer et tri amélioré des groupes et messages privés non lus.",
        "Confirmation avant de changer de serveur pendant un appel, avatars colorés et bouton de test des notifications.",
      ],
      fixed: [
        "Suppression des crépitements du micro sur iPhone et iPad (application et navigateur).",
        "Partage d'écran plus fiable à la reconnexion, carte LIVE cliquable en entier et texte du chat sélectionnable.",
        "L'icône micro coupé s'affiche désormais avec le casque coupé sur les avatars.",
      ],
    },
    en: {
      new: [
        "Clickable stream viewers popover showing live avatars and status for every active watcher.",
        "Soundboard search, one-click mute toggle, and draggable volume slider.",
        "Floating jump-to-bottom chat button showing the unread message count.",
        "3D model file uploads in chat and a dedicated AI Agent tab in Settings.",
      ],
      better: [
        "Quick server pin buttons in Explorer plus smarter sorting for active groups and unread DMs.",
        "Confirmation before switching servers mid-call, colored sidebar avatars, and a notification test button.",
      ],
      fixed: [
        "Eliminated microphone crackling on iPhone and iPad in both the mobile app and browser.",
        "More reliable screen sharing across reconnects, full clickable LIVE cards, and selectable chat text.",
        "Deafened avatars now show both the muted microphone and deafened headphone badges.",
      ],
    },
  },
  {
    version: '625',
    date: '2026-12-08',
    on: { new: ['all'], fixed: ['windows mac', 'all', 'all', 'all'] },
    fr: {
      new: [
        "Bot de modération IA par salon avec commandes de réglages, récapitulatif et actions rapides.",
      ],
      fixed: [
        "Coller une capture d'écran dans le chat sur Windows ou Mac fonctionne maintenant sans erreur de format.",
        "Le téléchargement des mises à jour et l'envoi de gros fichiers n'échouent plus sur les connexions plus lentes.",
        "La Soundbox ne se coupe plus en cours de lecture.",
        "Les messages d'erreur d'envoi de fichier sont maintenant clairs et traduits.",
      ],
    },
    en: {
      new: [
        "Per-room AI moderation bot with custom rules, quick moderation actions, and conversation recaps.",
      ],
      fixed: [
        "Pasting screenshots into chat on Windows and Mac now converts and uploads cleanly without format errors.",
        "App update downloads and large file uploads no longer time out on slower connections.",
        "Soundboard clips no longer cut off mid-playback.",
        "File upload errors now display clear, readable messages instead of raw server text.",
      ],
    },
  },
  {
    version: '621',
    date: '2026-12-08',
    fr: {
      new: [
        "Son distinctif quand tu es exclu ou banni d'un salon, d'un serveur ou d'un groupe.",
        "Création et réglage des serveurs en Public, Sur lien ou Privé avec tags, recherche Ctrl+K et Conf temporaire.",
        "Affichage en direct des avatars des personnes qui regardent ton partage d'écran.",
      ],
      better: [
        "Ta propre voix micro est maintenant mixée dans les enregistrements d'appel et les clips instantanés.",
        "Messages d'erreur clairs à la connexion e-mail et quand le navigateur bloque le micro.",
      ],
      fixed: [
        "Couper le casque coupe aussi le micro et rétablit proprement son état précédent au retour.",
        "La Soundbox s'entend maintenant chez les autres membres, avec halo violet et ordre d'affichage corrigés.",
        "Synchronisation de la liste des serveurs, retrait de serveur et changement de serveur fiabilisés.",
      ],
    },
    en: {
      new: [
        "Distinct kick sound cue whenever you are kicked or banned from a room, server, or group.",
        "Public, Link, or Private server access with custom tags, Ctrl+K server search, and ephemeral temp group calls.",
        "Live viewer avatar stack showing who is currently watching your screen share.",
      ],
      better: [
        "Your own microphone voice is now mixed into call recordings and instant clips.",
        "Clearer error messages for blocked or invalid sign-in emails and blocked browser microphones.",
      ],
      fixed: [
        "Deafening now mutes your microphone too and restores its previous state cleanly when undeafening.",
        "Fixed silent Soundboard playback on remote peers along with violet glow and overlay paint order.",
        "Improved saved server sync, server removal, and clean server switching.",
      ],
    },
  },
  {
    version: '597',
    date: '2026-12-08',
    fr: {
      new: [
        "Annuaire Explorer pour découvrir et rejoindre les serveurs publics directement depuis l'application.",
        "Réglage de la taille du texte avec aperçu en direct dans Apparence.",
        "Feedback vocal en direct avec dictée automatique et bandeaux clairs quand le salon est en pause ou le micro coupé.",
        "Notification discrète quand le sujet du salon actif change.",
      ],
      better: [
        "L'aperçu d'un salon affiche les membres déjà en vocal et un bouton Rejoindre le vocal plus visible.",
        "Navigation épurée : barre vocale verte redondante retirée, serveurs toujours visibles et état de chat vide recadré.",
      ],
      fixed: [
        "Le menu latéral des Réglages suit maintenant automatiquement la section affichée au défilement.",
        "Affichage des membres de groupe, sorties de la vue Explorer, barre vocale en double et halo Soundbox en DM corrigés.",
      ],
    },
    en: {
      new: [
        "Explorer directory to browse and join public servers directly inside the app.",
        "Text size control with live preview in Appearance settings.",
        "Live voice feedback with automatic dictation plus clear room-paused and mic-muted banners.",
        "Subtle toast notification whenever the active room topic changes.",
      ],
      better: [
        "Room preview now shows active voice members and a clearer Join voice button.",
        "Cleaner layout: redundant top green voice banner removed, saved servers always visible, and empty chat anchored.",
      ],
      fixed: [
        "The Settings sidebar now automatically highlights the active section as you scroll.",
        "Fixed group chat member lists, Explorer exit transitions, duplicate voice dock, and DM Soundbox glow.",
      ],
    },
  },
  {
    version: '569',
    date: '2026-12-08',
    fr: {
      new: [
        "Halo violet et badge avec l'icône du son sur le membre qui joue un son de la Soundbox en vocal.",
        "Bouton Soundbox direct dans la barre vocale, bouton Stop, volume dédié et mode Soundboard pour Soundpad.",
        "Premier lancement en mode étendu avec guide d'accueil interactif et recadrage rond de la photo de profil.",
        "Dossier d'inspection staff dans l'app (e-mail, IP, alts) et promotion directe sur les serveurs dans /admin.",
      ],
      fixed: [
        "Lancer Rooftop ne connecte plus en vocal micro ouvert : les salons s'ouvrent en aperçu avec bouton Rejoindre.",
        "La Soundbox diffuse en temps réel à tout le salon (même micro coupé), sans écho ni retour de voix.",
        "L'enregistrement audio ne bloque plus l'app et ouvre ta bibliothèque avec accès direct au dossier.",
        "Les avatars, adresses e-mail, IP et détections de comptes récents liés s'affichent maintenant dans /admin.",
      ],
    },
    en: {
      new: [
        "Violet highlight and floating sound icon badge on whoever plays a Soundbox clip in voice.",
        "Direct Soundbox button in the voice dock, Stop control, dedicated volume, and Soundboard mode for Soundpad.",
        "First launch opens in extended layout with interactive onboarding and circular avatar crop & zoom.",
        "Staff inspect modal inside the client (email, IPs, linked alts) plus direct server role promotion in /admin.",
      ],
      fixed: [
        "Launching Rooftop no longer auto-joins voice with an open mic: rooms open in preview with a Join button.",
        "Soundbox now broadcasts live to everyone in voice (even while muted), with echo cancellation fixed.",
        "Audio recording no longer freezes the app and opens your clips library with one-click folder access.",
        "Avatars, email addresses, IPs, and recent linked-alt reconciliation now display properly in /admin.",
      ],
    },
  },
  {
    version: '512',
    date: '2026-12-08',
    fr: {
      fixed: [
        "Positionnement des menus corrigé : micro, casque, outils et messages s'alignent proprement sans recouvrir le vocal.",
      ],
    },
    en: {
      fixed: [
        "Fixed menu placement: mic, headset, tools, and message menus now align cleanly without overlapping the voice dock.",
      ],
    },
  },
  {
    version: '510',
    date: '2026-12-08',
    fr: {
      better: [
        "Remontée automatique et anonyme des erreurs bloquantes (connexion, vocal, micro, crash) pour diagnostiquer plus vite.",
      ],
      fixed: [
        "Connexion bloquée sur reconnexion (salons et amis vides) quand IPv6, un proxy ou un antivirus bloque le réseau.",
        "Reconnexion automatique de la session et de la liste d'amis après une coupure réseau au démarrage.",
      ],
    },
    en: {
      better: [
        "Automatic deduplicated error reporting for persistent connection, voice, mic, or crash issues to speed up fixes.",
      ],
      fixed: [
        "Fixed clients getting stuck on reconnecting with empty rooms and friends on broken IPv6, proxy, or antivirus setups.",
        "Automatic retry for account sign in and friends list when a brief network hiccup happens right after launch.",
      ],
    },
  },
  {
    version: '509',
    date: '2026-12-08',
    on: { better: ['linux', 'all', 'all'], fixed: ['all', 'all', 'all'] },
    fr: {
      better: [
        "Partage d'écran Linux plus fluide : encodage GPU automatique, mise à l'échelle rapide et aperçu allégé.",
        "Voix et débruitage IA stabilisés : débuts de mots préservés, niveau micro constant et repli CPU auto.",
        "Logs audio et connexion joints automatiquement aux retours Feedback, avec copie en un clic.",
      ],
      fixed: [
        "Soundbox fiable pour tous : sons personnalisés corrigés, encodage WAV 5 s et relais serveur en direct.",
        "Une seule fenêtre et un seul salon vocal par compte : changer de salon ou d'appel quitte le précédent.",
        "Coupure micro modérateur et salons modérés appliqués côté serveur, et coupures audio récupérées.",
      ],
    },
    en: {
      better: [
        "Smoother Linux screen sharing: automatic GPU encoding, fast scaling, and a lighter local preview.",
        "Voice and AI noise filter stabilized: preserves word starts, steady mic level, automatic CPU fallback.",
        "Local audio and connection logs are attached to Feedback reports, with a quick Copy logs button.",
      ],
      fixed: [
        "Reliable Soundbox for everyone in voice: fixed custom sounds, clean 5 s WAV conversion, live relay.",
        "Single window and single voice seat per account: joining another room or call leaves the previous one.",
        "Moderator mute and quiet rooms are now enforced on the voice server, with automatic audio recovery.",
      ],
    },
  },
  {
    version: '505',
    date: '2026-12-07',
    on: { better: ['desktop', 'all', 'desktop'], fixed: ['linux', 'all', 'all', 'desktop'] },
    fr: {
      better: [
        "Icône système dynamique : état vocal, point rouge de non-lus, micro, statut et infobulle mis à jour en direct.",
        "Overlay en jeu enrichi : choix d'écran multi-moniteur, titre d'appel privé, annonces d'entrée et redimensionnement.",
        "Notifications bureau interactives : cliquer ouvre directement le salon ou le DM concerné.",
      ],
      fixed: [
        "Partage d'écran Linux Wayland : un seul sélecteur natif et flux PipeWire corrigé (plus d'écran noir).",
        "Cliquer sur un message épinglé ou une citation fait défiler le chat vers le message d'origine.",
        "Nombre de téléphones et bouton de test push branchés en direct dans les réglages.",
        "Qualité d'écran appliquée à chaud, repli audio Linux renforcé et taille minimale étendue alignée.",
      ],
    },
    en: {
      better: [
        "Dynamic system tray: live voice icon, unread red dot, mic toggle, presence radio and tooltip updates.",
        "Richer in-game overlay: multi-monitor picker, DM call title, join/leave notices and flicker-free resize.",
        "Interactive desktop notifications: clicking jumps straight to the matching room or DM.",
      ],
      fixed: [
        "Linux Wayland screen share: opens the single native OS picker directly and fixes PipeWire video capture.",
        "Clicking a pinned message bar or reply quote now scrolls smoothly to the original message.",
        "Registered phone count and live test push button now work in notification settings.",
        "Live screen-share quality switching, stronger Linux audio fallback and aligned extended window floor.",
      ],
    },
  },
  {
    version: '502',
    date: '2026-12-07',
    on: { better: ['all', 'all', 'all'], fixed: ['linux', 'all'] },
    fr: {
      better: [
        "Les membres du salon restent visibles sous un partage d'écran, avec micro, parole, menu et badge LIVE.",
        "Notifications de connexion façon MSN : avatar, pastille verte, bouton Inviter et ouverture directe du DM.",
        "Écriture et dépôt de fichiers possibles hors vocal, toquage sur salon privé et sons Soundbox personnalisés.",
      ],
      fixed: [
        "Voix muettes sous Linux : sortie ALSA/PipeWire stabilisée, reconnexion vocale auto et dé-sourdine au micro.",
        "Liens rooftop:// authentifiés, mentions @ avec accents, signalements DM et raccourcis souris Push-to-Talk.",
      ],
    },
    en: {
      better: [
        "Channel members stay visible below a screen share, with speaking ring, mute icons, menu and LIVE badge.",
        "MSN-style friend-online cards: avatar, green status dot, one-click Invite button and direct DM click.",
        "Chat and file drops work while peeking rooms, plus private room knocking and custom Soundbox clip playback.",
      ],
      fixed: [
        "Silent voices on Linux: stabilized ALSA/PipeWire output, automatic voice reconnect and unmute-from-deafen.",
        "Authenticated rooftop:// links, accent-folded @mentions, DM reporting and in-app mouse Push-to-Talk.",
      ],
    },
  },
  {
    version: '501',
    date: '2026-12-07',
    fr: {
      better: [
        "Zone d'écriture du chat 1:1 avec Electron : saisie fluide, boutons, infobulles et menu clic droit.",
        "Auto-complétion @mention au clavier ou à la souris et commande /topic depuis le champ de saisie.",
      ],
      fixed: [
        "Fin des rafraîchissements en boucle en arrière-plan et des redessins complets à chaque frappe.",
      ],
    },
    en: {
      better: [
        "Chat composer 1:1 with Electron: smooth typing, matching buttons, tooltips, and right-click menu.",
        "Keyboard and mouse @mention completion plus /topic command directly from the chat input.",
      ],
      fixed: [
        "Removed background pulse repaints when idle and full-window redraws on every keystroke.",
      ],
    },
  },
  {
    version: '500',
    date: '2026-12-06',
    fr: {
      better: [
        "Moteur audio 1:1 avec Electron : vrai WebRTC AEC3, AGC2 et rééchantillonnage natif avant DeepFilterNet3.",
        "DeepFilterNet3 calibré à 25 dB, gate à fondu doux sans clic, mixeur sortie zéro alloc et partage en stéréo.",
      ],
      fixed: [
        "Micros mono sur interfaces XLR/USB sans perte de volume et fin des micro-coupures sur les voix reçues.",
      ],
    },
    en: {
      better: [
        "Audio engine 1:1 with Electron: real WebRTC AEC3, AGC2, and native sinc resampling ahead of DeepFilterNet3.",
        "DeepFilterNet3 calibrated at 25 dB, clickless voice gate, soft-limited mixer, and true stereo screen audio.",
      ],
      fixed: [
        "Single-channel XLR/USB mics keep full gain and remote voice playout no longer stutters on clock drift.",
      ],
    },
  },
  {
    version: '499',
    date: '2026-12-06',
    on: { better: ['all', 'all'], fixed: ['desktop'] },
    fr: {
      better: [
        "Reprise automatique de ton salon vocal, message privé, brouillon et état muet après redémarrage de mise à jour.",
        "Cartes de notification cliquables avec l'expéditeur et badges non lus visibles sur les salons, le chat et les amis.",
      ],
      fixed: [
        "Les notifications de messages privés affichent maintenant le vrai nom de l'expéditeur et l'aperçu des pièces jointes.",
      ],
    },
    en: {
      better: [
        "Reopens your exact voice room, direct message, draft, and mute state automatically after an update restart.",
        "Clickable in-app message notification cards with sender info plus unread counters on rooms, Chat button, and friends.",
      ],
      fixed: [
        "Direct message desktop notifications now show the sender name and clean attachment previews instead of a blank title.",
      ],
    },
  },
  {
    version: '498',
    date: '2026-12-06',
    on: { better: ['all'], fixed: ['desktop'] },
    fr: {
      better: [
        "Zone de dépôt plein chat et plateau de prévisualisation multi-fichiers au-dessus de la barre d'écriture.",
      ],
      fixed: [
        "Glisser-déposer des fichiers dans un salon ou un message privé fonctionne de nouveau sans perte sur Wayland.",
      ],
    },
    en: {
      better: [
        "Full-chat drop overlay and multi-file staging tray with thumbnails and captions right above the composer.",
      ],
      fixed: [
        "Dragging and dropping files into rooms and direct messages delivers reliably again across desktop platforms.",
      ],
    },
  },
  {
    version: '497',
    date: '2026-12-06',
    fr: {
      better: [
        "Widgets de connexion et de mise à jour alignés 1:1 sur Electron : pastille À jour, barre verte et carte prête.",
      ],
      fixed: [
        "Les avatars en salon vocal et dans l'overlay gardent un ordre fixe et ne sautent plus quand quelqu'un parle.",
      ],
    },
    en: {
      better: [
        "Connection and update widgets matched 1:1 to Electron: clickable Up to date pill, green bar, and ready card.",
      ],
      fixed: [
        "Voice room tiles and overlay pills now keep a stable order instead of jumping whenever someone speaks.",
      ],
    },
  },
  {
    version: '496',
    date: '2026-12-06',
    on: { better: ['all', 'desktop'], fixed: ['all', 'linux', 'desktop'] },
    fr: {
      better: [
        "Invitations repensées : amis avec avatars, bouton Inviter direct, lien rooftop.gg/i/... et cartes cliquables.",
        "Partage d'écran 1:1 : clic pour regarder, jusqu'à 4 streams, volume, plein écran et sélecteur Wayland.",
      ],
      fixed: [
        "Voix et micro corrigés : retour du jitter buffer, mixeur stéréo fluide et détection après réduction de bruit.",
        "Fini l'écho en partage d'écran sous Linux : la capture PipeWire exclut la sortie audio de Rooftop.",
        "Toutes les fenêtres visibles au partage, glisser-déposer de fichiers, sons, notifications et aperçus restaurés.",
      ],
    },
    en: {
      better: [
        "Revamped room invites: friend list with avatars, inline Invite buttons, rooftop.gg/i/... links and rich cards.",
        "1:1 screen sharing: click to watch, up to 4 streams, inline volume, fullscreen and Wayland window picker.",
      ],
      fixed: [
        "Fixed voice clarity and mic gate: restored WebRTC jitter buffer, stereo block mixer and post-denoise gating.",
        "Eliminated screen-share voice echo on Linux by excluding Rooftop playback from PipeWire capture.",
        "Restored all shareable windows, chat file drag and drop, sound cues, desktop alerts and link previews.",
      ],
    },
  },
  {
    version: '490',
    date: '2026-12-06',
    on: { new: ['desktop'], better: ['desktop', 'all'], fixed: ['desktop'] },
    fr: {
      new: [
        "Application bureau entièrement réécrite en natif : démarrage instantané et mémoire divisée par 5.",
      ],
      better: [
        "Réduction de bruit haute qualité intégrée, encodage AV1 matériel et partage audio système natif sur Mac.",
        "Détection automatique du bon micro et bandeau en un clic si un autre micro capte votre voix.",
      ],
      fixed: [
        "Icône officielle dans le dock et la barre système Linux, historique complet avec soundbox et santé serveur.",
      ],
    },
    en: {
      new: [
        "Desktop app completely rebuilt as a native app: instant launch and 5x lower memory usage.",
      ],
      better: [
        "Built-in studio noise suppression, hardware AV1 video encoding, and native system audio sharing on Mac.",
        "Smarter microphone selection with a one-click banner if another microphone picks up your voice.",
      ],
      fixed: [
        "Official app icon in the Linux dock and system tray, complete chat history with soundbox, and server health checks.",
      ],
    },
  },
  {
    version: '449',
    date: '2026-12-05',
    on: { better: ['all'], fixed: ['desktop'] },
    fr: {
      better: [
        "Nouveau jeu d'icônes Rooftop Blade sur toute l'interface.",
      ],
      fixed: [
        "Connexion et démarrage bloqués sur l'app bureau après la mise à jour 442.",
      ],
    },
    en: {
      better: [
        "Bespoke Rooftop Blade icon set across the entire interface.",
      ],
      fixed: [
        "Blocked sign-in and startup on the desktop app after update 442.",
      ],
    },
  },
  {
    version: '442',
    date: '2026-12-05',
    on: { new: ['all'], better: ['phones'], fixed: ['android'] },
    fr: {
      new: [
        "Onboarding rapide en 3 étapes (avatar, test micro optionnel, alertes) et pré-écran clair pour les notifications.",
      ],
      better: [
        "Micro demandé uniquement en entrant en vocal, resync auto au retour des Réglages et popups iOS en français.",
      ],
      fixed: [
        "Bluetooth Android 12+, bouton Ouvrir Réglages si micro ou caméra bloqués, et fin du prompt notifs à froid sur Android.",
      ],
    },
    en: {
      new: [
        "Fast 3-step onboarding (avatar, optional mic test, alerts) and a clear pre-prompt before system notification dialogs.",
      ],
      better: [
        "Mic requested only when joining voice, automatic sync on return from Settings, and localized French iOS prompts.",
      ],
      fixed: [
        "Bluetooth headsets on Android 12+, Open Settings recovery for blocked mic or camera, and no cold Android alert popup.",
      ],
    },
  },
  {
    version: '438',
    date: '2026-12-05',
    on: { better: ['all'], fixed: ['phones'] },
    fr: {
      better: [
        "Changement de salon plus clair : action Vocal/Passer au survol, chat séparé et confirmation visuelle.",
      ],
      fixed: [
        "Notifications mobile fiabilisées : alertes maintenues ordinateur ouvert, messages de salon, @mentions et test intégré.",
      ],
    },
    en: {
      better: [
        "Clearer room switching: Join/Switch pill on hover, distinct chat button, and visual switch confirmation.",
      ],
      fixed: [
        "Reliable mobile push alerts: still delivered while desktop is open, plus room messages, @mentions, and a test button.",
      ],
    },
  },
  {
    version: '437',
    date: '2026-12-05',
    fr: {
      better: [
        "État vocal évident partout : pastille En vocal / Hors vocal, barre micro/casque avant d'entrer et icône haut-parleur.",
        "Vue salon hors vocal unifiée en pleine largeur avec bandeau vocal en direct et sortie du vocal sans quitter le salon.",
      ],
    },
    en: {
      better: [
        "Clear voice state everywhere: In voice / Not in voice badge, pre-join mic/headset toggles, and speaker room icons.",
        "Unified full-width out-of-voice room view with live voice strip and clean hang-up that keeps you in the room.",
      ],
    },
  },
  {
    version: '436',
    date: '2026-12-05',
    fr: {
      better: [
        "Menu micro : « IA » devient « Réduction du bruit » avec icône onde audio et sous-titre clair.",
      ],
    },
    en: {
      better: [
        "Mic menu: replaced 'AI' with 'Noise suppression', an audio waveform icon, and a clear subtitle.",
      ],
    },
  },
  {
    version: '434',
    date: '2026-12-05',
    fr: {
      fixed: [
        "Boutons micro et casque : bordure extérieure continue et séparateur interne propre, sans superposition.",
      ],
    },
    en: {
      fixed: [
        "Voice bar mic and headset split buttons now share one continuous outer border with a clean divider.",
      ],
    },
  },
  {
    version: '429',
    date: '2026-12-05',
    on: { better: ['all', 'all'], fixed: ['windows', 'all'] },
    fr: {
      better: [
        "Mises à jour d'interface quasi instantanées (~2 Mo) sans réinstaller l'application ni faire ramer le PC.",
        "Téléchargements lourds mis en pause pendant les appels vocaux et paquet allégé de 47 Mo sur disque.",
      ],
      fixed: [
        "Les mises à jour Windows ne bloquent plus la souris, le clavier ni le système pendant l'installation.",
        "Bordures des cartes de liens continues tout autour et miniatures encadrées à l'intérieur sans jamais déborder.",
      ],
    },
    en: {
      better: [
        "Near-instant interface updates (~2 MB) in place without running a full installer or slowing down your PC.",
        "Large binary downloads pause during voice calls and the installed app is 47 MB lighter on disk.",
      ],
      fixed: [
        "Windows updates no longer freeze your mouse, keyboard, or desktop while installing.",
        "Link preview cards now keep continuous outer borders with cleanly framed thumbnails that never bleed over edges.",
      ],
    },
  },
  {
    version: '426',
    date: '2026-12-04',
    fr: {
      new: [
        "Cartes d'aperçu riches pour les liens : Twitch LIVE, chaînes et vidéos YouTube au clic, profils/posts X et Spotify.",
        "Lecteur YouTube et Spotify intégré directement dans le chat, avec actions Copier et Ouvrir en un clic.",
      ],
      better: [
        "Liens dans le texte plus lisibles : couleur d'accent, découpe propre, paramètres inutiles retirés et syntaxe <url>.",
        "Changelog de l'appli aligné sur le site : badges colorés à point lumineux, filtres par catégorie et badge Actuelle.",
        "Lecture plus rapide des vidéos et images du chat grâce à la diffusion directe depuis le stockage.",
      ],
    },
    en: {
      new: [
        "Rich link preview cards in chat: Twitch LIVE, YouTube channels and videos, X profiles and posts, Spotify, and GitHub.",
        "Click-to-play YouTube and Spotify embeds right inside chat, with instant Copy and Open buttons.",
      ],
      better: [
        "Cleaner inline links: accented color, smart wrapping, tracking noise stripped, and <url> preview suppression.",
        "In-app What's new aligned with the website: colored category badges, filter pills, and Latest tag.",
        "Faster chat video and image playback via direct media streaming.",
      ],
    },
  },
  {
    version: '424',
    date: '2026-12-04',
    fr: {
      new: [
        "Envoi de vidéos jusqu'à 95 Mo (MP4, MOV, WebM, MKV, M4V, OGV) avec miniature, durée et barre de progression.",
        "Lecteur vidéo agrandi en plein cadre depuis le chat, synchronisé avec la lecture en cours.",
      ],
      fixed: [
        "La lecture d'une vidéo dans le chat ne se coupe plus quand un nouveau message ou une réaction arrive.",
        "Les erreurs d'envoi affichent la vraie cause une seule fois au lieu d'un double bandeau trompeur.",
      ],
    },
    en: {
      new: [
        "Send videos up to 95 MB (MP4, MOV, WebM, MKV, M4V, OGV) with thumbnail preview, duration, and live upload progress.",
        "Expanded theater video viewer from chat, synced with your current playback position.",
      ],
      fixed: [
        "Inline videos in chat no longer reset or pause when a new message or reaction arrives.",
        "Upload errors now show a single accurate message instead of duplicate misleading toasts.",
      ],
    },
  },
  {
    version: '423',
    date: '2026-12-04',
    fr: {
      better: [
        "Contrôles vocaux flottants dans la scène du salon quand le panneau Contacts est ouvert.",
        "Suppression des boutons en double dans le panneau Contacts et les messages privés (barre profil, Retour, Wizz).",
      ],
      fixed: [
        "Impossible d'envoyer un Wizz à un contact hors ligne ou en mode Ne pas déranger.",
      ],
    },
    en: {
      better: [
        "Voice controls now float inside the live room stage when the Contact Book is open.",
        "Removed duplicate controls with the Contact Book open and in DMs (profile bar, Back button, extra Wizz).",
      ],
      fixed: [
        "Blocked sending nudges (Wizz) to offline or Do Not Disturb contacts.",
      ],
    },
  },
  {
    version: '417',
    date: '2026-12-04',
    fr: {
      new: [
        "6 thèmes au choix : Obsidian, Onyx, Sumi, Ruri, Hinoki et Papier revisité.",
        "Panneau Contact Book façon MSN à gauche (repliable avec Ctrl+B) avec cadres de statut et humeur en 1 clic.",
        "Bouton Wizz directement dans les DM et entrée salon invité en 1 clic sur le web.",
      ],
      better: [
        "Réglages regroupés en 4 onglets plus clairs (Agents IA rangés dans Avancé) et barre haute allégée.",
        "Voix et streams 1080p60/4K encore plus nets grâce au débit adaptatif, AV1 et un serveur média mis à jour.",
        "Barre vocale et en-tête de salon simplifiés pour laisser plus de place à l'appel.",
      ],
      fixed: [
        "Retrait de l'icône de barres de signal superflue dans l'overlay en jeu.",
      ],
    },
    en: {
      new: [
        "6 built-in themes to choose from: Obsidian, Onyx, Sumi, Ruri, Hinoki, and refreshed Paper.",
        "Collapsible MSN-style Contact Book sidebar (Ctrl+B) with status avatar frames and 1-click mood.",
        "Direct Wizz button in DMs and 1-click guest room entry on the web.",
      ],
      better: [
        "Settings reorganized into 4 cleaner tabs (AI agents moved under Advanced) with a lighter top bar.",
        "Crisper voice and 1080p60/4K streams with AV1, adaptive bitrate, and an upgraded media server.",
        "Streamlined voice dock and room header to give more breathing room during calls.",
      ],
      fixed: [
        "Removed the redundant speaking signal bars icon from the in-game overlay.",
      ],
    },
  },
  {
    version: '389',
    date: '2026-12-03',
    fr: {
      new: [
        "Curseur Volume des sons dans Réglages > Audio, avec choix par catégorie (arrivées, amis en ligne, chat, UI).",
      ],
      better: [
        "Les 25 sons de Rooftop ont été recalibrés (~11 dB plus doux) avec limiteur pour ne plus casser les oreilles.",
        "Nouveau son de wizz plus sec et tactile dans la DA de Rooftop, avec bouton de test direct dans les réglages.",
      ],
    },
    en: {
      new: [
        "Sound volume slider in Settings > Audio, with per-category toggles (joins, friends online, chat, and interface).",
      ],
      better: [
        "All 25 Rooftop sounds were remastered (~11 dB calmer) with a safety limiter so arrivals never blast your ears.",
        "Redesigned wizz sound with a crisp tactile rattle in Rooftop's style, plus a direct test button in Settings.",
      ],
    },
  },
  {
    version: '383',
    date: '2026-12-03',
    fr: {
      fixed: [
        "L'envoi de feedback et la transcription s'authentifient maintenant correctement auprès du serveur.",
      ],
    },
    en: {
      fixed: [
        "Feedback submission and recording transcription now authenticate properly with the server.",
      ],
    },
  },
  {
    version: '382',
    date: '2026-12-02',
    fr: {
      better: [
        "Grande carte 16:9 de preview dans le salon vocal avec bouton centré Regarder le stream dès qu'un ami est en LIVE.",
      ],
    },
    en: {
      better: [
        "Large 16:9 stream preview card in voice rooms with a centered Watch stream button whenever someone goes LIVE.",
      ],
    },
  },
  {
    version: '381',
    date: '2026-12-02',
    fr: {
      better: [
        "Bouton qualité sur les streams mis en valeur (pilule avec chevron) pour montrer clairement qu'il est cliquable.",
      ],
    },
    en: {
      better: [
        "Stream quality button styled as a clear clickable pill with dropdown chevron and cleaner resolution label.",
      ],
    },
  },
  {
    version: '380',
    date: '2026-12-02',
    on: { new: ['all', 'all', 'all'], better: ['all', 'all', 'all'], fixed: ['all', 'all', 'web'] },
    fr: {
      new: [
        "Bouton Feedback dans la barre du bas avec capture d'écran automatique, collage d'image et lien de suivi.",
        "Transcription et récapitulatif après un enregistrement, prêts à copier ou envoyer dans le chat.",
        "Volume individuel jusqu'à 200 % pour booster une voix ou un stream trop bas.",
      ],
      better: [
        "Rejoindre un stream est plus évident : bandeau dédié, pastilles LIVE · Voir et clic direct sur la tuile.",
        "Bouton plein écran toujours visible sur les streams et double-clic sur la vidéo pour agrandir.",
        "Envoi de fichiers plus fluide : aperçu d'envoi immédiat dans le chat et téléversement en parallèle.",
      ],
      fixed: [
        "Le choix de qualité d'un stream (Source, 720p, 360p) s'applique maintenant réellement sans être écrasé.",
        "Son en double corrigé en partage d'écran et annulation d'écho activée par défaut pour éviter l'écho micro.",
        "Aperçu de ton propre stream plus fluide, bandeaux système centrés et overlay flottant désactivé en navigateur.",
      ],
    },
    en: {
      new: [
        "Feedback button in the bottom bar with automatic screenshot, pasted images, and shareable link.",
        "Transcript and meeting recap after recording, ready to copy or post directly to chat.",
        "Per-participant volume boost up to 200% for quiet voices and streams.",
      ],
      better: [
        "Joining a stream is clearer: dedicated Watch stream banner, LIVE · Watch pills, and one-click stage seats.",
        "Fullscreen button is always visible on streams, with double-click on the video to expand.",
        "File uploads show an immediate sending indicator in chat and upload attachments in parallel.",
      ],
      fixed: [
        "Stream quality switching (Source, 720p, 360p) now takes effect instead of being clamped down.",
        "Fixed double audio when screen sharing and enabled echo cancellation by default to stop mic echo.",
        "Smoother local stream preview, centered full-width system banners, and no movable overlay in the browser.",
      ],
    },
  },
  {
    version: '351',
    date: '2026-12-02',
    fr: {
      new: [
        "Soundbox en appel privé : chaque son joué s'affiche dans la conversation et se réécoute d'un clic.",
      ],
      better: [
        "Fermer une image ou un document est plus simple : barre contrastée, bouton agrandi et Échap immédiat.",
      ],
      fixed: [
        "La conversation reste collée tout en bas quand tu colles ou envoies une capture d'écran.",
      ],
    },
    en: {
      new: [
        "Soundbox in private calls: sounds played during a DM call appear in the thread and replay with one click.",
      ],
      better: [
        "Closing an opened image or document is easier: high-contrast bar, larger close button, and instant Escape.",
      ],
      fixed: [
        "The conversation now stays pinned to the very bottom when pasting or sending a screenshot.",
      ],
    },
  },
  {
    version: '336',
    date: '2026-12-02',
    fr: {
      new: [
        "Wizz en salon vocal : secoue les participants depuis les contrôles d'appel, avec une ligne dédiée dans le chat.",
        "Photo de salon : les responsables peuvent ajouter, changer ou retirer l'image d'un salon depuis ses réglages.",
        "Soundbox en salon : chaque son joué en appel s'affiche dans le chat du salon et se réécoute d'un clic.",
      ],
      better: [
        "Accueil simplifié : tous tes salons accessibles dans une seule liste, les tiens en premier, avec cadenas si privé.",
      ],
      fixed: [
        "Un salon dont tu es banni disparaît de ta liste, du chat et de la présence de tes amis jusqu'à la levée du ban.",
        "Le filtre de catégorie dans l'accueil ne masque plus le salon dans lequel tu es en train de parler.",
        "Fiabilisation du scan antivirus à l'envoi de fichiers volumineux (backpressure et délai augmenté).",
      ],
    },
    en: {
      new: [
        "Room wizz: shake everyone in a voice room from the call controls, with a dedicated line in the room chat.",
        "Room picture: room leaders can set, change, or remove a room's image from its settings.",
        "Soundbox in room chat: sounds played in a voice room now appear in its chat and can be replayed with one click.",
      ],
      better: [
        "Simplified Hall: every room you can join in one list, yours first, with a lock icon beside private rooms.",
      ],
      fixed: [
        "Rooms you are banned from now vanish from your list, chat, and friend presence until the ban is lifted.",
        "Category filtering in the Hall no longer hides the voice room you are currently talking in.",
        "Made antivirus scanning for uploaded files more reliable with proper streaming backpressure and longer timeout.",
      ],
    },
  },
  {
    version: '277',
    date: '2026-12-02',
    fr: {
      better: [
        "Le chat du salon reste ouvert par défaut à côté du vocal et du stream en fenêtre large.",
        "Accueil compact nettoyé : carte Vocal express lisible sans écrasement et zéro salon en double.",
      ],
      fixed: [
        "Un stream en cours ne recouvre plus l'accueil, un autre salon ni les réglages ; Revenir ramène directement au vocal.",
        "Échap ferme la fenêtre de gestion du salon et contrastes améliorés en thème clair.",
      ],
    },
    en: {
      better: [
        "Room text chat now stays open by default beside voice and live streams in the wide window.",
        "Cleaned up the compact Hall: full-width quick voice card and no duplicate rooms across sections.",
      ],
      fixed: [
        "Active streams no longer cover the Hall, other channels, or Settings, and Return always jumps back to voice.",
        "Escape now closes the room management modal and light theme contrast was improved.",
      ],
    },
  },
  {
    version: '276',
    date: '2026-12-02',
    on: { fixed: ['linux', 'all'] },
    fr: {
      fixed: [
        "Correction de l'overlay en jeu sur Linux Wayland qui ne s'affichait pas au-dessus des jeux.",
        "Correction d'un bug de zoom qui agrandissait la fenêtre principale à l'ouverture de l'overlay.",
      ],
    },
    en: {
      fixed: [
        "Fixed the Linux Wayland in-game overlay not appearing above games.",
        "Fixed a zoom leak that magnified the main Rooftop window when the overlay opened.",
      ],
    },
  },
  {
    version: '275',
    date: '2026-12-02',
    on: { new: ['all', 'all', 'all', 'all', 'web desktop', 'all'], better: ['all', 'all', 'all', 'all', 'all'], fixed: ['all'] },
    fr: {
      new: [
        "Salons permanents accessibles à tout moment dans l'accueil (Mes salons, En direct, Explorer par catégorie).",
        "Lis et écris dans un salon permanent sans entrer en vocal, avec un bouton Rejoindre le vocal en un clic.",
        "Favoris de salons synchronisés sur ton compte et réglage des alertes par salon (tout, @mentions ou muet).",
        "Rôles par salon : propriétaire, modérateurs, ban local, accès privé, liens révocables et mode annonces.",
        "Overlay vocal en jeu (Windows, Mac, Linux X11/Wayland et navigateur) avec guide interactif et réglages.",
        "Bandeau vocal vert persistant en haut de toutes les pages dès que tu es en appel ou en salon vocal.",
      ],
      better: [
        "Nouvelle barre haute : accès Salons et Messages à gauche, recherche rapide Ctrl+K au centre.",
        "Nouvelle palette de 25 sons Rooftop routée vers ton casque, avec alertes d'arrivée/départ et annonces vocales.",
        "Messages épinglés dans les salons, gestion des appareils connectés et avatars unifiés partout.",
        "Groupes améliorés : bandeau des membres cliquable vers les PV, propriétaire de groupe et retrait de membres.",
        "Accueil guidé à la première arrivée et vocabulaire unifié autour des salons sur toute l'application.",
      ],
      fixed: [
        "Protection anti-écho sur le partage d'écran avec son et coupure du son du stream en un clic.",
      ],
    },
    en: {
      new: [
        "Permanent rooms always visible in a 3-zone Hall (My rooms, Live now, and Explore by category).",
        "Read and write in any permanent room without joining voice, with a one-click Join voice button.",
        "Account-synced pinned rooms and per-room notification levels (all messages, @mentions only, or muted).",
        "Per-room roles: owner, room mods, room-scoped kick/ban, private access list, revocable links, and announcements.",
        "In-game voice overlay on Windows, Mac, Linux (X11/Wayland), and browser, with interactive setup and Settings.",
        "Persistent green top voice bar visible across every screen while you are in a voice room or call.",
      ],
      better: [
        "Redesigned top bar with a Rooms and Messages switcher on the left and a centered Ctrl+K search bar.",
        "Redesigned 25-sound Rooftop kit routed to your headset, with arrival/departure notices and voice callouts.",
        "Pinned room messages, connected devices management with remote sign-out, and unified avatars everywhere.",
        "Improved groups: clickable member bar to jump into DMs, group ownership transfer, and member removal.",
        "Guided first-join welcome card and consistent room wording across the whole app.",
      ],
      fixed: [
        "Prevented self-audio echo during screen sharing and added one-click stream audio mute.",
      ],
    },
  },
  {
    version: '274',
    date: '2026-12-01',
    fr: {
      new: [
        "Statuts façon MSN (En ligne, Absent, Occupé) en un clic depuis ton avatar, les réglages Profil ou la barre système.",
        "Message perso court affiché sous ton pseudo et synchronisé en temps réel sur tous tes appareils.",
      ],
      better: [
        "Passage automatique en Absent après 5 min d'inactivité et mode Occupé silencieux sans alertes, sons ni wizz.",
      ],
    },
    en: {
      new: [
        "MSN-style statuses (Online, Away, Busy) in one click from your avatar, Profile settings, or the system tray.",
        "Short personal status message shown under your name and synced live across all your devices.",
      ],
      better: [
        "Automatic Away after 5 minutes idle and quiet Busy mode that silences alerts, sounds, and nudges.",
      ],
    },
  },
  {
    version: '273',
    date: '2026-12-01',
    on: { new: ['all', 'all', 'all', 'all'], better: ['all', 'all'], fixed: ['all', 'phones'] },
    fr: {
      new: [
        "Caméra en direct dans les salons vocaux et appels, avec miroir, inversion avant/arrière et épinglage plein écran.",
        "Enregistrement de réunion local (vidéo + audio ou audio seul) avec chapitres marqués et bandeau REC transparent.",
        "Clips instantanés (15s, 30s ou 60s) en un clic ou avec Ctrl+Maj+C, lecture intégrée dans le chat et téléchargement.",
        "Wizz en groupe pour secouer les membres d'une conversation et indiquer qui vient de wizz.",
      ],
      better: [
        "Nouveaux menus contextuels desktop à icônes et feuilles d'action tactiles glissables sur mobile (appui long ou ...).",
        "Options nettoyées et adaptées à chaque élément, avec renommage et sujet en ligne et aperçu caméra dans les réglages.",
      ],
      fixed: [
        "Les messages arrivant dans un groupe ouvert sont maintenant marqués comme lus, comme dans une conversation privée.",
        "Correction des menus inaccessibles sur mobile, des actions d'accueil et des demandes d'entrée en salon privé.",
      ],
    },
    en: {
      new: [
        "Live webcam sharing in voice rooms and calls, with self-mirror, front/back flip, and full-stage spotlight pinning.",
        "Local meeting recording (video + audio or audio-only) with bookmarked chapters and a room-wide REC notice.",
        "Instant moment clips (15s, 30s, or 60s) in one click or Ctrl+Shift+C, with inline chat playback and download.",
        "Group wizz shakes every member in a group chat and shows who sent it.",
      ],
      better: [
        "Redesigned icon-led desktop context menus and swipeable native bottom action sheets on mobile (long-press or ...).",
        "Every menu option strictly matched to its target and role, with inline rename/topic forms and a Settings camera test.",
      ],
      fixed: [
        "Messages arriving in an open group conversation are now marked read, matching private conversations.",
        "Fixed unreachable touch menus on mobile, Hall card actions, and private room knock banners.",
      ],
    },
  },
  {
    version: '256',
    date: '2026-12-01',
    fr: {
      new: [
        "Son de passage en LIVE entendu par tout le salon, alerte avec bouton Regarder et badges LIVE rouges.",
        "Huit nouveaux avatars par défaut illustrés aux couleurs nocturnes de Rooftop.",
      ],
      better: [
        "Changement de fenêtre en direct sans couper les spectateurs et nouveau sélecteur d'écrans et fenêtres.",
        "Choix explicite éphémère ou persistant et public ou privé dès la création d'un salon vocal.",
      ],
    },
    en: {
      new: [
        "Room-wide LIVE chime when someone starts streaming, instant Watch toast, and red LIVE badges everywhere.",
        "Eight new default portraits illustrated in Rooftop's twilight style.",
      ],
      better: [
        "Seamless window switching without dropping viewers and a redesigned screen and window picker with quality toggle.",
        "Explicit ephemeral or persistent and public or private choice right when creating a voice room.",
      ],
    },
  },
  {
    version: '245',
    date: '2026-12-01',
    on: { new: ['phones'], better: ['phones'] },
    fr: {
      new: [
        "Toucher un lien d'invitation rooftop.gg/i/... ouvre directement le salon vocal ou le profil dans l'app mobile.",
      ],
      better: [
        "Écran de lancement sombre sans flash blanc sur iOS et notifications Android aux couleurs violet Rooftop.",
      ],
    },
    en: {
      new: [
        "Tapping any rooftop.gg/i/... invite link opens the voice room or profile directly inside the mobile app.",
      ],
      better: [
        "Dark launch screen with no white flash on iOS and Rooftop violet notifications and icon on Android.",
      ],
    },
  },
  {
    version: '244',
    date: '2026-12-01',
    fr: {
      better: [
        "Après une mise à jour, Rooftop rouvre où tu étais : salon vocal, appel actif, DM, réglages et brouillon.",
        "La position, la taille et l'état maximisé de la fenêtre sont conservés à la fermeture comme après une mise à jour.",
      ],
    },
    en: {
      better: [
        "After an update restart, Rooftop reopens where you were: voice room, live call, DM, settings, and draft.",
        "Window position, size, and maximized state are preserved across both closing and update restarts.",
      ],
    },
  },
  {
    version: '243',
    date: '2026-12-01',
    fr: {
      new: [
        "Messages multilignes : colle des listes ou utilise Maj+Entrée dans un champ qui s'agrandit automatiquement.",
        "Cartes d'invitation natives pour les salons, serveurs et profils avec participants en direct et bouton Rejoindre.",
      ],
      better: [
        "En message privé compact, la zone d'écriture est ancrée tout en bas pour éviter les clics accidentels sur le profil.",
        "Les notifications et citations d'invitations affichent le nom du salon au lieu du lien brut.",
      ],
    },
    en: {
      new: [
        "Multiline messages: paste formatted lists or press Shift+Enter in an auto-growing chat composer.",
        "Native invite cards for voice rooms, servers, and profiles with live participants and one-click Join.",
      ],
      better: [
        "In compact direct messages, the composer now anchors flush at the bottom so you never misclick your profile.",
        "Invite notifications and reply quotes show the room name cleanly instead of raw invite links.",
      ],
    },
  },
  {
    version: '241',
    date: '2026-11-30',
    fr: {
      new: [
        "Réponse à un message précis dans les DM, groupes et salons, depuis le bouton au survol ou le clic droit.",
        "Clique une citation pour revenir sur le message d'origine avec mise en évidence instantanée.",
      ],
    },
    en: {
      new: [
        "Reply to a specific message in DMs, groups, and rooms from the hover bar or right-click menu.",
        "Click any quoted reply to jump straight back to the original message with a quick highlight.",
      ],
    },
  },
  {
    version: '240',
    date: '2026-11-30',
    fr: {
      new: [
        "Lecteur intégré pour les PDF et fichiers texte/Markdown/JSON : clique une pièce jointe pour la lire tout de suite.",
        "Indicateur en direct quand quelqu'un écrit dans un DM, un groupe ou un salon, visible aussi dans Amis et l'accueil.",
      ],
      better: [
        "Grille uniforme pour les cartes d'amis sur l'accueil, liste Amis alignée et pastilles de statut assorties au fond.",
        "Vérification des mises à jour toutes les 5 minutes avec notification directe dès qu'une version est prête.",
      ],
      fixed: [
        "Champ de saisie des messages privés unifié en mode étendu, sans double bordure ni décalage.",
        "Les couleurs d'ambiance du profil gardent leur dégradé au survol au lieu de passer au noir.",
      ],
    },
    en: {
      new: [
        "Built-in viewer for PDF and text/Markdown/JSON files: click an attachment to read it right inside Rooftop.",
        "Live typing indicator in DMs, groups, and room chats, also shown in the Friends list and Home screen.",
      ],
      better: [
        "Uniform card grid for friends on Home, aligned Friends sidebar, and status dots matching every surface.",
        "Update checks every 5 minutes with a direct toast notification as soon as a new version is ready.",
      ],
      fixed: [
        "Fixed the expanded direct message composer so it renders as one clean bar without a nested border.",
        "Profile card color swatches keep their gradient on hover instead of turning dark.",
      ],
    },
  },
  {
    version: '239',
    date: '2026-11-30',
    fr: {
      better: [
        "Pilules de réactions redessinées avec bordure nette, relief subtil et surbrillance violette sur tes réactions.",
        "En-tête des messages privés épuré : pastille de statut sur l'avatar (vert, ambre, gris) et icône de groupe claire.",
      ],
      fixed: [
        "Suppression du double en-tête et du statut rouge dans les conversations privées en fenêtre compacte.",
      ],
    },
    en: {
      better: [
        "Redesigned reaction pills with crisp borders, subtle specular rim, and violet highlight on your reactions.",
        "Streamlined direct message header with avatar status dots (green, amber, grey ring) and a clear group icon.",
      ],
      fixed: [
        "Removed the duplicate header and red status label in compact direct messages.",
      ],
    },
  },
  {
    version: '238',
    date: '2026-11-30',
    fr: {
      new: [
        "Analyse antivirus automatique sur chaque fichier envoyé (malwares, scripts PDF, archives à risque).",
      ],
      better: [
        "Notification claire lorsqu'un fichier est bloqué par la protection antivirus.",
      ],
    },
    en: {
      new: [
        "Automatic antivirus scanning on every uploaded file (malware, active PDF scripts, dangerous archives).",
      ],
      better: [
        "Clear notice whenever an uploaded file is blocked by antivirus protection.",
      ],
    },
  },
  {
    version: '237',
    date: '2026-11-30',
    fr: {
      new: [
        "Envoi de fichiers dans le chat (PDF, ZIP, documents, texte) par glisser-déposer, copier-coller ou le bouton trombone.",
        "Cartes de fichiers dans les conversations avec badge de format, taille et téléchargement en un clic.",
      ],
      better: [
        "Taille maximale des pièces jointes portée à 25 Mo, avec notification claire si un format est refusé.",
      ],
    },
    en: {
      new: [
        "Send files in chat (PDF, ZIP, documents, text) via drag and drop, paste, or the paperclip button.",
        "Attachment cards in conversations with format badge, file size, and one-click download.",
      ],
      better: [
        "Increased attachment size limit to 25 MB, with clear feedback when an unsupported file is dropped.",
      ],
    },
  },
  {
    version: '236',
    date: '2026-11-30',
    on: { new: ['all'], better: ['all', 'all'], fixed: ['desktop'] },
    fr: {
      new: [
        "Studio Profil dans les réglages : 6 ambiances de carte, galerie d'avatars, aperçu vocal et édition directe du pseudo.",
      ],
      better: [
        "Recherche globale repensée : avatars, présence en direct, onglets Tout, Salons, Amis et Découvrir pour ajouter un ami.",
        "Réglages clarifiés en 4 sections (Profil, Voix, Apparence, Compte) avec options audio avancées repliables.",
      ],
      fixed: [
        "Coins de fenêtre nets sans double découpe sur Linux et champ de recherche 100 % opaque sans transparence parasite.",
      ],
    },
    en: {
      new: [
        "Profile Studio in Settings: 6 card ambiances, avatar gallery, live voice preview, and direct handle editing.",
      ],
      better: [
        "Redesigned global search: avatars, live presence, room activity, and All, Rooms, Friends, and Discover tabs to add.",
        "Streamlined Settings into 4 clear sections (Profile, Voice, Appearance, Account) with collapsible advanced audio.",
      ],
      fixed: [
        "Clean window corners without double clipping on Linux and a solid opaque search palette with zero background bleed.",
      ],
    },
  },
  {
    version: '235',
    date: '2026-11-30',
    fr: {
      better: [
        "Finition tactile usinée dans l'app : boutons sculptés, bordures fines, champs creusés et anneaux vocaux nets.",
      ],
    },
    en: {
      better: [
        "Machined tactile finish across the app: sculpted buttons, hairline sheets, recessed inputs, and crisp voice rings.",
      ],
    },
  },
  {
    version: '234',
    date: '2026-11-30',
    fr: {
      fixed: [
        "Alignement propre de l'icône loupe et du texte dans la barre de recherche d'amis.",
      ],
    },
    en: {
      fixed: [
        "Clean spacing between the search icon and text inside the friend search bar.",
      ],
    },
  },
  {
    version: '233',
    date: '2026-11-30',
    on: { fixed: ['all', 'linux'] },
    fr: {
      fixed: [
        "Les avatars et badges de la barre des participants sous un partage d'écran s'affichent maintenant proprement alignés.",
        "Le bouton Changer rouvre bien le sélecteur de fenêtre sur Linux et Wayland.",
      ],
    },
    en: {
      fixed: [
        "Participant avatars and badges in the bar below a live screen share now align cleanly without overlapping.",
        "The Switch button reliably reopens the window picker on Linux and Wayland.",
      ],
    },
  },
  {
    version: '232',
    date: '2026-11-29',
    fr: {
      fixed: [
        "Rouvrir un salon qui vient de se vider y reconnecte directement au lieu d'afficher qu'un salon porte déjà ce nom.",
      ],
    },
    en: {
      fixed: [
        "Reopening a room that just emptied now enters it directly instead of saying that room name is already taken.",
      ],
    },
  },
  {
    version: '231',
    date: '2026-11-29',
    fr: {
      new: [
        "Changez de fenêtre partagée en un clic sans couper le flux, depuis la barre en bas ou sur votre aperçu en direct.",
        "Recherche d'amis instantanée depuis l'accueil, la liste d'amis et la loupe en haut, avec ajout rapide par pseudo.",
      ],
    },
    en: {
      new: [
        "Switch your shared window in one click without dropping the stream, from the bottom dock or your live preview bar.",
        "Instant friend search on the home screen, friends list, and top search button, with quick add by handle.",
      ],
    },
  },
  {
    version: '230',
    date: '2026-11-29',
    fr: {
      better: [
        "Bouton Copier le lien du salon plus compact à côté des amis à inviter, libérant de la place au chat.",
      ],
    },
    en: {
      better: [
        "Compact pill layout for the room invite link alongside quick friend invites, giving more space to the chat.",
      ],
    },
  },
  {
    version: '229',
    date: '2026-11-29',
    fr: {
      better: [
        "Nouvelle identité sonore complète (verre doux, Rhodes et haptique tactile) accordée au nouveau design Rooftop.",
      ],
      fixed: [
        "La liste des amis sur l'accueil ne se duplique plus lors des changements de statut en ligne.",
      ],
    },
    en: {
      better: [
        "Brand new cohesive sound palette (warm glass, mellow Rhodes and crisp haptics) tuned to Rooftop's new look.",
      ],
      fixed: [
        "The friends list on the home screen no longer duplicates when friends change online status.",
      ],
    },
  },
  {
    version: '228',
    date: '2026-11-29',
    fr: {
      new: [
        "Alerte visuelle et système quand un ami se connecte, avec son avatar et un bouton pour l'inviter en vocal.",
      ],
      fixed: [
        "Les boutons d'invitation rapide en salon affichent l'avatar de chaque ami et confirment l'envoi au clic.",
      ],
    },
    en: {
      new: [
        "Popup and system notification when a friend comes online, with their avatar and a button to invite them.",
      ],
      fixed: [
        "Quick invite pills in a room now show each friend's avatar and confirm clearly as soon as you click.",
      ],
    },
  },
  {
    version: '227',
    date: '2026-11-29',
    fr: {
      new: [
        "Bandeau vert En vocal au-dessus du dock pour revenir en 1 clic dans ton salon depuis l'accueil ou les messages.",
        "Boutons directs Appeler et Écrire sur chaque ami ou groupe, plus un raccourci Tester mon micro dès l'accueil.",
      ],
      better: [
        "Accueil simplifié autour du Vocal express et de tes amis permanents, avec lien personnel en 1 clic.",
        "Plus de # devant les salons vocaux, et carte solo centrée sans double bouton d'invitation.",
      ],
    },
    en: {
      new: [
        "Green In voice bar above the dock to jump straight back to your room while browsing home or messages.",
        "Instant Call and Message buttons on every friend and group, plus a Test my mic shortcut right on the home screen.",
      ],
      better: [
        "Cleaner home screen built around Quick voice rooms and permanent friends, with a one-click personal invite link.",
        "Removed # prefixes from voice rooms and centered the solo stage without duplicate invite buttons.",
      ],
    },
  },
  {
    version: '226',
    date: '2026-11-29',
    fr: {
      better: [
        "Réglages en mode compact : onglets nommés en clair (Compte, Voix, Notifications, Application) et défilement séparé.",
      ],
      fixed: [
        "Réglages : le titre n'est plus coupé sous la barre d'onglets et les marges des cartes sont alignées.",
      ],
    },
    en: {
      better: [
        "Compact settings: clearly labeled section tabs (Account, Voice, Notifications, App) and dedicated scroll sheet.",
      ],
      fixed: [
        "Settings: fixed the clipped title under the tab bar and uneven card margins in the compact window.",
      ],
    },
  },
  {
    version: '225',
    date: '2026-11-29',
    on: { new: ['all'], better: ['all'], fixed: ['desktop'] },
    fr: {
      new: [
        "Comptes, serveurs vocaux, liens rooftop:// et mises à jour 100 % autonomes sur rooftop.gg.",
      ],
      better: [
        "Bouton circulaire discret pour ouvrir un salon dans le Hall et carte d'invitation obsidienne et violet.",
      ],
      fixed: [
        "Linux : l'icône du dock se rafraîchit automatiquement dès qu'une mise à jour arrive.",
      ],
    },
    en: {
      new: [
        "Fully standalone Rooftop accounts, voice servers, rooftop:// deep links and updates on rooftop.gg.",
      ],
      better: [
        "Minimal circular button to open a room in the Hall and refreshed obsidian and violet invite cards.",
      ],
      fixed: [
        "Linux: desktop dock icons now refresh automatically right after an update.",
      ],
    },
  },
  {
    version: '224',
    date: '2026-11-29',
    fr: {
      new: [
        "Huit portraits gaming ronds intégrés par défaut pour chaque pseudo avant même d'ajouter sa propre photo.",
      ],
      better: [
        "Accent violet électrique Rooftop sur surfaces obsidienne et avatars 100 % ronds partout.",
      ],
    },
    en: {
      new: [
        "Eight built-in round stylized gaming portraits assigned automatically before you upload your own photo.",
      ],
      better: [
        "Rooftop electric violet accent on pure obsidian surfaces with round avatars everywhere.",
      ],
    },
  },
  {
    version: '223',
    date: '2026-11-28',
    fr: {
      new: [
        "Format compagnon vertical par défaut (400 x 780) pensé pour le bord de l'écran, avec passage large sur partage.",
        "Cartes vocales en verre fumé et thème clair papier chaud.",
      ],
      better: [
        "Messages privés directement dans la colonne verticale, grille vocale 2x2 adaptative et barre d'appel flottante.",
      ],
      fixed: [
        "Le formulaire de création de salon disparaît proprement du Hall après validation.",
      ],
    },
    en: {
      new: [
        "Vertical companion layout by default (400 x 780) built for the edge of your screen, expanding on screen share.",
        "Smoked glass voice cards and a warm paper light theme.",
      ],
      better: [
        "Direct messages now stay inside the vertical column alongside adaptive 2x2 voice cards and a floating call dock.",
      ],
      fixed: [
        "The new room form no longer remains stuck at the bottom of the Hall after creating a room.",
      ],
    },
  },
  {
    version: '222',
    date: '2026-11-28',
    on: { fixed: ['all', 'linux', 'all'] },
    fr: {
      fixed: [
        "Partage d'écran : l'en-tête reste en haut, le chat garde sa hauteur et la vidéo s'affiche sur la scène.",
        "Linux Wayland : le choix d'écran ne s'ouvre plus deux fois au lancement d'un partage.",
        "Connexion : bouton Retour et rappel de l'e-mail sur le choix du pseudo, champ de saisie corrigé.",
      ],
    },
    en: {
      fixed: [
        "Screen share layout: header stays on top, chat keeps full height, and video fills the stage above voices.",
        "Linux Wayland: the screen picker no longer opens twice when starting a screen share.",
        "Sign in: added Back button and active email on name setup, and fixed clipped input focus rings.",
      ],
    },
  },
  {
    version: '217',
    date: '2026-11-28',
    hero: {
      picture: 'assets/rooftop-monogram-r.svg',
      fr: {
        title: 'Bienvenue sur Rooftop',
        body: "Vocal simple entre amis, partage d'écran 1080p 60 fps gratuit et micro filtré par IA, sans configuration.",
        go: 'C’est parti',
      },
      en: {
        title: 'Welcome to Rooftop',
        body: 'Simple voice chat with friends, free 1080p 60 fps screen share and local AI mic filter with zero setup.',
        go: 'Let’s go',
      },
    },
    fr: {
      new: [
        "Lancement de l'alpha privée Rooftop sur rooftop.gg avec téléchargements et mises à jour via dl.rooftop.gg.",
        "Invités spectateurs sur lien : vois le stream direct sans popup micro et rejoins le vocal en un clic.",
        "Tes amis et groupes restent toujours visibles dans le Hall pour lancer un appel en un clic.",
      ],
    },
    en: {
      new: [
        "Private alpha launch of Rooftop on rooftop.gg with downloads and updates via dl.rooftop.gg.",
        "Instant spectator guests on invite links: watch live streams without a mic prompt and join voice in one click.",
        "Friends and persistent squads stay visible in the Hall for one-click calling.",
      ],
    },
  },
]

/** The names a line's `on` may carry, and the apps each one stands for. */
export const APPS: Record<string, readonly Platform[]> = {
  all: ['web', 'windows', 'mac', 'linux', 'android', 'ios'],
  desktop: ['windows', 'mac', 'linux'], phones: ['android', 'ios'],
  web: ['web'], windows: ['windows'], mac: ['mac'], linux: ['linux'], android: ['android'], ios: ['ios'],
}
/** Is a line about this app? One that names no app is about all of them. */
export const isFor = (on: string | undefined, app: Platform): boolean => !on || on.split(' ').some((name) => APPS[name]?.includes(app))
/** The lines of a version this app has to show. */
export const linesFor = (release: Release, lang: 'fr' | 'en', change: Change, app: Platform): string[] =>
  (release[lang][change] ?? []).filter((_, at) => isFor(release.on?.[change]?.[at], app))

/**
 * Which block in the changelog (newest first) holds the latest changes already included in `running`.
 * Returns `null` when `running` is older than every listed block; never fabricates an empty placeholder card.
 */
export function currentBlock(running: string, blocks: readonly { newest: string; oldest: string }[]): number | null {
  const at = blocks.findIndex((one) => newer(one.oldest, running) <= 0)
  return at >= 0 ? at : null
}

/** What a version is called where people read it: « 225 ». Files that want dots carry 225.0.0, never shown. */
export const number = (version: string): string => version.replace(/^(\d+)\.0\.0$/, '$1')

/** Positive when `one` is the newer version. */
export function newer(one: string, other: string): number {
  const parts = (version: string): number[] => version.split('.').map((part) => Number(part) || 0)
  const [a, b] = [parts(one), parts(other)]
  for (let at = 0; at < 3; at += 1) if ((a[at] ?? 0) !== (b[at] ?? 0)) return (a[at] ?? 0) - (b[at] ?? 0)
  return 0
}

/** The newest painted headline after `from` (any, when nothing was seen) up to `to`: what someone who skipped versions sees. */
export function heroFor(to: string, from?: string): Release | undefined {
  return RELEASES.find((one) => one.hero && newer(one.version, to) <= 0 && (!from || newer(one.version, from) > 0))
}
