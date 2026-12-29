package gg.rooftop.Rooftop.ui.i18n

internal data class UpdateWords(
    val about: String,
    val check: String,
    val current: String,
    val available: String,
    val failed: String,
    val store: String,
    val cannotOpen: String,
)

internal fun updateWordsFor(strings: UiStrings) = when (strings) {
    FrStrings -> UpdateWords("À propos", "Vérifier les mises à jour", "À jour", "Mise à jour disponible", "Vérification impossible pour le moment.", "Ouvrir Google Play", "Impossible d’ouvrir Google Play.")
    EsStrings, Es419Strings -> UpdateWords("Acerca de", "Buscar actualizaciones", "Al día", "Actualización disponible", "No se puede comprobar en este momento.", "Abrir Google Play", "No se pudo abrir Google Play.")
    PtBrStrings -> UpdateWords("Sobre", "Verificar atualizações", "Em dia", "Atualização disponível", "Não foi possível verificar agora.", "Abrir Google Play", "Não foi possível abrir o Google Play.")
    PtPtStrings -> UpdateWords("Acerca de", "Procurar atualizações", "Em dia", "Atualização disponível", "Não foi possível verificar agora.", "Abrir o Google Play", "Não foi possível abrir o Google Play.")
    DeStrings -> UpdateWords("Über Rooftop", "Nach Updates suchen", "Auf dem neuesten Stand", "Update verfügbar", "Prüfung derzeit nicht möglich.", "Google Play öffnen", "Google Play konnte nicht geöffnet werden.")
    JaStrings -> UpdateWords("アプリについて", "アップデートを確認", "最新です", "アップデートがあります", "現在確認できません。", "Google Play を開く", "Google Play を開けませんでした。")
    ZhCnStrings -> UpdateWords("关于", "检查更新", "已是最新版本", "有可用更新", "暂时无法检查更新。", "打开 Google Play", "无法打开 Google Play。")
    ZhTwStrings -> UpdateWords("關於", "檢查更新", "已是最新版本", "有可用更新", "暫時無法檢查更新。", "開啟 Google Play", "無法開啟 Google Play。")
    ArStrings -> UpdateWords("حول التطبيق", "التحقق من وجود تحديثات", "التطبيق محدّث", "يتوفر تحديث", "يتعذر التحقق الآن.", "فتح Google Play", "تعذر فتح Google Play.")
    else -> UpdateWords("About", "Check for updates", "Up to date", "Update available", "Unable to check right now.", "Open Google Play", "Couldn’t open Google Play.")
}
