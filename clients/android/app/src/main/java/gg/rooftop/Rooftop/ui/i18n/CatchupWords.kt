package gg.rooftop.Rooftop.ui.i18n

/** Localized labels for the mobile Home Catch-up filters, media badges, and desktop-parity details. */
internal data class CatchupWords(
    val all: String,
    val unread: String,
    val showAll: String,
    val loadFailed: String,
    val noServerActivity: String,
    val loading: String,
    val returnLabel: String,
    val photo: String,
    val video: String,
    val voiceNote: String,
    val file: String,
    val poll: String,
    val filter: String,
    val serversShownInAll: String,
    val someServersHiddenFromAll: String,
    val showAllServers: String,
    val formatHidden: (Int) -> String,
    val formatMoreAuthors: (Int) -> String,
) {
    fun mediaLabel(kind: String?): String? = when (kind) {
        "image" -> photo
        "video" -> video
        "audio" -> voiceNote
        "file" -> file
        "poll" -> poll
        else -> null
    }
}

internal fun catchupWordsFor(strings: UiStrings) = when (strings) {
    FrStrings -> CatchupWords(
        "Tous", "Non lus", "Tout voir", "Impossible de charger le rattrapage.", "Aucune activité récente sur ce serveur.",
        "Chargement…", "Revenir", "Photo", "Vidéo", "Vocal", "Fichier", "Sondage",
        "Filtrer", "Serveurs affichés dans « Tous »", "Certains serveurs sont masqués dans « Tous ».", "Afficher tous les serveurs",
        { n -> "Masqués ($n)" },
        { n -> if (n == 1) "+1 autre" else "+$n autres" },
    )
    EsStrings -> CatchupWords(
        "Todos", "No leídos", "Ver todo", "No se pudo cargar el resumen.", "Sin actividad reciente en este servidor.",
        "Cargando…", "Volver", "Foto", "Vídeo", "Nota de voz", "Archivo", "Encuesta",
        "Filtrar", "Servidores mostrados en «Todos»", "Algunos servidores están ocultos en «Todos».", "Mostrar todos los servidores",
        { n -> "Ocultos ($n)" },
        { n -> "+$n más" },
    )
    Es419Strings -> CatchupWords(
        "Todos", "No leídos", "Ver todo", "No se pudo cargar el resumen.", "Sin actividad reciente en este servidor.",
        "Cargando…", "Volver", "Foto", "Video", "Nota de voz", "Archivo", "Encuesta",
        "Filtrar", "Servidores mostrados en \"Todos\"", "Algunos servidores están ocultos en \"Todos\".", "Mostrar todos los servidores",
        { n -> "Ocultos ($n)" },
        { n -> "+$n más" },
    )
    PtBrStrings -> CatchupWords(
        "Todos", "Não lidas", "Ver tudo", "Não foi possível carregar o resumo.", "Sem atividade recente neste servidor.",
        "Carregando…", "Voltar", "Foto", "Vídeo", "Áudio", "Arquivo", "Enquete",
        "Filtrar", "Servidores exibidos em \"Todos\"", "Alguns servidores estão ocultos em \"Todos\".", "Mostrar todos os servidores",
        { n -> "Ocultos ($n)" },
        { n -> if (n == 1) "+1 outro" else "+$n outros" },
    )
    PtPtStrings -> CatchupWords(
        "Todos", "Não lidas", "Ver tudo", "Não foi possível carregar o resumo.", "Sem atividade recente neste servidor.",
        "A carregar…", "Voltar", "Foto", "Vídeo", "Áudio", "Ficheiro", "Sondagem",
        "Filtrar", "Servidores apresentados em «Todos»", "Alguns servidores estão ocultos em «Todos».", "Mostrar todos os servidores",
        { n -> "Ocultos ($n)" },
        { n -> if (n == 1) "+1 outro" else "+$n outros" },
    )
    DeStrings -> CatchupWords(
        "Alle", "Ungelesen", "Alle anzeigen", "Zusammenfassung konnte nicht geladen werden.", "Keine aktuelle Aktivität auf diesem Server.",
        "Wird geladen…", "Zurück", "Foto", "Video", "Sprachnachricht", "Datei", "Umfrage",
        "Filtern", "In „Alle“ angezeigte Server", "Einige Server sind in „Alle“ ausgeblendet.", "Alle Server anzeigen",
        { n -> "Ausgeblendet ($n)" },
        { n -> "+$n weitere" },
    )
    JaStrings -> CatchupWords(
        "すべて", "未読", "すべて表示", "キャッチアップを読み込めませんでした。", "このサーバーに最近のアクティビティはありません。",
        "読み込み中…", "戻る", "写真", "動画", "ボイスメッセージ", "ファイル", "投票",
        "フィルター", "「すべて」に表示するサーバー", "一部のサーバーが「すべて」から非表示になっています。", "すべてのサーバーを表示",
        { n -> "非表示（$n）" },
        { n -> "他${n}人" },
    )
    ZhCnStrings -> CatchupWords(
        "全部", "未读", "查看全部", "无法加载消息回顾。", "此服务器暂无近期动态。",
        "加载中…", "返回", "图片", "视频", "语音消息", "文件", "投票",
        "筛选", "在“全部”中显示的服务器", "部分服务器已在“全部”中隐藏。", "显示全部服务器",
        { n -> "已隐藏（$n）" },
        { n -> "另有${n}人" },
    )
    ZhTwStrings -> CatchupWords(
        "全部", "未讀", "查看全部", "無法載入動態回顧。", "此伺服器暫無近期動態。",
        "載入中…", "返回", "圖片", "影片", "語音訊息", "檔案", "投票",
        "篩選", "在「全部」中顯示的伺服器", "部分伺服器已在「全部」中隱藏。", "顯示所有伺服器",
        { n -> "已隱藏（$n）" },
        { n -> "另有${n}人" },
    )
    ArStrings -> CatchupWords(
        "الكل", "غير مقروء", "عرض الكل", "تعذر تحميل المستجدات.", "لا يوجد نشاط حديث على هذا الخادم.",
        "جارٍ التحميل…", "العودة", "صورة", "فيديو", "رسالة صوتية", "ملف", "استطلاع",
        "تصفية", "الخوادم المعروضة في «الكل»", "بعض الخوادم مخفية من «الكل».", "إظهار جميع الخوادم",
        { n -> "مخفية ($n)" },
        { n -> "+$n آخرين" },
    )
    else -> CatchupWords(
        "All", "Unread", "Show all", "Could not load catch-up.", "No recent activity on this server.",
        "Loading…", "Return", "Photo", "Video", "Voice note", "File", "Poll",
        "Filter", "Servers shown in \"All\"", "Some servers are hidden from \"All\".", "Show all servers",
        { n -> "Hidden ($n)" },
        { n -> if (n == 1) "+1 other" else "+$n others" },
    )
}
