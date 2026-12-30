package gg.rooftop.Rooftop.ui.i18n

/** What is asked of someone deleting their account, and what they are told, the same as on every app. */
data class GoodbyeWords(
    val why: String,
    val optional: String,
    val friends: String,
    val bugs: String,
    val complicated: String,
    val missing: String,
    val trying: String,
    val placeholder: String,
    val noteMail: String,
    val noteNoMail: String,
    val deleted: String,
    val thanks: String,
) {
    fun reason(code: String): String = when (code) {
        "friends" -> friends
        "bugs" -> bugs
        "complicated" -> complicated
        "missing" -> missing
        "trying" -> trying
        else -> code
    }
}

private val FrGoodbye = GoodbyeWords(
    why = "Pourquoi tu pars ?",
    optional = "Facultatif",
    friends = "Mes amis n'y sont pas",
    bugs = "Des bugs",
    complicated = "Trop compliqué",
    missing = "Il manque une fonction",
    trying = "Je voulais juste essayer",
    placeholder = "Dis-nous en une phrase…",
    noteMail = "Sans réponse, on t'enverra un seul email pour te demander pourquoi.",
    noteNoMail = "Merci. On ne t'enverra pas d'email.",
    deleted = "Ton compte est supprimé.",
    thanks = "Merci pour ta réponse.",
)

private val EnGoodbye = GoodbyeWords(
    why = "Why are you leaving?",
    optional = "Optional",
    friends = "My friends aren't here",
    bugs = "Bugs",
    complicated = "Too complicated",
    missing = "A feature is missing",
    trying = "I was just trying it out",
    placeholder = "Tell us in a sentence…",
    noteMail = "If you don't answer, we'll send you one single email to ask why.",
    noteNoMail = "Thanks. We won't send you an email.",
    deleted = "Your account is deleted.",
    thanks = "Thanks for your answer.",
)

private val EsGoodbye = GoodbyeWords(
    why = "¿Por qué te vas?",
    optional = "Opcional",
    friends = "Mis amigos no están aquí",
    bugs = "Errores",
    complicated = "Demasiado complicado",
    missing = "Falta una función",
    trying = "Solo quería probar",
    placeholder = "Cuéntanos en una frase…",
    noteMail = "Si no respondes, te enviaremos un único correo para preguntarte por qué.",
    noteNoMail = "Gracias. No te enviaremos ningún correo.",
    deleted = "Tu cuenta se ha eliminado.",
    thanks = "Gracias por tu respuesta.",
)

private val Es419Goodbye = GoodbyeWords(
    why = "¿Por qué te vas?",
    optional = "Opcional",
    friends = "Mis amigos no están aquí",
    bugs = "Errores",
    complicated = "Demasiado complicado",
    missing = "Falta una función",
    trying = "Solo quería probar",
    placeholder = "Cuéntanos en una frase…",
    noteMail = "Si no respondes, te enviaremos un solo correo para preguntarte por qué.",
    noteNoMail = "Gracias. No te enviaremos ningún correo.",
    deleted = "Tu cuenta se eliminó.",
    thanks = "Gracias por tu respuesta.",
)

private val PtBrGoodbye = GoodbyeWords(
    why = "Por que você está saindo?",
    optional = "Opcional",
    friends = "Meus amigos não estão aqui",
    bugs = "Bugs",
    complicated = "Complicado demais",
    missing = "Falta uma função",
    trying = "Só queria testar",
    placeholder = "Conte em uma frase…",
    noteMail = "Se você não responder, enviaremos um único e-mail para perguntar o motivo.",
    noteNoMail = "Obrigado. Não enviaremos nenhum e-mail.",
    deleted = "Sua conta foi excluída.",
    thanks = "Obrigado pela resposta.",
)

private val PtPtGoodbye = GoodbyeWords(
    why = "Porque é que te vais embora?",
    optional = "Opcional",
    friends = "Os meus amigos não estão aqui",
    bugs = "Erros",
    complicated = "Demasiado complicado",
    missing = "Falta uma função",
    trying = "Só queria experimentar",
    placeholder = "Conta-nos numa frase…",
    noteMail = "Se não responderes, enviamos-te um único e-mail a perguntar porquê.",
    noteNoMail = "Obrigado. Não te enviaremos nenhum e-mail.",
    deleted = "A tua conta foi eliminada.",
    thanks = "Obrigado pela tua resposta.",
)

private val DeGoodbye = GoodbyeWords(
    why = "Warum gehst du?",
    optional = "Freiwillig",
    friends = "Meine Freunde sind nicht hier",
    bugs = "Fehler",
    complicated = "Zu kompliziert",
    missing = "Eine Funktion fehlt",
    trying = "Ich wollte es nur ausprobieren",
    placeholder = "Sag es uns in einem Satz …",
    noteMail = "Ohne Antwort schicken wir dir eine einzige E-Mail, um nach dem Grund zu fragen.",
    noteNoMail = "Danke. Wir schicken dir keine E-Mail.",
    deleted = "Dein Konto ist gelöscht.",
    thanks = "Danke für deine Antwort.",
)

private val JaGoodbye = GoodbyeWords(
    why = "やめる理由を教えてください",
    optional = "任意",
    friends = "友だちがいない",
    bugs = "不具合が多い",
    complicated = "使い方が難しい",
    missing = "ほしい機能がない",
    trying = "試してみただけ",
    placeholder = "ひとことで教えてください…",
    noteMail = "回答がない場合、理由をうかがうメールを1通だけお送りします。",
    noteNoMail = "ありがとうございます。メールはお送りしません。",
    deleted = "アカウントを削除しました。",
    thanks = "ご回答ありがとうございました。",
)

private val ZhCnGoodbye = GoodbyeWords(
    why = "你为什么要离开？",
    optional = "选填",
    friends = "朋友都不在这里",
    bugs = "有 bug",
    complicated = "太复杂",
    missing = "缺少某个功能",
    trying = "只是想试试",
    placeholder = "用一句话告诉我们…",
    noteMail = "如果不回答，我们只会发一封邮件问问原因。",
    noteNoMail = "谢谢，我们不会给你发邮件。",
    deleted = "你的账号已删除。",
    thanks = "谢谢你的回答。",
)

private val ZhTwGoodbye = GoodbyeWords(
    why = "你為什麼要離開？",
    optional = "選填",
    friends = "朋友都不在這裡",
    bugs = "有 bug",
    complicated = "太複雜",
    missing = "缺少某個功能",
    trying = "只是想試試",
    placeholder = "用一句話告訴我們…",
    noteMail = "如果不回答，我們只會寄一封電子郵件問問原因。",
    noteNoMail = "謝謝，我們不會寄電子郵件給你。",
    deleted = "你的帳號已刪除。",
    thanks = "謝謝你的回答。",
)

private val ArGoodbye = GoodbyeWords(
    why = "لماذا ترحل؟",
    optional = "اختياري",
    friends = "أصدقائي ليسوا هنا",
    bugs = "أعطال",
    complicated = "معقد جدًا",
    missing = "تنقصه ميزة",
    trying = "أردت التجربة فقط",
    placeholder = "أخبرنا في جملة واحدة…",
    noteMail = "إن لم تجب، فسنرسل إليك رسالة واحدة فقط نسألك فيها عن السبب.",
    noteNoMail = "شكرًا. لن نرسل إليك أي رسالة.",
    deleted = "تم حذف حسابك.",
    thanks = "شكرًا على إجابتك.",
)

/** Follows the language [stringsFor] settled on. */
fun goodbyeWordsFor(strings: UiStrings): GoodbyeWords = when (strings) {
    FrStrings -> FrGoodbye
    EsStrings -> EsGoodbye
    Es419Strings -> Es419Goodbye
    PtBrStrings -> PtBrGoodbye
    PtPtStrings -> PtPtGoodbye
    DeStrings -> DeGoodbye
    JaStrings -> JaGoodbye
    ZhCnStrings -> ZhCnGoodbye
    ZhTwStrings -> ZhTwGoodbye
    ArStrings -> ArGoodbye
    else -> EnGoodbye
}
