package gg.rooftop.Rooftop.ui.i18n

import gg.rooftop.Rooftop.ui.WizzBlock

/** The words of the voice bar, the same as on the web and the desktop (`src/words.ts`, `shared/lang`). */
data class VoiceBarWords(
    val duration: String,
    val cameraQuality: String,
    val eco: String,
    val hd: String,
    val fullHd: String,
    val tools: String,
    /** A voice room whose name is not known yet. */
    val room: String,
    /** Of the phones alone: a phone call cut the mic. */
    val phoneCut: String,
    /** Why a wizz cannot be sent, under its button. */
    val wizzOffline: String,
    val wizzBusy: String,
    val wizzResting: String,
)

private val FrVoiceBar = VoiceBarWords(
    duration = "Durée de la session vocale",
    cameraQuality = "Qualité caméra",
    eco = "Éco 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "Outils",
    room = "Salon vocal",
    phoneCut = "Micro coupé par un appel téléphonique : rouvre-le une fois l'appel fini.",
    wizzOffline = "Hors ligne — impossible d'envoyer un wizz",
    wizzBusy = "Ne pas déranger — impossible d'envoyer un wizz",
    wizzResting = "Trop vite, patiente un instant.",
)

private val EnVoiceBar = VoiceBarWords(
    duration = "Voice session duration",
    cameraQuality = "Camera quality",
    eco = "Eco 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "Tools",
    room = "Voice room",
    phoneCut = "Mic cut by a phone call: turn it back on once the call is over.",
    wizzOffline = "Offline — can't send a nudge",
    wizzBusy = "Do not disturb — can't send a nudge",
    wizzResting = "Too fast, please wait a moment.",
)

private val EsVoiceBar = VoiceBarWords(
    duration = "Duración de la sesión de voz",
    cameraQuality = "Calidad de la cámara",
    eco = "Eco 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "Herramientas",
    room = "Sala de voz",
    phoneCut = "Micro cortado por una llamada telefónica: reactívalo cuando termine.",
    wizzOffline = "Sin conexión: no se puede enviar un zumbido",
    wizzBusy = "No molestar: no se puede enviar un zumbido",
    wizzResting = "Demasiado rápido, espera un momento.",
)

private val DeVoiceBar = VoiceBarWords(
    duration = "Dauer der Voice-Session",
    cameraQuality = "Kameraqualität",
    eco = "Eco 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "Tools",
    room = "Sprachraum",
    phoneCut = "Mikro durch ein Telefonat stumm: Schalte es danach wieder ein.",
    wizzOffline = "Offline — kein Wizz möglich",
    wizzBusy = "Nicht stören — kein Wizz möglich",
    wizzResting = "Zu schnell, warte einen Moment.",
)

private val PtBrVoiceBar = VoiceBarWords(
    duration = "Duração da sessão de voz",
    cameraQuality = "Qualidade da câmera",
    eco = "Eco 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "Ferramentas",
    room = "Sala de voz",
    phoneCut = "Mic desligado por uma ligação telefônica: ligue-o de novo quando ela terminar.",
    wizzOffline = "Offline — não dá para mandar wizz",
    wizzBusy = "Não perturbe — não dá para mandar wizz",
    wizzResting = "Rápido demais, espere um momento.",
)

private val Es419VoiceBar = EsVoiceBar.copy(phoneCut = "Micrófono cortado por una llamada telefónica: actívalo de nuevo cuando termine.")

private val PtPtVoiceBar = PtBrVoiceBar.copy(
    cameraQuality = "Qualidade da câmara",
    tools = "Ferramentas",
    room = "Sala de voz",
    phoneCut = "Mic desligado por uma chamada telefónica: volta a ligá-lo quando terminar.",
    wizzBusy = "Não incomodar — não dá para mandar wizz",
    wizzResting = "Demasiado rápido, espera um momento.",
)

private val JaVoiceBar = VoiceBarWords(
    duration = "ボイスセッションの時間",
    cameraQuality = "カメラの画質",
    eco = "エコ 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "ツール",
    room = "ボイスルーム",
    phoneCut = "電話のためマイクをオフにしました。電話が終わったらオンに戻してください。",
    wizzOffline = "オフライン — Wizzを送れません",
    wizzBusy = "おやすみモード — Wizzを送れません",
    wizzResting = "速すぎます。少し待ってください。",
)

private val ZhCnVoiceBar = VoiceBarWords(
    duration = "语音会话时长",
    cameraQuality = "摄像头画质",
    eco = "省流 360p",
    hd = "高清 720p",
    fullHd = "全高清 1080p",
    tools = "工具",
    room = "语音房间",
    phoneCut = "麦克风因来电已关闭：通话结束后请重新打开。",
    wizzOffline = "离线状态 — 无法发送 Wizz",
    wizzBusy = "勿扰模式，无法发送 Wizz",
    wizzResting = "操作太快，请稍等片刻。",
)

private val ZhTwVoiceBar = VoiceBarWords(
    duration = "語音通話時間",
    cameraQuality = "視訊畫質",
    eco = "省流量 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "工具",
    room = "語音房間",
    phoneCut = "麥克風因來電已關閉：通話結束後請重新開啟。",
    wizzOffline = "離線中 — 無法發送震動提醒",
    wizzBusy = "請勿打擾 — 無法發送震動提醒",
    wizzResting = "操作太快，請稍候片刻。",
)

private val ArVoiceBar = VoiceBarWords(
    duration = "مدة الجلسة الصوتية",
    cameraQuality = "جودة الكاميرا",
    eco = "اقتصادي 360p",
    hd = "HD 720p",
    fullHd = "Full HD 1080p",
    tools = "الأدوات",
    room = "غرفة صوتية",
    phoneCut = "أُغلق ميكروفونك بسبب مكالمة هاتفية: أعد تشغيله بعد انتهائها.",
    wizzOffline = "غير متصل — لا يمكن إرسال وكزة",
    wizzBusy = "عدم الإزعاج — لا يمكن إرسال وكزة",
    wizzResting = "بسرعة كبيرة، انتظر لحظة.",
)

/** Follows the language [stringsFor] settled on. */
fun voiceBarWordsFor(strings: UiStrings): VoiceBarWords = when (strings) {
    FrStrings -> FrVoiceBar
    EsStrings -> EsVoiceBar
    Es419Strings -> Es419VoiceBar
    PtBrStrings -> PtBrVoiceBar
    PtPtStrings -> PtPtVoiceBar
    DeStrings -> DeVoiceBar
    JaStrings -> JaVoiceBar
    ZhCnStrings -> ZhCnVoiceBar
    ZhTwStrings -> ZhTwVoiceBar
    ArStrings -> ArVoiceBar
    else -> EnVoiceBar
}

/** Why a wizz cannot be sent now, when there is something to say. */
internal fun wizzWhy(strings: UiStrings, block: WizzBlock?): String? = when (block) {
    WizzBlock.OFFLINE -> voiceBarWordsFor(strings).wizzOffline
    WizzBlock.BUSY -> voiceBarWordsFor(strings).wizzBusy
    WizzBlock.RESTING -> voiceBarWordsFor(strings).wizzResting
    WizzBlock.LISTEN_ONLY -> soundboxWordsFor(strings).listenOnlyHere
    WizzBlock.OTHER, null -> null
}
