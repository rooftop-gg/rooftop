package gg.rooftop.Rooftop.ui.i18n

import gg.rooftop.Rooftop.core.model.LobbyCard

/** The guide of the Lobby, in the words of the web and the desktop. The phones have no microphone test: the profile does not speak of one. */
internal data class LobbyWords(
    val title: String,
    val show: String,
    val hide: String,
    val profile: Card,
    val room: Card,
    val feedback: Card,
) {
    data class Card(val title: String, val about: String, val go: String)

    fun of(card: LobbyCard): Card = when (card) {
        LobbyCard.PROFILE -> profile
        LobbyCard.ROOM -> room
        LobbyCard.FEEDBACK -> feedback
    }
}

internal fun lobbyWordsFor(strings: UiStrings): LobbyWords = when (strings) {
    FrStrings -> FrLobby
    EsStrings -> EsLobby
    Es419Strings -> Es419Lobby
    PtBrStrings -> PtBrLobby
    PtPtStrings -> PtPtLobby
    DeStrings -> DeLobby
    JaStrings -> JaLobby
    ZhCnStrings -> ZhCnLobby
    ZhTwStrings -> ZhTwLobby
    ArStrings -> ArLobby
    else -> EnLobby
}

private val FrLobby = LobbyWords(
    title = "Bienvenue dans le Lobby",
    show = "Guide rapide du Lobby · Afficher",
    hide = "Masquer",
    profile = LobbyWords.Card("Ton profil", "Règle ta photo et ton pseudo.", "Ouvrir mon profil →"),
    room = LobbyWords.Card("Privé ou Public", "Public : ouvert à tous. Privé : uniquement via ton lien.", "+ Créer un salon →"),
    feedback = LobbyWords.Card("Feedback vocal", "Parle ou écris : on reçoit ton retour + screen et on te répond en DM.", "Envoyer un retour →"),
)

private val EnLobby = LobbyWords(
    title = "Welcome to the Lobby",
    show = "Lobby quick guide · Show",
    hide = "Hide",
    profile = LobbyWords.Card("Your profile", "Set your avatar and name.", "Open my profile →"),
    room = LobbyWords.Card("Private or Public", "Public: open to everyone. Private: invite link only.", "+ Create a room →"),
    feedback = LobbyWords.Card("Voice feedback", "Speak or type: we get your note + screenshot and reply via DM.", "Send feedback →"),
)

private val EsLobby = LobbyWords(
    title = "Bienvenido al Lobby",
    show = "Guía rápida del Lobby · Mostrar",
    hide = "Ocultar",
    profile = LobbyWords.Card("Tu perfil", "Elige tu avatar y tu nombre.", "Abrir mi perfil →"),
    room = LobbyWords.Card("Privada o pública", "Pública: abierta a todos. Privada: solo con enlace de invitación.", "+ Crear una sala →"),
    feedback = LobbyWords.Card("Comentarios por voz", "Habla o escribe: recibimos tu nota + captura y te respondemos por MD.", "Enviar comentarios →"),
)

private val Es419Lobby = LobbyWords(
    title = "Bienvenido al Lobby",
    show = "Guía rápida del Lobby · Mostrar",
    hide = "Ocultar",
    profile = LobbyWords.Card("Tu perfil", "Elige tu avatar y tu nombre.", "Abrir mi perfil →"),
    room = LobbyWords.Card("Privada o pública", "Pública: abierta a todos. Privada: solo con enlace de invitación.", "+ Crear una sala →"),
    feedback = LobbyWords.Card("Comentarios por voz", "Habla o escribe: recibimos tu nota + captura y te respondemos por MD.", "Enviar comentarios →"),
)

private val PtBrLobby = LobbyWords(
    title = "Boas-vindas ao Lobby",
    show = "Guia rápido do Lobby · Mostrar",
    hide = "Ocultar",
    profile = LobbyWords.Card("Seu perfil", "Escolha seu avatar e seu nome.", "Abrir meu perfil →"),
    room = LobbyWords.Card("Privada ou pública", "Pública: aberta a todos. Privada: só com link de convite.", "+ Criar uma sala →"),
    feedback = LobbyWords.Card("Feedback por voz", "Fale ou escreva: recebemos sua nota + captura e respondemos por DM.", "Enviar feedback →"),
)

private val PtPtLobby = LobbyWords(
    title = "Boas-vindas ao Lobby",
    show = "Guia rápido do Lobby · Mostrar",
    hide = "Ocultar",
    profile = LobbyWords.Card("O teu perfil", "Escolhe o teu avatar e o teu nome.", "Abrir o meu perfil →"),
    room = LobbyWords.Card("Privada ou pública", "Pública: aberta a todos. Privada: só com link de convite.", "+ Criar uma sala →"),
    feedback = LobbyWords.Card("Feedback por voz", "Fala ou escreve: recebemos a tua nota + captura e respondemos por DM.", "Enviar feedback →"),
)

private val DeLobby = LobbyWords(
    title = "Willkommen in der Lobby",
    show = "Lobby-Kurzanleitung · Anzeigen",
    hide = "Ausblenden",
    profile = LobbyWords.Card("Dein Profil", "Wähl deinen Avatar und Namen.", "Mein Profil öffnen →"),
    room = LobbyWords.Card("Privat oder öffentlich", "Öffentlich: offen für alle. Privat: nur per Einladungslink.", "+ Raum erstellen →"),
    feedback = LobbyWords.Card("Sprach-Feedback", "Sprich oder schreib: Wir bekommen deine Notiz + Screenshot und antworten per DM.", "Feedback senden →"),
)

private val JaLobby = LobbyWords(
    title = "Lobbyへようこそ",
    show = "Lobbyクイックガイド · 表示",
    hide = "非表示",
    profile = LobbyWords.Card("あなたのプロフィール", "アバターと名前を設定しましょう。", "プロフィールを開く →"),
    room = LobbyWords.Card("非公開または公開", "公開：誰でも参加可能。非公開：招待リンクのみ。", "+ ルームを作成 →"),
    feedback = LobbyWords.Card("音声フィードバック", "話すか入力してください：メモとスクリーンショットを受け取り、DMで返信します。", "フィードバックを送信 →"),
)

private val ZhCnLobby = LobbyWords(
    title = "欢迎来到大厅",
    show = "大厅快速指南 · 显示",
    hide = "隐藏",
    profile = LobbyWords.Card("个人资料", "设置头像和昵称。", "打开我的个人资料 →"),
    room = LobbyWords.Card("私密或公开", "公开：向所有人开放。私密：仅限通过邀请链接加入。", "+ 创建房间 →"),
    feedback = LobbyWords.Card("语音反馈", "语音或文字输入：我们会收到你的反馈与截图，并通过私信回复。", "发送反馈 →"),
)

private val ZhTwLobby = LobbyWords(
    title = "歡迎來到大廳",
    show = "大廳快速指南 · 顯示",
    hide = "隱藏",
    profile = LobbyWords.Card("你的個人檔案", "設定頭像和名稱。", "開啟我的個人檔案 →"),
    room = LobbyWords.Card("私密或公開", "公開：對所有人開放。私密：僅限透過邀請連結加入。", "+ 建立房間 →"),
    feedback = LobbyWords.Card("語音意見回報", "語音或文字輸入皆可：我們會收到你的訊息與截圖，並透過私訊回覆。", "傳送回報意見 →"),
)

private val ArLobby = LobbyWords(
    title = "مرحباً بك في الردهة",
    show = "دليل اللوبي السريع · إظهار",
    hide = "إخفاء",
    profile = LobbyWords.Card("ملفك الشخصي", "اضبط صورتك واسمك.", "فتح ملفي الشخصي ←"),
    room = LobbyWords.Card("خاص أم عام", "عام: مفتوح للجميع. خاص: برابط دعوة فقط.", "+ إنشاء غرفة ←"),
    feedback = LobbyWords.Card("ملاحظات صوتية", "تحدّث أو اكتب: نستلم ملاحظتك مع لقطة شاشة ونردّ عليك برسالة خاصة.", "إرسال ملاحظة ←"),
)
