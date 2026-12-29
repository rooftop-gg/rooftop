package gg.rooftop.Rooftop.ui.i18n

/** The words of a server's card and of its rules on arrival, the same as on the web. `{0}`: the name, or the number. */
data class ServerCardWords(val welcome: String, val enter: String, val online: String, val members: String, val member: String, val voice: String)

private val FrCard = ServerCardWords("Bienvenue sur {0}", "J'ai lu, j'entre", "{0} en ligne", "{0} membres", "{0} membre", "{0} en vocal")
private val EnCard = ServerCardWords("Welcome to {0}", "I've read them, let me in", "{0} online", "{0} members", "{0} member", "{0} in voice")
private val EsCard = ServerCardWords("Bienvenido a {0}", "Las he leído, quiero entrar", "{0} en línea", "{0} miembros", "{0} miembro", "{0} en voz")
private val Es419Card = ServerCardWords("Bienvenido a {0}", "Las he leído, quiero entrar", "{0} en línea", "{0} miembros", "{0} miembro", "{0} en voz")
private val PtBrCard = ServerCardWords("Boas-vindas a {0}", "Já li, quero entrar", "{0} online", "{0} membros", "{0} membro", "{0} na voz")
private val PtPtCard = ServerCardWords("Boas-vindas a {0}", "Já li, quero entrar", "{0} online", "{0} membros", "{0} membro", "{0} na voz")
private val DeCard = ServerCardWords("Willkommen auf {0}", "Gelesen, lass mich rein", "{0} online", "{0} Mitglieder", "{0} Mitglied", "{0} im Voice")
private val JaCard = ServerCardWords("{0}へようこそ", "読みました、入室する", "{0}人がオンライン", "メンバー{0}人", "メンバー{0}人", "{0}人がボイス中")
private val ZhCnCard = ServerCardWords("欢迎来到 {0}", "我已阅读，进入", "{0} 人在线", "{0} 位成员", "{0} 位成员", "{0} 人语音中")
private val ZhTwCard = ServerCardWords("歡迎來到 {0}", "我已閱讀，進入", "{0} 線上", "{0} 位成員", "{0} 位成員", "{0} 人語音中")
private val ArCard = ServerCardWords("مرحباً بك في {0}", "قرأتها، أدخلني", "{0} متصل", "{0} أعضاء", "عضو واحد", "{0} في الصوت")

/** Follows the language [stringsFor] settled on. */
fun serverCardWordsFor(strings: UiStrings): ServerCardWords = when (strings) {
    FrStrings -> FrCard
    EsStrings -> EsCard
    Es419Strings -> Es419Card
    PtBrStrings -> PtBrCard
    PtPtStrings -> PtPtCard
    DeStrings -> DeCard
    JaStrings -> JaCard
    ZhCnStrings -> ZhCnCard
    ZhTwStrings -> ZhTwCard
    ArStrings -> ArCard
    else -> EnCard
}

/** How many members, as each language counts them: « 1 membre », « 2 membres ». */
fun memberCount(count: Int, strings: UiStrings): String {
    val words = serverCardWordsFor(strings)
    val one = count == 1 || (count == 0 && (strings == FrStrings || strings == PtBrStrings))
    val form = when {
        one -> words.member
        strings != ArStrings -> words.members
        count == 2 -> "عضوان"
        count % 100 in 3..10 -> words.members
        count % 100 in 11..99 -> "{0} عضوًا"
        else -> "{0} عضو"
    }
    return form.replace("{0}", "$count")
}
