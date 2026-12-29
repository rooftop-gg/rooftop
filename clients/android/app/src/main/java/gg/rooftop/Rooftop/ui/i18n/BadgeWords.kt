package gg.rooftop.Rooftop.ui.i18n

internal fun UiStrings.badgeDescription(id: String, name: String): String = when (id) {
    "early26" -> when (this) {
        FrStrings -> "Passe 10 minutes en vocal avec une autre personne avant 2027 pour obtenir ce badge."
        EsStrings, Es419Strings -> "Habla 10 minutos por voz con otra persona antes de 2027 para conseguir esta insignia."
        PtBrStrings, PtPtStrings -> "Para ganhar este emblema, passa 10 minutos numa chamada com outra pessoa antes de 2027."
        DeStrings -> "Verbringe vor 2027 10 Minuten mit jemandem im Sprachchat, um dieses Abzeichen zu erhalten."
        JaStrings -> "2027年までに他の人と合計10分間通話すると獲得できるバッジです。"
        ZhCnStrings -> "在 2027 年前与他人累计语音 10 分钟即可获得此徽章。"
        ZhTwStrings -> "在 2027 年前與他人累計語音 10 分鐘即可獲得此徽章。"
        ArStrings -> "تحدث صوتيًا مع شخص آخر لمدة 10 دقائق قبل عام 2027 للحصول على هذه الشارة."
        else -> "Spend 10 minutes in voice with someone else before 2027 to earn this badge."
    }
    "o4b", "werewolf" -> when (this) {
        FrStrings -> "Badge de collection obtenu avec ton premier succès dans $name."
        EsStrings, Es419Strings -> "Insignia de colección por tu primer logro en $name."
        PtBrStrings, PtPtStrings -> "Emblema de coleção pela primeira conquista em $name."
        DeStrings -> "Sammelabzeichen für deinen ersten Erfolg in $name."
        JaStrings -> "$name で初めて実績を解除すると獲得できるコレクションバッジです。"
        ZhCnStrings -> "在 $name 中解锁首个成就获得的收藏徽章。"
        ZhTwStrings -> "在 $name 中解鎖首個成就獲得的收藏徽章。"
        ArStrings -> "شارة تذكارية لأول إنجاز لك في $name."
        else -> "Collector badge earned for your first achievement in $name."
    }
    else -> lootAndBadges
}
