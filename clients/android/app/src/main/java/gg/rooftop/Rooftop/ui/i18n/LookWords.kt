package gg.rooftop.Rooftop.ui.i18n

/** The words of the « Appearance and language » page, and of the switch that translates a conversation. */
data class LookWords(
    val title: String,
    val theme: String,
    val messageStyle: String,
    val customize: String,
    val customizeAbout: String,
    val customActive: String,
    val othersStyles: String,
    val languages: String,
    val appLanguage: String,
    val chatTranslation: String,
    val chatTranslationAbout: String,
    val automatic: String,
    val automaticAbout: (String) -> String,
    val recent: String,
    val noLanguage: String,
    val translateMessages: String,
)

private val FrLook = LookWords(
    title = "Apparence et langue",
    theme = "Thème",
    messageStyle = "Style des messages",
    customize = "Personnaliser mes messages",
    customizeAbout = "Couleurs, polices, effets et cadres",
    customActive = "Style personnalisé actif",
    othersStyles = "Styles des autres",
    languages = "Langue et traduction",
    appLanguage = "Langue de l'appli",
    chatTranslation = "Traduction du chat",
    chatTranslationAbout = "Dans les salons et messages privés",
    automatic = "Automatique",
    automaticAbout = { "La langue de l'appli : $it" },
    recent = "Récentes",
    noLanguage = "Aucune langue trouvée",
    translateMessages = "Traduire les messages",
)

private val EnLook = LookWords(
    title = "Appearance & language",
    theme = "Theme",
    messageStyle = "Message style",
    customize = "Customize my messages",
    customizeAbout = "Colors, fonts, effects, and frames",
    customActive = "Custom style active",
    othersStyles = "Others' styles",
    languages = "Language & translation",
    appLanguage = "App language",
    chatTranslation = "Chat translation",
    chatTranslationAbout = "In rooms and direct messages",
    automatic = "Automatic",
    automaticAbout = { "The app's language: $it" },
    recent = "Recent",
    noLanguage = "No language found",
    translateMessages = "Translate messages",
)

private val EsLook = LookWords(
    title = "Apariencia e idioma",
    theme = "Tema",
    messageStyle = "Estilo de los mensajes",
    customize = "Personalizar mis mensajes",
    customizeAbout = "Colores, fuentes, efectos y marcos",
    customActive = "Estilo personalizado activo",
    othersStyles = "Estilos de los demás",
    languages = "Idioma y traducción",
    appLanguage = "Idioma de la app",
    chatTranslation = "Traducción del chat",
    chatTranslationAbout = "En las salas y los mensajes directos",
    automatic = "Automático",
    automaticAbout = { "El idioma de la app: $it" },
    recent = "Recientes",
    noLanguage = "No se encontró ningún idioma",
    translateMessages = "Traducir los mensajes",
)

private val PtBrLook = LookWords(
    title = "Aparência e idioma",
    theme = "Tema",
    messageStyle = "Estilo das mensagens",
    customize = "Personalizar minhas mensagens",
    customizeAbout = "Cores, fontes, efeitos e molduras",
    customActive = "Estilo personalizado ativo",
    othersStyles = "Estilos dos outros",
    languages = "Idioma e tradução",
    appLanguage = "Idioma do app",
    chatTranslation = "Tradução do chat",
    chatTranslationAbout = "Nas salas e mensagens diretas",
    automatic = "Automático",
    automaticAbout = { "O idioma do app: $it" },
    recent = "Recentes",
    noLanguage = "Nenhum idioma encontrado",
    translateMessages = "Traduzir as mensagens",
)

private val PtPtLook = LookWords(
    title = "Aparência e idioma",
    theme = "Tema",
    messageStyle = "Estilo das mensagens",
    customize = "Personalizar as minhas mensagens",
    customizeAbout = "Cores, tipos de letra, efeitos e molduras",
    customActive = "Estilo personalizado ativo",
    othersStyles = "Estilos dos outros",
    languages = "Idioma e tradução",
    appLanguage = "Idioma da aplicação",
    chatTranslation = "Tradução do chat",
    chatTranslationAbout = "Nas salas e mensagens diretas",
    automatic = "Automático",
    automaticAbout = { "O idioma da aplicação: $it" },
    recent = "Recentes",
    noLanguage = "Nenhum idioma encontrado",
    translateMessages = "Traduzir as mensagens",
)

private val DeLook = LookWords(
    title = "Aussehen & Sprache",
    theme = "Design",
    messageStyle = "Nachrichtenstil",
    customize = "Meine Nachrichten anpassen",
    customizeAbout = "Farben, Schriften, Effekte und Rahmen",
    customActive = "Eigener Stil aktiv",
    othersStyles = "Stile der anderen",
    languages = "Sprache & Übersetzung",
    appLanguage = "Sprache der App",
    chatTranslation = "Chat-Übersetzung",
    chatTranslationAbout = "In Räumen und Direktnachrichten",
    automatic = "Automatisch",
    automaticAbout = { "Die Sprache der App: $it" },
    recent = "Zuletzt",
    noLanguage = "Keine Sprache gefunden",
    translateMessages = "Nachrichten übersetzen",
)

private val JaLook = LookWords(
    title = "外観と言語",
    theme = "テーマ",
    messageStyle = "メッセージのスタイル",
    customize = "自分のメッセージをカスタマイズ",
    customizeAbout = "色、フォント、エフェクト、フレーム",
    customActive = "カスタムスタイルを使用中",
    othersStyles = "ほかの人のスタイル",
    languages = "言語と翻訳",
    appLanguage = "アプリの言語",
    chatTranslation = "チャット翻訳",
    chatTranslationAbout = "ルームとダイレクトメッセージで",
    automatic = "自動",
    automaticAbout = { "アプリの言語：$it" },
    recent = "最近",
    noLanguage = "言語が見つかりません",
    translateMessages = "メッセージを翻訳",
)

private val ZhCnLook = LookWords(
    title = "外观与语言",
    theme = "主题",
    messageStyle = "消息样式",
    customize = "自定义我的消息",
    customizeAbout = "颜色、字体、特效和边框",
    customActive = "已启用自定义样式",
    othersStyles = "他人的样式",
    languages = "语言与翻译",
    appLanguage = "应用语言",
    chatTranslation = "聊天翻译",
    chatTranslationAbout = "用于房间和私信",
    automatic = "自动",
    automaticAbout = { "应用语言：$it" },
    recent = "最近",
    noLanguage = "未找到语言",
    translateMessages = "翻译消息",
)

private val ZhTwLook = LookWords(
    title = "外觀與語言",
    theme = "主題",
    messageStyle = "訊息樣式",
    customize = "自訂我的訊息",
    customizeAbout = "顏色、字型、特效和邊框",
    customActive = "已啟用自訂樣式",
    othersStyles = "其他人的樣式",
    languages = "語言與翻譯",
    appLanguage = "應用程式語言",
    chatTranslation = "聊天翻譯",
    chatTranslationAbout = "用於頻道和私訊",
    automatic = "自動",
    automaticAbout = { "應用程式語言：$it" },
    recent = "最近",
    noLanguage = "找不到語言",
    translateMessages = "翻譯訊息",
)

private val ArLook = LookWords(
    title = "المظهر واللغة",
    theme = "السمة",
    messageStyle = "نمط الرسائل",
    customize = "تخصيص رسائلي",
    customizeAbout = "ألوان وخطوط وتأثيرات وإطارات",
    customActive = "النمط المخصص مفعّل",
    othersStyles = "أنماط الآخرين",
    languages = "اللغة والترجمة",
    appLanguage = "لغة التطبيق",
    chatTranslation = "ترجمة الدردشة",
    chatTranslationAbout = "في الغرف والرسائل المباشرة",
    automatic = "تلقائي",
    automaticAbout = { "لغة التطبيق: $it" },
    recent = "الأخيرة",
    noLanguage = "لم يتم العثور على أي لغة",
    translateMessages = "ترجمة الرسائل",
)

/** Follows the language [stringsFor] settled on; Spain and Latin America say these words alike. */
fun lookWordsFor(strings: UiStrings): LookWords = when (strings) {
    FrStrings -> FrLook
    EsStrings, Es419Strings -> EsLook
    PtBrStrings -> PtBrLook
    PtPtStrings -> PtPtLook
    DeStrings -> DeLook
    JaStrings -> JaLook
    ZhCnStrings -> ZhCnLook
    ZhTwStrings -> ZhTwLook
    ArStrings -> ArLook
    else -> EnLook
}
