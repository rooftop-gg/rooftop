package gg.rooftop.Rooftop.ui.i18n

/** The words of the voice settings, the same as on the web and the desktop (`src/words.ts`, `shared/lang`). */
data class VoiceSettingsWords(
    val settings: String,
    val hear: String,
    val voices: String,
    val output: String,
    val talk: String,
    val freeVoice: String,
    val hold: String,
    val preview: String,
    val previewStop: String,
    val cameraOn: String,
    val cameraOff: String,
    val mirror: String,
)

private val FrVoiceSettings = VoiceSettingsWords(
    settings = "Réglages",
    hear = "Ce que tu entends",
    voices = "Volume des voix",
    output = "Sortie",
    talk = "Pour parler",
    freeVoice = "Voix libre",
    hold = "Maintenir",
    preview = "Aperçu caméra",
    previewStop = "Arrêter l'aperçu",
    cameraOn = "Allumer la caméra",
    cameraOff = "Couper la caméra",
    mirror = "Effet miroir",
)

private val EnVoiceSettings = VoiceSettingsWords(
    settings = "Settings",
    hear = "What you hear",
    voices = "Voice volume",
    output = "Output",
    talk = "To talk",
    freeVoice = "Open mic",
    hold = "Hold",
    preview = "Camera preview",
    previewStop = "Stop preview",
    cameraOn = "Turn on camera",
    cameraOff = "Turn off camera",
    mirror = "Mirror preview",
)

private val EsVoiceSettings = VoiceSettingsWords(
    settings = "Ajustes",
    hear = "Lo que oyes",
    voices = "Volumen de las voces",
    output = "Salida",
    talk = "Para hablar",
    freeVoice = "Micro abierto",
    hold = "Mantener",
    preview = "Vista previa de la cámara",
    previewStop = "Detener vista previa",
    cameraOn = "Activar cámara",
    cameraOff = "Desactivar cámara",
    mirror = "Efecto espejo",
)

private val Es419VoiceSettings = VoiceSettingsWords(
    settings = "Configuración",
    hear = "Lo que oyes",
    voices = "Volumen de las voces",
    output = "Salida",
    talk = "Para hablar",
    freeVoice = "Micrófono abierto",
    hold = "Mantener",
    preview = "Vista previa de la cámara",
    previewStop = "Detener vista previa",
    cameraOn = "Activar cámara",
    cameraOff = "Desactivar cámara",
    mirror = "Efecto espejo",
)

private val PtBrVoiceSettings = VoiceSettingsWords(
    settings = "Configurações",
    hear = "O que você ouve",
    voices = "Volume das vozes",
    output = "Saída",
    talk = "Para falar",
    freeVoice = "Mic aberto",
    hold = "Segurar",
    preview = "Prévia da câmera",
    previewStop = "Parar prévia",
    cameraOn = "Ligar câmera",
    cameraOff = "Desligar câmera",
    mirror = "Espelhar prévia",
)

private val PtPtVoiceSettings = VoiceSettingsWords(
    settings = "Definições",
    hear = "O que ouves",
    voices = "Volume das vozes",
    output = "Saída",
    talk = "Para falar",
    freeVoice = "Mic aberto",
    hold = "Manter premido",
    preview = "Pré-visualização da câmara",
    previewStop = "Parar pré-visualização",
    cameraOn = "Ligar câmara",
    cameraOff = "Desligar câmara",
    mirror = "Espelhar pré-visualização",
)

private val DeVoiceSettings = VoiceSettingsWords(
    settings = "Einstellungen",
    hear = "Was du hörst",
    voices = "Stimmenlautstärke",
    output = "Ausgabe",
    talk = "Zum Sprechen",
    freeVoice = "Offenes Mikro",
    hold = "Halten",
    preview = "Kameravorschau",
    previewStop = "Vorschau stoppen",
    cameraOn = "Kamera an",
    cameraOff = "Kamera aus",
    mirror = "Vorschau spiegeln",
)

private val JaVoiceSettings = VoiceSettingsWords(
    settings = "設定",
    hear = "聞こえる音",
    voices = "ボイスの音量",
    output = "出力",
    talk = "発話方法",
    freeVoice = "オープンマイク",
    hold = "長押し",
    preview = "カメラのプレビュー",
    previewStop = "プレビューを停止",
    cameraOn = "カメラをオン",
    cameraOff = "カメラをオフ",
    mirror = "ミラー表示",
)

private val ZhCnVoiceSettings = VoiceSettingsWords(
    settings = "设置",
    hear = "你听到的声音",
    voices = "语音音量",
    output = "输出",
    talk = "发言方式",
    freeVoice = "自由麦",
    hold = "按住",
    preview = "摄像头预览",
    previewStop = "停止预览",
    cameraOn = "开启摄像头",
    cameraOff = "关闭摄像头",
    mirror = "镜像预览",
)

private val ZhTwVoiceSettings = VoiceSettingsWords(
    settings = "設定",
    hear = "你聽到的聲音",
    voices = "語音音量",
    output = "輸出",
    talk = "發話方式",
    freeVoice = "自由發話",
    hold = "按住",
    preview = "視訊預覽",
    previewStop = "停止預覽",
    cameraOn = "開啟視訊鏡頭",
    cameraOff = "關閉視訊鏡頭",
    mirror = "鏡像預覽",
)

private val ArVoiceSettings = VoiceSettingsWords(
    settings = "الإعدادات",
    hear = "ما تسمعه",
    voices = "مستوى صوت المحادثة",
    output = "الإخراج",
    talk = "للتحدث",
    freeVoice = "ميكروفون مفتوح",
    hold = "اضغط مطوّلاً",
    preview = "معاينة الكاميرا",
    previewStop = "إيقاف المعاينة",
    cameraOn = "تشغيل الكاميرا",
    cameraOff = "إيقاف الكاميرا",
    mirror = "معاينة معكوسة",
)

/** Follows the language [stringsFor] settled on. */
fun voiceSettingsWordsFor(strings: UiStrings): VoiceSettingsWords = when (strings) {
    FrStrings -> FrVoiceSettings
    EsStrings -> EsVoiceSettings
    Es419Strings -> Es419VoiceSettings
    PtBrStrings -> PtBrVoiceSettings
    PtPtStrings -> PtPtVoiceSettings
    DeStrings -> DeVoiceSettings
    JaStrings -> JaVoiceSettings
    ZhCnStrings -> ZhCnVoiceSettings
    ZhTwStrings -> ZhTwVoiceSettings
    ArStrings -> ArVoiceSettings
    else -> EnVoiceSettings
}
