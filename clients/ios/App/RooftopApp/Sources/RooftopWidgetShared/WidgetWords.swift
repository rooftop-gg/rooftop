import Foundation

/// The words of the widgets and of the call banner, in the language chosen in the app: the widgets run without the app.
public struct WidgetWords: Sendable {
    public let lang: RooftopLang

    public init(_ lang: RooftopLang) {
        self.lang = lang
    }

    /// What the app last wrote, else the iPhone's language.
    public static var current: WidgetWords { WidgetWords(WidgetSnapshotStore.language() ?? .fromDeviceLocale()) }

    /// A title over a list, in capitals where the script has some.
    public func title(_ text: String) -> String { text.uppercased(with: Locale(identifier: lang.rawValue)) }

    private func pick(fr: String, en: String, es: String, de: String, pt: String, ja: String, zh: String, zhTw: String, ar: String) -> String {
        switch lang {
        case .fr: return fr
        case .en: return en
        case .es: return es
        case .es419: return RegionalWords.latinAmerica(es)
        case .de: return de
        case .pt: return pt
        case .ptPt: return RegionalWords.portugal(pt)
        case .ja: return ja
        case .zh: return zh
        case .zhTw: return zhTw
        case .ar: return ar
        }
    }

    public var signIn: String {
        pick(fr: "Connecte-toi", en: "Sign in", es: "Inicia sesión", de: "Anmelden", pt: "Entrar", ja: "ログイン", zh: "登录", zhTw: "登入", ar: "تسجيل الدخول")
    }
    public var open: String {
        pick(fr: "Ouvrir Rooftop", en: "Open Rooftop", es: "Abrir Rooftop", de: "Rooftop öffnen", pt: "Abrir o Rooftop", ja: "Rooftopを開く", zh: "打开 Rooftop", zhTw: "開啟 Rooftop", ar: "افتح Rooftop")
    }
    public var what: String {
        pick(fr: "Les salons vocaux animés et tes amis en ligne s'affichent ici.", en: "Live voice rooms and online friends show up here.", es: "Aquí aparecen las salas de voz activas y tus amigos en línea.", de: "Hier erscheinen aktive Voice-Räume und Freunde, die online sind.", pt: "As salas de voz ativas e os amigos online aparecem aqui.", ja: "にぎわっているボイスルームとオンラインのフレンドがここに表示されます。", zh: "活跃的语音房间和在线好友会显示在这里。", zhTw: "熱鬧的語音房和線上好友會顯示在這裡。", ar: "تظهر هنا الغرف الصوتية النشطة والأصدقاء المتصلون.")
    }
    public var quiet: String {
        pick(fr: "C'est calme", en: "Quiet right now", es: "Todo tranquilo", de: "Gerade ruhig", pt: "Tudo calmo", ja: "今は静かです", zh: "现在很安静", zhTw: "目前很安靜", ar: "الأجواء هادئة")
    }
    public var inVoice: String {
        pick(fr: "En vocal", en: "In voice", es: "En voz", de: "Im Voice", pt: "Na voz", ja: "ボイス中", zh: "语音中", zhTw: "語音中", ar: "في الصوت")
    }
    public var nobodyInVoice: String {
        pick(fr: "Personne en vocal", en: "Nobody in voice", es: "Nadie en voz", de: "Niemand im Voice", pt: "Ninguém na voz", ja: "ボイス中の人はいません", zh: "没有人在语音中", zhTw: "沒有人在語音中", ar: "لا أحد في الصوت")
    }
    public var friends: String {
        pick(fr: "Amis", en: "Friends", es: "Amigos", de: "Freunde", pt: "Amigos", ja: "フレンド", zh: "好友", zhTw: "好友", ar: "الأصدقاء")
    }
    public var nobodyOnline: String {
        pick(fr: "Personne en ligne", en: "Nobody online", es: "Nadie en línea", de: "Niemand online", pt: "Ninguém online", ja: "オンラインの人はいません", zh: "没有人在线", zhTw: "沒有人在線上", ar: "لا أحد متصل")
    }
    public var live: String {
        pick(fr: "En direct", en: "Live", es: "En directo", de: "Live", pt: "Ao vivo", ja: "LIVE", zh: "直播中", zhTw: "直播中", ar: "مباشر")
    }
    public var connected: String {
        pick(fr: "Connecté", en: "Connected", es: "Conectado", de: "Verbunden", pt: "Conectado", ja: "接続済み", zh: "已连接", zhTw: "已連線", ar: "متصل")
    }
    public var muted: String {
        pick(fr: "Micro coupé", en: "Muted", es: "Silenciado", de: "Stumm", pt: "Silenciado", ja: "ミュート中", zh: "已静音", zhTw: "已靜音", ar: "مكتوم")
    }
    public var deafened: String {
        pick(fr: "Son coupé", en: "Deafened", es: "Ensordecido", de: "Ton aus", pt: "Ensurdecido", ja: "スピーカーミュート中", zh: "耳机已静音", zhTw: "已拒聽", ar: "الصوت مكتوم")
    }
    public var gallery: String {
        pick(fr: "Salons vocaux animés, amis en ligne et messages non lus.", en: "Live voice rooms, online friends and unread messages.", es: "Salas de voz activas, amigos en línea y mensajes sin leer.", de: "Aktive Voice-Räume, Freunde online und ungelesene Nachrichten.", pt: "Salas de voz ativas, amigos online e mensagens não lidas.", ja: "ボイスルーム、オンラインのフレンド、未読メッセージ。", zh: "活跃的语音房间、在线好友和未读消息。", zhTw: "熱鬧的語音房、線上好友和未讀訊息。", ar: "الغرف الصوتية النشطة والأصدقاء المتصلون والرسائل غير المقروءة.")
    }
}
