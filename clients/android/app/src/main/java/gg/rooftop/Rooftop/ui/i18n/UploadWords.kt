package gg.rooftop.Rooftop.ui.i18n

import gg.rooftop.Rooftop.core.net.UploadRefusal

/** Why a file did not go, the same words as on the web, the desktop and the iPhone. */
internal data class UploadWords(
    val unchecked: String,
    val malware: String,
    val active: String,
    val locked: String,
    val badType: String,
    val blocked: String,
    val empty: String,
    /** What is said of a message on its way. */
    val sending: String,
    val offline: String,
    val ours: String,
    val takeBack: String,
)

internal fun uploadWordsFor(strings: UiStrings): UploadWords = when (strings) {
    FrStrings -> FrUpload
    EsStrings -> EsUpload
    Es419Strings -> Es419Upload
    PtBrStrings -> PtBrUpload
    PtPtStrings -> PtPtUpload
    DeStrings -> DeUpload
    JaStrings -> JaUpload
    ZhCnStrings -> ZhCnUpload
    ZhTwStrings -> ZhTwUpload
    ArStrings -> ArUpload
    else -> EnUpload
}

/** What to say of a refusal. */
fun UploadRefusal.said(strings: UiStrings): String {
    val words = uploadWordsFor(strings)
    return when (this) {
        UploadRefusal.UNCHECKED -> words.unchecked
        UploadRefusal.MALWARE -> words.malware
        UploadRefusal.ACTIVE -> words.active
        UploadRefusal.LOCKED -> words.locked
        UploadRefusal.BLOCKED -> words.blocked
        UploadRefusal.BAD_TYPE -> words.badType
        UploadRefusal.TOO_LARGE -> strings.fileTooLarge
        UploadRefusal.EMPTY -> words.empty
    }
}

private val FrUpload = UploadWords(
    unchecked = "Nous n'avons pas pu vérifier ton fichier. Le problème vient de nous et nous sommes prévenus : réessaie dans un instant.",
    malware = "Ce fichier contient un virus : il n'a pas été envoyé.",
    active = "Ce PDF contient des scripts ou des fichiers cachés : il n'a pas été envoyé. Exporte-le en PDF simple, puis réessaie.",
    locked = "Ce fichier est verrouillé, abîmé ou contient des programmes : il n'a pas été envoyé. Retire le mot de passe, les macros et les programmes, puis réessaie.",
    badType = "Ce type de fichier n'est pas accepté. Autorisés : images, vidéos, sons, PDF, documents Office, textes, ZIP et modèles 3D.",
    blocked = "Fichier bloqué par le filtre de sécurité.",
    empty = "Ce fichier est vide : il n'a pas été envoyé.",
    sending = "Envoi…",
    offline = "En attente de connexion",
    ours = "Souci de notre côté, ça partira tout seul",
    takeBack = "Remettre dans le message",
)

private val EnUpload = UploadWords(
    unchecked = "We could not check your file. The problem is on our side and we have been alerted: try again in a moment.",
    malware = "This file contains a virus: it was not sent.",
    active = "This PDF contains scripts or hidden files: it was not sent. Export it as a plain PDF, then try again.",
    locked = "This file is locked, damaged or contains programs: it was not sent. Remove the password, macros and programs, then try again.",
    badType = "This file type is not accepted. Allowed: images, videos, audio, PDF, Office documents, text, ZIP and 3D models.",
    blocked = "File blocked by security scan.",
    empty = "This file is empty: it was not sent.",
    sending = "Sending…",
    offline = "Waiting for connection",
    ours = "Problem on our side, it will send by itself",
    takeBack = "Put back in the message box",
)

private val EsUpload = UploadWords(
    unchecked = "No hemos podido comprobar tu archivo. El problema es nuestro y ya estamos avisados: inténtalo de nuevo en un momento.",
    malware = "Este archivo contiene un virus: no se ha enviado.",
    active = "Este PDF contiene scripts o archivos ocultos: no se ha enviado. Expórtalo como PDF simple e inténtalo de nuevo.",
    locked = "Este archivo está bloqueado, dañado o contiene programas: no se ha enviado. Quita la contraseña, las macros y los programas, e inténtalo de nuevo.",
    badType = "Este tipo de archivo no se admite. Permitidos: imágenes, vídeos, audio, PDF, documentos de Office, texto, ZIP y modelos 3D.",
    blocked = "Archivo bloqueado por el análisis de seguridad.",
    empty = "Este archivo está vacío: no se ha enviado.",
    sending = "Enviando…",
    offline = "Esperando conexión",
    ours = "El problema es nuestro, se enviará solo",
    takeBack = "Volver a poner en el cuadro de mensaje",
)

private val Es419Upload = UploadWords(
    unchecked = "No pudimos revisar tu archivo. El problema es nuestro y ya estamos avisados: inténtalo de nuevo en un momento.",
    malware = "Este archivo contiene un virus: no se envió.",
    active = "Este PDF contiene scripts o archivos ocultos: no se envió. Expórtalo como PDF simple e inténtalo de nuevo.",
    locked = "Este archivo está bloqueado, dañado o contiene programas: no se envió. Quita la contraseña, las macros y los programas, e inténtalo de nuevo.",
    badType = "Este tipo de archivo no se admite. Permitidos: imágenes, videos, audio, PDF, documentos de Office, texto, ZIP y modelos 3D.",
    blocked = "Archivo bloqueado por el análisis de seguridad.",
    empty = "Este archivo está vacío: no se envió.",
    sending = "Enviando…",
    offline = "Esperando conexión",
    ours = "El problema es nuestro, se enviará solo",
    takeBack = "Volver a poner en el cuadro de mensaje",
)

private val PtBrUpload = UploadWords(
    unchecked = "Não conseguimos verificar seu arquivo. O problema é nosso e já fomos avisados: tente de novo daqui a pouco.",
    malware = "Este arquivo contém um vírus: ele não foi enviado.",
    active = "Este PDF contém scripts ou arquivos ocultos: ele não foi enviado. Exporte como PDF simples e tente de novo.",
    locked = "Este arquivo está bloqueado, danificado ou contém programas: ele não foi enviado. Remova a senha, as macros e os programas e tente de novo.",
    badType = "Este tipo de arquivo não é aceito. Permitidos: imagens, vídeos, áudio, PDF, documentos do Office, texto, ZIP e modelos 3D.",
    blocked = "Arquivo bloqueado pela verificação de segurança.",
    empty = "Este arquivo está vazio: ele não foi enviado.",
    sending = "Enviando…",
    offline = "Aguardando conexão",
    ours = "O problema é nosso, vai ser enviado sozinho",
    takeBack = "Colocar de volta na caixa de mensagem",
)

private val PtPtUpload = UploadWords(
    unchecked = "Não conseguimos verificar o teu ficheiro. O problema é nosso e já fomos avisados: tenta de novo daqui a pouco.",
    malware = "Este ficheiro contém um vírus: não foi enviado.",
    active = "Este PDF contém scripts ou ficheiros ocultos: não foi enviado. Exporta-o como PDF simples e tenta de novo.",
    locked = "Este ficheiro está bloqueado, danificado ou contém programas: não foi enviado. Remove a palavra-passe, as macros e os programas e tenta de novo.",
    badType = "Este tipo de ficheiro não é aceite. Permitidos: imagens, vídeos, áudio, PDF, documentos do Office, texto, ZIP e modelos 3D.",
    blocked = "Ficheiro bloqueado pela verificação de segurança.",
    empty = "Este ficheiro está vazio: não foi enviado.",
    sending = "A enviar…",
    offline = "A aguardar ligação",
    ours = "O problema é nosso, será enviado sozinho",
    takeBack = "Voltar a pôr na caixa de mensagem",
)

private val DeUpload = UploadWords(
    unchecked = "Wir konnten deine Datei nicht prüfen. Das Problem liegt bei uns und wir sind informiert: Versuch es gleich noch mal.",
    malware = "Diese Datei enthält einen Virus: Sie wurde nicht gesendet.",
    active = "Dieses PDF enthält Skripte oder versteckte Dateien: Es wurde nicht gesendet. Exportiere es als einfaches PDF und versuch es noch mal.",
    locked = "Diese Datei ist gesperrt, beschädigt oder enthält Programme: Sie wurde nicht gesendet. Entferne Passwort, Makros und Programme und versuch es noch mal.",
    badType = "Dieser Dateityp wird nicht akzeptiert. Erlaubt: Bilder, Videos, Audio, PDF, Office-Dokumente, Text, ZIP und 3D-Modelle.",
    blocked = "Datei vom Sicherheitsscan blockiert.",
    empty = "Diese Datei ist leer: Sie wurde nicht gesendet.",
    sending = "Wird gesendet…",
    offline = "Warten auf Verbindung",
    ours = "Problem auf unserer Seite, wird automatisch gesendet",
    takeBack = "Zurück ins Nachrichtenfeld",
)

private val JaUpload = UploadWords(
    unchecked = "ファイルを確認できませんでした。原因はこちら側にあり、すでに把握しています。しばらくしてからもう一度お試しください。",
    malware = "このファイルにはウイルスが含まれているため、送信されませんでした。",
    active = "このPDFにはスクリプトまたは隠しファイルが含まれているため、送信されませんでした。通常のPDFとして書き出してから、もう一度お試しください。",
    locked = "このファイルはロックされているか、破損しているか、プログラムを含んでいるため、送信されませんでした。パスワード、マクロ、プログラムを取り除いてから、もう一度お試しください。",
    badType = "このファイル形式には対応していません。送信できるもの：画像、動画、音声、PDF、Office文書、テキスト、ZIP、3Dモデル。",
    blocked = "セキュリティスキャンによりファイルがブロックされました。",
    empty = "このファイルは空のため、送信されませんでした。",
    sending = "送信中…",
    offline = "接続を待っています",
    ours = "こちら側の問題です。自動で送信されます",
    takeBack = "入力欄に戻す",
)

private val ZhCnUpload = UploadWords(
    unchecked = "我们无法检查你的文件。问题出在我们这边，我们已收到通知，请稍后重试。",
    malware = "此文件含有病毒，未发送。",
    active = "此 PDF 含有脚本或隐藏文件，未发送。请导出为普通 PDF 后重试。",
    locked = "此文件已加锁、已损坏或含有程序，未发送。请移除密码、宏和程序后重试。",
    badType = "不支持此文件类型。可发送：图片、视频、音频、PDF、Office 文档、文本、ZIP 和 3D 模型。",
    blocked = "文件已被安全扫描拦截。",
    empty = "此文件是空的，未发送。",
    sending = "正在发送…",
    offline = "正在等待网络连接",
    ours = "是我们这边的问题，恢复后会自动发送",
    takeBack = "放回输入框",
)

private val ZhTwUpload = UploadWords(
    unchecked = "我們無法檢查你的檔案。問題出在我們這邊，我們已收到通知，請稍後再試。",
    malware = "此檔案含有病毒，未傳送。",
    active = "此 PDF 含有指令碼或隱藏檔案，未傳送。請匯出為一般 PDF 後再試一次。",
    locked = "此檔案已上鎖、已損毀或含有程式，未傳送。請移除密碼、巨集和程式後再試一次。",
    badType = "不支援此檔案類型。可傳送：圖片、影片、音訊、PDF、Office 文件、文字、ZIP 和 3D 模型。",
    blocked = "檔案已被安全掃描攔截。",
    empty = "此檔案是空的，未傳送。",
    sending = "傳送中…",
    offline = "正在等待網路連線",
    ours = "是我們這邊的問題，恢復後會自動傳送",
    takeBack = "放回輸入框",
)

private val ArUpload = UploadWords(
    unchecked = "تعذّر علينا فحص ملفك. المشكلة من جهتنا وقد تم إبلاغنا بها: حاول مجددًا بعد قليل.",
    malware = "يحتوي هذا الملف على فيروس، لذلك لم يُرسل.",
    active = "يحتوي ملف PDF هذا على نصوص برمجية أو ملفات مخفية، لذلك لم يُرسل. صدّره كملف PDF عادي ثم حاول مجددًا.",
    locked = "هذا الملف مقفل أو تالف أو يحتوي على برامج، لذلك لم يُرسل. أزل كلمة المرور ووحدات الماكرو والبرامج ثم حاول مجددًا.",
    badType = "نوع الملف هذا غير مقبول. المسموح: الصور والفيديو والصوت وPDF ومستندات Office والنصوص وZIP والنماذج ثلاثية الأبعاد.",
    blocked = "تم حظر الملف بواسطة الفحص الأمني.",
    empty = "هذا الملف فارغ، لذلك لم يُرسل.",
    sending = "جارٍ الإرسال…",
    offline = "في انتظار الاتصال",
    ours = "المشكلة من جانبنا، وسيُرسل تلقائيًا",
    takeBack = "إعادة إلى مربع الرسالة",
)
