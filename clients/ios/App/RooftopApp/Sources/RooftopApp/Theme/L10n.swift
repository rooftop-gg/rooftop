import Foundation

/// Complete localization catalog of the eleven languages (`es-419` and `pt-PT` through `RegionalWords`) so non-FR/EN locales
/// never fall back to English on tabs, headers, settings, auth, voice, chat, or profile views.
public struct L10n: Sendable {
    public let lang: RooftopLang

    public init(_ lang: RooftopLang) {
        self.lang = lang
    }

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

    /// Smart bilingual helper with automatic lookup for common UI strings across all the languages.
    public func t(_ fr: String, _ en: String) -> String {
        if lang == .fr { return fr }
        if lang == .en { return en }
        if let mapped = Self.extraTranslations[en] {
            switch lang {
            case .es: return mapped.es
            case .es419: return RegionalWords.latinAmerica(mapped.es)
            case .de: return mapped.de
            case .pt: return mapped.pt
            case .ptPt: return RegionalWords.portugal(mapped.pt)
            case .ja: return mapped.ja
            case .zh: return mapped.zh
            case .zhTw: return mapped.zhTw
            case .ar: return mapped.ar
            default: return en
            }
        }
        return en
    }

    /// What to say of a Key Transparency alert, from its code alone: its detail holds account and device ids.
    public func ktAlert(_ code: String) -> String {
        switch code {
        case "new_device": return t("Un nouvel appareil s'est connecté à ton compte. Si ce n'est pas toi, vérifie tes appareils.", "A new device signed in to your account. If it wasn't you, check your devices.")
        case "proof_refused": return t("Les clés de chiffrement n'ont pas pu être vérifiées.", "Encryption keys could not be verified.")
        default: return t("Alerte Key Transparency : incohérence détectée sur le journal des clés !", "Key Transparency alert: key log mismatch detected!")
        }
    }

    private struct MultiLang: Sendable {
        let es: String; let de: String; let pt: String; let ja: String; let zh: String; let zhTw: String; let ar: String
    }

    private static let extraTranslations: [String: MultiLang] = [
        "Welcome to the Lobby": .init(es: "Bienvenido al Lobby", de: "Willkommen in der Lobby", pt: "Boas-vindas ao Lobby", ja: "Lobbyへようこそ", zh: "欢迎来到大厅", zhTw: "歡迎來到大廳", ar: "مرحباً بك في الردهة"),
        "Lobby quick guide · Show": .init(es: "Guía rápida del Lobby · Mostrar", de: "Lobby-Kurzanleitung · Anzeigen", pt: "Guia rápido do Lobby · Mostrar", ja: "Lobbyクイックガイド · 表示", zh: "大厅快速指南 · 显示", zhTw: "大廳快速指南 · 顯示", ar: "دليل اللوبي السريع · إظهار"),
        "Your profile": .init(es: "Tu perfil", de: "Dein Profil", pt: "Seu perfil", ja: "あなたのプロフィール", zh: "个人资料", zhTw: "你的個人檔案", ar: "ملفك الشخصي"),
        "Set your avatar and name.": .init(es: "Elige tu avatar y tu nombre.", de: "Wähl deinen Avatar und Namen.", pt: "Escolha seu avatar e seu nome.", ja: "アバターと名前を設定しましょう。", zh: "设置头像和昵称。", zhTw: "設定頭像和名稱。", ar: "اضبط صورتك واسمك."),
        "Open my profile →": .init(es: "Abrir mi perfil →", de: "Mein Profil öffnen →", pt: "Abrir meu perfil →", ja: "プロフィールを開く →", zh: "打开我的个人资料 →", zhTw: "開啟我的個人檔案 →", ar: "فتح ملفي الشخصي ←"),
        "Server roles determine room permissions.": .init(es: "Los roles del servidor determinan los permisos de la sala.", de: "Serverrollen bestimmen die Berechtigungen im Raum.", pt: "Os cargos do servidor definem as permissões da sala.", ja: "ルームの権限はサーバーのロールで決まります。", zh: "房间权限由服务器角色决定。", zhTw: "房間權限由伺服器角色決定。", ar: "تحدد أدوار الخادم صلاحيات الغرفة."),
        "+ Create a room →": .init(es: "+ Crear una sala →", de: "+ Raum erstellen →", pt: "+ Criar uma sala →", ja: "+ ルームを作成 →", zh: "+ 创建房间 →", zhTw: "+ 建立房間 →", ar: "+ إنشاء غرفة ←"),
        "Voice feedback": .init(es: "Comentarios por voz", de: "Sprach-Feedback", pt: "Feedback por voz", ja: "音声フィードバック", zh: "语音反馈", zhTw: "語音意見回報", ar: "ملاحظات صوتية"),
        "Speak or type: we get your note + screenshot and reply via DM.": .init(es: "Habla o escribe: recibimos tu nota + captura y te respondemos por MD.", de: "Sprich oder schreib: Wir bekommen deine Notiz + Screenshot und antworten per DM.", pt: "Fale ou escreva: recebemos sua nota + captura e respondemos por DM.", ja: "話すか入力してください：メモとスクリーンショットを受け取り、DMで返信します。", zh: "语音或文字输入：我们会收到你的反馈与截图，并通过私信回复。", zhTw: "語音或文字輸入皆可：我們會收到你的訊息與截圖，並透過私訊回覆。", ar: "تحدّث أو اكتب: نستلم ملاحظتك مع لقطة شاشة ونردّ عليك برسالة خاصة."),
        "Send feedback →": .init(es: "Enviar comentarios →", de: "Feedback senden →", pt: "Enviar feedback →", ja: "フィードバックを送信 →", zh: "发送反馈 →", zhTw: "傳送回報意見 →", ar: "إرسال ملاحظة ←"),
        "Soundbox": .init(es: "Caja de sonidos", de: "Soundbox", pt: "Caixa de sons", ja: "サウンドボックス", zh: "Soundbox", zhTw: "Soundbox", ar: "لوحة الأصوات"),
        "Yours": .init(es: "Los tuyos", de: "Deine", pt: "Seus", ja: "マイサウンド", zh: "你的", zhTw: "你的", ar: "أصواتك"),
        "Favorites": .init(es: "Favoritos", de: "Favoriten", pt: "Favoritos", ja: "お気に入り", zh: "收藏", zhTw: "最愛", ar: "المفضلة"),
        "Voice entrance sound": .init(es: "Sonido de entrada en voz", de: "Voice-Eintrittssound", pt: "Som de entrada na voz", ja: "ボイス入室サウンド", zh: "进入语音提示音", zhTw: "語音入場音效", ar: "صوت الدخول الصوتي"),
        "Preview": .init(es: "Escuchar", de: "Anhören", pt: "Ouvir", ja: "試聴", zh: "试听", zhTw: "預覽", ar: "معاينة"),
        "Add to favorites": .init(es: "Añadir a favoritos", de: "Zu Favoriten hinzufügen", pt: "Adicionar aos favoritos", ja: "お気に入りに追加", zh: "添加到收藏", zhTw: "加入最愛", ar: "إضافة إلى المفضلة"),
        "Remove from favorites": .init(es: "Quitar de favoritos", de: "Aus Favoriten entfernen", pt: "Remover dos favoritos", ja: "お気に入りから削除", zh: "取消收藏", zhTw: "從最愛移除", ar: "إزالة من المفضلة"),
        "Clear entrance sound": .init(es: "Quitar el sonido de entrada", de: "Eintrittssound entfernen", pt: "Remover o som de entrada", ja: "入室サウンドを解除", zh: "清除入场音效", zhTw: "清除入場音效", ar: "إزالة صوت الدخول"),
        "Set as entrance sound": .init(es: "Usar como sonido de entrada", de: "Als Eintrittssound nutzen", pt: "Usar como som de entrada", ja: "入室サウンドに設定", zh: "设为入场音效", zhTw: "設為入場音效", ar: "تعيين كصوت دخول"),
        "Rename / Emoji": .init(es: "Renombrar / Emoji", de: "Umbenennen / Emoji", pt: "Renomear / Emoji", ja: "名前変更 / 絵文字", zh: "重命名 / 表情", zhTw: "重新命名 / 表情符號", ar: "إعادة التسمية / إيموجي"),
        "Remove this sound": .init(es: "Quitar este sonido", de: "Diesen Sound entfernen", pt: "Remover este som", ja: "このサウンドを削除", zh: "移除此音效", zhTw: "移除此音效", ar: "إزالة هذا الصوت"),
        "Soundbox volume": .init(es: "Volumen de la caja de sonidos", de: "Soundbox-Lautstärke", pt: "Volume da caixa de sons", ja: "サウンドボックスの音量", zh: "Soundbox 音量", zhTw: "Soundbox 音量", ar: "مستوى صوت Soundbox"),
        "You are listening-only in this room.": .init(es: "Solo puedes escuchar en esta sala.", de: "Du kannst in diesem Raum nur zuhören.", pt: "Você só pode ouvir nesta sala.", ja: "このルームでは聴くのみです。", zh: "你在此房间仅限收听。", zhTw: "你在此語音房中僅限收聽。", ar: "أنت في وضع الاستماع فقط في هذه الغرفة."),
        "Listen-only in this room": .init(es: "Solo escucha en esta sala", de: "Nur zuhören in diesem Raum", pt: "Só escuta nesta sala", ja: "このルームでは聴くのみ", zh: "在此房间仅收听", zhTw: "在此語音房僅收聽", ar: "استماع فقط في هذه الغرفة"),
        "You are paused here: you read, but neither write nor talk.": .init(es: "Estás en pausa aquí: puedes leer, pero no escribir ni hablar.", de: "Du bist hier pausiert: du kannst lesen, aber weder schreiben noch reden.", pt: "Você está pausado aqui: lê, mas não escreve nem fala.", ja: "ここでは一時停止中です：閲覧はできますが、書き込みや発言はできません。", zh: "你在此处已被禁言：仅可浏览，无法发消息或说话。", zhTw: "你在此處已被禁言：僅可瀏覽，無法傳送訊息或發言。", ar: "أنت موقوف مؤقتًا هنا: يمكنك القراءة، ولكن لا يمكنك الكتابة أو التحدث."),
        "Sound name": .init(es: "Nombre del sonido", de: "Soundname", pt: "Nome do som", ja: "サウンド名", zh: "音效名称", zhTw: "音效名稱", ar: "اسم الصوت"),
        "Emoji": .init(es: "Emojis", de: "Emoji", pt: "Emojis", ja: "絵文字", zh: "表情", zhTw: "表情符號", ar: "إيموجي"),
        "Clips played by friends in voice rooms or DMs.": .init(es: "Clips que reproducen tus amigos en salas de voz o MD.", de: "Clips, die Freunde in Voice-Räumen oder DMs abspielen.", pt: "Clipes tocados por amigos em salas de voz ou DMs.", ja: "フレンドがボイスルームやDMで再生したクリップ。", zh: "好友在语音房间或私信中播放的片段。", zhTw: "好友在語音房或私訊中播放的音效片段。", ar: "المقاطع التي يشغّلها الأصدقاء في الغرف الصوتية أو الرسائل الخاصة."),
        "Update available": .init(es: "Actualización disponible", de: "Update verfügbar", pt: "Atualização disponível", ja: "アップデートがあります", zh: "有可用更新", zhTw: "有可用更新", ar: "يتوفر تحديث"),
        "New version available": .init(es: "Nueva versión disponible", de: "Neue Version verfügbar", pt: "Nova versão disponível", ja: "新しいバージョンがあります", zh: "有新版本可用", zhTw: "有新版本可用", ar: "يتوفر إصدار جديد"),
        "Update": .init(es: "Actualizar", de: "Aktualisieren", pt: "Atualizar", ja: "アップデート", zh: "更新", zhTw: "更新", ar: "تحديث"),
        "Update Rooftop": .init(es: "Actualizar Rooftop", de: "Rooftop aktualisieren", pt: "Atualizar o Rooftop", ja: "Rooftop をアップデート", zh: "更新 Rooftop", zhTw: "更新 Rooftop", ar: "تحديث Rooftop"),
        "This version is no longer supported. Update Rooftop from the App Store to continue.": .init(es: "Esta versión ya no es compatible. Actualiza Rooftop en el App Store para continuar.", de: "Diese Version wird nicht mehr unterstützt. Aktualisiere Rooftop im App Store, um fortzufahren.", pt: "Esta versão não é mais compatível. Atualize o Rooftop na App Store para continuar.", ja: "このバージョンはサポート対象外です。続けるには App Store から Rooftop をアップデートしてください。", zh: "此版本已不再受支持。请前往 App Store 更新 Rooftop 以继续使用。", zhTw: "此版本已不再支援。請前往 App Store 更新 Rooftop 以繼續使用。", ar: "لم يعد هذا الإصدار مدعوماً. حدّث Rooftop من App Store للمتابعة."),
        "Your issue may already be fixed in the latest version.": .init(es: "Tu problema podría estar ya resuelto en la última versión.", de: "Dein Problem ist in der neuesten Version vielleicht schon behoben.", pt: "Seu problema talvez já esteja corrigido na versão mais recente.", ja: "最新バージョンで既に修正されている可能性があります。", zh: "你的问题可能已在最新版本中修复。", zhTw: "你的問題可能已在最新版本中修正。", ar: "قد تكون مشكلتك قد حُلّت بالفعل في أحدث إصدار."),
        "Update on App Store": .init(es: "Actualizar en el App Store", de: "Im App Store aktualisieren", pt: "Atualizar na App Store", ja: "App Store でアップデート", zh: "前往 App Store 更新", zhTw: "前往 App Store 更新", ar: "التحديث من App Store"),
        "An audio file: its first 5 seconds become your sound": .init(es: "Un archivo de audio: sus primeros 5 segundos se convierten en tu sonido", de: "Eine Audiodatei: Ihre ersten 5 Sekunden werden dein Sound", pt: "Um arquivo de áudio: os 5 primeiros segundos viram seu som", ja: "音声ファイル：最初の5秒がサウンドになります", zh: "上传音频文件：前 5 秒将作为你的音效", zhTw: "選擇音訊檔案：前 5 秒將成為你的音效", ar: "ملف صوتي: تصبح أول 5 ثوانٍ منه صوتك"),
        "Sound not found on server.": .init(es: "Sonido no encontrado en el servidor.", de: "Sound nicht auf dem Server gefunden.", pt: "Som não encontrado no servidor.", ja: "サーバーにサウンドが見つかりません。", zh: "服务器上未找到该音效。", zhTw: "在伺服器上找不到此音效。", ar: "الصوت غير موجود على الخادم."),
        "Sound added to your Soundbox.": .init(es: "Sonido añadido a tu caja de sonidos.", de: "Sound zu deiner Soundbox hinzugefügt.", pt: "Som adicionado à sua caixa de sons.", ja: "サウンドボックスにサウンドを追加しました。", zh: "音效已添加到你的 Soundbox。", zhTw: "音效已新增至你的 Soundbox。", ar: "تمت إضافة الصوت إلى لوحة الأصوات."),
        "This audio file is too short or silent.": .init(es: "Este archivo de audio es demasiado corto o silencioso.", de: "Diese Audiodatei ist zu kurz oder still.", pt: "Este arquivo de áudio é curto demais ou está em silêncio.", ja: "この音声ファイルは短すぎるか無音です。", zh: "此音频文件过短或无声。", zhTw: "此音訊檔案過短或沒有聲音。", ar: "هذا الملف الصوتي قصير جدًا أو صامت."),
        "Audio file is too large for the Soundbox.": .init(es: "El archivo de audio es demasiado grande para la caja de sonidos.", de: "Audiodatei ist zu groß für die Soundbox.", pt: "O arquivo de áudio é grande demais para a caixa de sons.", ja: "音声ファイルがサウンドボックスには大きすぎます。", zh: "音频文件过大，无法添加到 Soundbox。", zhTw: "音訊檔案過大，無法新增至 Soundbox。", ar: "الملف الصوتي كبير جدًا على لوحة الأصوات."),
        "Could not upload this sound, try again.": .init(es: "No se pudo subir este sonido, inténtalo de nuevo.", de: "Sound konnte nicht hochgeladen werden, versuch es noch mal.", pt: "Não foi possível enviar este som, tente de novo.", ja: "このサウンドをアップロードできませんでした。もう一度お試しください。", zh: "无法上传此音频，请重试。", zhTw: "無法上傳此音效，請再試一次。", ar: "تعذّر رفع هذا الصوت، أعد المحاولة."),
        "Sound blocked by security scan.": .init(es: "Sonido bloqueado por el análisis de seguridad.", de: "Sound vom Sicherheitsscan blockiert.", pt: "Som bloqueado pela verificação de segurança.", ja: "セキュリティスキャンによりサウンドがブロックされました。", zh: "音效已被安全扫描拦截。", zhTw: "音效已被安全掃描攔截。", ar: "تم حظر الصوت بواسطة فحص الأمان."),
        "Too many uploads, wait a few seconds.": .init(es: "Demasiadas subidas, espera unos segundos.", de: "Zu viele Uploads, warte ein paar Sekunden.", pt: "Uploads demais, espere alguns segundos.", ja: "アップロードが多すぎます。数秒お待ちください。", zh: "上传次数过多，请稍等几秒。", zhTw: "上傳次數過多，請稍候幾秒。", ar: "عمليات رفع كثيرة جدًا، انتظر بضع ثوانٍ."),
        "Unsupported audio format (MP3, WAV, M4A…).": .init(es: "Formato de audio no admitido (MP3, WAV, M4A…).", de: "Audioformat nicht unterstützt (MP3, WAV, M4A…).", pt: "Formato de áudio não suportado (MP3, WAV, M4A…).", ja: "サポートされていない音声形式です（MP3、WAV、M4A…）。", zh: "不支持的音频格式（支持 MP3、WAV、M4A 等）。", zhTw: "不支援的音訊格式（支援 MP3、WAV、M4A 等）。", ar: "تنسيق صوتي غير مدعوم (MP3، WAV، M4A…)."),
        "Save": .init(es: "Guardar", de: "Speichern", pt: "Salvar", ja: "保存", zh: "保存", zhTw: "儲存", ar: "حفظ"),
        "Limit reached ({0} custom sounds max): remove one to add another.": .init(es: "Límite alcanzado (máximo {0} sonidos personalizados): quita uno para añadir otro.", de: "Limit erreicht (max. {0} eigene Sounds): entfern einen, um einen neuen hinzuzufügen.", pt: "Limite atingido (máx. {0} sons personalizados): remova um para adicionar outro.", ja: "上限に達しました（カスタムサウンドは最大{0}個）：追加するにはいずれかを削除してください。", zh: "已达上限（最多 {0} 个自定义音效）：请先移除一个后再添加。", zhTw: "已達上限（最多 {0} 個自訂音效）：請先移除一個再新增。", ar: "بلغت الحد الأقصى ({0} أصوات مخصّصة كحد أقصى): أزل صوتًا لإضافة آخر."),
        "You sent a nudge": .init(es: "Enviaste un zumbido", de: "Du hast einen Wizz geschickt", pt: "Você mandou um wizz", ja: "Wizzを送りました", zh: "你发送了一个 Wizz", zhTw: "你發送了震動提醒", ar: "أرسلت وكزة"),
        "sent you a nudge": .init(es: "te envió un zumbido", de: "hat dir einen Wizz geschickt", pt: "te mandou um wizz", ja: "があなたにWizzを送りました", zh: "给你发了一个 Wizz", zhTw: "向你發送了震動提醒", ar: "أرسل لك وكزة"),
        "sent a nudge": .init(es: "envió un zumbido", de: "hat einen Wizz geschickt", pt: "mandou um wizz", ja: "がWizzを送りました", zh: "发送了一个 Wizz", zhTw: "發送了震動提醒", ar: "أرسل وكزة"),
        "You played the sound {0}": .init(es: "Reproduciste el sonido {0}", de: "Du hast den Sound {0} abgespielt", pt: "Você tocou o som {0}", ja: "サウンド{0}を再生しました", zh: "你播放了音效 {0}", zhTw: "你播放了音效 {0}", ar: "شغّلت الصوت {0}"),
        "{0} played the sound {1}": .init(es: "{0} reprodujo el sonido {1}", de: "{0} hat den Sound {1} abgespielt", pt: "{0} tocou o som {1}", ja: "{0}がサウンド{1}を再生しました", zh: "{0} 播放了音效 {1}", zhTw: "{0} 播放了音效 {1}", ar: "شغّل {0} الصوت {1}"),
        "Server translation is disabled on end-to-end encrypted messages.": .init(es: "La traducción en el servidor está desactivada para los mensajes cifrados de extremo a extremo.", de: "Die Server-Übersetzung ist für Ende-zu-Ende-verschlüsselte Nachrichten deaktiviert.", pt: "A tradução no servidor está desativada para mensagens criptografadas de ponta a ponta.", ja: "エンドツーエンド暗号化メッセージではサーバー翻訳が無効になっています。", zh: "端到端加密消息已禁用服务器翻译。", zhTw: "端對端加密訊息已停用伺服器翻譯。", ar: "الترجمة عبر الخادم معطّلة للرسائل المشفّرة من طرف إلى طرف."),
        "Translate my reply…": .init(es: "Traducir mi respuesta…", de: "Meine Antwort übersetzen…", pt: "Traduzir minha resposta…", ja: "返信を翻訳…", zh: "翻译我的回复…", zhTw: "翻譯我的回覆…", ar: "ترجمة ردي…"),
        "Translate reply to": .init(es: "Traducir respuesta a", de: "Antwort übersetzen auf", pt: "Traduzir resposta para", ja: "返信の翻訳先", zh: "将回复翻译为", zhTw: "將回覆翻譯為", ar: "ترجمة الرد إلى"),
        "Clear": .init(es: "Borrar", de: "Leeren", pt: "Limpar", ja: "クリア", zh: "清除", zhTw: "清除", ar: "مسح"),
        "All languages": .init(es: "Todos los idiomas", de: "Alle Sprachen", pt: "Todos os idiomas", ja: "すべての言語", zh: "所有语言", zhTw: "所有語言", ar: "جميع اللغات"),
        "Already in that language.": .init(es: "Ya está en ese idioma.", de: "Schon in dieser Sprache.", pt: "Já está nesse idioma.", ja: "すでにその言語です。", zh: "当前已是该语言。", zhTw: "目前已經是該語言。", ar: "الرسالة بهذه اللغة بالفعل."),
        "Message too long to translate (1,000 chars max).": .init(es: "Mensaje demasiado largo para traducir (máximo 1000 caracteres).", de: "Nachricht zu lang zum Übersetzen (max. 1.000 Zeichen).", pt: "Mensagem longa demais para traduzir (máx. 1.000 caracteres).", ja: "メッセージが長すぎて翻訳できません（最大1,000文字）。", zh: "消息过长，无法翻译（最多 1,000 个字符）。", zhTw: "訊息過長，無法翻譯（最多 1,000 個字元）。", ar: "الرسالة طويلة جداً للترجمة (1,000 حرف كحد أقصى)."),
        "Too many translations at once, try again in a few seconds.": .init(es: "Demasiadas traducciones a la vez, inténtalo de nuevo en unos segundos.", de: "Zu viele Übersetzungen auf einmal, versuche es in ein paar Sekunden erneut.", pt: "Muitas traduções ao mesmo tempo, tente novamente em alguns segundos.", ja: "短時間に翻訳が集中しています。数秒後にもう一度お試しください。", zh: "短时间内翻译请求过多，请几秒后再试。", zhTw: "短時間內翻譯請求過多，請幾秒後再試。", ar: "طلبات ترجمة كثيرة دفعة واحدة، حاول مجدداً بعد بضع ثوانٍ."),
        "Daily translation limit reached.": .init(es: "Límite diario de traducción alcanzado.", de: "Tageslimit für Übersetzungen erreicht.", pt: "Limite diário de tradução atingido.", ja: "1日の翻訳上限に達しました。", zh: "今日翻译次数已达上限。", zhTw: "今日翻譯次數已達上限。", ar: "تم بلوغ الحد اليومي للترجمة."),
        "Translation is temporarily unavailable today.": .init(es: "La traducción no está disponible temporalmente hoy.", de: "Übersetzung ist heute vorübergehend nicht verfügbar.", pt: "A tradução está temporariamente indisponível hoje.", ja: "本日は翻訳を一時的に利用できません。", zh: "翻译功能今日暂不可用。", zhTw: "翻譯功能今日暫時無法使用。", ar: "الترجمة غير متاحة مؤقتاً اليوم."),
        "Translation is unavailable right now.": .init(es: "La traducción no está disponible ahora mismo.", de: "Übersetzung ist gerade nicht verfügbar.", pt: "A tradução está indisponível no momento.", ja: "現在、翻訳を利用できません。", zh: "翻译功能当前不可用。", zhTw: "目前無法使用翻譯功能。", ar: "الترجمة غير متاحة حالياً."),
        "Private note": .init(es: "Nota privada", de: "Private Notiz", pt: "Nota privada", ja: "個人メモ", zh: "私人备注", zhTw: "私人備註", ar: "ملاحظة خاصة"),
        "Mutual friends": .init(es: "Amigos en común", de: "Gemeinsame Freunde", pt: "Amigos em comum", ja: "共通のフレンド", zh: "共同好友", zhTw: "共同好友", ar: "الأصدقاء المشتركون"),
        "Mutual servers": .init(es: "Servidores en común", de: "Gemeinsame Server", pt: "Servidores em comum", ja: "共通のサーバー", zh: "共同服务器", zhTw: "共同伺服器", ar: "الخوادم المشتركة"),
        "Invite to {0}": .init(es: "Invitar a {0}", de: "In {0} einladen", pt: "Convidar para {0}", ja: "{0}に招待", zh: "邀请加入 {0}", zhTw: "邀請加入 {0}", ar: "دعوة إلى {0}"),
        "Invite to room": .init(es: "Invitar a una sala", de: "In Raum einladen", pt: "Convidar para a sala", ja: "ルームに招待", zh: "邀请加入房间", zhTw: "邀請加入房間", ar: "دعوة إلى غرفة"),
        "Invited": .init(es: "Invitado", de: "Eingeladen", pt: "Convidado", ja: "招待済み", zh: "已邀请", zhTw: "已邀請", ar: "تمت الدعوة"),
        "Come to {0}, on {1}:": .init(es: "Ven a {0}, en {1}:", de: "Komm zu {0}, auf {1}:", pt: "Vem para {0}, no {1}:", ja: "{1}の{0}においでよ：", zh: "来 {1} 的 {0} 吧：", zhTw: "快來 {1} 的 {0}：", ar: "تعال إلى {0}، على {1}:"),
        "Show more · {0} lines": .init(es: "Ver más · {0} líneas", de: "Mehr anzeigen · {0} Zeilen", pt: "Ver mais · {0} linhas", ja: "さらに表示 · {0}行", zh: "展开更多 · {0} 行", zhTw: "展開更多 · {0} 行", ar: "عرض المزيد · {0} أسطر"),
        "Show less": .init(es: "Ver menos", de: "Weniger anzeigen", pt: "Ver menos", ja: "折りたたむ", zh: "收起", zhTw: "收合", ar: "عرض أقل"),
        "LIVE STREAM": .init(es: "STREAM EN DIRECTO", de: "LIVESTREAM", pt: "TRANSMISSÃO AO VIVO", ja: "ライブ配信", zh: "实时直播", zhTw: "即時直播", ar: "بث مباشر"),
        "LIVE NOW": .init(es: "EN DIRECTO", de: "JETZT LIVE", pt: "AO VIVO", ja: "配信中", zh: "正在直播", zhTw: "直播中", ar: "مباشر الآن"),
        "{0} in voice": .init(es: "{0} en voz", de: "{0} im Voice", pt: "{0} na voz", ja: "{0}人がボイス中", zh: "{0} 人语音中", zhTw: "{0} 人語音中", ar: "{0} في الصوت"),
        "1 friend inside": .init(es: "1 amigo dentro", de: "1 Freund drin", pt: "1 amigo lá dentro", ja: "フレンド1人が参加中", zh: "1 位好友在里面", zhTw: "1 位好友在裡面", ar: "صديق واحد بالداخل"),
        "{0} friends inside": .init(es: "{0} amigos dentro", de: "{0} Freunde drin", pt: "{0} amigos lá dentro", ja: "フレンド{0}人が参加中", zh: "{0} 位好友在里面", zhTw: "{0} 位好友在裡面", ar: "{0} أصدقاء بالداخل"),
        "Watch & join": .init(es: "Ver y unirse", de: "Zuschauen & beitreten", pt: "Assistir e entrar", ja: "視聴して参加", zh: "观看并加入", zhTw: "觀看並加入", ar: "شاهد وانضم"),
        "Return": .init(es: "Volver", de: "Zurück", pt: "Voltar", ja: "戻る", zh: "返回", zhTw: "返回", ar: "عودة"),
        "and": .init(es: "y", de: "und", pt: "e", ja: "と", zh: "和", zhTw: "和", ar: "و"),
        "Invite a friend to voice": .init(es: "Invita a un amigo a voz", de: "Einen Freund ins Voice einladen", pt: "Convide um amigo para a voz", ja: "フレンドをボイスに招待", zh: "邀请好友来语音", zhTw: "邀請好友加入語音", ar: "ادعُ صديقاً إلى الصوت"),
        "One click opens a private voice room and copies the Web invite link.": .init(es: "Un clic abre una sala de voz privada y copia el enlace de invitación Web.", de: "Ein Klick öffnet einen privaten Voice-Raum und kopiert den Web-Einladungslink.", pt: "Um clique abre uma sala de voz privada e copia o link de convite Web.", ja: "ワンクリックで非公開のボイスルームを開き、Web招待リンクをコピーします。", zh: "一键开启私密语音房间并复制网页邀请链接。", zhTw: "一鍵開啟私密語音房並複製網頁邀請連結。", ar: "نقرة واحدة تفتح غرفة صوتية خاصة وتنسخ رابط الدعوة عبر الويب."),
        "Join or create a server": .init(es: "Unirse o crear un servidor", de: "Server beitreten oder erstellen", pt: "Entrar ou criar um servidor", ja: "サーバーに参加または作成", zh: "加入或创建服务器", zhTw: "加入或建立伺服器", ar: "الانضمام إلى خادم أو إنشاء خادم"),
        "Custom name…": .init(es: "Nombre personalizado…", de: "Eigener Name…", pt: "Nome personalizado…", ja: "カスタム名…", zh: "自定义名称…", zhTw: "自訂名稱…", ar: "اسم مخصص…"),
        "{0} is online": .init(es: "{0} está en línea", de: "{0} ist online", pt: "{0} está online", ja: "{0}さんがオンライン", zh: "{0} 在线", zhTw: "{0} 在線上", ar: "{0} متصل"),
        "{0} are online": .init(es: "{0} están en línea", de: "{0} sind online", pt: "{0} estão online", ja: "{0}がオンライン", zh: "{0} 在线", zhTw: "{0} 在線上", ar: "{0} متصلون"),
        "{0} is online · Start a room": .init(es: "{0} está en línea · Crea una sala", de: "{0} ist online · Raum starten", pt: "{0} está online · Crie uma sala", ja: "{0}さんがオンライン · ルームを始めよう", zh: "{0} 在线 · 开个房间", zhTw: "{0} 在線上 · 開個語音房", ar: "{0} متصل · أنشئ غرفة"),
        "{0} are online · Start a room": .init(es: "{0} están en línea · Crea una sala", de: "{0} sind online · Raum starten", pt: "{0} estão online · Crie uma sala", ja: "{0}がオンライン · ルームを始めよう", zh: "{0} 在线 · 开个房间", zhTw: "{0} 在線上 · 開個語音房", ar: "{0} متصلون · أنشئ غرفة"),
        "Start a room in one click": .init(es: "Crea una sala con un clic", de: "Raum mit einem Klick starten", pt: "Crie uma sala com um clique", ja: "ワンクリックでルームを始める", zh: "一键创建房间", zhTw: "一鍵開啟語音房", ar: "أنشئ غرفة بنقرة واحدة"),
        "Quiet right now. Call a friend to get talking.": .init(es: "Todo tranquilo por ahora. Llama a un amigo para empezar a hablar.", de: "Gerade ruhig. Ruf jemanden aus deiner Freundesliste an, um ins Gespräch zu kommen.", pt: "Tudo calmo por enquanto. Ligue para um amigo e comece a conversa.", ja: "今は静かです。フレンドに通話をかけて、話を始めましょう。", zh: "现在很安静。给好友打个电话，聊起来吧。", zhTw: "現在很安靜。打給好友聊聊天吧。", ar: "الوضع هادئ الآن. اتصل بصديق لبدء الحديث."),
        "Your friends are online and free. Open a room in one click to hang out.": .init(es: "Tus amigos están en línea y libres. Abre una sala con un clic para pasar el rato juntos.", de: "Deine Freunde sind online und frei. Öffne mit einem Klick einen Raum zum Abhängen.", pt: "Seus amigos estão online e livres. Abra uma sala com um clique para curtir junto.", ja: "フレンドがオンラインで手が空いています。ワンクリックでルームを開いて集まりましょう。", zh: "你的好友正有空在线。一键开房，叫大家来聚聚吧。", zhTw: "你的好友都在線上且有空。一鍵開啟語音房，大家一起聚聚吧。", ar: "أصدقاؤك متصلون ومتاحون. افتح غرفة بنقرة واحدة لقضاء الوقت معًا."),
        "Quiet right now. Pick a vibe or open a room for your friends.": .init(es: "Todo tranquilo por ahora. Elige un ambiente o abre una sala para tus amigos.", de: "Gerade ruhig. Wähl einen Vibe oder öffne einen Raum für deine Freunde.", pt: "Tudo calmo por enquanto. Escolha uma vibe ou abra uma sala para seus amigos.", ja: "今は静かです。雰囲気を選ぶか、フレンドのためにルームを開きましょう。", zh: "现在很安静。选一种氛围，或为好友开个房间吧。", zhTw: "現在很安靜。挑一種氛圍，或為好友開個語音房吧。", ar: "الوضع هادئ الآن. اختر أجواءً أو افتح غرفة لأصدقائك."),
        "Call {0}": .init(es: "Llamar a {0}", de: "{0} anrufen", pt: "Ligar para {0}", ja: "{0}に発信", zh: "呼叫 {0}", zhTw: "呼叫 {0}", ar: "الاتصال بـ {0}"),
        "Casual hangout": .init(es: "Charla relajada", de: "Entspanntes Abhängen", pt: "Papo tranquilo", ja: "まったり雑談", zh: "轻松闲聊", zhTw: "輕鬆閒聊", ar: "دردشة ودية"),
        "Queueing up": .init(es: "Buscando partida", de: "In der Queue", pt: "Na fila", ja: "マッチ待ち", zh: "正在匹配开黑", zhTw: "開團配對", ar: "نبدأ جولة لعب"),
        "Live screen share": .init(es: "Pantalla compartida en directo", de: "Live-Bildschirmübertragung", pt: "Tela compartilhada ao vivo", ja: "ライブ画面共有", zh: "实时屏幕共享", zhTw: "即時分享螢幕", ar: "مشاركة الشاشة مباشرة"),
        "Focus & build session": .init(es: "Sesión de concentración y código", de: "Fokus- & Build-Session", pt: "Sessão de foco e código", ja: "集中・作業セッション", zh: "专注与开发", zhTw: "專注開發時段", ar: "جلسة تركيز وعمل"),
        "{0} is free: start a room together?": .init(es: "{0} está libre: ¿crear una sala juntos?", de: "{0} ist frei: zusammen einen Raum starten?", pt: "{0} está livre: criar uma sala juntos?", ja: "{0}さんが空いています：一緒にルームを始めませんか？", zh: "{0} 正有空：一起开个房间吗？", zhTw: "{0} 正有空：要一起開個語音房嗎？", ar: "{0} متاح: هل تنشئان غرفة معًا؟"),
        "{0} are free: start a room together?": .init(es: "{0} están libres: ¿crear una sala juntos?", de: "{0} sind frei: zusammen einen Raum starten?", pt: "{0} estão livres: criar uma sala juntos?", ja: "{0}が空いています：一緒にルームを始めませんか？", zh: "{0} 正有空：一起开个房间吗？", zhTw: "{0} 正有空：要一起開個語音房嗎？", ar: "{0} متاحون: هل تنشئون غرفة معًا؟"),
        "Start a room": .init(es: "Crear una sala", de: "Raum starten", pt: "Criar uma sala", ja: "ルームを始める", zh: "创建房间", zhTw: "開啟語音房", ar: "بدء غرفة"),
        "Room with {0}": .init(es: "Sala con {0}", de: "Raum mit {0}", pt: "Sala com {0}", ja: "{0}とのルーム", zh: "与 {0} 的房间", zhTw: "與 {0} 的語音房", ar: "غرفة مع {0}"),
        "Friends room": .init(es: "Sala de amigos", de: "Freundesraum", pt: "Sala dos amigos", ja: "フレンドルーム", zh: "好友房间", zhTw: "好友語音房", ar: "غرفة الأصدقاء"),
        "Copied ✓": .init(es: "Copiado ✓", de: "Kopiert ✓", pt: "Copiado ✓", ja: "コピーしました ✓", zh: "已复制 ✓", zhTw: "已複製 ✓", ar: "تم النسخ ✓"),
        "Invite": .init(es: "Invitar", de: "Einladen", pt: "Convidar", ja: "招待", zh: "邀请", zhTw: "邀請", ar: "دعوة"),
        "Join {0} in {1}": .init(es: "Unirse a {0} en {1}", de: "{0} in {1} beitreten", pt: "Entrar com {0} em {1}", ja: "{1}で{0}に参加", zh: "加入 {1} 中的 {0}", zhTw: "加入在 {1} 的 {0}", ar: "انضم إلى {0} في {1}"),
        "Slow connection": .init(es: "Conexión lenta", de: "Langsame Verbindung", pt: "Conexão lenta", ja: "接続が遅くなっています", zh: "连接缓慢", zhTw: "連線緩慢", ar: "اتصال بطيء"),
        "Background blur": .init(es: "Desenfoque de fondo", de: "Hintergrund-Unschärfe", pt: "Desfoque de fundo", ja: "背景ぼかし", zh: "背景虚化", zhTw: "背景模糊", ar: "تمويه الخلفية"),
        "Hold": .init(es: "Mantener", de: "Halten", pt: "Segurar", ja: "長押し", zh: "按住", zhTw: "按住", ar: "اضغط مطوّلاً"),
        "Open mic": .init(es: "Micro abierto", de: "Offenes Mikro", pt: "Mic aberto", ja: "オープンマイク", zh: "自由麦", zhTw: "自由發話", ar: "ميكروفون مفتوح"),
        "To talk": .init(es: "Para hablar", de: "Zum Sprechen", pt: "Para falar", ja: "発話方法", zh: "发言方式", zhTw: "發話方式", ar: "للتحدث"),
        "Output": .init(es: "Salida", de: "Ausgabe", pt: "Saída", ja: "出力", zh: "输出", zhTw: "輸出", ar: "الإخراج"),
        "Mic": .init(es: "Micro", de: "Mikro", pt: "Mic", ja: "マイク", zh: "麦克风", zhTw: "麥克風", ar: "الميكروفون"),
        "Mirror preview": .init(es: "Efecto espejo", de: "Vorschau spiegeln", pt: "Espelhar prévia", ja: "ミラー表示", zh: "镜像预览", zhTw: "鏡像預覽", ar: "معاينة معكوسة"),
        "Turn off camera": .init(es: "Desactivar cámara", de: "Kamera aus", pt: "Desligar câmera", ja: "カメラをオフ", zh: "关闭摄像头", zhTw: "關閉視訊鏡頭", ar: "إيقاف الكاميرا"),
        "Turn on camera": .init(es: "Activar cámara", de: "Kamera an", pt: "Ligar câmera", ja: "カメラをオン", zh: "开启摄像头", zhTw: "開啟視訊鏡頭", ar: "تشغيل الكاميرا"),
        "Stop preview": .init(es: "Detener vista previa", de: "Vorschau stoppen", pt: "Parar prévia", ja: "プレビューを停止", zh: "停止预览", zhTw: "停止預覽", ar: "إيقاف المعاينة"),
        "Camera preview": .init(es: "Vista previa de la cámara", de: "Kameravorschau", pt: "Prévia da câmera", ja: "カメラのプレビュー", zh: "摄像头预览", zhTw: "視訊預覽", ar: "معاينة الكاميرا"),
        "Voice volume": .init(es: "Volumen de las voces", de: "Stimmenlautstärke", pt: "Volume das vozes", ja: "ボイスの音量", zh: "语音音量", zhTw: "語音音量", ar: "مستوى صوت المحادثة"),
        "What you hear": .init(es: "Lo que oyes", de: "Was du hörst", pt: "O que você ouve", ja: "聞こえる音", zh: "你听到的声音", zhTw: "你聽到的聲音", ar: "ما تسمعه"),
        "Camera quality": .init(es: "Calidad de la cámara", de: "Kameraqualität", pt: "Qualidade da câmera", ja: "カメラの画質", zh: "摄像头画质", zhTw: "視訊畫質", ar: "جودة الكاميرا"),
        "Eco 360p": .init(es: "Eco 360p", de: "Eco 360p", pt: "Eco 360p", ja: "エコ 360p", zh: "省流 360p", zhTw: "省流量 360p", ar: "اقتصادي 360p"),
        "HD 720p": .init(es: "HD 720p", de: "HD 720p", pt: "HD 720p", ja: "HD 720p", zh: "高清 720p", zhTw: "HD 720p", ar: "HD 720p"),
        "Full HD 1080p": .init(es: "Full HD 1080p", de: "Full HD 1080p", pt: "Full HD 1080p", ja: "Full HD 1080p", zh: "全高清 1080p", zhTw: "Full HD 1080p", ar: "Full HD 1080p"),
        "Voice session duration": .init(es: "Duración de la sesión de voz", de: "Dauer der Voice-Session", pt: "Duração da sessão de voz", ja: "ボイスセッションの時間", zh: "语音会话时长", zhTw: "語音通話時間", ar: "مدة الجلسة الصوتية"),
        "Recent mentions": .init(es: "Menciones recientes", de: "Letzte Erwähnungen", pt: "Menções recentes", ja: "最近のメンション", zh: "最近的提及", zhTw: "最近的提及", ar: "الإشارات الأخيرة"),
        "Technical details": .init(es: "Detalles técnicos", de: "Technische Details", pt: "Detalhes técnicos", ja: "技術的な詳細", zh: "技术详情", zhTw: "技術詳情", ar: "التفاصيل التقنية"),
        "Direct message": .init(es: "Mensaje directo", de: "Direktnachricht", pt: "Mensagem direta", ja: "ダイレクトメッセージ", zh: "私信", zhTw: "私訊", ar: "رسالة خاصة"),
        "Group": .init(es: "Grupo", de: "Gruppe", pt: "Grupo", ja: "グループ", zh: "群组", zhTw: "群組", ar: "مجموعة"),
        "10+ cumulative min in voice together before Jan 1, 2027": .init(es: "10 min acumulados en voz con alguien antes del 1 de enero de 2027", de: "Insgesamt 10+ Min. gemeinsam im Sprachchat vor dem 1. Januar 2027", pt: "10 min acumulados em voz com alguém antes de 1º de janeiro de 2027", ja: "2027年1月1日までに、誰かと一緒のボイスで累計10分以上", zh: "2027 年 1 月 1 日前与他人累计语音 10 分钟以上", zhTw: "2027 年 1 月 1 日前與他人累計語音 10 分鐘以上", ar: "أكثر من 10 دقائق إجمالًا في الصوت مع شخص آخر قبل 1 يناير 2027"),
        "Archived collector badge": .init(es: "Insignia de colección archivada", de: "Archiviertes Sammelabzeichen", pt: "Emblema de coleção arquivado", ja: "アーカイブ済みコレクションバッジ", zh: "已归档收藏徽章", zhTw: "已封存收藏徽章", ar: "شارة تذكارية مؤرشفة"),
        "Early Adopter '26 Crate": .init(es: "Cofre Early Adopter '26", de: "Early-Adopter-'26-Kiste", pt: "Baú Early Adopter '26", ja: "Early Adopter '26クレート", zh: "Early Adopter '26 宝箱", zhTw: "Early Adopter '26 寶箱", ar: "صندوق Early Adopter '26"),
        "Out 4 Blood Crate": .init(es: "Cofre Out 4 Blood", de: "Out-4-Blood-Kiste", pt: "Baú Out 4 Blood", ja: "Out 4 Bloodクレート", zh: "Out 4 Blood 宝箱", zhTw: "Out 4 Blood 寶箱", ar: "صندوق Out 4 Blood"),
        "Werewolf Crate": .init(es: "Cofre Werewolf", de: "Werewolf-Kiste", pt: "Baú Werewolf", ja: "Werewolfクレート", zh: "Werewolf 宝箱", zhTw: "Werewolf 寶箱", ar: "صندوق Werewolf"),
        "Mark as spoiler": .init(es: "Marcar como spoiler", de: "Als Spoiler markieren", pt: "Marcar como spoiler", ja: "ネタバレとしてマーク", zh: "标记为剧透", zhTw: "標記為暴雷", ar: "تمييز كحرق"),
        "Group info": .init(es: "Info del grupo", de: "Gruppeninfo", pt: "Info do grupo", ja: "グループ情報", zh: "群组信息", zhTw: "群組資訊", ar: "معلومات المجموعة"),
        "Conversation info": .init(es: "Info de la conversación", de: "Chat-Info", pt: "Info da conversa", ja: "会話の情報", zh: "会话信息", zhTw: "對話資訊", ar: "معلومات المحادثة"),
        "Forward": .init(es: "Reenviar", de: "Weiterleiten", pt: "Encaminhar", ja: "転送", zh: "转发", zhTw: "轉傳", ar: "تحويل"),
        "Send feedback": .init(es: "Enviar comentarios", de: "Feedback senden", pt: "Enviar feedback", ja: "フィードバックを送信", zh: "发送反馈", zhTw: "傳送意見", ar: "إرسال ملاحظة"),
        "Sent to the Rooftop team": .init(es: "Enviado al equipo de Rooftop", de: "An das Rooftop-Team gesendet", pt: "Enviado para a equipe do Rooftop", ja: "Rooftopチームに送信されます", zh: "发送给 Rooftop 团队", zhTw: "傳送給 Rooftop 團隊", ar: "يُرسل إلى فريق Rooftop"),
        "Your feedback": .init(es: "Tu opinión", de: "Dein Feedback", pt: "Sua opinião", ja: "ご意見", zh: "你的反馈", zhTw: "你的意見", ar: "رأيك"),
        "Circle": .init(es: "Rodear", de: "Einkreisen", pt: "Circular", ja: "囲む", zh: "圈出", zhTw: "圈出", ar: "تحديد بدائرة"),
        "Hide": .init(es: "Ocultar", de: "Ausblenden", pt: "Ocultar", ja: "非表示", zh: "隐藏", zhTw: "隱藏", ar: "إخفاء"),
        "Undo the last mark": .init(es: "Deshacer el último trazo", de: "Letzte Markierung zurücknehmen", pt: "Desfazer o último traço", ja: "最後の書き込みを取り消す", zh: "撤销最后一笔", zhTw: "復原最後一筆", ar: "تراجع عن آخر علامة"),
        "Erase everything drawn": .init(es: "Borrar todo lo dibujado", de: "Alles Gezeichnete löschen", pt: "Apagar tudo o que foi desenhado", ja: "描いたものをすべて消す", zh: "清除所有涂画", zhTw: "清除所有塗畫", ar: "مسح كل ما رُسم"),
        "Video": .init(es: "Vídeo", de: "Video", pt: "Vídeo", ja: "動画", zh: "视频", zhTw: "影片", ar: "الفيديو"),
        "Video too large (12 MB max).": .init(es: "Vídeo demasiado grande (12 MB máx.).", de: "Video zu groß (max. 12 MB).", pt: "Vídeo muito grande (máx. 12 MB).", ja: "動画が大きすぎます（最大12 MB）。", zh: "视频过大（最大 12 MB）。", zhTw: "影片過大（上限 12 MB）。", ar: "الفيديو كبير جدًا (الحد الأقصى 12 MB)."),
        "View": .init(es: "Ver", de: "Ansehen", pt: "Ver", ja: "表示", zh: "查看", zhTw: "檢視", ar: "عرض"),
        "Your marks could not be applied: nothing was sent.": .init(es: "No se pudieron aplicar tus marcas: no se envió nada.", de: "Deine Markierungen konnten nicht angewendet werden: Es wurde nichts gesendet.", pt: "Não foi possível aplicar as suas marcas: nada foi enviado.", ja: "書き込みを反映できなかったため、何も送信されていません。", zh: "无法应用你的标记：未发送任何内容。", zhTw: "無法套用你的標記：未傳送任何內容。", ar: "تعذّر تطبيق علاماتك: لم يُرسل أي شيء."),
        "All": .init(es: "Todo", de: "Alle", pt: "Tudo", ja: "すべて", zh: "全部", zhTw: "全部", ar: "الكل"),
        "Couldn't load release notes offline.": .init(es: "No se pudieron cargar las novedades sin conexión.", de: "Neuigkeiten konnten offline nicht geladen werden.", pt: "Não foi possível carregar as novidades offline.", ja: "オフラインのため新着情報を読み込めませんでした。", zh: "离线状态下无法加载更新日志。", zhTw: "離線狀態下無法載入更新日誌。", ar: "تعذّر تحميل ملاحظات الإصدار دون اتصال."),
        "Latest": .init(es: "Actual", de: "Aktuell", pt: "Atual", ja: "最新", zh: "最新", zhTw: "最新", ar: "الأحدث"),
        "Send to…": .init(es: "Enviar a…", de: "Senden an…", pt: "Enviar para…", ja: "送信先…", zh: "发送至…", zhTw: "傳送至…", ar: "إرسال إلى…"),
        "Add a message": .init(es: "Añadir un mensaje", de: "Nachricht hinzufügen", pt: "Adicionar uma mensagem", ja: "メッセージを追加", zh: "附带一条消息", zhTw: "附帶一則訊息", ar: "إضافة رسالة"),
        "Search a channel or friend": .init(es: "Busca una sala o un amigo", de: "Raum oder Freund suchen", pt: "Busque uma sala ou um amigo", ja: "チャンネルまたはフレンドを検索", zh: "搜索频道或好友", zhTw: "搜尋頻道或好友", ar: "ابحث عن قناة أو صديق"),
        "Recent": .init(es: "Recientes", de: "Zuletzt", pt: "Recentes", ja: "最近", zh: "最近", zhTw: "最近", ar: "الأخيرة"),
        "No destination available.": .init(es: "No hay destino disponible.", de: "Kein Ziel verfügbar.", pt: "Nenhum destino disponível.", ja: "利用できる送信先がありません。", zh: "暂无可用目标位置。", zhTw: "沒有可用的傳送對象。", ar: "لا توجد وجهة متاحة."),
        "Send to {0}": .init(es: "Enviar a {0}", de: "An {0} senden", pt: "Enviar para {0}", ja: "{0}に送信", zh: "发送至 {0}", zhTw: "傳送至 {0}", ar: "إرسال إلى {0}"),
        "Sent to {0}": .init(es: "Enviado a {0}", de: "An {0} gesendet", pt: "Enviado para {0}", ja: "{0}に送信しました", zh: "已发送至 {0}", zhTw: "已傳送至 {0}", ar: "تم الإرسال إلى {0}"),
        "{0} did not get the message.": .init(es: "{0} no recibió el mensaje.", de: "{0} hat die Nachricht nicht erhalten.", pt: "{0} não recebeu a mensagem.", ja: "{0}にメッセージが届きませんでした。", zh: "{0} 未收到该消息。", zhTw: "{0} 未收到這則訊息。", ar: "لم يستلم {0} الرسالة."),
        "No friends yet": .init(es: "Todavía no tienes amigos", de: "Noch keine Freunde", pt: "Nenhum amigo ainda", ja: "フレンドはまだいません", zh: "暂无好友", zhTw: "尚未新增好友", ar: "لا يوجد أصدقاء بعد"),
        "Start a voice room and send the link, or add a friend by handle.": .init(es: "Abre una sala de voz y envía el enlace, o añade a un amigo por su usuario.", de: "Starte einen Sprachraum und teile den Link, oder füge einen Freund per Namen hinzu.", pt: "Abra uma sala de voz e envie o link, ou adicione um amigo pelo nome de usuário.", ja: "ボイスルームを開いてリンクを送るか、IDでフレンドを追加しよう。", zh: "开启语音房间并发送链接，或通过用户名添加好友。", zhTw: "開啟語音房間並傳送連結，或透過使用者名稱新增好友。", ar: "ابدأ غرفة صوتية وأرسل الرابط، أو أضف صديقاً باسم المستخدم."),
        "Add a friend": .init(es: "Añadir un amigo", de: "Freund hinzufügen", pt: "Adicionar um amigo", ja: "フレンドを追加", zh: "添加好友", zhTw: "新增好友", ar: "إضافة صديق"),
        "Group name (optional)": .init(es: "Nombre del grupo (opcional)", de: "Gruppenname (optional)", pt: "Nome do grupo (opcional)", ja: "グループ名（任意）", zh: "群组名称（可选）", zhTw: "群組名稱（選填）", ar: "اسم المجموعة (اختياري)"),
        "Leave {0}?": .init(es: "¿Salir de {0}?", de: "{0} verlassen?", pt: "Sair de {0}?", ja: "{0}から退出しますか？", zh: "退出 {0}？", zhTw: "退出 {0}？", ar: "مغادرة {0}؟"),
        "Leave": .init(es: "Salida", de: "Verlassen", pt: "Saída", ja: "退室", zh: "离开", zhTw: "離開", ar: "المغادرة"),
        "Leave group": .init(es: "Salir del grupo", de: "Gruppe verlassen", pt: "Sair do grupo", ja: "グループを退出", zh: "退出群组", zhTw: "離開群組", ar: "مغادرة المجموعة"),
        "Group name": .init(es: "Nombre del grupo", de: "Gruppenname", pt: "Nome do grupo", ja: "グループ名", zh: "群组名称", zhTw: "群組名稱", ar: "اسم المجموعة"),
        "{0} of {1} members": .init(es: "{0} de {1} miembros", de: "{0} von {1} Mitgliedern", pt: "{0} de {1} membros", ja: "メンバー {0}/{1} 人", zh: "{0}/{1} 位成员", zhTw: "{0}/{1} 位成員", ar: "{0} من {1} أعضاء"),
        "Members": .init(es: "Miembros", de: "Mitglieder", pt: "Membros", ja: "メンバー", zh: "成员", zhTw: "成員", ar: "الأعضاء"),
        "Remove {0} from the group?": .init(es: "¿Quitar a {0} del grupo?", de: "{0} aus der Gruppe entfernen?", pt: "Remover {0} do grupo?", ja: "{0}をグループから外しますか？", zh: "将 {0} 移出群组？", zhTw: "將 {0} 移出群組？", ar: "إزالة {0} من المجموعة؟"),
        "Make {0} the group owner?": .init(es: "¿Pasar la gestión del grupo a {0}?", de: "{0} die Gruppenleitung geben?", pt: "Passar a gestão do grupo para {0}?", ja: "{0}をグループのオーナーにしますか？", zh: "将群主转让给 {0}？", zhTw: "將群組轉讓給 {0}？", ar: "جعل {0} مالك المجموعة؟"),
        "Transfer": .init(es: "Transferir", de: "Übertragen", pt: "Transferir", ja: "譲渡", zh: "转让", zhTw: "轉讓", ar: "نقل"),
        "Group owner": .init(es: "Dueño del grupo", de: "Gruppenleitung", pt: "Dono do grupo", ja: "グループのオーナー", zh: "群主", zhTw: "群組擁有者", ar: "مالك المجموعة"),
        "you": .init(es: "tú", de: "du", pt: "você", ja: "あなた", zh: "你", zhTw: "你", ar: "أنت"),
        "Transfer ownership": .init(es: "Transferir propiedad", de: "Besitz übertragen", pt: "Transferir propriedade", ja: "オーナー権限を譲渡", zh: "转让所有权", zhTw: "轉移所有權", ar: "نقل الملكية"),
        "Remove from group": .init(es: "Quitar del grupo", de: "Aus Gruppe entfernen", pt: "Remover do grupo", ja: "グループから削除", zh: "移出群组", zhTw: "移出群組", ar: "إزالة من المجموعة"),
        "Media, files and links": .init(es: "Multimedia, archivos y enlaces", de: "Medien, Dateien und Links", pt: "Mídia, arquivos e links", ja: "メディア、ファイル、リンク", zh: "媒体、文件和链接", zhTw: "媒體、檔案和連結", ar: "الوسائط والملفات والروابط"),
        "Nothing shared yet.": .init(es: "Aún no se ha compartido nada.", de: "Noch nichts geteilt.", pt: "Nada compartilhado ainda.", ja: "まだ何も共有されていません。", zh: "还没有分享任何内容。", zhTw: "還沒有分享任何內容。", ar: "لم تتم مشاركة أي شيء بعد."),
        "Chats": .init(es: "Chats", de: "Chats", pt: "Conversas", ja: "チャット", zh: "聊天", zhTw: "聊天", ar: "المحادثات"),
        "typing…": .init(es: "escribiendo…", de: "schreibt…", pt: "digitando…", ja: "入力中…", zh: "正在输入…", zhTw: "正在輸入…", ar: "يكتب…"),
        "Draft: ": .init(es: "Borrador: ", de: "Entwurf: ", pt: "Rascunho: ", ja: "下書き：", zh: "草稿：", zhTw: "草稿：", ar: "مسودة: "),
        "Call in progress": .init(es: "Llamada en curso", de: "Anruf läuft", pt: "Chamada em andamento", ja: "通話中", zh: "通话中", zhTw: "通話中", ar: "مكالمة جارية"),
        "You: ": .init(es: "Tú: ", de: "Du: ", pt: "Você: ", ja: "あなた：", zh: "你：", zhTw: "你：", ar: "أنت: "),
        "Sound": .init(es: "Sonido", de: "Sound", pt: "Som", ja: "サウンド", zh: "音效", zhTw: "音效", ar: "صوت"),
        "Missed call": .init(es: "Llamada perdida", de: "Verpasster Anruf", pt: "Chamada perdida", ja: "不在着信", zh: "未接来电", zhTw: "未接來電", ar: "مكالمة فائتة"),
        "Voice call": .init(es: "Llamada de voz", de: "Sprachanruf", pt: "Chamada de voz", ja: "音声通話", zh: "语音通话", zhTw: "語音通話", ar: "مكالمة صوتية"),
        "Encrypted message": .init(es: "Mensaje cifrado", de: "Verschlüsselte Nachricht", pt: "Mensagem criptografada", ja: "暗号化メッセージ", zh: "加密消息", zhTw: "加密訊息", ar: "رسالة مشفرة"),
        "Audio": .init(es: "Audio", de: "Audio", pt: "Áudio", ja: "音声", zh: "语音", zhTw: "音訊", ar: "صوت"),
        "Read": .init(es: "Leído", de: "Gelesen", pt: "Lido", ja: "既読", zh: "已读", zhTw: "已讀", ar: "مقروء"),
        "Unread": .init(es: "No leído", de: "Ungelesen", pt: "Não lido", ja: "未読", zh: "未读", zhTw: "未讀", ar: "غير مقروء"),
        "Mute": .init(es: "Silenciar", de: "Stumm", pt: "Silenciar", ja: "ミュート", zh: "静音", zhTw: "靜音", ar: "كتم"),
        "Unmute": .init(es: "Activar", de: "Ton an", pt: "Reativar", ja: "ミュート解除", zh: "取消静音", zhTw: "取消靜音", ar: "إلغاء الكتم"),
        "Mark as unread": .init(es: "Marcar como no leído", de: "Als ungelesen markieren", pt: "Marcar como não lido", ja: "未読にする", zh: "标为未读", zhTw: "標為未讀", ar: "تمييز كغير مقروء"),
        "View profile": .init(es: "Ver perfil", de: "Profil ansehen", pt: "Ver perfil", ja: "プロフィールを見る", zh: "查看资料", zhTw: "檢視個人資料", ar: "عرض الملف الشخصي"),
        "Pinned a message": .init(es: "Fijó un mensaje", de: "Hat eine Nachricht angepinnt", pt: "Fixou uma mensagem", ja: "メッセージをピン留めしました", zh: "置顶了一条消息", zhTw: "釘選了一則訊息", ar: "قام بتثبيت رسالة"),
        "Deleted account": .init(es: "Cuenta eliminada", de: "Gelöschtes Konto", pt: "Conta excluída", ja: "削除されたアカウント", zh: "已注销账号", zhTw: "已刪除帳號", ar: "حساب محذوف"),
        "Pinned": .init(es: "Fijado", de: "Angepinnt", pt: "Fixado", ja: "ピン留め済み", zh: "已置顶", zhTw: "已釘選", ar: "مثبّت"),
        "Encryption": .init(es: "Cifrado", de: "Verschlüsselung", pt: "Criptografia", ja: "暗号化", zh: "加密", zhTw: "加密", ar: "التشفير"),
        "Enabled": .init(es: "Activado", de: "Aktiviert", pt: "Ativado", ja: "有効", zh: "已启用", zhTw: "已啟用", ar: "مفعّل"),
        "Off": .init(es: "Desactivado", de: "Aus", pt: "Desativado", ja: "オフ", zh: "关", zhTw: "關閉", ar: "متوقف"),
        "No crates waiting": .init(es: "Ningún cofre pendiente", de: "Keine Kisten offen", pt: "Nenhum baú esperando", ja: "未開封のクレートはありません", zh: "暂无待开启的宝箱", zhTw: "沒有待開啟的寶箱", ar: "لا توجد صناديق في الانتظار"),
        "Opening crate…": .init(es: "Abriendo cofre…", de: "Kiste wird geöffnet…", pt: "Abrindo baú…", ja: "クレートを開封中…", zh: "正在开启宝箱…", zhTw: "正在開啟寶箱…", ar: "جارٍ فتح الصندوق…"),
        "Could not open this lootbox right now. Please try again.": .init(es: "No se pudo abrir este cofre ahora mismo. Inténtalo de nuevo.", de: "Diese Lootbox konnte gerade nicht geöffnet werden. Versuch es noch mal.", pt: "Não foi possível abrir este baú agora. Tente de novo.", ja: "現在この戦利品ボックスを開けられません。もう一度お試しください。", zh: "暂时无法开启该宝箱，请重试。", zhTw: "目前無法開啟此寶箱，請再試一次。", ar: "تعذّر فتح هذا الصندوق الآن. يرجى المحاولة مجددًا."),
        "Unlocked!": .init(es: "¡Desbloqueado!", de: "Freigeschaltet!", pt: "Desbloqueado!", ja: "獲得！", zh: "已解锁！", zhTw: "已解鎖！", ar: "تم الفتح!"),
        "Badge equipped on your profile.": .init(es: "Insignia equipada en tu perfil.", de: "Abzeichen auf deinem Profil angelegt.", pt: "Insígnia equipada no seu perfil.", ja: "バッジをプロフィールに装備しました。", zh: "徽章已佩戴在你的个人资料上。", zhTw: "徽章已配戴在你的個人檔案上。", ar: "تم وضع الشارة على ملفك الشخصي."),
        "Open next ({0})": .init(es: "Abrir el siguiente ({0})", de: "Nächste öffnen ({0})", pt: "Abrir o próximo ({0})", ja: "次を開ける（{0}）", zh: "开启下一个 ({0})", zhTw: "開啟下一個 ({0})", ar: "فتح التالي ({0})"),
        "View collection": .init(es: "Ver colección", de: "Sammlung ansehen", pt: "Ver coleção", ja: "コレクションを見る", zh: "查看收藏", zhTw: "查看收藏", ar: "عرض المجموعة"),
        "Hide on profile": .init(es: "Ocultar del perfil", de: "Im Profil ausblenden", pt: "Ocultar do perfil", ja: "プロフィールで非表示", zh: "在个人资料中隐藏", zhTw: "在個人檔案中隱藏", ar: "إخفاء من الملف الشخصي"),
        "Equip on profile": .init(es: "Equipar en el perfil", de: "Im Profil ausrüsten", pt: "Equipar no perfil", ja: "プロフィールに装備", zh: "佩戴到个人资料", zhTw: "在個人檔案中配戴", ar: "تجهيز في الملف الشخصي"),
        "Badges to collect": .init(es: "Insignias por coleccionar", de: "Abzeichen zum Sammeln", pt: "Insígnias para colecionar", ja: "集めるバッジ", zh: "可收集的徽章", zhTw: "可收集的徽章", ar: "شارات للجمع"),
        "Hidden": .init(es: "Oculta", de: "Ausgeblendet", pt: "Oculta", ja: "非表示", zh: "已隐藏", zhTw: "已隱藏", ar: "مخفية"),
        "New category": .init(es: "Nueva categoría", de: "Neue Kategorie", pt: "Nova categoria", ja: "新しいカテゴリー", zh: "新建分类", zhTw: "新增分類", ar: "فئة جديدة"),
        "New room": .init(es: "Nueva sala", de: "Neuer Raum", pt: "Nova sala", ja: "新しいルーム", zh: "新建房间", zhTw: "新增語音房", ar: "غرفة جديدة"),
        "Text": .init(es: "Texto", de: "Text", pt: "Texto", ja: "テキスト", zh: "文字", zhTw: "文字", ar: "نص"),
        "Voice": .init(es: "Voz", de: "Voice", pt: "Voz", ja: "ボイス", zh: "语音", zhTw: "語音", ar: "الصوت"),
        "Category": .init(es: "Categoría", de: "Kategorie", pt: "Categoria", ja: "カテゴリー", zh: "分类", zhTw: "分類", ar: "الفئة"),
        "Topic (optional)": .init(es: "Tema (opcional)", de: "Thema (optional)", pt: "Tema (opcional)", ja: "トピック（任意）", zh: "主题（可选）", zhTw: "主題（選填）", ar: "الموضوع (اختياري)"),
        "It groups rooms under one title. To rename it, this same window opens with its name.": .init(es: "Agrupa las salas bajo un mismo título. Para renombrarla, se abre esta misma ventana con su nombre.", de: "Sie fasst Räume unter einem Titel zusammen. Zum Umbenennen öffnet sich dieses Fenster mit ihrem Namen.", pt: "Ela agrupa as salas sob um mesmo título. Para renomeá-la, esta mesma janela abre com o nome dela.", ja: "ルームを1つの見出しにまとめます。名前を変えるときも、この画面が今の名前で開きます。", zh: "它把房间归在同一个标题下。重命名时，会打开同一个窗口并显示其名称。", zhTw: "它把房間歸在同一個標題下。重新命名時，會開啟同一個視窗並顯示其名稱。", ar: "تجمع الغرف تحت عنوان واحد. لإعادة تسميتها، تُفتح هذه النافذة نفسها باسمها."),
        "Create the room": .init(es: "Crear la sala", de: "Raum erstellen", pt: "Criar a sala", ja: "ルームを作成", zh: "创建房间", zhTw: "建立房間", ar: "إنشاء الغرفة"),
        "Private room": .init(es: "Sala privada", de: "Privater Raum", pt: "Sala privada", ja: "非公開ルーム", zh: "私密房间", zhTw: "私人語音房", ar: "غرفة خاصة"),
        "This file is empty: it was not sent.": .init(es: "Este archivo está vacío: no se ha enviado.", de: "Diese Datei ist leer: Sie wurde nicht gesendet.", pt: "Este arquivo está vazio: ele não foi enviado.", ja: "このファイルは空のため、送信されませんでした。", zh: "此文件为空，未发送。", zhTw: "此檔案是空的，未傳送。", ar: "هذا الملف فارغ، لذلك لم يُرسل."),
        "This file is no longer on this phone. Add it again.": .init(es: "Este archivo ya no está en este teléfono. Añádelo de nuevo.", de: "Diese Datei ist nicht mehr auf diesem Telefon. Füge sie erneut hinzu.", pt: "Este arquivo não está mais neste telefone. Adicione de novo.", ja: "このファイルはもうこの端末にありません。もう一度追加してください。", zh: "此文件已不在这部手机上，请重新添加。", zhTw: "此檔案已不在這部手機上，請重新加入。", ar: "لم يعد هذا الملف على هذا الهاتف. أضفه من جديد."),
        "Sent": .init(es: "Enviado", de: "Gesendet", pt: "Enviado", ja: "送信しました", zh: "已发送", zhTw: "已傳送", ar: "أُرسل"),
        "Sending…": .init(es: "Enviando…", de: "Sende…", pt: "Enviando…", ja: "送信中…", zh: "正在发送…", zhTw: "傳送中…", ar: "جارٍ الإرسال…"),
        "Waiting for connection": .init(es: "Esperando conexión", de: "Warten auf Verbindung", pt: "Aguardando conexão", ja: "接続を待っています", zh: "正在等待网络连接", zhTw: "正在等待網路連線", ar: "في انتظار الاتصال"),
        "Problem on our side, it will send by itself": .init(es: "El problema es nuestro, se enviará solo", de: "Problem auf unserer Seite, wird automatisch gesendet", pt: "O problema é nosso, vai ser enviado sozinho", ja: "こちら側の問題です。自動で送信されます", zh: "是我们这边的问题，恢复后会自动发送", zhTw: "是我們這邊的問題，恢復後會自動傳送", ar: "المشكلة من جانبنا، وسيُرسل تلقائيًا"),
        "Could not upload this file, try again": .init(es: "No se pudo subir este archivo, inténtalo de nuevo", de: "Datei konnte nicht hochgeladen werden, versuch es noch mal", pt: "Não foi possível enviar este arquivo, tente de novo", ja: "このファイルをアップロードできませんでした。もう一度お試しください", zh: "无法上传此文件，请重试", zhTw: "無法上傳此檔案，請重試", ar: "تعذّر رفع هذا الملف، حاول مجدداً"),
        "We could not check your file. The problem is on our side and we have been alerted: try again in a moment.": .init(es: "No hemos podido comprobar tu archivo. El problema es nuestro y ya estamos avisados: inténtalo de nuevo en un momento.", de: "Wir konnten deine Datei nicht prüfen. Das Problem liegt bei uns und wir sind informiert: Versuch es gleich noch mal.", pt: "Não conseguimos verificar seu arquivo. O problema é nosso e já fomos avisados: tente de novo daqui a pouco.", ja: "ファイルを確認できませんでした。原因はこちら側にあり、すでに把握しています。しばらくしてからもう一度お試しください。", zh: "我们无法检查你的文件。问题出在我们这边，我们已收到通知，请稍后重试。", zhTw: "我們無法檢查你的檔案。問題出在我們這邊，我們已收到通知，請稍後再試。", ar: "تعذّر علينا فحص ملفك. المشكلة من جهتنا وقد تم إبلاغنا بها: حاول مجددًا بعد قليل."),
        "This file contains a virus: it was not sent.": .init(es: "Este archivo contiene un virus: no se ha enviado.", de: "Diese Datei enthält einen Virus: Sie wurde nicht gesendet.", pt: "Este arquivo contém um vírus: ele não foi enviado.", ja: "このファイルにはウイルスが含まれているため、送信されませんでした。", zh: "此文件含有病毒，未发送。", zhTw: "此檔案含有病毒，未傳送。", ar: "يحتوي هذا الملف على فيروس، لذلك لم يُرسل."),
        "This PDF contains scripts or hidden files: it was not sent. Export it as a plain PDF, then try again.": .init(es: "Este PDF contiene scripts o archivos ocultos: no se ha enviado. Expórtalo como PDF simple e inténtalo de nuevo.", de: "Dieses PDF enthält Skripte oder versteckte Dateien: Es wurde nicht gesendet. Exportiere es als einfaches PDF und versuch es noch mal.", pt: "Este PDF contém scripts ou arquivos ocultos: ele não foi enviado. Exporte como PDF simples e tente de novo.", ja: "このPDFにはスクリプトまたは隠しファイルが含まれているため、送信されませんでした。通常のPDFとして書き出してから、もう一度お試しください。", zh: "此 PDF 含有脚本或隐藏文件，未发送。请导出为普通 PDF 后重试。", zhTw: "此 PDF 含有指令碼或隱藏檔案，未傳送。請匯出為一般 PDF 後再試一次。", ar: "يحتوي ملف PDF هذا على نصوص برمجية أو ملفات مخفية، لذلك لم يُرسل. صدّره كملف PDF عادي ثم حاول مجددًا."),
        "This file is locked, damaged or contains programs: it was not sent. Remove the password, macros and programs, then try again.": .init(es: "Este archivo está bloqueado, dañado o contiene programas: no se ha enviado. Quita la contraseña, las macros y los programas, e inténtalo de nuevo.", de: "Diese Datei ist gesperrt, beschädigt oder enthält Programme: Sie wurde nicht gesendet. Entferne Passwort, Makros und Programme und versuch es noch mal.", pt: "Este arquivo está bloqueado, danificado ou contém programas: ele não foi enviado. Remova a senha, as macros e os programas e tente de novo.", ja: "このファイルはロックされているか、破損しているか、プログラムを含んでいるため、送信されませんでした。パスワード、マクロ、プログラムを取り除いてから、もう一度お試しください。", zh: "此文件已加锁、已损坏或含有程序，未发送。请移除密码、宏和程序后重试。", zhTw: "此檔案已上鎖、已損毀或含有程式，未傳送。請移除密碼、巨集和程式後再試一次。", ar: "هذا الملف مقفل أو تالف أو يحتوي على برامج، لذلك لم يُرسل. أزل كلمة المرور ووحدات الماكرو والبرامج ثم حاول مجددًا."),
        "This file type is not accepted. Allowed: images, videos, audio, PDF, Office documents, text, ZIP and 3D models.": .init(es: "Este tipo de archivo no se admite. Permitidos: imágenes, vídeos, audio, PDF, documentos de Office, texto, ZIP y modelos 3D.", de: "Dieser Dateityp wird nicht akzeptiert. Erlaubt: Bilder, Videos, Audio, PDF, Office-Dokumente, Text, ZIP und 3D-Modelle.", pt: "Este tipo de arquivo não é aceito. Permitidos: imagens, vídeos, áudio, PDF, documentos do Office, texto, ZIP e modelos 3D.", ja: "このファイル形式には対応していません。送信できるもの：画像、動画、音声、PDF、Office文書、テキスト、ZIP、3Dモデル。", zh: "不支持此文件类型。可发送：图片、视频、音频、PDF、Office 文档、文本、ZIP 和 3D 模型。", zhTw: "不支援此檔案類型。可傳送：圖片、影片、音訊、PDF、Office 文件、文字、ZIP 和 3D 模型。", ar: "نوع الملف هذا غير مقبول. المسموح: الصور والفيديو والصوت وPDF ومستندات Office والنصوص وZIP والنماذج ثلاثية الأبعاد."),
        "File blocked by security scan.": .init(es: "Archivo bloqueado por el análisis de seguridad.", de: "Datei vom Sicherheitsscan blockiert.", pt: "Arquivo bloqueado pela verificação de segurança.", ja: "セキュリティスキャンによりファイルがブロックされました。", zh: "文件已被安全扫描拦截。", zhTw: "檔案已被安全掃描攔截。", ar: "تم حظر الملف بواسطة الفحص الأمني."),
        "Block {0}?": .init(es: "¿Bloquear a {0}?", de: "{0} blockieren?", pt: "Bloquear {0}?", ja: "{0}をブロックしますか？", zh: "要屏蔽 {0} 吗？", zhTw: "要封鎖 {0} 嗎？", ar: "هل تريد حظر {0}؟"),
        "You will no longer be able to read each other. You will no longer hear them in voice.": .init(es: "Ya no podréis leeros. Ya no oirás su voz.", de: "Ihr könnt euch nicht mehr lesen. Du hörst die Person im Voice nicht mehr.", pt: "Vocês não poderão mais se ler. Você não vai mais ouvir a voz dessa pessoa.", ja: "お互いのメッセージが読めなくなります。ボイスで相手の声も聞こえなくなります。", zh: "你们将无法再看到彼此的消息。你在语音中也不会再听到对方。", zhTw: "你們將無法再看到彼此的訊息。你在語音中也不會再聽到對方。", ar: "لن يتمكن أي منكما من قراءة رسائل الآخر. ولن تسمعه في الصوت بعد الآن."),
        "You will no longer be friends.": .init(es: "Dejaréis de ser amigos.", de: "Ihr seid dann keine Freunde mehr.", pt: "Vocês deixarão de ser amigos.", ja: "フレンドではなくなります。", zh: "你们将不再是好友。", zhTw: "你們將不再是好友。", ar: "لن تبقيا صديقين."),
        "You blocked {0}": .init(es: "Has bloqueado a {0}", de: "Du hast {0} blockiert", pt: "Você bloqueou {0}", ja: "{0}をブロックしています", zh: "你已屏蔽 {0}", zhTw: "你已封鎖 {0}", ar: "لقد حظرت {0}"),
        "You can no longer read each other. You no longer hear them in voice. Unblocking does not make you friends again.": .init(es: "Ya no podéis leeros. Ya no oyes su voz. Desbloquear no os vuelve a hacer amigos.", de: "Ihr könnt euch nicht mehr lesen. Du hörst die Person im Voice nicht mehr. Entblocken macht euch nicht wieder zu Freunden.", pt: "Vocês não podem mais se ler. Você não ouve mais a voz dessa pessoa. Desbloquear não refaz a amizade.", ja: "お互いのメッセージは読めません。ボイスで相手の声も聞こえません。ブロックを解除してもフレンドには戻りません。", zh: "你们无法看到彼此的消息。你在语音中听不到对方。取消屏蔽不会恢复好友关系。", zhTw: "你們無法看到彼此的訊息。你在語音中聽不到對方。解除封鎖不會恢復好友關係。", ar: "لا يمكن لأي منكما قراءة رسائل الآخر. ولا تسمعه في الصوت. إلغاء الحظر لا يعيدكما صديقين."),
        "Volume for you": .init(es: "Volumen para ti", de: "Lautstärke für dich", pt: "Volume para você", ja: "自分に聞こえる音量", zh: "你听到的音量", zhTw: "你聽到的音量", ar: "مستوى الصوت لديك"),
        "Stream volume": .init(es: "Volumen de la transmisión", de: "Stream-Lautstärke", pt: "Volume da transmissão", ja: "配信の音量", zh: "直播音量", zhTw: "直播音量", ar: "مستوى صوت البث"),
        "Mute this screen's sound": .init(es: "Silenciar el sonido de esta pantalla", de: "Ton dieses Bildschirms stummschalten", pt: "Silenciar som desta tela", ja: "この画面の音をミュート", zh: "静音此画面声音", zhTw: "靜音此畫面聲音", ar: "كتم صوت هذه الشاشة"),
        "Unmute this screen's sound": .init(es: "Activar el sonido de esta pantalla", de: "Ton dieses Bildschirms aktivieren", pt: "Ativar som desta tela", ja: "この画面のミュートを解除", zh: "取消此画面静音", zhTw: "取消此畫面靜音", ar: "إلغاء كتم صوت هذه الشاشة"),
        "In voice with you": .init(es: "En voz contigo", de: "Mit dir im Voice", pt: "Em voz com você", ja: "あなたとボイス中", zh: "正在和你语音", zhTw: "正在和你語音", ar: "في الصوت معك"),
        "Back to 100%": .init(es: "Volver al 100 %", de: "Zurück auf 100 %", pt: "Voltar a 100%", ja: "100%に戻す", zh: "恢复到 100%", zhTw: "恢復到 100%", ar: "العودة إلى 100%"),
        "Remove {0} from your friends?": .init(es: "¿Eliminar a {0} de tus amigos?", de: "{0} aus deinen Freunden entfernen?", pt: "Remover {0} dos seus amigos?", ja: "{0}をフレンドから削除しますか？", zh: "要将 {0} 从好友中移除吗？", zhTw: "要將 {0} 從好友中移除嗎？", ar: "هل تريد إزالة {0} من أصدقائك؟"),
        "Could not block right now. Try again.": .init(es: "No se ha podido bloquear ahora. Inténtalo de nuevo.", de: "Blockieren geht gerade nicht. Versuche es noch einmal.", pt: "Não foi possível bloquear agora. Tente de novo.", ja: "今はブロックできません。もう一度お試しください。", zh: "暂时无法屏蔽。请重试。", zhTw: "暫時無法封鎖。請再試一次。", ar: "تعذر الحظر الآن. حاول مرة أخرى."),
        "Roles": .init(es: "Roles", de: "Rollen", pt: "Cargos", ja: "ロール", zh: "身份组", zhTw: "身分組", ar: "الأدوار"),
        "Manage roles": .init(es: "Gestionar roles", de: "Rollen verwalten", pt: "Gerenciar cargos", ja: "ロールを管理", zh: "管理身份组", zhTw: "管理身分組", ar: "إدارة الأدوار"),
        "About": .init(es: "Sobre mí", de: "Über mich", pt: "Sobre mim", ja: "自己紹介", zh: "关于", zhTw: "關於", ar: "نبذة"),
        "Owner": .init(es: "Propietario", de: "Besitzer", pt: "Dono", ja: "オーナー", zh: "所有者", zhTw: "擁有者", ar: "المالك"),
        "Moderator": .init(es: "Moderador", de: "Moderator", pt: "Moderador", ja: "モデレーター", zh: "管理员", zhTw: "管理員", ar: "مشرف"),
        "Edit profile": .init(es: "Editar perfil", de: "Profil bearbeiten", pt: "Editar perfil", ja: "プロフィールを編集", zh: "编辑个人资料", zhTw: "編輯個人檔案", ar: "تعديل الملف الشخصي"),
        "Write": .init(es: "Escribir", de: "Schreiben", pt: "Escrever", ja: "メッセージ", zh: "发言", zhTw: "傳訊息", ar: "مراسلة"),
        "Request sent": .init(es: "Solicitud enviada", de: "Anfrage gesendet", pt: "Pedido enviado", ja: "申請を送信しました", zh: "请求已发送", zhTw: "已送出邀請", ar: "تم إرسال الطلب"),
        "Cancel the request": .init(es: "Cancelar la solicitud", de: "Anfrage zurückziehen", pt: "Cancelar o pedido", ja: "申請を取り消す", zh: "取消申请", zhTw: "取消邀請", ar: "إلغاء الطلب"),
        "Mute for me": .init(es: "Silenciar para mí", de: "Für mich stumm", pt: "Mutar para mim", ja: "自分だけミュート", zh: "仅对自己静音", zhTw: "僅對我靜音", ar: "كتم لديّ فقط"),
        "Send report": .init(es: "Enviar denuncia", de: "Meldung senden", pt: "Enviar denúncia", ja: "報告を送信", zh: "提交举报", zhTw: "提交檢舉", ar: "إرسال البلاغ"),
        "What happened?": .init(es: "¿Qué pasó?", de: "Was ist passiert?", pt: "O que aconteceu?", ja: "何がありましたか？", zh: "发生了什么？", zhTw: "發生了什麼事？", ar: "ماذا حدث؟"),
        "Briefly explain why (5 chars min)…": .init(es: "Explica brevemente el motivo (5 car. mín.)…", de: "Erkläre kurz den Grund (mind. 5 Zeichen)…", pt: "Explique brevemente o motivo (mín. 5 car.)…", ja: "理由を簡潔に入力してください（5文字以上）…", zh: "请简要说明原因（至少 5 个字符）…", zhTw: "請簡要說明原因（至少 5 個字元）…", ar: "اشرح السبب بإيجاز (5 أحرف على الأقل)…"),
        "False or abusive reports lead to account suspension.": .init(es: "Las denuncias falsas o abusivas conllevan la suspensión de la cuenta.", de: "Falsche oder missbräuchliche Meldungen führen zur Kontosperrung.", pt: "Denúncias falsas ou abusivas levam à suspensão da conta.", ja: "虚偽または悪質な報告はアカウント停止の対象になります。", zh: "虚假或恶意举报将导致账号被封禁。", zhTw: "虛假或惡意檢舉將導致帳號停權。", ar: "البلاغات الكاذبة أو المسيئة تؤدي إلى تعليق الحساب."),
        "Enlarge avatar": .init(es: "Ampliar avatar", de: "Avatar vergrößern", pt: "Ampliar avatar", ja: "アバターを拡大", zh: "放大头像", zhTw: "放大頭像", ar: "تكبير الصورة الرمزية"),
        "Call": .init(es: "Llamar", de: "Anrufen", pt: "Ligar", ja: "通話する", zh: "呼叫", zhTw: "通話", ar: "اتصال"),
        "Image": .init(es: "Imagen", de: "Bild", pt: "Imagem", ja: "画像", zh: "图片", zhTw: "圖片", ar: "صورة"),
        "Could not preview this file": .init(es: "No se pudo mostrar este archivo", de: "Vorschau dieser Datei nicht möglich", pt: "Não foi possível exibir este arquivo", ja: "このファイルをプレビューできませんでした", zh: "无法预览此文件", zhTw: "無法預覽此檔案", ar: "تعذّر معاينة هذا الملف"),
        "6-digit code": .init(es: "Código de 6 dígitos", de: "6-stelliger Code", pt: "Código de 6 dígitos", ja: "6桁のコード", zh: "6 位验证码", zhTw: "6 位數驗證碼", ar: "رمز من 6 أرقام"),
        "Account password": .init(es: "Contraseña de la cuenta", de: "Kontopasswort", pt: "Senha da conta", ja: "アカウントのパスワード", zh: "账户密码", zhTw: "帳戶密碼", ar: "كلمة مرور الحساب"),
        "An account already exists with this email. Sign in instead.": .init(es: "Ya existe una cuenta con este correo. Inicia sesión.", de: "Für diese E-Mail existiert bereits ein Konto. Melde dich an.", pt: "Já existe uma conta com este e-mail. Entre nela.", ja: "このメールアドレスのアカウントはすでに存在します。ログインしてください。", zh: "该邮箱已注册账号，请直接登录。", zhTw: "此電子郵件已註冊帳號，請直接登入。", ar: "يوجد حساب بهذا البريد بالفعل. سجّل الدخول بدلاً من ذلك."),
        "Back to my servers": .init(es: "Volver a mis servidores", de: "Zurück zu meinen Servern", pt: "Voltar aos meus servidores", ja: "自分のサーバーに戻る", zh: "返回我的服务器", zhTw: "返回我的伺服器", ar: "العودة إلى خوادمي"),
        "Choose a handle (3 to 16 characters) for this server.": .init(es: "Elige un nombre (3 a 16 caracteres) para este servidor.", de: "Wähle einen Namen (3 bis 16 Zeichen) für diesen Server.", pt: "Escolha um apelido (3 a 16 caracteres) para este servidor.", ja: "このサーバーで使う名前（3〜16文字）を選んでください。", zh: "为此服务器选择一个昵称（3 到 16 个字符）。", zhTw: "為此伺服器選擇一個暱稱（3 至 16 個字元）。", ar: "اختر اسماً (3 إلى 16 حرفاً) لهذا الخادم."),
        "Connect a server": .init(es: "Conectar un servidor", de: "Server verbinden", pt: "Conectar um servidor", ja: "サーバーを接続", zh: "连接服务器", zhTw: "連線伺服器", ar: "ربط خادم"),
        "Continue": .init(es: "Continuar", de: "Weiter", pt: "Continuar", ja: "続ける", zh: "继续", zhTw: "繼續", ar: "متابعة"),
        "Could not sign in to this server.": .init(es: "No se pudo iniciar sesión en este servidor.", de: "Anmeldung auf diesem Server fehlgeschlagen.", pt: "Não foi possível entrar neste servidor.", ja: "このサーバーにサインインできませんでした。", zh: "无法登录此服务器。", zhTw: "無法登入此伺服器。", ar: "تعذّر تسجيل الدخول إلى هذا الخادم."),
        "Create account": .init(es: "Crear cuenta", de: "Konto erstellen", pt: "Criar conta", ja: "アカウントを作成", zh: "创建账号", zhTw: "建立帳號", ar: "إنشاء حساب"),
        "Email code": .init(es: "Código por correo", de: "E-Mail-Code", pt: "Código por e-mail", ja: "メールコード", zh: "邮箱验证码", zhTw: "電子郵件驗證碼", ar: "رمز البريد"),
        "Enter a valid email address.": .init(es: "Introduce una dirección de correo válida.", de: "Gib eine gültige E-Mail-Adresse ein.", pt: "Digite um endereço de e-mail válido.", ja: "有効なメールアドレスを入力してください。", zh: "请输入有效的电子邮箱地址。", zhTw: "請輸入有效的電子郵件地址。", ar: "أدخل عنوان بريد إلكتروني صالحاً."),
        "Enter the 6-digit code sent by email.": .init(es: "Introduce el código de 6 dígitos enviado por correo.", de: "Gib den 6-stelligen Code aus der E-Mail ein.", pt: "Digite o código de 6 dígitos enviado por e-mail.", ja: "メールで届いた6桁のコードを入力してください。", zh: "请输入通过邮件收到的 6 位验证码。", zhTw: "請輸入透過電子郵件收到的 6 位數驗證碼。", ar: "أدخل الرمز المكوّن من 6 أرقام المرسل عبر البريد."),
        "Enter your password.": .init(es: "Introduce tu contraseña.", de: "Gib dein Passwort ein.", pt: "Digite sua senha.", ja: "パスワードを入力してください。", zh: "请输入你的密码。", zhTw: "請輸入你的密碼。", ar: "أدخل كلمة المرور."),
        "Handle must be 3 to 16 characters.": .init(es: "El nombre debe tener entre 3 y 16 caracteres.", de: "Der Name muss 3 bis 16 Zeichen lang sein.", pt: "O apelido deve ter de 3 a 16 caracteres.", ja: "名前は3〜16文字にしてください。", zh: "昵称长度必须为 3 到 16 个字符。", zhTw: "暱稱必須為 3 至 16 個字元。", ar: "يجب أن يكون الاسم بين 3 و16 حرفاً."),
        "Handle on this server (3 to 16 chars)": .init(es: "Nombre en este servidor (3 a 16 car.)", de: "Name auf diesem Server (3–16 Zeichen)", pt: "Apelido neste servidor (3 a 16 car.)", ja: "このサーバーでの名前（3〜16文字）", zh: "此服务器上的昵称（3 到 16 个字符）", zhTw: "此伺服器上的暱稱（3 至 16 個字元）", ar: "الاسم على هذا الخادم (3 إلى 16 حرفاً)"),
        "Hide password": .init(es: "Ocultar contraseña", de: "Passwort verbergen", pt: "Ocultar senha", ja: "パスワードを隠す", zh: "隐藏密码", zhTw: "隱藏密碼", ar: "إخفاء كلمة المرور"),
        "Incorrect email or password.": .init(es: "Correo o contraseña incorrectos.", de: "E-Mail oder Passwort falsch.", pt: "E-mail ou senha incorretos.", ja: "メールアドレスまたはパスワードが正しくありません。", zh: "邮箱或密码不正确。", zhTw: "電子郵件或密碼不正確。", ar: "البريد الإلكتروني أو كلمة المرور غير صحيحة."),
        "Invalid or expired code.": .init(es: "Código no válido o caducado.", de: "Ungültiger oder abgelaufener Code.", pt: "Código inválido ou expirado.", ja: "コードが無効か有効期限切れです。", zh: "验证码无效或已过期。", zhTw: "驗證碼無效或已過期。", ar: "الرمز غير صالح أو منتهي الصلاحية."),
        "Isolated local account on this server (never shared with rooftop.gg).": .init(es: "Cuenta local aislada en este servidor (nunca compartida con rooftop.gg).", de: "Isoliertes lokales Konto auf diesem Server (wird nie mit rooftop.gg geteilt).", pt: "Conta local isolada neste servidor (nunca compartilhada com rooftop.gg).", ja: "このサーバー専用のローカルアカウント（rooftop.ggとは共有されません）。", zh: "此服务器独立的本地账户（绝不与 rooftop.gg 共享）。", zhTw: "此伺服器獨立的本機帳戶（絕不與 rooftop.gg 共享）。", ar: "حساب محلي معزول على هذا الخادم (لا يُشارك أبداً مع rooftop.gg)."),
        "Local account": .init(es: "Cuenta local", de: "Lokales Konto", pt: "Conta local", ja: "ローカルアカウント", zh: "本地账户", zhTw: "本機帳戶", ar: "حساب محلي"),
        "Password": .init(es: "Contraseña", de: "Passwort", pt: "Senha", ja: "パスワード", zh: "密码", zhTw: "密碼", ar: "كلمة المرور"),
        "Password must be at least 8 characters.": .init(es: "La contraseña debe tener al menos 8 caracteres.", de: "Das Passwort muss mindestens 8 Zeichen lang sein.", pt: "A senha precisa ter pelo menos 8 caracteres.", ja: "パスワードは8文字以上にしてください。", zh: "密码至少需要 8 个字符。", zhTw: "密碼至少需要 8 個字元。", ar: "يجب أن تتكون كلمة المرور من 8 أحرف على الأقل."),
        "Save handle": .init(es: "Guardar nombre", de: "Namen speichern", pt: "Salvar apelido", ja: "ユーザー名を保存", zh: "保存昵称", zhTw: "儲存暱稱", ar: "حفظ الاسم"),
        "Self-hosted server": .init(es: "Servidor autoalojado", de: "Selbst gehosteter Server", pt: "Servidor auto-hospedado", ja: "セルフホストサーバー", zh: "自托管服务器", zhTw: "自架伺服器", ar: "خادم مستضاف ذاتياً"),
        "Self-hosted server only?": .init(es: "¿Solo servidor autoalojado?", de: "Nur selbst gehosteter Server?", pt: "Apenas servidor auto-hospedado?", ja: "セルフホストサーバーのみ使いますか？", zh: "仅使用自托管服务器？", zhTw: "僅使用自架伺服器？", ar: "خادم مستضاف ذاتياً فقط؟"),
        "Self-hosted servers only": .init(es: "Solo servidores autoalojados", de: "Nur selbst gehostete Server", pt: "Somente servidores auto-hospedados", ja: "セルフホストサーバーのみ", zh: "仅自托管服务器", zhTw: "僅自架伺服器", ar: "الخوادم المستضافة ذاتياً فقط"),
        "Send code": .init(es: "Enviar código", de: "Code senden", pt: "Enviar código", ja: "コードを送信", zh: "发送验证码", zhTw: "傳送驗證碼", ar: "إرسال الرمز"),
        "Server address": .init(es: "Dirección del servidor", de: "Serveradresse", pt: "Endereço do servidor", ja: "サーバーアドレス", zh: "服务器地址", zhTw: "伺服器位址", ar: "عنوان الخادم"),
        "Show password": .init(es: "Mostrar contraseña", de: "Passwort anzeigen", pt: "Mostrar senha", ja: "パスワードを表示", zh: "显示密码", zhTw: "顯示密碼", ar: "إظهار كلمة المرور"),
        "Sign in": .init(es: "Iniciar sesión", de: "Anmelden", pt: "Entrar", ja: "ログイン", zh: "登录", zhTw: "登入", ar: "تسجيل الدخول"),
        "Sign in directly with a local account on your server, no rooftop.gg account required.": .init(es: "Inicia sesión directamente con una cuenta local en tu servidor, sin cuenta de rooftop.gg.", de: "Melde dich direkt mit einem lokalen Konto auf deinem Server an, ohne rooftop.gg-Konto.", pt: "Entre diretamente com uma conta local no seu servidor, sem precisar de conta no rooftop.gg.", ja: "rooftop.gg アカウントなしで、サーバーのローカルアカウントで直接ログインできます。", zh: "直接使用你服务器上的本地账号登录，无需 rooftop.gg 账号。", zhTw: "直接使用你伺服器上的本機帳號登入，不需要 rooftop.gg 帳號。", ar: "سجّل الدخول مباشرة بحساب محلي على خادمك، دون الحاجة إلى حساب rooftop.gg."),
        "Sign in to rooftop.gg": .init(es: "Iniciar sesión en rooftop.gg", de: "Bei rooftop.gg anmelden", pt: "Entrar no rooftop.gg", ja: "rooftop.gg にログイン", zh: "登录 rooftop.gg", zhTw: "登入 rooftop.gg", ar: "تسجيل الدخول إلى rooftop.gg"),
        "Sign in to rooftop.gg to join this hosted server, or enter a self-hosted server URL.": .init(es: "Inicia sesión en rooftop.gg para unirte a este servidor alojado o introduce la URL de un servidor autoalojado.", de: "Melde dich bei rooftop.gg an, um diesem gehosteten Server beizutreten, oder gib die URL eines selbst gehosteten Servers ein.", pt: "Entre no rooftop.gg para acessar este servidor hospedado ou informe o endereço de um servidor auto-hospedado.", ja: "このホストサーバーに参加するには rooftop.gg にログインするか、セルフホストサーバーの URL を入力してください。", zh: "请先登录 rooftop.gg 加入此托管服务器，或输入自托管服务器地址。", zhTw: "請先登入 rooftop.gg 加入此託管伺服器，或輸入自架伺服器網址。", ar: "سجّل الدخول إلى rooftop.gg للانضمام إلى هذا الخادم المستضاف، أو أدخل عنوان خادم مستضاف ذاتياً."),
        "Sign in to your local account on this server.": .init(es: "Inicia sesión en tu cuenta local de este servidor.", de: "Melde dich bei deinem lokalen Konto auf diesem Server an.", pt: "Entre na sua conta local neste servidor.", ja: "このサーバーのローカルアカウントにサインインしてください。", zh: "登录你在此服务器上的本地账户。", zhTw: "登入你在此伺服器上的本機帳戶。", ar: "سجّل الدخول إلى حسابك المحلي على هذا الخادم."),
        "Signing in…": .init(es: "Iniciando sesión…", de: "Anmeldung läuft…", pt: "Entrando…", ja: "サインイン中…", zh: "正在登录…", zhTw: "登入中…", ar: "جارٍ تسجيل الدخول…"),
        "That handle is already taken on this server.": .init(es: "Ese nombre ya está en uso en este servidor.", de: "Dieser Name ist auf diesem Server bereits vergeben.", pt: "Esse apelido já está em uso neste servidor.", ja: "その名前はこのサーバーで既に使われています。", zh: "该昵称在此服务器上已被占用。", zhTw: "該暱稱在此伺服器上已被使用。", ar: "هذا الاسم مستخدم بالفعل على هذا الخادم."),
        "That handle is reserved.": .init(es: "Ese nombre está reservado.", de: "Dieser Name ist reserviert.", pt: "Esse apelido é reservado.", ja: "その名前は予約されています。", zh: "该昵称已被保留。", zhTw: "該暱稱已被保留。", ar: "هذا الاسم محجوز."),
        "This server does not have local accounts enabled.": .init(es: "Este servidor no tiene las cuentas locales activadas.", de: "Auf diesem Server sind keine lokalen Konten aktiviert.", pt: "Este servidor não tem contas locais ativadas.", ja: "このサーバーではローカルアカウントが有効ではありません。", zh: "此服务器未启用本地账户。", zhTw: "此伺服器未啟用本機帳戶。", ar: "لا يدعم هذا الخادم الحسابات المحلية."),
        "This server has no SMTP configured: use password sign-in.": .init(es: "Este servidor no tiene SMTP configurado: inicia sesión con contraseña.", de: "Dieser Server hat kein SMTP eingerichtet: melde dich mit Passwort an.", pt: "Este servidor não tem SMTP configurado: entre com senha.", ja: "このサーバーはSMTP未設定です。パスワードでサインインしてください。", zh: "此服务器未配置 SMTP：请使用密码登录。", zhTw: "此伺服器未設定 SMTP：請使用密碼登入。", ar: "لم يُعدّ SMTP على هذا الخادم: استخدم تسجيل الدخول بكلمة المرور."),
        "This sign-in method is disabled on this server.": .init(es: "Este método de acceso está desactivado en este servidor.", de: "Diese Anmeldemethode ist auf diesem Server deaktiviert.", pt: "Este método de entrada está desativado neste servidor.", ja: "このログイン方法はサーバーで無効になっています。", zh: "此服务器已禁用该登录方式。", zhTw: "此伺服器已停用該登入方式。", ar: "طريقة تسجيل الدخول هذه معطّلة على هذا الخادم."),
        "Too many attempts. Try again shortly.": .init(es: "Demasiados intentos. Vuelve a intentarlo pronto.", de: "Zu viele Versuche. Bitte kurz warten.", pt: "Muitas tentativas. Tente novamente em breve.", ja: "試行回数が多すぎます。しばらくしてから再試行してください。", zh: "尝试次数过多，请稍后再试。", zhTw: "嘗試次數過多，請稍後再試。", ar: "محاولات كثيرة جداً. أعد المحاولة بعد قليل."),
        "https://chat.example.com": .init(es: "https://chat.ejemplo.com", de: "https://chat.beispiel.de", pt: "https://chat.exemplo.com", ja: "https://chat.example.com", zh: "https://chat.example.com", zhTw: "https://chat.example.com", ar: "https://chat.example.com"),
        "you@example.com": .init(es: "tu@ejemplo.com", de: "du@beispiel.de", pt: "voce@exemplo.com", ja: "you@example.com", zh: "you@example.com", zhTw: "you@example.com", ar: "you@example.com"),
        "Connection refused by server.": .init(es: "Conexión rechazada por el servidor.", de: "Verbindung vom Server abgelehnt.", pt: "Conexão recusada pelo servidor.", ja: "サーバーにより接続が拒否されました。", zh: "服务器拒绝了连接。", zhTw: "伺服器拒絕連線。", ar: "رفض الخادم الاتصال."),
        "File too large for the allowed limit.": .init(es: "Archivo demasiado grande para el límite permitido.", de: "Datei überschreitet das zulässige Limit.", pt: "Arquivo grande demais para o limite permitido.", ja: "ファイルが許可された上限を超えています。", zh: "文件超出允许的大小限制。", zhTw: "檔案超出允許的大小限制。", ar: "حجم الملف أكبر من الحد المسموح به."),
        "File too large to preview, download it instead": .init(es: "Archivo demasiado grande para la vista previa, descárgalo", de: "Datei zu groß für die Vorschau, lad sie lieber herunter", pt: "Arquivo grande demais para a prévia, baixe-o", ja: "ファイルが大きすぎてプレビューできません。ダウンロードしてください", zh: "文件过大无法预览，请下载后查看", zhTw: "檔案過大無法預覽，請改為下載查看", ar: "الملف كبير جداً للمعاينة، نزّله بدلاً من ذلك"),
        "Cannot play this video here, download it instead.": .init(es: "No se puede reproducir este vídeo aquí, descárgalo.", de: "Video kann hier nicht abgespielt werden, lad es lieber herunter.", pt: "Não dá para tocar este vídeo aqui, baixe-o.", ja: "この動画はここで再生できません。ダウンロードしてください。", zh: "无法在此播放此视频，请下载后观看。", zhTw: "無法在此播放此影片，請下載後觀看。", ar: "لا يمكن تشغيل هذا الفيديو هنا، نزّله بدلاً من ذلك."),
        "Could not download this file": .init(es: "No se pudo descargar este archivo", de: "Datei konnte nicht heruntergeladen werden", pt: "Não foi possível baixar este arquivo", ja: "このファイルをダウンロードできませんでした", zh: "无法下载此文件", zhTw: "無法下載此檔案", ar: "تعذّر تنزيل هذا الملف"),
        "Share": .init(es: "Compartir", de: "Teilen", pt: "Compartilhar", ja: "共有", zh: "分享", zhTw: "分享", ar: "مشاركة"),
        "Playback speed": .init(es: "Velocidad de reproducción", de: "Wiedergabetempo", pt: "Velocidade de reprodução", ja: "再生速度", zh: "播放速度", zhTw: "播放速度", ar: "سرعة التشغيل"),
        "{0} of {1}": .init(es: "{0} de {1}", de: "{0} von {1}", pt: "{0} de {1}", ja: "{1}件中{0}件目", zh: "第 {0} 个，共 {1} 个", zhTw: "第 {0} 個，共 {1} 個", ar: "{0} من {1}"),
        "Play video": .init(es: "Reproducir vídeo", de: "Video abspielen", pt: "Reproduzir vídeo", ja: "動画を再生", zh: "播放视频", zhTw: "播放影片", ar: "تشغيل الفيديو"),
        "Pause video": .init(es: "Pausar vídeo", de: "Video anhalten", pt: "Pausar vídeo", ja: "動画を一時停止", zh: "暂停视频", zhTw: "暫停影片", ar: "إيقاف الفيديو مؤقتًا"),
        "Turn the sound off": .init(es: "Quitar el sonido", de: "Ton ausschalten", pt: "Desligar o som", ja: "音をオフにする", zh: "关闭声音", zhTw: "關閉聲音", ar: "إيقاف الصوت"),
        "Turn the sound on": .init(es: "Activar el sonido", de: "Ton einschalten", pt: "Ligar o som", ja: "音をオンにする", zh: "打开声音", zhTw: "開啟聲音", ar: "تشغيل الصوت"),
        "Photo": .init(es: "Foto", de: "Foto", pt: "Foto", ja: "写真", zh: "照片", zhTw: "照片", ar: "صورة"),
        "See all 32 avatars": .init(es: "Ver los 32 avatares", de: "Alle 32 Avatare ansehen", pt: "Ver os 32 avatares", ja: "32種類のアバターをすべて表示", zh: "查看全部 32 个头像", zhTw: "顯示全部 32 個頭像", ar: "عرض كل الصور الرمزية (32)"),
        "Show fewer": .init(es: "Ver menos", de: "Weniger anzeigen", pt: "Ver menos", ja: "表示を減らす", zh: "收起部分", zhTw: "顯示較少", ar: "عرض أقل"),
        "Color of your card and name": .init(es: "Color de tu tarjeta y de tu nombre", de: "Farbe deiner Karte und deines Namens", pt: "Cor do seu cartão e do seu nome", ja: "カードと名前の色", zh: "资料卡和名字的颜色", zhTw: "個人檔案卡和名稱的顏色", ar: "لون بطاقتك واسمك"),
        "Custom color": .init(es: "Color personalizado", de: "Eigene Farbe", pt: "Cor personalizada", ja: "カスタムカラー", zh: "自定义颜色", zhTw: "自訂顏色", ar: "لون مخصص"),
        "Crop your photo": .init(es: "Recortar tu foto", de: "Foto zuschneiden", pt: "Enquadrar sua foto", ja: "写真をトリミング", zh: "裁剪你的照片", zhTw: "裁切你的照片", ar: "ضبط إطار صورتك"),
        "Drag to center it, pinch to zoom.": .init(es: "Arrastra para centrarla, pellizca para hacer zoom.", de: "Zum Zentrieren ziehen, zum Zoomen zwei Finger spreizen.", pt: "Arraste para centralizar, use dois dedos para dar zoom.", ja: "ドラッグで位置を調整、ピンチで拡大・縮小します。", zh: "拖动以居中，双指捏合以缩放。", zhTw: "拖曳以置中，雙指縮放以調整大小。", ar: "اسحبها لتوسيطها، وباعد بين إصبعيك للتكبير."),
        "Preview in voice and chat": .init(es: "Vista previa en voz y en el chat", de: "Vorschau in Voice und Chat", pt: "Prévia na voz e no chat", ja: "ボイスとチャットでのプレビュー", zh: "语音与聊天中的预览", zhTw: "語音與聊天中的預覽", ar: "معاينة في الصوت والدردشة"),
        "Recenter": .init(es: "Centrar", de: "Zentrieren", pt: "Centralizar", ja: "中央に戻す", zh: "重新居中", zhTw: "重新置中", ar: "إعادة التوسيط"),
        "Other image": .init(es: "Otra imagen", de: "Anderes Bild", pt: "Outra imagem", ja: "別の画像", zh: "其他图片", zhTw: "其他圖片", ar: "صورة أخرى"),
        "Apply": .init(es: "Aplicar", de: "Anwenden", pt: "Aplicar", ja: "適用", zh: "应用", zhTw: "套用", ar: "تطبيق"),
        "32 characters at most. Your @handle does not change.": .init(es: "32 caracteres como máximo. Tu @usuario no cambia.", de: "Höchstens 32 Zeichen. Dein @handle bleibt gleich.", pt: "No máximo 32 caracteres. Seu @usuário não muda.", ja: "32文字まで。@ハンドルは変わりません。", zh: "最多 32 个字符。你的 @用户名不会改变。", zhTw: "最多 32 個字元。你的 @使用者名稱不會改變。", ar: "32 حرفًا كحد أقصى. لا يتغيّر ‎@معرّفك."),
        "Copy my link": .init(es: "Copiar mi enlace", de: "Meinen Link kopieren", pt: "Copiar meu link", ja: "リンクをコピー", zh: "复制我的链接", zhTw: "複製我的連結", ar: "نسخ رابطي"),
        "Copy my friend link": .init(es: "Copiar mi enlace de amigo", de: "Meinen Freundeslink kopieren", pt: "Copiar meu link de amigo", ja: "フレンドリンクをコピー", zh: "复制我的好友链接", zhTw: "複製我的好友連結", ar: "نسخ رابط الصداقة"),
        "Friend link copied · Share it so others can add you": .init(es: "Enlace de amigo copiado · Compártelo para que te añadan", de: "Freundeslink kopiert · Teile ihn, damit man dich hinzufügen kann", pt: "Link de amigo copiado · Compartilhe para te adicionarem", ja: "フレンドリンクをコピーしました・共有して追加してもらおう", zh: "好友链接已复制 · 分享即可让别人添加你", zhTw: "已複製好友連結 · 分享讓別人加你為好友", ar: "تم نسخ رابط الصداقة · شاركه ليضيفك الآخرون"),
        "Sign in to add this friend.": .init(es: "Inicia sesión para añadir a este amigo.", de: "Melde dich an, um diesen Freund hinzuzufügen.", pt: "Entre para adicionar este amigo.", ja: "このフレンドを追加するにはログインしてください。", zh: "请登录以添加此好友。", zhTw: "請登入以新增這位好友。", ar: "سجّل الدخول لإضافة هذا الصديق."),
        "Request accepted:": .init(es: "Solicitud aceptada:", de: "Anfrage angenommen:", pt: "Pedido aceito:", ja: "リクエストを承認しました：", zh: "已接受请求：", zhTw: "已接受邀請：", ar: "تم قبول الطلب:"),
        "Request already sent to": .init(es: "Solicitud ya enviada a", de: "Anfrage bereits gesendet an", pt: "Pedido já enviado para", ja: "すでにリクエスト送信済み：", zh: "已发送过请求给", zhTw: "已傳送過邀請給", ar: "تم إرسال الطلب مسبقًا إلى"),
        "Request sent to": .init(es: "Solicitud enviada a", de: "Anfrage gesendet an", pt: "Pedido enviado para", ja: "リクエストを送信しました：", zh: "已发送请求给", zhTw: "已傳送邀請給", ar: "تم إرسال الطلب إلى"),
        "Accept this friend request?": .init(es: "¿Aceptar esta solicitud de amistad?", de: "Diese Freundschaftsanfrage annehmen?", pt: "Aceitar este pedido de amizade?", ja: "このフレンドリクエストを承認しますか？", zh: "接受此好友请求？", zhTw: "接受這位好友邀請？", ar: "هل تقبل طلب الصداقة هذا؟"),
        "Add this friend on Rooftop?": .init(es: "¿Añadir a este amigo en Rooftop?", de: "Diesen Freund auf Rooftop hinzufügen?", pt: "Adicionar este amigo no Rooftop?", ja: "このフレンドをRooftopに追加しますか？", zh: "在 Rooftop 上添加此好友？", zhTw: "在 Rooftop 上新增這位好友？", ar: "هل تضيف هذا الصديق على Rooftop؟"),
        "Later": .init(es: "Más tarde", de: "Später", pt: "Mais tarde", ja: "あとで", zh: "稍后", zhTw: "稍後", ar: "لاحقًا"),
        "Use": .init(es: "Usar", de: "Nutzen", pt: "Usar", ja: "使用", zh: "使用", zhTw: "使用", ar: "استخدام"),
        "Change photo and color": .init(es: "Cambiar la foto y el color", de: "Foto und Farbe ändern", pt: "Mudar a foto e a cor", ja: "写真と色を変更", zh: "更改照片和颜色", zhTw: "變更照片和顏色", ar: "تغيير الصورة واللون"),
        "Display name": .init(es: "Nombre visible", de: "Anzeigename", pt: "Nome de exibição", ja: "表示名", zh: "显示名称", zhTw: "顯示名稱", ar: "الاسم المعروض"),
        "Name cannot be empty.": .init(es: "El nombre no puede estar vacío.", de: "Name darf nicht leer sein.", pt: "O nome não pode ficar vazio.", ja: "名前を空にはできません。", zh: "名称不能为空。", zhTw: "名稱不可為空。", ar: "لا يمكن أن يكون الاسم فارغاً."),
        "Zoom in": .init(es: "Acercar", de: "Vergrößern", pt: "Aumentar zoom", ja: "拡大", zh: "放大", zhTw: "放大", ar: "تكبير"),
        "Zoom out": .init(es: "Alejar", de: "Verkleinern", pt: "Diminuir zoom", ja: "縮小", zh: "缩小", zhTw: "縮小", ar: "تصغير"),
        "Username updated": .init(es: "Nombre de usuario actualizado", de: "Benutzername aktualisiert", pt: "Nome de usuário atualizado", ja: "ユーザー名を更新しました", zh: "用户名已更新", zhTw: "使用者名稱已更新", ar: "تم تحديث اسم المستخدم"),
        "Enter the 6-digit code from your email.": .init(es: "Escribe el código de 6 dígitos que has recibido por correo.", de: "Gib den 6-stelligen Code aus deiner E-Mail ein.", pt: "Digite o código de 6 dígitos que chegou no seu e-mail.", ja: "メールに届いた6桁のコードを入力してください。", zh: "请输入邮件中的 6 位验证码。", zhTw: "請輸入郵件中的 6 位數驗證碼。", ar: "أدخل الرمز المكوّن من 6 أرقام الذي وصلك بالبريد."),
        "3 to 16 letters, digits, _ . -": .init(es: "De 3 a 16 letras, dígitos, _ . -", de: "3 bis 16 Buchstaben, Ziffern, _ . -", pt: "De 3 a 16 letras, dígitos, _ . -", ja: "3〜16文字の文字、数字、_ . -", zh: "3 到 16 位字母、数字、_ . -", zhTw: "3 到 16 個字元、數字、_ . -", ar: "من 3 إلى 16 حرفًا أو رقمًا، مع _ . -"),
        "Enter Rooftop": .init(es: "Entrar en Rooftop", de: "Rooftop betreten", pt: "Entrar no Rooftop", ja: "Rooftopに入る", zh: "进入 Rooftop", zhTw: "進入 Rooftop", ar: "الدخول إلى Rooftop"),
        "Did you mean": .init(es: "¿Quisiste decir", de: "Meintest du", pt: "Você quis dizer", ja: "もしかして", zh: "你是不是想输入", zhTw: "你是不是想輸入", ar: "هل تقصد"),
        "By continuing, you accept the ": .init(es: "Al continuar, aceptas las ", de: "Mit dem Fortfahren akzeptierst du die ", pt: "Ao continuar, você aceita as ", ja: "続行すると、次に同意したことになります：", zh: "继续即表示你同意 ", zhTw: "繼續即表示你同意 ", ar: "بالمتابعة، فإنك توافق على "),
        "community rules": .init(es: "normas de la comunidad", de: "Community-Regeln", pt: "regras da comunidade", ja: "コミュニティルール", zh: "社区守则", zhTw: "社群守則", ar: "قواعد المجتمع"),
        "Open my inbox": .init(es: "Abrir mi correo", de: "Postfach öffnen", pt: "Abrir meu e-mail", ja: "メールを開く", zh: "打开我的邮箱", zhTw: "開啟我的信箱", ar: "فتح بريدي"),
        "Resend the code in {0}s": .init(es: "Reenviar el código en {0} s", de: "Code in {0} s erneut senden", pt: "Reenviar o código em {0} s", ja: "{0}秒後にコードを再送できます", zh: "{0} 秒后可重新发送验证码", zhTw: "{0} 秒後可重新寄送驗證碼", ar: "إعادة إرسال الرمز خلال {0} ث"),
        "Nothing yet? Check your spam.": .init(es: "¿No te ha llegado? Mira en spam.", de: "Nichts erhalten? Schau im Spam nach.", pt: "Não recebeu nada? Confira o spam.", ja: "届きませんか？迷惑メールをご確認ください。", zh: "没收到？请查看垃圾邮件。", zhTw: "沒收到？請查看垃圾郵件。", ar: "لم يصلك شيء؟ تحقّق من البريد غير المرغوب فيه."),
        "New code sent by email.": .init(es: "Nuevo código enviado por correo.", de: "Neuer Code per E-Mail gesendet.", pt: "Novo código enviado por e-mail.", ja: "新しいコードをメールで送信しました。", zh: "新验证码已发送至邮箱。", zhTw: "已寄送新的驗證碼至你的電子郵件。", ar: "تم إرسال رمز جديد عبر البريد الإلكتروني."),
        "Invalid email address.": .init(es: "Dirección de correo no válida.", de: "Ungültige E-Mail-Adresse.", pt: "Endereço de e-mail inválido.", ja: "無効なメールアドレスです。", zh: "电子邮箱地址无效。", zhTw: "電子郵件地址無效。", ar: "عنوان البريد الإلكتروني غير صالح."),
        "Disposable or alias email providers are not accepted. Use a personal address (Gmail, Outlook, iCloud, Proton...).": .init(es: "No se aceptan correos desechables ni de alias. Usa una dirección personal (Gmail, Outlook, iCloud, Proton...).", de: "Wegwerf- oder Alias-Mailadressen werden nicht akzeptiert. Nutze eine persönliche Adresse (Gmail, Outlook, iCloud, Proton...).", pt: "E-mails descartáveis ou de alias não são aceitos. Use um endereço pessoal (Gmail, Outlook, iCloud, Proton...).", ja: "使い捨てやエイリアスのメールアドレスは使用できません。個人のアドレス（Gmail、Outlook、iCloud、Protonなど）を使用してください。", zh: "不支持一次性或别名邮箱，请使用个人邮箱（Gmail、Outlook、iCloud、Proton 等）。", zhTw: "不接受一次性或別名電子郵件服務，請使用個人信箱（如 Gmail、Outlook、iCloud、Proton 等）。", ar: "لا تُقبل عناوين البريد المؤقتة أو المستعارة. استخدم عنوانًا شخصيًا (Gmail، Outlook، iCloud، Proton...)."),
        "This email domain cannot receive mail. Check the spelling of your address.": .init(es: "Este dominio de correo no puede recibir mensajes. Revisa la ortografía de tu dirección.", de: "Diese E-Mail-Domain kann keine Mails empfangen. Prüf die Schreibweise deiner Adresse.", pt: "Este domínio de e-mail não pode receber mensagens. Confira a grafia do seu endereço.", ja: "このメールドメインはメールを受信できません。アドレスのスペルを確認してください。", zh: "此邮箱域名无法接收邮件。请检查邮箱拼写。", zhTw: "此電子郵件網域無法接收郵件，請檢查你的地址拼寫。", ar: "نطاق البريد هذا لا يمكنه استقبال الرسائل. تحقق من صحة كتابة عنوانك."),
        "This email address was not accepted. Check it or use a personal address (Gmail, Outlook, iCloud, Proton...).": .init(es: "Esta dirección de correo no se aceptó. Revísala o usa una dirección personal (Gmail, Outlook, iCloud, Proton...).", de: "Diese E-Mail-Adresse wurde nicht akzeptiert. Prüf sie oder nutze eine persönliche Adresse (Gmail, Outlook, iCloud, Proton...).", pt: "Este endereço de e-mail não foi aceito. Confira ou use um endereço pessoal (Gmail, Outlook, iCloud, Proton...).", ja: "このメールアドレスは使用できません。確認するか、個人のアドレス（Gmail、Outlook、iCloud、Protonなど）を使用してください。", zh: "此邮箱地址未被接受。请核对或改用个人邮箱（Gmail、Outlook、iCloud、Proton 等）。", zhTw: "此電子郵件地址未被接受。請確認後重試，或改用個人電子郵件（Gmail、Outlook、iCloud、Proton 等）。", ar: "لم يتم قبول عنوان البريد الإلكتروني هذا. تحقّق منه أو استخدم عنوانًا شخصيًا (Gmail أو Outlook أو iCloud أو Proton...)."),
        "Please wait {0}s before requesting a new code.": .init(es: "Espera {0} s antes de pedir un nuevo código.", de: "Bitte warte {0} Sek., bevor du einen neuen Code anforderst.", pt: "Aguarde {0} s antes de pedir um novo código.", ja: "新しいコードをリクエストする前に {0} 秒お待ちください。", zh: "请等待 {0} 秒后再重新获取验证码。", zhTw: "請等待 {0} 秒後再重新取得驗證碼。", ar: "يرجى الانتظار {0} ثانية قبل طلب رمز جديد."),
        "Too many attempts: wait a few minutes before requesting a new code.": .init(es: "Demasiados intentos: espera unos minutos antes de pedir un nuevo código.", de: "Zu viele Versuche: warte ein paar Minuten, bevor du einen neuen Code anforderst.", pt: "Tentativas demais: espere alguns minutos antes de pedir um novo código.", ja: "試行回数が多すぎます：数分待ってから新しいコードをリクエストしてください。", zh: "尝试次数过多：请等待几分钟后再重新获取验证码。", zhTw: "嘗試次數過多：請等待幾分鐘後再重新索取驗證碼。", ar: "محاولات كثيرة جدًا: انتظر بضع دقائق قبل طلب رمز جديد."),
        "Unable to send the code right now. Check your connection and try again.": .init(es: "No se pudo enviar el código ahora mismo. Revisa tu conexión e inténtalo de nuevo.", de: "Code kann gerade nicht gesendet werden. Prüf deine Verbindung und versuch es noch mal.", pt: "Não foi possível enviar o código agora. Confira sua conexão e tente de novo.", ja: "現在コードを送信できません。接続を確認して、もう一度お試しください。", zh: "当前无法发送验证码。请检查网络连接后重试。", zhTw: "目前無法傳送驗證碼。請檢查網路連線後再試。", ar: "تعذّر إرسال الرمز الآن. تحقّق من اتصالك وحاول مجددًا."),
        "Invalid code.": .init(es: "Código incorrecto.", de: "Ungültiger Code.", pt: "Código inválido.", ja: "無効なコードです。", zh: "验证码无效。", zhTw: "驗證碼無效。", ar: "الرمز غير صالح."),
        "This code does not work (1 try left).": .init(es: "Este código no funciona (queda 1 intento).", de: "Dieser Code funktioniert nicht (noch 1 Versuch).", pt: "Este código não funciona (resta 1 tentativa).", ja: "このコードは無効です（残り1回）。", zh: "验证码无效（还剩 1 次机会）。", zhTw: "此驗證碼無效（還剩 1 次嘗試機會）。", ar: "هذا الرمز غير صالح (تبقّت محاولة واحدة)."),
        "This code does not work ({0} tries left).": .init(es: "Este código no funciona (quedan {0} intentos).", de: "Dieser Code funktioniert nicht (noch {0} Versuche).", pt: "Este código não funciona (restam {0} tentativas).", ja: "このコードは無効です（残り{0}回）。", zh: "验证码无效（还剩 {0} 次机会）。", zhTw: "此驗證碼無效（還剩 {0} 次嘗試機會）。", ar: "هذا الرمز غير صالح (تبقّت {0} محاولات)."),
        "This code expired. Request a new code.": .init(es: "Este código ha caducado. Pide un código nuevo.", de: "Dieser Code ist abgelaufen. Fordere einen neuen Code an.", pt: "Este código expirou. Peça um novo código.", ja: "このコードは期限切れです。新しいコードをリクエストしてください。", zh: "验证码已过期，请重新获取验证码。", zhTw: "此驗證碼已過期，請重新取得驗證碼。", ar: "انتهت صلاحية هذا الرمز. اطلب رمزًا جديدًا."),
        "Too many tries for this code. Request a new code.": .init(es: "Demasiados intentos para este código. Pide uno nuevo.", de: "Zu viele Versuche für diesen Code. Fordere einen neuen Code an.", pt: "Muitas tentativas para este código. Peça um novo código.", ja: "このコードの試行回数が上限に達しました。新しいコードをリクエストしてください。", zh: "此验证码尝试次数过多，请重新获取验证码。", zhTw: "此驗證碼嘗試次數過多，請重新取得驗證碼。", ar: "محاولات كثيرة جدًا لهذا الرمز. اطلب رمزًا جديدًا."),
        "Too many attempts, please wait.": .init(es: "Demasiados intentos, espera un momento.", de: "Zu viele Versuche, bitte warte.", pt: "Tentativas demais, espere um pouco.", ja: "試行回数が多すぎます。しばらくお待ちください。", zh: "尝试次数过多，请稍候。", zhTw: "嘗試次數過多，請稍候。", ar: "محاولات كثيرة جدًا، يرجى الانتظار."),
        "Sign-in failed, please retry.": .init(es: "No se pudo iniciar sesión, inténtalo de nuevo.", de: "Anmeldung fehlgeschlagen, versuch es noch mal.", pt: "Falha ao entrar, tente de novo.", ja: "ログインに失敗しました。もう一度お試しください。", zh: "登录失败，请重试。", zhTw: "登入失敗，請重試。", ar: "فشل تسجيل الدخول، أعد المحاولة."),
        "This name is taken.": .init(es: "Este nombre ya está en uso.", de: "Dieser Name ist vergeben.", pt: "Este nome já está em uso.", ja: "この名前は使用されています。", zh: "此名称已被占用。", zhTw: "此名稱已被使用。", ar: "هذا الاسم مستخدم بالفعل."),
        "This name is reserved.": .init(es: "Este nombre está reservado.", de: "Dieser Name ist reserviert.", pt: "Este nome está reservado.", ja: "この名前は予約されています。", zh: "此名称已被保留。", zhTw: "此名稱已被保留。", ar: "هذا الاسم محجوز."),
        "Could not save handle, please retry.": .init(es: "No se pudo guardar el nombre de usuario, inténtalo de nuevo.", de: "Handle konnte nicht gespeichert werden, versuch es noch mal.", pt: "Não foi possível salvar o nome de usuário, tente de novo.", ja: "ハンドルを保存できませんでした。もう一度お試しください。", zh: "无法保存用户名，请重试。", zhTw: "無法儲存使用者名稱，請重試。", ar: "تعذّر حفظ المعرّف، أعد المحاولة."),
        "This device was not recognized.": .init(es: "No se reconoció este dispositivo.", de: "Dieses Gerät wurde nicht erkannt.", pt: "Este dispositivo não foi reconhecido.", ja: "このデバイスは認識されませんでした。", zh: "未能识别此设备。", zhTw: "無法辨識此裝置。", ar: "لم يتم التعرّف على هذا الجهاز."),
        "You left this server.": .init(es: "Has salido de este servidor.", de: "Du hast diesen Server verlassen.", pt: "Você saiu deste servidor.", ja: "このサーバーから退出しました。", zh: "你已离开此服务器。", zhTw: "你已離開此伺服器。", ar: "لقد غادرت هذا الخادم."),
        "You were removed from Rooftop.": .init(es: "Te han expulsado de Rooftop.", de: "Du wurdest aus Rooftop entfernt.", pt: "Você foi removido do Rooftop.", ja: "Rooftopから削除されました。", zh: "你已被移出 Rooftop。", zhTw: "你已被移出 Rooftop。", ar: "تمت إزالتك من Rooftop."),
        "This account is suspended on Rooftop.": .init(es: "Esta cuenta está suspendida en Rooftop.", de: "Dieses Konto ist auf Rooftop gesperrt.", pt: "Esta conta está suspensa no Rooftop.", ja: "このアカウントはRooftopで停止されています。", zh: "此账号在 Rooftop 上已被停用。", zhTw: "此帳號在 Rooftop 上已被停權。", ar: "هذا الحساب معلّق على Rooftop."),
        "An invitation link is required.": .init(es: "Se requiere un enlace de invitación.", de: "Ein Einladungslink ist erforderlich.", pt: "É preciso um link de convite.", ja: "招待リンクが必要です。", zh: "需要邀请链接。", zhTw: "需要邀請連結。", ar: "مطلوب رابط دعوة."),
        "Someone here already goes by that name.": .init(es: "Alguien aquí ya usa ese nombre.", de: "Jemand hier heißt schon so.", pt: "Alguém aqui já usa esse nome.", ja: "その名前はすでにここで使われています。", zh: "这里已有人使用该名称。", zhTw: "這裡已經有人使用這個名稱。", ar: "يوجد شخص هنا يحمل هذا الاسم بالفعل."),
        "That code does not work.": .init(es: "Ese código no funciona.", de: "Dieser Code funktioniert nicht.", pt: "Esse código não funciona.", ja: "そのコードは使用できません。", zh: "该验证码无效。", zhTw: "該驗證碼無效。", ar: "هذا الرمز غير صالح."),
        "A passkey is required.": .init(es: "Se requiere una passkey.", de: "Ein Passkey ist erforderlich.", pt: "É preciso uma passkey.", ja: "パスキーが必要です。", zh: "需要通行密钥。", zhTw: "需要通行金鑰。", ar: "مطلوب مفتاح مرور."),
        "This server no longer exists.": .init(es: "Este servidor ya no existe.", de: "Dieser Server existiert nicht mehr.", pt: "Este servidor não existe mais.", ja: "このサーバーはもう存在しません。", zh: "此服务器已不存在。", zhTw: "此伺服器已不存在。", ar: "هذا الخادم لم يعد موجودًا."),
        "This version of Rooftop needs an update.": .init(es: "Esta versión de Rooftop necesita una actualización.", de: "Diese Rooftop-Version braucht ein Update.", pt: "Esta versão do Rooftop precisa de uma atualização.", ja: "このバージョンのRooftopはアップデートが必要です。", zh: "当前 Rooftop 版本需要更新。", zhTw: "目前的 Rooftop 版本需要更新。", ar: "يحتاج هذا الإصدار من Rooftop إلى تحديث."),
        "Session expired, please sign in again.": .init(es: "Sesión caducada, inicia sesión de nuevo.", de: "Sitzung abgelaufen, melde dich erneut an.", pt: "Sessão expirada, entre de novo.", ja: "セッションの有効期限が切れました。もう一度ログインしてください。", zh: "会话已过期，请重新登录。", zhTw: "工作階段已過期，請重新登入。", ar: "انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجددًا."),
        "Appearance & language": .init(es: "Apariencia e idioma", de: "Aussehen & Sprache", pt: "Aparência e idioma", ja: "外観と言語", zh: "外观与语言", zhTw: "外觀與語言", ar: "المظهر واللغة"),
        "Message style": .init(es: "Estilo de los mensajes", de: "Nachrichtenstil", pt: "Estilo das mensagens", ja: "メッセージのスタイル", zh: "消息样式", zhTw: "訊息樣式", ar: "نمط الرسائل"),
        "Customize my messages": .init(es: "Personalizar mis mensajes", de: "Meine Nachrichten anpassen", pt: "Personalizar minhas mensagens", ja: "自分のメッセージをカスタマイズ", zh: "自定义我的消息", zhTw: "自訂我的訊息", ar: "تخصيص رسائلي"),
        "Colors, fonts, effects, and frames": .init(es: "Colores, fuentes, efectos y marcos", de: "Farben, Schriften, Effekte und Rahmen", pt: "Cores, fontes, efeitos e molduras", ja: "色、フォント、エフェクト、フレーム", zh: "颜色、字体、特效和边框", zhTw: "顏色、字型、特效和邊框", ar: "ألوان وخطوط وتأثيرات وإطارات"),
        "Custom style active": .init(es: "Estilo personalizado activo", de: "Eigener Stil aktiv", pt: "Estilo personalizado ativo", ja: "カスタムスタイルを使用中", zh: "已启用自定义样式", zhTw: "已啟用自訂樣式", ar: "النمط المخصص مفعّل"),
        "Others' styles": .init(es: "Estilos de los demás", de: "Stile der anderen", pt: "Estilos dos outros", ja: "ほかの人のスタイル", zh: "他人的样式", zhTw: "其他人的樣式", ar: "أنماط الآخرين"),
        "Language & translation": .init(es: "Idioma y traducción", de: "Sprache & Übersetzung", pt: "Idioma e tradução", ja: "言語と翻訳", zh: "语言与翻译", zhTw: "語言與翻譯", ar: "اللغة والترجمة"),
        "App language": .init(es: "Idioma de la app", de: "Sprache der App", pt: "Idioma do app", ja: "アプリの言語", zh: "应用语言", zhTw: "應用程式語言", ar: "لغة التطبيق"),
        "Chat translation": .init(es: "Traducción del chat", de: "Chat-Übersetzung", pt: "Tradução do chat", ja: "チャット翻訳", zh: "聊天翻译", zhTw: "聊天翻譯", ar: "ترجمة الدردشة"),
        "In rooms and direct messages": .init(es: "En las salas y los mensajes directos", de: "In Räumen und Direktnachrichten", pt: "Nas salas e mensagens diretas", ja: "ルームとダイレクトメッセージで", zh: "用于房间和私信", zhTw: "用於頻道和私訊", ar: "في الغرف والرسائل المباشرة"),
        "Automatic": .init(es: "Automático", de: "Automatisch", pt: "Automático", ja: "自動", zh: "自动", zhTw: "自動", ar: "تلقائي"),
        "Auto": .init(es: "Automático", de: "Automatisch", pt: "Automático", ja: "自動", zh: "自动", zhTw: "自動", ar: "تلقائي"),
        "The app's language: {0}": .init(es: "El idioma de la app: {0}", de: "Die Sprache der App: {0}", pt: "O idioma do app: {0}", ja: "アプリの言語：{0}", zh: "应用语言：{0}", zhTw: "應用程式語言：{0}", ar: "لغة التطبيق: {0}"),
        "No language found": .init(es: "No se encontró ningún idioma", de: "Keine Sprache gefunden", pt: "Nenhum idioma encontrado", ja: "言語が見つかりません", zh: "未找到语言", zhTw: "找不到語言", ar: "لم يتم العثور على أي لغة"),
        "Translation language": .init(es: "Idioma de traducción", de: "Übersetzungssprache", pt: "Idioma de tradução", ja: "翻訳言語", zh: "翻译语言", zhTw: "翻譯語言", ar: "لغة الترجمة"),
        "Search a language…": .init(es: "Buscar un idioma…", de: "Sprache suchen…", pt: "Pesquisar um idioma…", ja: "言語を検索…", zh: "搜索语言…", zhTw: "搜尋語言…", ar: "ابحث عن لغة…"),
        "Add a server": .init(es: "Añadir un servidor", de: "Server hinzufügen", pt: "Adicionar um servidor", ja: "サーバーを追加", zh: "添加服务器", zhTw: "新增伺服器", ar: "إضافة خادم"),
        "Start a voice room": .init(es: "Iniciar una sala de voz", de: "Voice-Raum starten", pt: "Iniciar uma sala de voz", ja: "ボイスルームを始める", zh: "开启语音房间", zhTw: "開啟語音房", ar: "بدء غرفة صوتية"),
        "Private room, the link to share is copied": .init(es: "Sala privada, el enlace para compartir se copia", de: "Privater Raum, der Link zum Teilen wird kopiert", pt: "Sala privada, o link para compartilhar é copiado", ja: "非公開ルーム。共有リンクもコピーされます", zh: "私密房间，分享链接会自动复制", zhTw: "私人房間，分享連結會自動複製", ar: "غرفة خاصة، ويُنسخ رابط المشاركة"),
        "Private, invite only": .init(es: "Privado, con invitación", de: "Privat, nur mit Einladung", pt: "Privado, só com convite", ja: "非公開（招待制）", zh: "私密，仅限邀请", zhTw: "私人，僅限邀請", ar: "خاص، بدعوة فقط"),
        "Creating…": .init(es: "Creando…", de: "Erstelle…", pt: "Criando…", ja: "作成中…", zh: "正在创建…", zhTw: "建立中…", ar: "جارٍ الإنشاء…"),
        "Paste": .init(es: "Pegar", de: "Einfügen", pt: "Colar", ja: "貼り付け", zh: "粘贴", zhTw: "貼上", ar: "لصق"),
        "Discover": .init(es: "Descubrir", de: "Entdecken", pt: "Descobrir", ja: "見つける", zh: "发现", zhTw: "探索", ar: "استكشاف"),
        "Raw": .init(es: "Sin formato", de: "Quelltext", pt: "Bruto", ja: "原文", zh: "原文", zhTw: "原文", ar: "نص خام"),
        "Rendered": .init(es: "Con formato", de: "Formatiert", pt: "Formatado", ja: "プレビュー", zh: "预览", zhTw: "預覽", ar: "منسّق"),
        "Discover servers": .init(es: "Descubrir servidores", de: "Server entdecken", pt: "Descobrir servidores", ja: "サーバーを見つける", zh: "发现服务器", zhTw: "探索伺服器", ar: "استكشاف الخوادم"),
        "Browse public servers": .init(es: "Explorar servidores públicos", de: "Öffentliche Server durchsuchen", pt: "Explorar servidores públicos", ja: "公開サーバーを探す", zh: "浏览公开服务器", zhTw: "瀏覽公開伺服器", ar: "تصفح الخوادم العامة"),
        "Active": .init(es: "Activo", de: "Aktiv", pt: "Ativo", ja: "アクティブ", zh: "活跃", zhTw: "活躍", ar: "نشط"),
        "In voice": .init(es: "En voz", de: "Im Sprachchat", pt: "Em voz", ja: "ボイス中", zh: "语音中", zhTw: "語音中", ar: "في الصوت"),
        "Popular": .init(es: "Populares", de: "Beliebt", pt: "Populares", ja: "人気順", zh: "热门", zhTw: "熱門", ar: "الأكثر شعبية"),
        "Official": .init(es: "Oficial", de: "Offiziell", pt: "Oficial", ja: "公式", zh: "官方", zhTw: "官方", ar: "رسمي"),
        "public servers": .init(es: "servidores públicos", de: "öffentliche Server", pt: "servidores públicos", ja: "公開サーバー", zh: "个公开服务器", zhTw: "個公開伺服器", ar: "خوادم عامة"),
        "public server": .init(es: "servidor público", de: "öffentlicher Server", pt: "servidor público", ja: "公開サーバー", zh: "个公开服务器", zhTw: "個公開伺服器", ar: "خادم عام"),
        "All tags": .init(es: "Todas las etiquetas", de: "Alle Tags", pt: "Todas as tags", ja: "すべてのタグ", zh: "全部标签", zhTw: "全部標籤", ar: "كل الوسوم"),
        "No server currently in voice.": .init(es: "Ningún servidor en voz ahora mismo.", de: "Derzeit kein Server im Sprachchat.", pt: "Nenhum servidor em voz no momento.", ja: "現在ボイス通話中のサーバーはありません。", zh: "当前没有正在语音的服务器。", zhTw: "目前沒有正在語音的伺服器。", ar: "لا يوجد خادم في محادثة صوتية حاليًا."),
        "Clear filters": .init(es: "Limpiar filtros", de: "Filter zurücksetzen", pt: "Limpar filtros", ja: "フィルターを解除", zh: "清除筛选", zhTw: "清除篩選", ar: "مسح الفلاتر"),
        "Search servers": .init(es: "Buscar servidores", de: "Server suchen", pt: "Buscar servidores", ja: "サーバーを検索", zh: "搜索服务器", zhTw: "搜尋伺服器", ar: "ابحث عن خوادم"),
        "Show all": .init(es: "Ver todo", de: "Alle anzeigen", pt: "Ver tudo", ja: "すべて表示", zh: "显示全部", zhTw: "顯示全部", ar: "عرض الكل"),
        "Open": .init(es: "Abrir", de: "Öffnen", pt: "Abrir", ja: "開く", zh: "打开", zhTw: "開啟", ar: "فتح"),
        "No public server found.": .init(es: "No se encontró ningún servidor público.", de: "Kein öffentlicher Server gefunden.", pt: "Nenhum servidor público encontrado.", ja: "公開サーバーが見つかりません。", zh: "未找到公开服务器。", zhTw: "找不到公開伺服器。", ar: "لم يتم العثور على أي خادم عام."),
        "The list did not load.": .init(es: "La lista no se ha cargado.", de: "Die Liste wurde nicht geladen.", pt: "A lista não carregou.", ja: "リストを読み込めませんでした。", zh: "列表未能加载。", zhTw: "清單無法載入。", ar: "لم يتم تحميل القائمة."),
        "Link copied: send it to a friend to talk on the Web.": .init(es: "Enlace copiado: envíalo a un amigo para hablar desde la web.", de: "Link kopiert: Schick ihn einem Freund zum Reden im Browser.", pt: "Link copiado: envie para um amigo conversar pela web.", ja: "リンクをコピーしました。フレンドに送ればWebからそのまま通話できます。", zh: "链接已复制：发给好友，对方可直接在网页加入语音。", zhTw: "連結已複製：傳給好友，對方即可直接在網頁加入語音。", ar: "تم نسخ الرابط: أرسله لصديق ليتحدث معك مباشرة عبر الويب."),
        "Invalid invite link (e.g. rooftop.gg/i/my-server).": .init(es: "Enlace de invitación no válido (p. ej. rooftop.gg/i/mi-servidor).", de: "Ungültiger Einladungslink (z. B. rooftop.gg/i/mein-server).", pt: "Link de convite inválido (ex.: rooftop.gg/i/meu-servidor).", ja: "無効な招待リンクです（例：rooftop.gg/i/my-server）。", zh: "邀请链接无效（例如 rooftop.gg/i/my-server）。", zhTw: "邀請連結無效（例如 rooftop.gg/i/my-server）。", ar: "رابط الدعوة غير صالح (مثال: rooftop.gg/i/my-server)."),
        "Invite link or server address": .init(es: "Enlace de invitación o dirección de un servidor", de: "Einladungslink oder Serveradresse", pt: "Link de convite ou endereço de um servidor", ja: "招待リンクまたはサーバーのアドレス", zh: "邀请链接或服务器地址", zhTw: "邀請連結或伺服器位址", ar: "رابط دعوة أو عنوان خادم"),
        "No Rooftop server found at that address.": .init(es: "No se encontró ningún servidor Rooftop en esa dirección.", de: "Kein Rooftop-Server unter dieser Adresse gefunden.", pt: "Nenhum servidor Rooftop encontrado nesse endereço.", ja: "そのアドレスにRooftopサーバーが見つかりません。", zh: "在该地址未检测到 Rooftop 服务器。", zhTw: "在該位址找不到 Rooftop 伺服器。", ar: "لم يُعثر على أي خادم Rooftop على هذا العنوان."),
        "Server password": .init(es: "Contraseña del servidor", de: "Serverpasswort", pt: "Senha do servidor", ja: "サーバーのパスワード", zh: "服务器密码", zhTw: "伺服器密碼", ar: "كلمة مرور الخادم"),
        "Connect": .init(es: "Conectar", de: "Verbinden", pt: "Conectar", ja: "接続", zh: "连接", zhTw: "連線", ar: "اتصال"),
        "A password is required for this server.": .init(es: "Este servidor requiere una contraseña.", de: "Für diesen Server ist ein Passwort erforderlich.", pt: "Este servidor exige uma senha.", ja: "このサーバーにはパスワードが必要です。", zh: "此服务器需要密码。", zhTw: "此伺服器需要密碼。", ar: "يتطلب هذا الخادم كلمة مرور."),
        "Incorrect password for this server.": .init(es: "Contraseña incorrecta para este servidor.", de: "Falsches Passwort für diesen Server.", pt: "Senha incorreta para este servidor.", ja: "このサーバーのパスワードが正しくありません。", zh: "此服务器的密码不正确。", zhTw: "此伺服器的密碼不正確。", ar: "كلمة المرور غير صحيحة لهذا الخادم."),
        "Server added": .init(es: "Servidor añadido", de: "Server hinzugefügt", pt: "Servidor adicionado", ja: "サーバーを追加しました", zh: "已添加服务器", zhTw: "已新增伺服器", ar: "تمت إضافة الخادم"),
        "Remove server": .init(es: "Quitar servidor", de: "Server entfernen", pt: "Remover servidor", ja: "サーバーを削除", zh: "移除服务器", zhTw: "移除伺服器", ar: "إزالة الخادم"),
        "Server removed": .init(es: "Servidor quitado", de: "Server entfernt", pt: "Servidor removido", ja: "サーバーを削除しました", zh: "已移除服务器", zhTw: "已移除伺服器", ar: "تمت إزالة الخادم"),
        "Could not start the voice room right now.": .init(es: "No se pudo abrir la sala de voz por ahora.", de: "Der Sprachraum konnte gerade nicht gestartet werden.", pt: "Não foi possível abrir a sala de voz agora.", ja: "今はボイスルームを開始できませんでした。", zh: "暂时无法开启语音房间。", zhTw: "暫時無法開啟語音房間。", ar: "تعذّر فتح الغرفة الصوتية حالياً."),
        "That name is taken or not valid: try another.": .init(es: "Ese nombre ya está en uso o no es válido: prueba con otro.", de: "Dieser Name ist vergeben oder ungültig: probier einen anderen.", pt: "Esse nome já está em uso ou não é válido: tente outro.", ja: "その名前は使用済みか無効です：別の名前を試してください。", zh: "该名称已被占用或无效：请换一个。", zhTw: "該名稱已被使用或無效：請換一個名稱。", ar: "هذا الاسم مستخدم أو غير صالح: جرّب اسماً آخر."),
        "You reached the limit of {0} servers. Delete one of your servers to create a new one.": .init(es: "Has alcanzado el límite de {0} servidores. Elimina uno de tus servidores para crear otro.", de: "Du hast das Limit von {0} Servern erreicht. Lösch einen deiner Server, um einen neuen zu erstellen.", pt: "Você atingiu o limite de {0} servidores. Exclua um dos seus servidores para criar outro.", ja: "サーバーの上限（{0}個）に達しました。新しく作成するには、いずれかのサーバーを削除してください。", zh: "已达到 {0} 个服务器的上限。请先删除一个现有服务器再创建新服务器。", zhTw: "已達到 {0} 個伺服器的上限。請先刪除一個現有伺服器，再建立新伺服器。", ar: "بلغت الحد الأقصى البالغ {0} خوادم. احذف أحد خوادمك لإنشاء خادم جديد."),
        "No room for a new server right now.": .init(es: "Ahora mismo no hay espacio para un servidor nuevo.", de: "Gerade kein Platz für einen neuen Server.", pt: "Não há espaço para um novo servidor no momento.", ja: "現在、新しいサーバーを作成する空きがありません。", zh: "当前暂无多余空间创建新服务器。", zhTw: "目前暫無額外空間建立新伺服器。", ar: "لا توجد مساحة لخادم جديد حالياً."),
        "Slow down: try again in a moment.": .init(es: "Más despacio: inténtalo de nuevo en un momento.", de: "Langsam: versuch es gleich noch mal.", pt: "Calma: tente de novo daqui a pouco.", ja: "少し待ってから、もう一度お試しください。", zh: "操作太快了：请稍后再试。", zhTw: "操作過快：請稍後再試。", ar: "تمهّل قليلاً: حاول مجدداً بعد لحظة."),
        "Sign in to create a server.": .init(es: "Inicia sesión para crear un servidor.", de: "Melde dich an, um einen Server zu erstellen.", pt: "Entre para criar um servidor.", ja: "サーバーを作成するにはログインしてください。", zh: "登录以创建服务器。", zhTw: "登入以建立伺服器。", ar: "سجّل الدخول لإنشاء خادم."),
        "Request timed out: check if your server appears in the left sidebar.": .init(es: "Se agotó el tiempo de espera: comprueba si tu servidor aparece en la barra lateral izquierda.", de: "Zeitüberschreitung: prüf, ob dein Server in der linken Seitenleiste auftaucht.", pt: "Tempo esgotado: veja se seu servidor aparece na barra lateral esquerda.", ja: "リクエストがタイムアウトしました：左のサイドバーにサーバーが表示されているか確認してください。", zh: "请求超时：请检查左侧栏中是否已出现你的服务器。", zhTw: "請求逾時：請檢查左側欄是否已顯示你的伺服器。", ar: "انتهت مهلة الطلب: تحقّق مما إذا كان خادمك يظهر في الشريط الجانبي."),
        "Could not reach the Rooftop server right now.": .init(es: "No se pudo conectar con el servidor de Rooftop ahora mismo.", de: "Rooftop-Server gerade nicht erreichbar.", pt: "Não foi possível conectar ao servidor do Rooftop agora.", ja: "現在Rooftopサーバーに接続できません。", zh: "暂时无法连接到 Rooftop 服务器。", zhTw: "暫時無法連線至 Rooftop 伺服器。", ar: "تعذّر الوصول إلى خادم Rooftop حالياً."),
        "The server could not be created.": .init(es: "No se pudo crear el servidor.", de: "Der Server konnte nicht erstellt werden.", pt: "Não foi possível criar o servidor.", ja: "サーバーを作成できませんでした。", zh: "无法创建服务器。", zhTw: "無法建立伺服器。", ar: "تعذّر إنشاء الخادم."),
        "Server name": .init(es: "Nombre del servidor", de: "Servername", pt: "Nome do servidor", ja: "サーバー名", zh: "服务器名称", zhTw: "伺服器名稱", ar: "اسم الخادم"),
        "Retry": .init(es: "Reintentar", de: "Erneut versuchen", pt: "Tentar de novo", ja: "再試行", zh: "重试", zhTw: "重試", ar: "إعادة المحاولة"),
        "Room settings": .init(es: "Ajustes de la sala", de: "Raumeinstellungen", pt: "Configurações da sala", ja: "ルーム設定", zh: "房间设置", zhTw: "頻道設定", ar: "إعدادات الغرفة"),
        "Open to the whole server, except roles unchecked under See.": .init(es: "Abierto a todo el servidor, salvo los roles desmarcados en Ver.", de: "Offen für den ganzen Server, außer für bei Ansehen abgewählte Rollen.", pt: "Aberto para todo o servidor, exceto cargos desmarcados em Ver.", ja: "サーバー全体に公開（「閲覧」のチェックを外したロールを除く）。", zh: "对整个服务器开放，取消勾选「查看」的身份组除外。", zhTw: "對整個伺服器開放，取消勾選「檢視」的身分組除外。", ar: "مفتوح للخادم بأكمله، باستثناء الأدوار غير المحدّدة تحت «رؤية»."),
        "Private: only roles checked under See (and staff) can see this channel.": .init(es: "Privado: solo los roles marcados en Ver (y el equipo) ven este canal.", de: "Privat: Nur Rollen mit Häkchen bei Ansehen (und das Team) sehen diesen Kanal.", pt: "Privado: apenas os cargos marcados em Ver (e a equipe) veem este canal.", ja: "非公開：「閲覧」にチェックがあるロール（とスタッフ）のみこのチャンネルを表示できます。", zh: "私密：仅勾选「查看」的身份组（及管理员）可见此频道。", zhTw: "私密：僅勾選「檢視」的身分組（與管理團隊）可以看到此頻道。", ar: "خاص: فقط الأدوار المحدّدة تحت «رؤية» (والمشرفون) يمكنها رؤية هذه القناة."),
        "Who may": .init(es: "Quién puede", de: "Wer darf", pt: "Quem pode", ja: "許可する人", zh: "谁可以", zhTw: "誰可以", ar: "من يُسمح له"),
        "See": .init(es: "Ver", de: "Ansehen", pt: "Ver", ja: "閲覧", zh: "查看", zhTw: "檢視", ar: "رؤية"),
        "Speak": .init(es: "Hablar", de: "Sprechen", pt: "Falar", ja: "発言", zh: "说话", zhTw: "說話", ar: "تحدّث"),
        "Share screen": .init(es: "Compartir pantalla", de: "Bildschirm teilen", pt: "Compartilhar tela", ja: "画面共有", zh: "共享屏幕", zhTw: "分享螢幕", ar: "مشاركة الشاشة"),
        "Guests without an account": .init(es: "Invitados sin cuenta", de: "Gäste ohne Konto", pt: "Convidados sem conta", ja: "アカウントのないゲスト", zh: "无账号访客", zhTw: "未註冊帳號的訪客", ar: "ضيوف بدون حساب"),
        "Member": .init(es: "Miembro", de: "Mitglied", pt: "Membro", ja: "メンバー", zh: "成员", zhTw: "成員", ar: "عضو"),
        "Room": .init(es: "Sala", de: "Raum", pt: "Sala", ja: "ルーム", zh: "房间", zhTw: "頻道", ar: "الغرفة"),
        "Topic": .init(es: "Tema", de: "Thema", pt: "Assunto", ja: "トピック", zh: "主题", zhTw: "主題", ar: "الموضوع"),
        "My notifications": .init(es: "Mis notificaciones", de: "Meine Benachrichtigungen", pt: "Minhas notificações", ja: "自分の通知", zh: "我的通知", zhTw: "我的通知", ar: "إشعاراتي"),
        "Notify me": .init(es: "Avisarme", de: "Benachrichtigen", pt: "Avisar-me", ja: "通知する内容", zh: "通知我", zhTw: "通知我", ar: "أشعرني"),
        "All messages": .init(es: "Todos los mensajes", de: "Alle Nachrichten", pt: "Todas as mensagens", ja: "すべてのメッセージ", zh: "全部消息", zhTw: "所有訊息", ar: "جميع الرسائل"),
        "@mentions only": .init(es: "Solo @menciones", de: "Nur @Erwähnungen", pt: "Só @menções", ja: "@メンションのみ", zh: "仅 @提及", zhTw: "僅 @提及", ar: "الإشارات @ فقط"),
        "Muted": .init(es: "Silenciado", de: "Stumm", pt: "Silenciado", ja: "ミュート中", zh: "已静音", zhTw: "已靜音", ar: "مكتوم"),
        "Mute for": .init(es: "Silenciar durante", de: "Stumm für", pt: "Silenciar por", ja: "ミュートする期間", zh: "静音时长", zhTw: "靜音時間", ar: "كتم لمدة"),
        "Muted until": .init(es: "Silenciado hasta", de: "Stumm bis", pt: "Silenciado até", ja: "ミュート期限", zh: "已静音至", zhTw: "靜音至", ar: "مكتوم حتى"),
        "No": .init(es: "No", de: "Nein", pt: "Não", ja: "しない", zh: "否", zhTw: "否", ar: "لا"),
        "15 min": .init(es: "15 min", de: "15 Min.", pt: "15 min", ja: "15分", zh: "15 分钟", zhTw: "15 分鐘", ar: "15 دقيقة"),
        "1 hour": .init(es: "1 hora", de: "1 Stunde", pt: "1 hora", ja: "1時間", zh: "1 小时", zhTw: "1 小時", ar: "ساعة واحدة"),
        "8 hours": .init(es: "8 horas", de: "8 Stunden", pt: "8 horas", ja: "8時間", zh: "8 小时", zhTw: "8 小時", ar: "8 ساعات"),
        "Until tomorrow 8 AM": .init(es: "Hasta mañana a las 8:00", de: "Bis morgen 8 Uhr", pt: "Até amanhã às 8h", ja: "明日の午前8時まで", zh: "直到明天上午 8 点", zhTw: "直到明天上午 8 點", ar: "حتى الغد الساعة 8 صباحًا"),
        "Room link": .init(es: "Enlace de la sala", de: "Raumlink", pt: "Link da sala", ja: "ルームのリンク", zh: "房间链接", zhTw: "頻道連結", ar: "رابط الغرفة"),
        "Link copied": .init(es: "Enlace copiado", de: "Link kopiert", pt: "Link copiado", ja: "リンクをコピーしました", zh: "链接已复制", zhTw: "已複製連結", ar: "تم نسخ الرابط"),
        "Access": .init(es: "Acceso", de: "Zugang", pt: "Acesso", ja: "アクセス", zh: "访问权限", zhTw: "存取權限", ar: "الوصول"),
        "Who comes in": .init(es: "Quién entra", de: "Wer reinkommt", pt: "Quem entra", ja: "入室できる人", zh: "谁可以进入", zhTw: "誰可以進入", ar: "من يمكنه الدخول"),
        "The whole server": .init(es: "Todo el servidor", de: "Der ganze Server", pt: "Todo o servidor", ja: "サーバー全員", zh: "整个服务器", zhTw: "整個伺服器", ar: "الخادم كله"),
        "Chosen roles": .init(es: "Roles elegidos", de: "Ausgewählte Rollen", pt: "Cargos escolhidos", ja: "選んだロール", zh: "指定身份组", zhTw: "指定身分組", ar: "أدوار مختارة"),
        "Banned from this room": .init(es: "Baneados de esta sala", de: "Aus diesem Raum gebannt", pt: "Banidos desta sala", ja: "このルームからBANされたユーザー", zh: "已被此房间封禁", zhTw: "已被此房間封禁", ar: "المحظورون من هذه الغرفة"),
        "Nobody is banned from this room.": .init(es: "Nadie está baneado en esta sala.", de: "Niemand ist aus diesem Raum gebannt.", pt: "Ninguém está banido desta sala.", ja: "このルームでBANされている人はいません。", zh: "此房间没有被封禁的成员。", zhTw: "此房間沒有被封禁的成員。", ar: "لا يوجد محظورون في هذه الغرفة."),
        "Unban": .init(es: "Desbanear", de: "Entbannen", pt: "Desbanir", ja: "BANを解除", zh: "解除封禁", zhTw: "解除封禁", ar: "إلغاء الحظر"),
        "What is going on here?": .init(es: "¿De qué se habla aquí?", de: "Worum geht’s hier?", pt: "Qual é o papo aqui?", ja: "ここでは何について話していますか？", zh: "这里在聊什么？", zhTw: "這裡在聊什麼？", ar: "عمّ يدور الحديث هنا؟"),
        "Saved": .init(es: "Guardado", de: "Gespeichert", pt: "Salvo", ja: "保存しました", zh: "已保存", zhTw: "已儲存", ar: "تم الحفظ"),
        "Delete this room": .init(es: "Eliminar esta sala", de: "Diesen Raum löschen", pt: "Excluir esta sala", ja: "このルームを削除", zh: "删除此房间", zhTw: "刪除此頻道", ar: "حذف هذه الغرفة"),
        "Delete this room?": .init(es: "¿Eliminar esta sala?", de: "Diesen Raum löschen?", pt: "Excluir esta sala?", ja: "このルームを削除しますか？", zh: "删除此房间？", zhTw: "刪除此頻道？", ar: "حذف هذه الغرفة؟"),
        "Permanently deletes this room and its messages for everyone. This action cannot be undone.": .init(es: "Elimina para siempre esta sala y sus mensajes para todos. Esta acción no se puede deshacer.", de: "Löscht diesen Raum und seine Nachrichten endgültig für alle. Das kann nicht rückgängig gemacht werden.", pt: "Exclui para sempre esta sala e suas mensagens para todos. Esta ação não pode ser desfeita.", ja: "このルームとそのメッセージを全員から完全に削除します。この操作は取り消せません。", zh: "将为所有人永久删除此房间及其消息。此操作无法撤销。", zhTw: "將為所有人永久刪除此頻道及其訊息。此操作無法復原。", ar: "يحذف هذه الغرفة ورسائلها نهائيًا للجميع. لا يمكن التراجع عن هذا الإجراء."),
        "Room deleted": .init(es: "Sala eliminada", de: "Raum gelöscht", pt: "Sala excluída", ja: "ルームを削除しました", zh: "房间已删除", zhTw: "頻道已刪除", ar: "تم حذف الغرفة"),
        "This room no longer exists": .init(es: "Esta sala ya no existe", de: "Dieser Raum existiert nicht mehr", pt: "Esta sala não existe mais", ja: "このルームはもう存在しません", zh: "此房间已不存在", zhTw: "此房間已不存在", ar: "هذه الغرفة لم تعد موجودة"),
        "Voice, reports and webhooks are set on the web or a computer.": .init(es: "La voz, los reportes y los webhooks se configuran en la web o en el ordenador.", de: "Sprache, Meldungen und Webhooks werden im Web oder am Computer eingestellt.", pt: "Voz, denúncias e webhooks são configurados na web ou no computador.", ja: "音声、通報、Webhookはウェブ版またはパソコンで設定します。", zh: "语音、举报和 Webhook 请在网页版或电脑上设置。", zhTw: "語音、檢舉和 Webhook 請在網頁版或電腦上設定。", ar: "تُضبط الإعدادات الصوتية والبلاغات وخطافات الويب على الويب أو الحاسوب."),
        "Server settings": .init(es: "Ajustes del servidor", de: "Servereinstellungen", pt: "Configurações do servidor", ja: "サーバー設定", zh: "服务器设置", zhTw: "伺服器設定", ar: "إعدادات الخادم"),
        "General": .init(es: "General", de: "Allgemein", pt: "Geral", ja: "全般", zh: "常规", zhTw: "一般", ar: "عام"),
        "Logo": .init(es: "Logo", de: "Logo", pt: "Logo", ja: "ロゴ", zh: "徽标", zhTw: "標誌", ar: "الشعار"),
        "Change": .init(es: "Cambiar", de: "Ändern", pt: "Mudar", ja: "変更", zh: "更改", zhTw: "變更", ar: "تغيير"),
        "Name": .init(es: "Nombre", de: "Name", pt: "Nome", ja: "名前", zh: "名称", zhTw: "名稱", ar: "الاسم"),
        "Description": .init(es: "Descripción", de: "Beschreibung", pt: "Descrição", ja: "説明", zh: "描述", zhTw: "簡介", ar: "الوصف"),
        "A short line about this server…": .init(es: "Una frase sobre este servidor…", de: "Ein Satz über diesen Server …", pt: "Uma frase sobre este servidor…", ja: "このサーバーについて一言…", zh: "用一句话介绍此服务器…", zhTw: "用一句話介紹此伺服器…", ar: "جملة عن هذا الخادم…"),
        "Rules": .init(es: "Reglas", de: "Regeln", pt: "Regras", ja: "ルール", zh: "规则", zhTw: "規則", ar: "القواعد"),
        "None": .init(es: "Ninguno", de: "Keiner", pt: "Nenhum", ja: "なし", zh: "无", zhTw: "無", ar: "بلا"),
        "One rule per line": .init(es: "Una regla por línea", de: "Eine Regel pro Zeile", pt: "Uma regra por linha", ja: "1行に1つのルール", zh: "每行一条规则", zhTw: "每行一條規則", ar: "قاعدة واحدة في كل سطر"),
        "Read once on arrival, with « I've read them, let me in ». No rules, no window.": .init(es: "Se leen una vez al llegar, con « Las he leído, déjame entrar ». Sin reglas, no hay ventana.", de: "Wird einmal beim Ankommen gelesen, mit „Gelesen, lass mich rein“. Keine Regeln, kein Fenster.", pt: "Lidas uma vez na chegada, com « Já li, quero entrar ». Sem regras, sem janela.", ja: "参加時に一度だけ「読みました、入室する」と一緒に表示されます。ルールがなければウィンドウは表示されません。", zh: "成员首次进入时阅读一次并点击“我已阅读，进入房间”。若未设置规则，则不弹窗。", zhTw: "成員首次加入時閱讀一次，並點擊「我已閱讀，讓我進入」。若未設定規則，則不顯示視窗。", ar: "تُقرأ مرة واحدة عند الوصول مع خيار «قرأتها، أدخلني». بدون قواعد لن تظهر النافذة."),
        "Welcome to {0}": .init(es: "Bienvenido a {0}", de: "Willkommen auf {0}", pt: "Boas-vindas a {0}", ja: "{0}へようこそ", zh: "欢迎来到 {0}", zhTw: "歡迎來到 {0}", ar: "مرحباً بك في {0}"),
        "I've read them, let me in": .init(es: "Las he leído, quiero entrar", de: "Gelesen, lass mich rein", pt: "Já li, quero entrar", ja: "読みました、入室する", zh: "我已阅读，进入", zhTw: "我已閱讀，進入", ar: "قرأتها، أدخلني"),
        "{0} online": .init(es: "{0} en línea", de: "{0} online", pt: "{0} online", ja: "{0}人がオンライン", zh: "{0} 人在线", zhTw: "{0} 線上", ar: "{0} متصل"),
        "{0} members": .init(es: "{0} miembros", de: "{0} Mitglieder", pt: "{0} membros", ja: "メンバー{0}人", zh: "{0} 位成员", zhTw: "{0} 位成員", ar: "{0} أعضاء"),
        "Private server": .init(es: "Servidor privado", de: "Privater Server", pt: "Servidor privado", ja: "非公開サーバー", zh: "私密服务器", zhTw: "私密伺服器", ar: "خادم خاص"),
        "Invite only": .init(es: "Solo con invitación", de: "Nur auf Einladung", pt: "Só com convite", ja: "招待のみ", zh: "仅限受邀", zhTw: "僅限受邀", ar: "بدعوة فقط"),
        "Invite link": .init(es: "Enlace de invitación", de: "Einladungslink", pt: "Link de convite", ja: "招待リンク", zh: "邀请链接", zhTw: "邀請連結", ar: "رابط الدعوة"),
        "Copy": .init(es: "Copiar", de: "Kopieren", pt: "Copiar", ja: "コピー", zh: "复制", zhTw: "複製", ar: "نسخ"),
        "Reset link": .init(es: "Restablecer enlace", de: "Link zurücksetzen", pt: "Redefinir link", ja: "リンクをリセット", zh: "重置链接", zhTw: "重設連結", ar: "إعادة تعيين الرابط"),
        "Invite link reset": .init(es: "Enlace de invitación restablecido", de: "Einladungslink zurückgesetzt", pt: "Link de convite redefinido", ja: "招待リンクをリセットしました", zh: "邀请链接已重置", zhTw: "邀請連結已重設", ar: "تمت إعادة تعيين رابط الدعوة"),
        "Categories": .init(es: "Categorías", de: "Kategorien", pt: "Categorias", ja: "カテゴリー", zh: "分类", zhTw: "分類", ar: "الفئات"),
        "Create category": .init(es: "Crear categoría", de: "Kategorie erstellen", pt: "Criar categoria", ja: "カテゴリーを作成", zh: "创建分类", zhTw: "建立分類", ar: "إنشاء فئة"),
        "Rename category": .init(es: "Renombrar categoría", de: "Kategorie umbenennen", pt: "Renomear categoria", ja: "カテゴリー名を変更", zh: "重命名分类", zhTw: "重新命名分類", ar: "إعادة تسمية الفئة"),
        "Banned members": .init(es: "Miembros baneados", de: "Gebannte Mitglieder", pt: "Membros banidos", ja: "BANされたメンバー", zh: "已封禁成员", zhTw: "已停權成員", ar: "الأعضاء المحظورون"),
        "No active bans on this server.": .init(es: "No hay baneos activos en este servidor.", de: "Keine aktiven Banns auf diesem Server.", pt: "Nenhum ban ativo neste servidor.", ja: "このサーバーで有効なBANはありません。", zh: "此服务器当前没有生效的封禁记录。", zhTw: "此伺服器目前沒有生效中的停權紀錄。", ar: "لا توجد حالات حظر نشطة على هذا الخادم."),
        "Lift": .init(es: "Levantar", de: "Aufheben", pt: "Retirar", ja: "解除", zh: "解除", zhTw: "解除", ar: "رفع الحظر"),
        "Emojis and the audit log are set on the web or a computer.": .init(es: "Los emojis y el registro se ajustan en la web o en el ordenador.", de: "Emojis und Protokoll stellst du im Web oder am Computer ein.", pt: "Emojis e registro são configurados na web ou no computador.", ja: "絵文字とログはウェブ版またはパソコンで設定できます。", zh: "表情和日志请在网页版或电脑上设置。", zhTw: "表情符號和記錄請在網頁版或電腦上設定。", ar: "تُضبط الرموز التعبيرية والسجل على الويب أو الحاسوب."),
        "Delete server": .init(es: "Eliminar servidor", de: "Server löschen", pt: "Excluir servidor", ja: "サーバーを削除", zh: "删除服务器", zhTw: "刪除伺服器", ar: "حذف الخادم"),
        "Delete this server?": .init(es: "¿Eliminar este servidor?", de: "Diesen Server löschen?", pt: "Excluir este servidor?", ja: "このサーバーを削除しますか？", zh: "确定删除此服务器？", zhTw: "確定要刪除此伺服器？", ar: "حذف هذا الخادم؟"),
        "Permanently deletes this server, its channels, and its messages for everyone. This action cannot be undone.": .init(es: "Elimina para siempre este servidor, sus canales y sus mensajes para todos. Esta acción no se puede deshacer.", de: "Löscht diesen Server, seine Kanäle und seine Nachrichten endgültig für alle. Diese Aktion kann nicht rückgängig gemacht werden.", pt: "Exclui de vez este servidor, seus canais e suas mensagens para todo mundo. Esta ação não pode ser desfeita.", ja: "このサーバーとそのチャンネル、メッセージを全員分完全に削除します。この操作は取り消せません。", zh: "为所有人永久删除此服务器、其频道及所有消息。此操作不可撤销。", zhTw: "為所有人永久刪除此伺服器、其頻道及所有訊息。此操作無法復原。", ar: "يحذف هذا الخادم وقنواته ورسائله نهائيًا للجميع. لا يمكن التراجع عن هذا الإجراء."),
        "This server has been deleted.": .init(es: "Este servidor ha sido eliminado.", de: "Dieser Server wurde gelöscht.", pt: "Este servidor foi excluído.", ja: "このサーバーは削除されました。", zh: "此服务器已被删除。", zhTw: "此伺服器已被刪除。", ar: "تم حذف هذا الخادم."),
        "Server created": .init(es: "Servidor creado", de: "Server erstellt", pt: "Servidor criado", ja: "サーバーを作成しました", zh: "服务器已创建", zhTw: "伺服器已建立", ar: "تم إنشاء الخادم"),
        "Server updated": .init(es: "Servidor actualizado", de: "Server aktualisiert", pt: "Servidor atualizado", ja: "サーバーを更新しました", zh: "服务器已更新", zhTw: "伺服器已更新", ar: "تم تحديث الخادم"),
        "Change rejected by the server.": .init(es: "El servidor ha rechazado el cambio.", de: "Der Server hat die Änderung abgelehnt.", pt: "O servidor recusou a alteração.", ja: "サーバーが変更を拒否しました。", zh: "服务器拒绝了此更改。", zhTw: "伺服器拒絕了此變更。", ar: "رفض الخادم هذا التغيير."),
        "You do not have permission to edit this server.": .init(es: "No tienes permiso para editar este servidor.", de: "Du darfst diesen Server nicht bearbeiten.", pt: "Você não tem permissão para editar este servidor.", ja: "このサーバーを編集する権限がありません。", zh: "你没有权限编辑此服务器。", zhTw: "你沒有權限編輯此伺服器。", ar: "ليست لديك صلاحية لتعديل هذا الخادم."),
        "Too fast, please wait a moment.": .init(es: "Demasiado rápido, espera un momento.", de: "Zu schnell, warte einen Moment.", pt: "Rápido demais, espere um momento.", ja: "速すぎます。少し待ってください。", zh: "操作太快，请稍等片刻。", zhTw: "操作太快，請稍候片刻。", ar: "بسرعة كبيرة، انتظر لحظة."),
        "Server did not confirm the change.": .init(es: "El servidor no ha confirmado el cambio.", de: "Der Server hat die Änderung nicht bestätigt.", pt: "O servidor não confirmou a alteração.", ja: "サーバーからの応答がありません。", zh: "服务器未确认此更改。", zhTw: "伺服器未確認此變更。", ar: "لم يؤكد الخادم هذا التغيير."),
        "Could not read this image": .init(es: "No se pudo leer esta imagen", de: "Dieses Bild konnte nicht gelesen werden", pt: "Não foi possível ler esta imagem", ja: "この画像を読み込めませんでした", zh: "无法读取此图片", zhTw: "無法讀取此圖片", ar: "تعذّرت قراءة هذه الصورة"),
        "Could not send this image.": .init(es: "No se ha podido enviar esta imagen.", de: "Dieses Bild konnte nicht gesendet werden.", pt: "Não foi possível enviar esta imagem.", ja: "この画像を送信できませんでした。", zh: "无法发送此图片。", zhTw: "無法傳送此圖片。", ar: "تعذّر إرسال هذه الصورة."),
        "Devices disconnected": .init(es: "Dispositivos desconectados", de: "Geräte abgemeldet", pt: "Dispositivos desconectados", ja: "デバイスをログアウトしました", zh: "设备已退出登录", zhTw: "裝置已登出", ar: "تم تسجيل خروج الأجهزة"),
        "Account": .init(es: "Cuenta", de: "Konto", pt: "Conta", ja: "アカウント", zh: "账号", zhTw: "帳號", ar: "الحساب"),
        "Sign-in, privacy, devices": .init(es: "Inicio de sesión, privacidad, dispositivos", de: "Anmeldung, Privatsphäre, Geräte", pt: "Login, privacidade, dispositivos", ja: "ログイン、プライバシー、デバイス", zh: "登录、隐私、设备", zhTw: "登入、隱私、裝置", ar: "تسجيل الدخول والخصوصية والأجهزة"),
        "Sign-in": .init(es: "Inicio de sesión", de: "Anmeldung", pt: "Login", ja: "ログイン", zh: "登录", zhTw: "登入", ar: "تسجيل الدخول"),
        "Email": .init(es: "Correo electrónico", de: "E-Mail", pt: "E-mail", ja: "メールアドレス", zh: "邮箱", zhTw: "電子郵件", ar: "البريد الإلكتروني"),
        "@handle": .init(es: "@usuario", de: "@handle", pt: "@usuário", ja: "@ハンドル", zh: "@用户名", zhTw: "@使用者名稱", ar: "@المعرّف"),
        "Edit": .init(es: "Editar", de: "Bearbeiten", pt: "Editar", ja: "編集", zh: "编辑", zhTw: "編輯", ar: "تعديل"),
        "Privacy": .init(es: "Privacidad", de: "Privatsphäre", pt: "Privacidade", ja: "プライバシー", zh: "隐私", zhTw: "隱私", ar: "الخصوصية"),
        "Who can send you a direct message?": .init(es: "¿Quién puede enviarte un mensaje directo?", de: "Wer darf dir Direktnachrichten schicken?", pt: "Quem pode te mandar mensagem direta?", ja: "ダイレクトメッセージを送信できるのは？", zh: "谁可以给你发送私信？", zhTw: "誰可以傳送私訊給你？", ar: "من يمكنه إرسال رسالة خاصة إليك؟"),
        "Messages from non-friends arrive as message requests.": .init(es: "Los mensajes de quienes no son tus amigos llegan como solicitudes de mensaje.", de: "Nachrichten von Nicht-Freunden kommen als Nachrichtenanfragen an.", pt: "Mensagens de quem não é seu amigo chegam como pedidos de mensagem.", ja: "フレンド以外からのメッセージはメッセージリクエストとして届きます。", zh: "非好友发来的消息将作为消息请求送达。", zhTw: "非好友傳來的訊息將以訊息請求送達。", ar: "تصل رسائل غير الأصدقاء كطلبات مراسلة."),
        "Friends only": .init(es: "Solo amigos", de: "Nur Freunde", pt: "Só amigos", ja: "フレンドのみ", zh: "仅限好友", zhTw: "僅限好友", ar: "الأصدقاء فقط"),
        "Private servers": .init(es: "Servidores privados", de: "Private Server", pt: "Servidores privados", ja: "プライベートサーバー", zh: "私人服务器", zhTw: "私人伺服器", ar: "الخوادم الخاصة"),
        "All shared servers": .init(es: "Todos mis servidores", de: "Alle gemeinsamen Server", pt: "Todos os meus servidores", ja: "すべての共通サーバー", zh: "所有共同服务器", zhTw: "所有共同伺服器", ar: "جميع الخوادم المشتركة"),
        "Waiting for acceptance": .init(es: "Esperando aceptación", de: "Wartet auf Annahme", pt: "Aguardando aceitação", ja: "承認待ち", zh: "等待接受", zhTw: "等待接受", ar: "بانتظار القبول"),
        "Plain text only (no links or files)": .init(es: "Solo texto (sin enlaces ni archivos)", de: "Nur Text (ohne Links oder Dateien)", pt: "Só texto (sem links ou arquivos)", ja: "テキストのみ（リンク・ファイル不可）", zh: "仅限纯文本（不含链接或文件）", zhTw: "僅限純文字（不含連結或檔案）", ar: "نص فقط (بدون روابط أو ملفات)"),
        "Account too new (48 h)": .init(es: "Cuenta demasiado reciente (48 h)", de: "Konto zu neu (48 Std.)", pt: "Conta muito recente (48 h)", ja: "アカウント作成から48時間未満", zh: "账号注册不足 48 小时", zhTw: "帳號註冊未滿 48 小時", ar: "الحساب حديث جدًا (48 ساعة)"),
        "Everyone": .init(es: "Todos", de: "Alle", pt: "Todos", ja: "全員", zh: "所有人", zhTw: "所有人", ar: "الجميع"),
        "Blocked people": .init(es: "Personas bloqueadas", de: "Blockierte Personen", pt: "Pessoas bloqueadas", ja: "ブロックした人", zh: "已屏蔽的人", zhTw: "已封鎖的人", ar: "الأشخاص المحظورون"),
        "No one is blocked.": .init(es: "No has bloqueado a nadie.", de: "Niemand ist blockiert.", pt: "Ninguém está bloqueado.", ja: "ブロックしている人はいません。", zh: "没有屏蔽任何人。", zhTw: "沒有封鎖任何人。", ar: "لا يوجد أي شخص محظور."),
        "Devices": .init(es: "Dispositivos", de: "Geräte", pt: "Dispositivos", ja: "デバイス", zh: "设备", zhTw: "裝置", ar: "الأجهزة"),
        "Rename": .init(es: "Renombrar", de: "Umbenennen", pt: "Renomear", ja: "名前を変更", zh: "重命名", zhTw: "重新命名", ar: "إعادة التسمية"),
        "Device name": .init(es: "Nombre del dispositivo", de: "Gerätename", pt: "Nome do dispositivo", ja: "デバイス名", zh: "设备名称", zhTw: "裝置名稱", ar: "اسم الجهاز"),
        "Sign out others": .init(es: "Cerrar las demás sesiones", de: "Andere abmelden", pt: "Desconectar os outros", ja: "他のデバイスからログアウト", zh: "退出其他设备", zhTw: "登出其他裝置", ar: "تسجيل خروج الأجهزة الأخرى"),
        "App": .init(es: "Aplicación", de: "App", pt: "Aplicativo", ja: "アプリ", zh: "应用", zhTw: "應用程式", ar: "التطبيق"),
        "Community rules": .init(es: "Normas de la comunidad", de: "Community-Regeln", pt: "Regras da comunidade", ja: "コミュニティルール", zh: "社区规则", zhTw: "社群守則", ar: "قواعد المجتمع"),
        "Danger zone": .init(es: "Zona de peligro", de: "Gefahrenzone", pt: "Zona de perigo", ja: "危険な操作", zh: "危险操作", zhTw: "危險區域", ar: "منطقة الخطر"),
        "Sign out of Rooftop?": .init(es: "¿Cerrar sesión en Rooftop?", de: "Von Rooftop abmelden?", pt: "Sair do Rooftop?", ja: "Rooftopからログアウトしますか？", zh: "要退出 Rooftop 吗？", zhTw: "要登出 Rooftop 嗎？", ar: "هل تريد تسجيل الخروج من Rooftop؟"),
        "Permanently delete your account?": .init(es: "¿Eliminar tu cuenta permanentemente?", de: "Konto dauerhaft löschen?", pt: "Excluir sua conta permanentemente?", ja: "アカウントを完全に削除しますか？", zh: "永久删除你的账号？", zhTw: "確定永久刪除你的帳號？", ar: "حذف حسابك نهائياً؟"),
        "Why are you leaving?": .init(es: "¿Por qué te vas?", de: "Warum gehst du?", pt: "Por que você está saindo?", ja: "やめる理由を教えてください", zh: "你为什么要离开？", zhTw: "你為什麼要離開？", ar: "لماذا ترحل؟"),
        "Optional": .init(es: "Opcional", de: "Freiwillig", pt: "Opcional", ja: "任意", zh: "选填", zhTw: "選填", ar: "اختياري"),
        "My friends aren't here": .init(es: "Mis amigos no están aquí", de: "Meine Freunde sind nicht hier", pt: "Meus amigos não estão aqui", ja: "友だちがいない", zh: "朋友都不在这里", zhTw: "朋友都不在這裡", ar: "أصدقائي ليسوا هنا"),
        "Bugs": .init(es: "Errores", de: "Fehler", pt: "Bugs", ja: "不具合が多い", zh: "有 bug", zhTw: "有 bug", ar: "أعطال"),
        "Too complicated": .init(es: "Demasiado complicado", de: "Zu kompliziert", pt: "Complicado demais", ja: "使い方が難しい", zh: "太复杂", zhTw: "太複雜", ar: "معقد جدًا"),
        "A feature is missing": .init(es: "Falta una función", de: "Eine Funktion fehlt", pt: "Falta uma função", ja: "ほしい機能がない", zh: "缺少某个功能", zhTw: "缺少某個功能", ar: "تنقصه ميزة"),
        "I was just trying it out": .init(es: "Solo quería probar", de: "Ich wollte es nur ausprobieren", pt: "Só queria testar", ja: "試してみただけ", zh: "只是想试试", zhTw: "只是想試試", ar: "أردت التجربة فقط"),
        "Tell us in a sentence…": .init(es: "Cuéntanos en una frase…", de: "Sag es uns in einem Satz …", pt: "Conte em uma frase…", ja: "ひとことで教えてください…", zh: "用一句话告诉我们…", zhTw: "用一句話告訴我們…", ar: "أخبرنا في جملة واحدة…"),
        "If you don't answer, we'll send you one single email to ask why.": .init(es: "Si no respondes, te enviaremos un único correo para preguntarte por qué.", de: "Ohne Antwort schicken wir dir eine einzige E-Mail, um nach dem Grund zu fragen.", pt: "Se você não responder, enviaremos um único e-mail para perguntar o motivo.", ja: "回答がない場合、理由をうかがうメールを1通だけお送りします。", zh: "如果不回答，我们只会发一封邮件问问原因。", zhTw: "如果不回答，我們只會寄一封電子郵件問問原因。", ar: "إن لم تجب، فسنرسل إليك رسالة واحدة فقط نسألك فيها عن السبب."),
        "Thanks. We won't send you an email.": .init(es: "Gracias. No te enviaremos ningún correo.", de: "Danke. Wir schicken dir keine E-Mail.", pt: "Obrigado. Não enviaremos nenhum e-mail.", ja: "ありがとうございます。メールはお送りしません。", zh: "谢谢，我们不会给你发邮件。", zhTw: "謝謝，我們不會寄電子郵件給你。", ar: "شكرًا. لن نرسل إليك أي رسالة."),
        "Your account is deleted.": .init(es: "Tu cuenta se ha eliminado.", de: "Dein Konto ist gelöscht.", pt: "Sua conta foi excluída.", ja: "アカウントを削除しました。", zh: "你的账号已删除。", zhTw: "你的帳號已刪除。", ar: "تم حذف حسابك."),
        "Thanks for your answer.": .init(es: "Gracias por tu respuesta.", de: "Danke für deine Antwort.", pt: "Obrigado pela resposta.", ja: "ご回答ありがとうございました。", zh: "谢谢你的回答。", zhTw: "謝謝你的回答。", ar: "شكرًا على إجابتك."),
        "The change could not be saved.": .init(es: "No se pudo guardar el cambio.", de: "Die Änderung konnte nicht gespeichert werden.", pt: "Não foi possível salvar a alteração.", ja: "変更を保存できませんでした。", zh: "无法保存更改。", zhTw: "無法儲存變更。", ar: "تعذّر حفظ التغيير."),
        "A new device signed in to your account. If it wasn't you, check your devices.": .init(es: "Se ha conectado un nuevo dispositivo a tu cuenta. Si no has sido tú, revisa tus dispositivos.", de: "Ein neues Gerät hat sich bei deinem Konto angemeldet. Wenn du das nicht warst, überprüfe deine Geräte.", pt: "Um novo dispositivo se conectou à sua conta. Se não foi você, verifique seus dispositivos.", ja: "新しいデバイスがあなたのアカウントに接続しました。心当たりがない場合は、デバイスを確認してください。", zh: "有新设备登录了你的账号。如果不是你本人，请检查你的设备。", zhTw: "有新裝置登入了你的帳號。如果不是你本人，請檢查你的裝置。", ar: "تم تسجيل الدخول إلى حسابك من جهاز جديد. إذا لم تكن أنت، فتحقق من أجهزتك."),
        "Key Transparency alert: key log mismatch detected!": .init(es: "Alerta de Key Transparency: ¡se detectó una discrepancia en el registro de claves!", de: "Key-Transparency-Warnung: Abweichung im Schlüsselprotokoll erkannt!", pt: "Alerta de Key Transparency: inconsistência detectada no registro de chaves!", ja: "Key Transparency 警告: 鍵ログの不一致が検出されました！", zh: "Key Transparency 警报：检测到密钥日志不一致！", zhTw: "Key Transparency 警報：偵測到金鑰紀錄不一致！", ar: "تنبيه شفافية المفاتيح: تم اكتشاف عدم تطابق في سجل المفاتيح!"),
        "Encryption keys could not be verified.": .init(es: "No se han podido verificar las claves de cifrado.", de: "Die Verschlüsselungsschlüssel konnten nicht überprüft werden.", pt: "Não foi possível verificar as chaves de criptografia.", ja: "暗号化キーを検証できませんでした。", zh: "无法验证加密密钥。", zhTw: "無法驗證加密金鑰。", ar: "تعذّر التحقق من مفاتيح التشفير."),
        "Not sent": .init(es: "No enviado", de: "Nicht gesendet", pt: "Não enviado", ja: "未送信", zh: "未发送", zhTw: "未傳送", ar: "لم يُرسل"),
        "is typing…": .init(es: "está escribiendo…", de: "schreibt…", pt: "está digitando…", ja: "が入力中…", zh: "正在输入…", zhTw: "正在輸入…", ar: "يكتب الآن…"),
        "Add": .init(es: "Añadir", de: "Hinzufügen", pt: "Adicionar", ja: "追加", zh: "添加", zhTw: "新增", ar: "إضافة"),
        "Select text": .init(es: "Seleccionar texto", de: "Text auswählen", pt: "Selecionar texto", ja: "テキストを選択", zh: "选择文本", zhTw: "選取文字", ar: "تحديد النص"),
        "Personal message": .init(es: "Mensaje personal", de: "Persönliche Nachricht", pt: "Mensagem pessoal", ja: "ひとこと", zh: "个性签名", zhTw: "個人訊息", ar: "رسالة شخصية"),
        "Rotate the video": .init(es: "Girar el vídeo", de: "Video drehen", pt: "Girar o vídeo", ja: "映像を回転", zh: "旋转画面", zhTw: "旋轉畫面", ar: "تدوير الفيديو"),
        "See all": .init(es: "Ver todo", de: "Alle anzeigen", pt: "Ver tudo", ja: "すべて見る", zh: "查看全部", zhTw: "查看全部", ar: "عرض الكل"),
        "Send": .init(es: "Enviar", de: "Senden", pt: "Enviar", ja: "送信", zh: "发送", zhTw: "傳送", ar: "إرسال"),
        "Waiting": .init(es: "En espera", de: "Wartet", pt: "Aguardando", ja: "待機中", zh: "等待中", zhTw: "等待中", ar: "في الانتظار"),
        "Preparing": .init(es: "Preparando", de: "Vorbereiten", pt: "Preparando", ja: "準備中", zh: "准备中", zhTw: "準備中", ar: "جارٍ التحضير"),
        "Ready": .init(es: "Listo", de: "Bereit", pt: "Pronto", ja: "準備完了", zh: "就绪", zhTw: "就緒", ar: "جاهز"),
        "Remove": .init(es: "Quitar", de: "Entfernen", pt: "Remover", ja: "削除", zh: "移除", zhTw: "移除", ar: "إزالة"),
        "On this version of iOS, the video would cut off the call. Update iOS to watch it here.": .init(es: "En esta versión de iOS, el vídeo cortaría la llamada. Actualiza iOS para verlo aquí.", de: "In dieser iOS-Version würde das Video den Anruf unterbrechen. Aktualisiere iOS, um es hier anzusehen.", pt: "Nesta versão do iOS, o vídeo cortaria a chamada. Atualize o iOS para assistir aqui.", ja: "このバージョンのiOSでは、動画を再生すると通話が途切れます。ここで見るにはiOSをアップデートしてください。", zh: "在此 iOS 版本上，播放视频会中断通话。请更新 iOS 后在此观看。", zhTw: "在這個 iOS 版本上，播放影片會中斷通話。請更新 iOS 後在此觀看。", ar: "في إصدار iOS هذا، سيقطع الفيديو المكالمة. حدّث iOS لمشاهدته هنا."),
        "Watch": .init(es: "Ver", de: "Ansehen", pt: "Assistir", ja: "視聴", zh: "观看", zhTw: "觀看", ar: "مشاهدة"),
        "by": .init(es: "por", de: "von", pt: "por", ja: "作者：", zh: "由", zhTw: "由", ar: "بواسطة"),
        "Watch Together live": .init(es: "Ver juntos en directo", de: "Watch Together live", pt: "Assistir juntos ao vivo", ja: "Watch Together配信中", zh: "Watch Together 正在播放", zhTw: "Watch Together 播放中", ar: "المشاهدة معاً قيد التشغيل"),
        "Live": .init(es: "En directo", de: "Live", pt: "Ao vivo", ja: "LIVE", zh: "直播中", zhTw: "直播中", ar: "مباشر"),
        "Pause the video": .init(es: "Pausar el vídeo", de: "Video pausieren", pt: "Pausar o vídeo", ja: "動画を一時停止", zh: "暂停视频", zhTw: "暫停影片", ar: "إيقاف الفيديو مؤقتًا"),
        "Play the video": .init(es: "Reproducir el vídeo", de: "Video abspielen", pt: "Reproduzir o vídeo", ja: "動画を再生", zh: "播放视频", zhTw: "播放影片", ar: "تشغيل الفيديو"),
        "Skip to the next video in the queue": .init(es: "Pasar al siguiente vídeo de la cola", de: "Zum nächsten Video in der Warteschlange springen", pt: "Pular para o próximo vídeo da fila", ja: "キューの次の動画へスキップ", zh: "跳到队列中的下一个视频", zhTw: "跳至佇列中的下一部影片", ar: "الانتقال إلى الفيديو التالي في قائمة الانتظار"),
        "Skip": .init(es: "Omitir", de: "Überspringen", pt: "Pular", ja: "スキップ", zh: "跳过", zhTw: "略過", ar: "تخطي"),
        "Deafened": .init(es: "Ensordecido", de: "Ton aus", pt: "Ensurdecido", ja: "スピーカーミュート中", zh: "耳机已静音", zhTw: "已拒聽", ar: "الصوت مكتوم"),
        "Unmute the video": .init(es: "Activar el sonido del vídeo", de: "Ton des Videos einschalten", pt: "Ativar o som do vídeo", ja: "動画の音声をオンにする", zh: "打开视频声音", zhTw: "開啟影片聲音", ar: "تشغيل صوت الفيديو"),
        "Mute the video": .init(es: "Silenciar el vídeo", de: "Video stummschalten", pt: "Silenciar o vídeo", ja: "動画の音声をオフにする", zh: "关闭视频声音", zhTw: "關閉影片聲音", ar: "كتم صوت الفيديو"),
        "Re-sync VOD": .init(es: "Resincronizar VOD", de: "VOD neu synchronisieren", pt: "Ressincronizar VOD", ja: "VODを再同期", zh: "重新同步回放 (VOD)", zhTw: "重新同步 VOD", ar: "إعادة مزامنة الفيديو المسجّل"),
        "Re-sync to live": .init(es: "Volver al directo", de: "Zurück zum Live", pt: "Voltar ao ao vivo", ja: "ライブに再同期", zh: "同步至最新直播", zhTw: "重新同步至直播", ar: "العودة إلى البث المباشر"),
        "Toggle Twitch chat": .init(es: "Mostrar u ocultar el chat de Twitch", de: "Twitch-Chat ein/aus", pt: "Mostrar/ocultar chat da Twitch", ja: "Twitchチャットの表示切替", zh: "显示/隐藏 Twitch 聊天", zhTw: "顯示／隱藏 Twitch 聊天室", ar: "إظهار أو إخفاء دردشة Twitch"),
        "Open on Twitch": .init(es: "Abrir en Twitch", de: "Auf Twitch öffnen", pt: "Abrir na Twitch", ja: "Twitchで開く", zh: "在 Twitch 上打开", zhTw: "在 Twitch 上開啟", ar: "فتح على Twitch"),
        "Change video or manage queue": .init(es: "Cambiar de vídeo o gestionar la cola", de: "Video wechseln oder Queue verwalten", pt: "Trocar de vídeo ou gerenciar a fila", ja: "動画を変更またはキューを管理", zh: "切换视频或管理队列", zhTw: "切換影片或管理佇列", ar: "تغيير الفيديو أو إدارة قائمة الانتظار"),
        "Switch": .init(es: "Cambiar", de: "Wechseln", pt: "Trocar", ja: "切り替え", zh: "切换", zhTw: "切換", ar: "تبديل"),
        "Queue": .init(es: "Cola", de: "Queue", pt: "Fila", ja: "キュー", zh: "队列", zhTw: "佇列", ar: "قائمة الانتظار"),
        "Host only (tap to allow everyone)": .init(es: "Solo el anfitrión (toca para permitir a todos)", de: "Nur Host (tippen, um alle zuzulassen)", pt: "Só o anfitrião (toque para liberar a todos)", ja: "ホストのみ（タップで全員に開放）", zh: "仅房主（点按以允许所有人）", zhTw: "僅限房主（點一下以允許所有人）", ar: "المضيف فقط (اضغط للسماح للجميع)"),
        "Open to all (tap to lock to host)": .init(es: "Abierto a todos (toca para reservarlo al anfitrión)", de: "Für alle offen (tippen, um nur den Host zuzulassen)", pt: "Aberto a todos (toque para restringir ao anfitrião)", ja: "全員に開放中（タップでホストのみに制限）", zh: "对所有人开放（点按以仅限房主）", zhTw: "對所有人開放（點一下以僅限房主）", ar: "متاح للجميع (اضغط لقصره على المضيف)"),
        "Host only": .init(es: "Solo el anfitrión", de: "Nur Host", pt: "Só o anfitrião", ja: "ホストのみ", zh: "仅限房主", zhTw: "僅限房主", ar: "المضيف فقط"),
        "Hide player for me": .init(es: "Ocultar el reproductor para mí", de: "Player für mich ausblenden", pt: "Ocultar o player para mim", ja: "自分だけプレーヤーを非表示", zh: "仅对我隐藏播放器", zhTw: "僅對我隱藏播放器", ar: "إخفاء المشغّل لديّ"),
        "Stop Watch Together for everyone in the room": .init(es: "Detener Ver juntos para toda la sala", de: "Watch Together für alle im Raum stoppen", pt: "Parar o Assistir juntos para todos na sala", ja: "ルームの全員のWatch Togetherを停止", zh: "为房间内所有人停止 Watch Together", zhTw: "為房間內所有人停止 Watch Together", ar: "إيقاف المشاهدة معاً للجميع في الغرفة"),
        "Up next": .init(es: "A continuación", de: "Als Nächstes", pt: "A seguir", ja: "次に再生", zh: "接下来播放", zhTw: "接下來播放", ar: "التالي"),
        "View queue": .init(es: "Ver la cola", de: "Warteschlange anzeigen", pt: "Ver fila", ja: "キューを見る", zh: "查看队列", zhTw: "檢視佇列", ar: "عرض قائمة الانتظار"),
        "The player needs more room.": .init(es: "El reproductor necesita más espacio.", de: "Der Player braucht mehr Platz.", pt: "O player precisa de mais espaço.", ja: "プレーヤーを表示するには、もっと広いスペースが必要です。", zh: "播放器需要更大的空间。", zhTw: "播放器需要更大的空間。", ar: "يحتاج المشغّل إلى مساحة أكبر."),
        "Embedded playback disabled for this video": .init(es: "Reproducción integrada desactivada para este vídeo", de: "Eingebettete Wiedergabe für dieses Video deaktiviert", pt: "Reprodução incorporada desativada para este vídeo", ja: "この動画は埋め込み再生が無効になっています", zh: "此视频已禁用内嵌播放", zhTw: "此影片已停用內嵌播放", ar: "التشغيل المدمج معطّل لهذا الفيديو"),
        "YouTube playback interrupted": .init(es: "Reproducción de YouTube interrumpida", de: "YouTube-Wiedergabe unterbrochen", pt: "Reprodução do YouTube interrompida", ja: "YouTubeの再生が中断されました", zh: "YouTube 播放已中断", zhTw: "YouTube 播放已中斷", ar: "انقطع تشغيل YouTube"),
        "The uploader disabled playback outside YouTube for this video.": .init(es: "El autor desactivó la reproducción fuera de YouTube para este vídeo.", de: "Der Uploader hat die Wiedergabe außerhalb von YouTube für dieses Video deaktiviert.", pt: "Quem enviou desativou a reprodução fora do YouTube para este vídeo.", ja: "この動画の投稿者は、YouTube以外での再生を無効にしています。", zh: "上传者禁止在 YouTube 之外播放此视频。", zhTw: "上傳者已停用此影片在 YouTube 以外平台的播放權限。", ar: "عطّل ناشر هذا الفيديو تشغيله خارج YouTube."),
        "YouTube interrupted the stream ({0}). You can retry or open the video on YouTube.": .init(es: "YouTube interrumpió la reproducción ({0}). Puedes reintentarlo o abrir el vídeo en YouTube.", de: "YouTube hat den Stream unterbrochen ({0}). Du kannst es erneut versuchen oder das Video auf YouTube öffnen.", pt: "O YouTube interrompeu a reprodução ({0}). Você pode tentar de novo ou abrir o vídeo no YouTube.", ja: "YouTubeが配信を中断しました（{0}）。再試行するか、YouTubeで動画を開いてください。", zh: "YouTube 中断了播放流（{0}）。你可以重试，或在 YouTube 上打开该视频。", zhTw: "YouTube 中斷了串流（{0}）。你可以重試，或在 YouTube 上開啟影片。", ar: "أوقف YouTube البث ({0}). يمكنك إعادة المحاولة أو فتح الفيديو على YouTube."),
        "Open on YouTube": .init(es: "Abrir en YouTube", de: "Auf YouTube öffnen", pt: "Abrir no YouTube", ja: "YouTubeで開く", zh: "在 YouTube 上打开", zhTw: "在 YouTube 上開啟", ar: "فتح على YouTube"),
        "Audio muted (deafened).": .init(es: "Audio silenciado (ensordecido).", de: "Audio stumm (Ton aus).", pt: "Áudio mutado (ensurdecido).", ja: "音声ミュート中（スピーカーミュート）。", zh: "已关闭声音（耳机静音）。", zhTw: "音訊已靜音（拒聽模式）。", ar: "الصوت مكتوم (وضع كتم الصوت)."),
        "Clip audio muted.": .init(es: "Audio del clip silenciado.", de: "Clip-Audio stumm.", pt: "Áudio do clipe mutado.", ja: "クリップの音声をミュートしました。", zh: "片段音频已静音。", zhTw: "剪輯音訊已靜音。", ar: "صوت المقطع مكتوم."),
        "Exit fullscreen": .init(es: "Salir de pantalla completa", de: "Vollbild beenden", pt: "Sair da tela cheia", ja: "全画面表示を終了", zh: "退出全屏", zhTw: "離開全螢幕", ar: "الخروج من ملء الشاشة"),
        "Turn your phone to see the video.": .init(es: "Gira el teléfono para ver el vídeo.", de: "Dreh dein Handy, um das Video zu sehen.", pt: "Gire o celular para ver o vídeo.", ja: "動画を見るにはスマホを横向きにしてください。", zh: "将手机横过来即可观看视频。", zhTw: "將手機橫放即可觀看影片。", ar: "أدر هاتفك لمشاهدة الفيديو."),
        "Watch a Twitch live stream or YouTube video together with the official player, synced for the whole room.": .init(es: "Mira juntos un directo de Twitch o un vídeo de YouTube con el reproductor oficial, sincronizado para toda la sala.", de: "Schaut zusammen einen Twitch-Livestream oder ein YouTube-Video mit dem offiziellen Player, synchron für den ganzen Raum.", pt: "Assista juntos a uma live da Twitch ou um vídeo do YouTube com o player oficial, sincronizado para a sala toda.", ja: "公式プレーヤーでTwitchのライブ配信やYouTube動画を一緒に視聴。ルーム全体で同期されます。", zh: "使用官方播放器一起观看 Twitch 直播或 YouTube 视频，全房间实时同步。", zhTw: "透過官方播放器一起觀看 Twitch 實況或 YouTube 影片，整個房間同步播放。", ar: "شاهد بثاً مباشراً على Twitch أو فيديو على YouTube معاً عبر المشغّل الرسمي، متزامناً للغرفة بأكملها."),
        "Only the room host or a moderator can control playback.": .init(es: "Solo el anfitrión de la sala o un moderador puede controlar la reproducción.", de: "Nur der Raum-Host oder ein Moderator kann die Wiedergabe steuern.", pt: "Só o anfitrião da sala ou um moderador pode controlar a reprodução.", ja: "再生を操作できるのはルームのホストかモデレーターのみです。", zh: "仅房主或管理员可控制播放。", zhTw: "僅房主或管理員可以控制播放。", ar: "فقط مضيف الغرفة أو أحد المشرفين يمكنه التحكّم بالتشغيل."),
        "Only {0} (room host) can change or pause. Ask them to unlock it.": .init(es: "Solo {0} (anfitrión de la sala) puede cambiar o pausar. Pídele que lo desbloquee.", de: "Nur {0} (Raum-Host) kann wechseln oder pausieren. Bitte die Person, es freizugeben.", pt: "Só {0} (anfitrião da sala) pode trocar ou pausar. Peça para destravar.", ja: "変更や一時停止ができるのは{0}（ルームのホスト）のみです。ロック解除を依頼してください。", zh: "仅房主 {0} 可切换或暂停，请让对方解锁。", zhTw: "僅房主 {0} 可以切換或暫停播放。請對方解除鎖定。", ar: "وحده {0} (مضيف الغرفة) يمكنه التغيير أو الإيقاف المؤقت. اطلب منه فتح القفل."),
        "YouTube or Twitch link (live, VOD, clip)…": .init(es: "Enlace de YouTube o Twitch (directo, VOD, clip)…", de: "YouTube- oder Twitch-Link (Live, VOD, Clip)…", pt: "Link do YouTube ou Twitch (ao vivo, VOD, clipe)…", ja: "YouTubeまたはTwitchのリンク（ライブ、VOD、クリップ）…", zh: "YouTube 或 Twitch 链接（直播、回放、剪辑）…", zhTw: "YouTube 或 Twitch 連結（直播、重播、剪輯）…", ar: "رابط YouTube أو Twitch (بث مباشر، VOD، مقطع)…"),
        "Start": .init(es: "Iniciar", de: "Starten", pt: "Iniciar", ja: "開始", zh: "开始", zhTw: "開始", ar: "بدء"),
        "Play now": .init(es: "Reproducir ahora", de: "Jetzt abspielen", pt: "Tocar agora", ja: "今すぐ再生", zh: "立即播放", zhTw: "立即播放", ar: "تشغيل الآن"),
        "+ Queue": .init(es: "+ Cola", de: "+ Queue", pt: "+ Fila", ja: "+ キュー", zh: "+ 加入队列", zhTw: "+ 加入佇列", ar: "+ قائمة الانتظار"),
        "added by": .init(es: "añadido por", de: "hinzugefügt von", pt: "adicionado por", ja: "追加：", zh: "添加者：", zhTw: "新增者：", ar: "أضافه"),
        "Reconnecting, try again in a moment.": .init(es: "Reconectando, inténtalo de nuevo en un momento.", de: "Verbindung wird wiederhergestellt, versuch es gleich noch einmal.", pt: "Reconectando, tente de novo em instantes.", ja: "再接続中です。少ししてからもう一度お試しください。", zh: "正在重新连接，请稍后再试。", zhTw: "正在重新連線，請稍後再試。", ar: "جارٍ إعادة الاتصال، حاول مجددًا بعد لحظات."),
        "Invalid YouTube or Twitch link.": .init(es: "Enlace de YouTube o Twitch no válido.", de: "Ungültiger YouTube- oder Twitch-Link.", pt: "Link do YouTube ou da Twitch inválido.", ja: "無効なYouTubeまたはTwitchのリンクです。", zh: "无效的 YouTube 或 Twitch 链接。", zhTw: "無效的 YouTube 或 Twitch 連結。", ar: "رابط YouTube أو Twitch غير صالح."),
        "Up to 10 files per message": .init(es: "Hasta 10 archivos por mensaje", de: "Bis zu 10 Dateien pro Nachricht", pt: "Até 10 arquivos por mensagem", ja: "1つのメッセージに10ファイルまで", zh: "每条消息最多 10 个文件", zhTw: "每則訊息最多 10 個檔案", ar: "حتى 10 ملفات لكل رسالة"),
        "Could not read video": .init(es: "No se pudo leer el vídeo", de: "Video konnte nicht gelesen werden", pt: "Não foi possível ler o vídeo", ja: "動画を読み込めませんでした", zh: "无法读取视频", zhTw: "無法讀取影片", ar: "تعذرت قراءة الفيديو"),
        "Could not load video": .init(es: "No se pudo cargar el vídeo", de: "Video konnte nicht geladen werden", pt: "Não foi possível carregar o vídeo", ja: "動画を読み込めませんでした", zh: "无法加载视频", zhTw: "無法載入影片", ar: "تعذر تحميل الفيديو"),
        "Could not load photo": .init(es: "No se pudo cargar la foto", de: "Foto konnte nicht geladen werden", pt: "Não foi possível carregar a foto", ja: "写真を読み込めませんでした", zh: "无法加载照片", zhTw: "無法載入相片", ar: "تعذر تحميل الصورة"),
        "Tools": .init(es: "Herramientas", de: "Tools", pt: "Ferramentas", ja: "ツール", zh: "工具", zhTw: "工具", ar: "الأدوات"),
        "Chat": .init(es: "Chat", de: "Chat", pt: "Chat", ja: "チャット", zh: "聊天", zhTw: "聊天", ar: "دردشة"),
        "Settings": .init(es: "Ajustes", de: "Einstellungen", pt: "Configurações", ja: "設定", zh: "设置", zhTw: "設定", ar: "الإعدادات"),
        "Status": .init(es: "Estado", de: "Status", pt: "Status", ja: "ステータス", zh: "状态", zhTw: "狀態", ar: "الحالة"),
        "Audio & Voice": .init(es: "Audio y voz", de: "Audio & Sprache", pt: "Áudio e voz", ja: "音声・通話", zh: "音频与语音", zhTw: "音訊與語音", ar: "الصوت والمكالمات"),
        "System": .init(es: "Sistema", de: "System", pt: "Sistema", ja: "システム", zh: "跟随系统", zhTw: "跟隨系統", ar: "النظام"),
        "Draft": .init(es: "Borrador", de: "Entwurf", pt: "Rascunho", ja: "下書き", zh: "草稿", zhTw: "草稿", ar: "مسودة"),
        "More": .init(es: "Más", de: "Mehr", pt: "Mais", ja: "その他", zh: "更多", zhTw: "更多", ar: "المزيد"),
        "Translate messages": .init(es: "Traducir los mensajes", de: "Nachrichten übersetzen", pt: "Traduzir as mensagens", ja: "メッセージを翻訳", zh: "翻译消息", zhTw: "翻譯訊息", ar: "ترجمة الرسائل"),
        "Close": .init(es: "Cerrar", de: "Schließen", pt: "Fechar", ja: "閉じる", zh: "关闭", zhTw: "關閉", ar: "إغلاق"),
        "Minimize": .init(es: "Minimizar", de: "Minimieren", pt: "Minimizar", ja: "最小化", zh: "最小化", zhTw: "最小化", ar: "تصغير"),
        "Create": .init(es: "Crear", de: "Erstellen", pt: "Criar", ja: "作成", zh: "创建", zhTw: "建立", ar: "إنشاء"),
        "Search": .init(es: "Buscar", de: "Suchen", pt: "Pesquisar", ja: "検索", zh: "搜索", zhTw: "搜尋", ar: "بحث"),
        "React": .init(es: "Reaccionar", de: "Reagieren", pt: "Reagir", ja: "リアクション", zh: "添加回应", zhTw: "新增表情反應", ar: "تفاعل"),
        "Child safety": .init(es: "Seguridad infantil", de: "Kinderschutz", pt: "Segurança infantil", ja: "児童の安全", zh: "未成年人安全", zhTw: "未成年人安全", ar: "سلامة الأطفال"),
        "Harassment or hate": .init(es: "Acoso o discurso de odio", de: "Belästigung oder Hassrede", pt: "Assédio ou discurso de ódio", ja: "ハラスメント・ヘイトスピーチ", zh: "骚扰或仇恨言论", zhTw: "騷擾或仇恨言論", ar: "تحرش أو خطاب كراهية"),
        "Non-consensual sexual content": .init(es: "Contenido sexual no consentido", de: "Nicht einvernehmliche sexuelle Inhalte", pt: "Conteúdo sexual não consensual", ja: "同意のない性的コンテンツ", zh: "未经同意的色情内容", zhTw: "未經同意的色情內容", ar: "محتوى جنسي دون موافقة"),
        "Threats or violence": .init(es: "Amenazas o violencia", de: "Drohungen oder Gewalt", pt: "Ameaças ou violência", ja: "脅迫・暴力", zh: "威胁或暴力", zhTw: "威脅或暴力", ar: "تهديدات أو عنف"),
        "Spam or scam": .init(es: "Spam o estafa", de: "Spam oder Betrug", pt: "Spam ou golpe", ja: "スパム・詐欺", zh: "垃圾信息或诈骗", zhTw: "垃圾訊息或詐騙", ar: "رسائل مزعجة أو احتيال"),
        "Other issue": .init(es: "Otro problema", de: "Anderes Problem", pt: "Outro problema", ja: "その他の問題", zh: "其他问题", zhTw: "其他問題", ar: "مشكلة أخرى"),
        "Report sent, thank you.": .init(es: "Denuncia enviada, gracias.", de: "Meldung gesendet, danke.", pt: "Denúncia enviada, obrigado.", ja: "報告を送信しました。", zh: "举报已提交，谢谢。", zhTw: "已送出檢舉，感謝你的回報。", ar: "تم إرسال البلاغ، شكراً لك."),
        "Message too long (4,000 characters max).": .init(es: "Mensaje demasiado largo (máximo 4000 caracteres).", de: "Nachricht zu lang (max. 4.000 Zeichen).", pt: "Mensagem longa demais (máx. 4.000 caracteres).", ja: "メッセージが長すぎます（最大4,000文字）。", zh: "消息过长（最多 4,000 个字符）。", zhTw: "訊息過長（上限 4,000 個字元）。", ar: "الرسالة طويلة جدًا (الحد الأقصى 4,000 حرف)."),
        "Copied": .init(es: "Copiado", de: "Kopiert", pt: "Copiado", ja: "コピーしました", zh: "已复制", zhTw: "已複製", ar: "تم النسخ"),
        "Accept": .init(es: "Aceptar", de: "Annehmen", pt: "Aceitar", ja: "承認", zh: "接受", zhTw: "接受", ar: "قبول"),
        "Ignore": .init(es: "Ignorar", de: "Ignorieren", pt: "Ignorar", ja: "無視", zh: "忽略", zhTw: "忽略", ar: "تجاهل"),
        "Message requests": .init(es: "Solicitudes de mensajes", de: "Nachrichtenanfragen", pt: "Solicitações de mensagem", ja: "メッセージリクエスト", zh: "消息请求", zhTw: "訊息邀請", ar: "طلبات الرسائل"),
        "Sent requests": .init(es: "Solicitudes enviadas", de: "Gesendete Anfragen", pt: "Solicitações enviadas", ja: "送信済みリクエスト", zh: "已发送的请求", zhTw: "已送出的邀請", ar: "الطلبات المرسلة"),
        "Remove friend": .init(es: "Eliminar amigo", de: "Freund entfernen", pt: "Remover amigo", ja: "フレンドを削除", zh: "删除好友", zhTw: "移除好友", ar: "إزالة صديق"),
        "This device": .init(es: "Este dispositivo", de: "Dieses Gerät", pt: "Este dispositivo", ja: "この端末", zh: "当前设备", zhTw: "此裝置", ar: "هذا الجهاز"),
        "Disconnect": .init(es: "Desconectar", de: "Trennen", pt: "Desconectar", ja: "ログアウト", zh: "断开连接", zhTw: "中斷連線", ar: "فصل"),
        "Default to speaker in voice calls": .init(es: "Altavoz por defecto en llamadas", de: "Standardmäßig Lautsprecher nutzen", pt: "Viva-voz padrão em chamadas", ja: "通話時にデフォルトでスピーカーを使用", zh: "通话默认使用扬声器", zhTw: "語音通話預設使用擴音", ar: "مكبر الصوت افتراضياً في المكالمات"),
        "Allow my voice in recordings and clips": .init(es: "Permitir mi voz en grabaciones y clips", de: "Meine Stimme in Aufnahmen und Clips erlauben", pt: "Permitir minha voz em gravações e clipes", ja: "録音とクリップに自分の声を含める", zh: "允许在录音和片段中包含我的声音", zhTw: "允許在錄音與片段中包含我的聲音", ar: "السماح بصوتي في التسجيلات والمقاطع"),
        "When off, your voice is excluded from other members' recordings and clips.": .init(es: "Si está desactivado, tu voz queda excluida de las grabaciones y clips de otros miembros.", de: "Wenn deaktiviert, wird deine Stimme aus Aufnahmen und Clips anderer Mitglieder ausgeschlossen.", pt: "Quando desativado, sua voz é excluída das gravações e clipes de outros membros.", ja: "オフにすると、他のメンバーの録音やクリップから自分の声が除外されます。", zh: "关闭后，你的声音将不会包含在其他成员的录音和片段中。", zhTw: "關閉後，你的聲音將不會包含在其他成員的錄音與片段中。", ar: "عند إيقافها، يُستبعد صوتك من تسجيلات ومقاطع الأعضاء الآخرين."),
        "Recording": .init(es: "Grabación", de: "Aufnahme", pt: "Gravação", ja: "録音中", zh: "正在录音", zhTw: "錄音中", ar: "جارٍ التسجيل"),
        "Exclude my voice": .init(es: "Excluir mi voz", de: "Stimme ausschließen", pt: "Excluir minha voz", ja: "自分の声を除外", zh: "排除我的声音", zhTw: "排除我的聲音", ar: "استبعاد صوتي"),
        "Voice excluded": .init(es: "Voz excluida", de: "Stimme ausgeschlossen", pt: "Voz excluída", ja: "除外済み", zh: "已排除声音", zhTw: "已排除聲音", ar: "تم استبعاد الصوت"),
        "Show message previews": .init(es: "Mostrar vista previa de mensajes", de: "Nachrichtenvorschau anzeigen", pt: "Mostrar prévia das mensagens", ja: "メッセージのプレビューを表示", zh: "显示消息预览", zhTw: "顯示訊息預覽", ar: "إظهار معاينة الرسائل"),
        "Enable iOS notifications": .init(es: "Activar notificaciones iOS", de: "iOS-Benachrichtigungen aktivieren", pt: "Ativar notificações iOS", ja: "iOS 通知を有効にする", zh: "启用 iOS 通知", zhTw: "啟用 iOS 通知", ar: "تفعيل إشعارات iOS"),
        "Send test notification": .init(es: "Enviar notificación de prueba", de: "Testbenachrichtigung senden", pt: "Enviar notificação de teste", ja: "テスト通知を送信", zh: "发送测试通知", zhTw: "傳送測試通知", ar: "إرسال إشعار تجريبي"),
        "Open iOS Settings": .init(es: "Abrir Ajustes de iOS", de: "iOS-Einstellungen öffnen", pt: "Abrir Ajustes do iOS", ja: "iOS 設定を開く", zh: "打开 iOS 设置", zhTw: "開啟 iOS 設定", ar: "فتح إعدادات iOS"),
        "Text size": .init(es: "Tamaño de texto", de: "Textgröße", pt: "Tamanho do texto", ja: "文字サイズ", zh: "字体大小", zhTw: "文字大小", ar: "حجم الخط"),
        "Theme": .init(es: "Tema", de: "Design", pt: "Tema", ja: "テーマ", zh: "主题", zhTw: "主題", ar: "المظهر"),
        "Ambiances": .init(es: "Ambientes", de: "Ambiente", pt: "Ambientes", ja: "アンビエンス", zh: "氛围", zhTw: "氛圍", ar: "الأجواء"),
        "Night": .init(es: "Noche", de: "Nacht", pt: "Noite", ja: "夜", zh: "夜晚", zhTw: "夜晚", ar: "ليل"),
        "Dusk": .init(es: "Atardecer", de: "Dämmerung", pt: "Entardecer", ja: "夕暮れ", zh: "暮色", zhTw: "暮色", ar: "غسق"),
        "Rain": .init(es: "Lluvia", de: "Regen", pt: "Chuva", ja: "雨", zh: "细雨", zhTw: "細雨", ar: "مطر"),
        "Morning": .init(es: "Mañana", de: "Morgen", pt: "Manhã", ja: "朝", zh: "早晨", zhTw: "早晨", ar: "صباح"),
        "Hidden while “Reduce Transparency” is on in iPhone settings.": .init(es: "Oculto mientras «Reducir transparencia» esté activado en los ajustes del iPhone.", de: "Ausgeblendet, solange „Transparenz reduzieren“ in den iPhone-Einstellungen aktiv ist.", pt: "Oculto enquanto “Reduzir Transparência” estiver ativado nos ajustes do iPhone.", ja: "iPhoneの設定で「透明度を下げる」がオンの間は表示されません。", zh: "iPhone 设置中开启“降低透明度”时不显示。", zhTw: "iPhone 設定中開啟「減少透明度」時不會顯示。", ar: "لا تظهر ما دام «تقليل الشفافية» مفعّلًا في إعدادات iPhone."),
        "Copy invite link": .init(es: "Copiar enlace de invitación", de: "Einladungslink kopieren", pt: "Copiar link de convite", ja: "招待リンクをコピー", zh: "复制邀请链接", zhTw: "複製邀請連結", ar: "نسخ رابط الدعوة"),
        "Invite link copied": .init(es: "Enlace de invitación copiado", de: "Einladungslink kopiert", pt: "Link de convite copiado", ja: "招待リンクをコピーしました", zh: "已复制邀请链接", zhTw: "已複製邀請連結", ar: "تم نسخ رابط الدعوة"),
        "Leave server": .init(es: "Salir del servidor", de: "Server verlassen", pt: "Sair do servidor", ja: "サーバーを退出", zh: "退出服务器", zhTw: "離開伺服器", ar: "مغادرة السيرفر"),
        "You'll stop getting its notifications. You can come back anytime.": .init(es: "Dejarás de recibir sus notificaciones. Puedes volver cuando quieras.", de: "Du bekommst keine Benachrichtigungen mehr von ihm. Du kannst jederzeit zurückkommen.", pt: "Você não receberá mais as notificações dele. Pode voltar quando quiser.", ja: "このサーバーの通知は届かなくなります。いつでも戻れます。", zh: "你将不再收到它的通知。你可以随时回来。", zhTw: "你將不再收到它的通知。你可以隨時回來。", ar: "لن تصلك إشعاراته بعد الآن. يمكنك العودة متى شئت."),
        "You'll stop getting its notifications. You'll need an invite to come back.": .init(es: "Dejarás de recibir sus notificaciones. Necesitarás una invitación para volver.", de: "Du bekommst keine Benachrichtigungen mehr von ihm. Um zurückzukommen, brauchst du eine Einladung.", pt: "Você não receberá mais as notificações dele. Vai precisar de um convite para voltar.", ja: "このサーバーの通知は届かなくなります。戻るには招待が必要です。", zh: "你将不再收到它的通知。需要邀请才能回来。", zhTw: "你將不再收到它的通知。需要邀請才能回來。", ar: "لن تصلك إشعاراته بعد الآن. ستحتاج إلى دعوة للعودة."),
        "You'll lose your role.": .init(es: "Perderás tu rol.", de: "Du verlierst deine Rolle.", pt: "Você perderá seu cargo.", ja: "ロールは失われます。", zh: "你将失去你的身份组。", zhTw: "你將失去你的身分組。", ar: "ستفقد دورك."),
        "You cannot leave this server.": .init(es: "No puedes salir de este servidor.", de: "Du kannst diesen Server nicht verlassen.", pt: "Você não pode sair deste servidor.", ja: "このサーバーから退出できません。", zh: "你无法离开此服务器。", zhTw: "你無法離開此伺服器。", ar: "لا يمكنك مغادرة هذا الخادم."),
        "Could not leave this server right now.": .init(es: "No se pudo salir de este servidor ahora mismo.", de: "Server kann gerade nicht verlassen werden.", pt: "Não foi possível sair deste servidor agora.", ja: "現在このサーバーから退出できません。", zh: "暂时无法退出此服务器。", zhTw: "暫時無法離開此伺服器。", ar: "تعذّرت مغادرة هذا الخادم حالياً."),
        "Camera": .init(es: "Cámara", de: "Kamera", pt: "Câmera", ja: "カメラ", zh: "相机", zhTw: "相機", ar: "الكاميرا"),
        "Camera unavailable": .init(es: "Cámara no disponible", de: "Kamera nicht verfügbar", pt: "Câmera indisponível", ja: "カメラを利用できません", zh: "相机不可用", zhTw: "無法使用相機", ar: "الكاميرا غير متاحة"),
        "Allow camera access in Settings": .init(es: "Permite el acceso a la cámara en Ajustes", de: "Erlaube den Kamerazugriff in den Einstellungen", pt: "Permita o acesso à câmera nos Ajustes", ja: "設定でカメラへのアクセスを許可してください", zh: "请在设置中允许访问相机", zhTw: "請在設定中允許取用相機", ar: "اسمح بالوصول إلى الكاميرا في الإعدادات"),
        "File": .init(es: "Archivo", de: "Datei", pt: "Arquivo", ja: "ファイル", zh: "文件", zhTw: "檔案", ar: "ملف"),
        "Fullscreen": .init(es: "Pantalla completa", de: "Vollbild", pt: "Tela cheia", ja: "フルスクリーン", zh: "全屏", zhTw: "全螢幕", ar: "ملء الشاشة"),
        "Flip camera": .init(es: "Cambiar cámara", de: "Kamera wechseln", pt: "Alternar câmera", ja: "カメラ切替", zh: "切换摄像头", zhTw: "切換鏡頭", ar: "تبديل الكاميرا"),
        "Volume": .init(es: "Volumen", de: "Lautstärke", pt: "Volume", ja: "音量", zh: "音量", zhTw: "音量", ar: "الصوت"),
        "Avatar": .init(es: "Avatar", de: "Avatar", pt: "Avatar", ja: "アバター", zh: "头像", zhTw: "頭像", ar: "الصورة الرمزية"),
        "Upload photo": .init(es: "Subir foto", de: "Foto hochladen", pt: "Enviar foto", ja: "写真をアップロード", zh: "上传照片", zhTw: "上傳相片", ar: "رفع صورة"),
        "Tap to reveal spoiler": .init(es: "Toca para ver el spoiler", de: "Tippen zum Aufdecken", pt: "Toque para revelar spoiler", ja: "タップしてネタバレを表示", zh: "点击查看剧透", zhTw: "點一下檢視劇透內容", ar: "اضغط لإظهار المحتوى المخفي"),
        "No pinned messages yet.": .init(es: "Sin mensajes fijados.", de: "Noch keine angepinnten Nachrichten.", pt: "Nenhuma mensagem fixada.", ja: "ピン留めされたメッセージはありません。", zh: "暂无置顶消息。", zhTw: "尚未有釘選訊息。", ar: "لا توجد رسائل مثبتة بعد."),
        "No results.": .init(es: "Sin resultados.", de: "Keine Ergebnisse.", pt: "Sem resultados.", ja: "結果が見つかりません。", zh: "无结果。", zhTw: "無結果。", ar: "لا توجد نتائج."),
        "Ended": .init(es: "Finalizada", de: "Beendet", pt: "Encerrada", ja: "終了", zh: "已结束", zhTw: "已結束", ar: "انتهى"),
        "Today": .init(es: "Hoy", de: "Heute", pt: "Hoje", ja: "今日", zh: "今天", zhTw: "今天", ar: "اليوم"),
        "Yesterday": .init(es: "Ayer", de: "Gestern", pt: "Ontem", ja: "昨日", zh: "昨天", zhTw: "昨天", ar: "أمس"),
        "Connecting…": .init(es: "Conectando…", de: "Verbinden…", pt: "Conectando…", ja: "接続中…", zh: "正在连接…", zhTw: "連線中…", ar: "جارٍ الاتصال…"),
        "Post-Quantum Encryption": .init(es: "Cifrado poscuántico", de: "Post-Quanten-Verschlüsselung", pt: "Criptografia pós-quântica", ja: "耐量子暗号化", zh: "后量子加密", zhTw: "後量子加密", ar: "التشفير ما بعد الكم"),
        "E2EE Key Vault": .init(es: "Bóveda de claves E2EE", de: "E2EE-Schlüsseltresor", pt: "Cofre de chaves E2EE", ja: "E2EE キー保管庫", zh: "E2EE 密钥库", zhTw: "E2EE 金鑰庫", ar: "خزنة مفاتيح E2EE"),
        "Unlocked": .init(es: "Desbloqueada", de: "Entsperrt", pt: "Desbloqueado", ja: "ロック解除済み", zh: "已解锁", zhTw: "已解鎖", ar: "مفتوحة"),
        "Locked": .init(es: "Bloqueada", de: "Gesperrt", pt: "Bloqueado", ja: "ロック中", zh: "已锁定", zhTw: "已鎖定", ar: "مقفلة"),
        "This room is private: ask for its invite link to enter.": .init(es: "Esta sala es privada: pide su enlace de invitación para entrar.", de: "Dieser Raum ist privat: frag nach dem Einladungslink, um reinzukommen.", pt: "Esta sala é privada: peça o link de convite para entrar.", ja: "このルームは非公開です：入室するには招待リンクをリクエストしてください。", zh: "此房间为私密房间：请索取邀请链接以进入。", zhTw: "此房間為私人房間：請索取邀請連結以加入。", ar: "هذه الغرفة خاصة: اطلب رابط الدعوة للدخول."),
        "This room turns guests away.": .init(es: "Esta sala no admite invitados.", de: "Dieser Raum lässt keine Gäste rein.", pt: "Esta sala não aceita convidados.", ja: "このルームはゲストの入室を受け付けていません。", zh: "此房间不接受访客。", zhTw: "此房間不接受訪客。", ar: "هذه الغرفة لا تقبل الضيوف."),
        "This voice room is full.": .init(es: "Esta sala de voz está llena.", de: "Dieser Voice-Raum ist voll.", pt: "Esta sala de voz está cheia.", ja: "このボイスルームは満員です。", zh: "此语音房间人数已满。", zhTw: "此語音房間人數已滿。", ar: "غرفة الصوت هذه ممتلئة."),
        "This call is full.": .init(es: "Esta llamada está llena.", de: "Dieser Anruf ist voll.", pt: "Esta chamada está cheia.", ja: "この通話は満員です。", zh: "此通话人数已满。", zhTw: "此通話人數已滿。", ar: "هذه المكالمة ممتلئة."),
        "Voice calls are unavailable on this server.": .init(es: "Las llamadas de voz no están disponibles en este servidor.", de: "Voice-Anrufe sind auf diesem Server nicht verfügbar.", pt: "Chamadas de voz indisponíveis neste servidor.", ja: "このサーバーではボイス通話を利用できません。", zh: "此服务器暂不支持语音通话。", zhTw: "此伺服器暫不支援語音通話。", ar: "المكالمات الصوتية غير متاحة على هذا الخادم."),
        "Calls are temporarily unavailable.": .init(es: "Las llamadas no están disponibles temporalmente.", de: "Anrufe sind vorübergehend nicht verfügbar.", pt: "As chamadas estão temporariamente indisponíveis.", ja: "通話は一時的に利用できません。", zh: "通话功能暂时不可用。", zhTw: "通話功能暫時無法使用。", ar: "المكالمات غير متاحة مؤقتاً."),
        "Your call went on on your other device.": .init(es: "Tu llamada continúa en tu otro dispositivo.", de: "Dein Anruf lief auf deinem anderen Gerät weiter.", pt: "Sua chamada continuou no seu outro dispositivo.", ja: "通話は別のデバイスで継続しています。", zh: "你的通话已在另一台设备上继续。", zhTw: "你的通話已在另一台裝置繼續進行。", ar: "مكالمتك مستمرة على جهازك الآخر."),
        "You are banned from this room.": .init(es: "Estás baneado de esta sala.", de: "Du bist aus diesem Raum gebannt.", pt: "Você está banido desta sala.", ja: "このルームからBANされています。", zh: "你已被此房间封禁。", zhTw: "你已遭此房間封鎖。", ar: "أنت محظور من هذه الغرفة."),
        "You are no longer friends.": .init(es: "Ya no son amigos.", de: "Ihr seid keine Freunde mehr.", pt: "Vocês não são mais amigos.", ja: "フレンドではなくなりました。", zh: "你们已不再是好友。", zhTw: "你們已不再是好友。", ar: "لم تعودا صديقين."),
        "Refused: you are not allowed to do that.": .init(es: "Rechazado: no tienes permiso para hacer eso.", de: "Abgelehnt: das darfst du nicht.", pt: "Recusado: você não tem permissão para fazer isso.", ja: "拒否されました：この操作は許可されていません。", zh: "已拒绝：你没有执行此操作的权限。", zhTw: "已拒絕：你沒有執行此操作的權限。", ar: "مرفوض: لا يُسمح لك بفعل ذلك."),
        "Loading…": .init(es: "Cargando…", de: "Lädt…", pt: "Carregando…", ja: "読み込み中…", zh: "正在加载…", zhTw: "載入中…", ar: "جارٍ التحميل…"),
        "Call encryption could not start. Close and reopen Rooftop, then join the call again.": .init(es: "No se ha podido iniciar el cifrado de la llamada. Cierra Rooftop, vuelve a abrirlo y únete de nuevo a la llamada.", de: "Die Verschlüsselung des Anrufs konnte nicht gestartet werden. Schließe Rooftop, öffne es wieder und tritt dem Anruf dann erneut bei.", pt: "Não foi possível iniciar a criptografia da chamada. Feche e reabra o Rooftop e entre na chamada de novo.", ja: "通話の暗号化を開始できませんでした。Rooftopを閉じて開き直してから、もう一度通話に参加してください。", zh: "通话加密未能启动。请关闭并重新打开 Rooftop，然后重新加入通话。", zhTw: "無法啟動通話加密。請關閉並重新開啟 Rooftop，然後再次加入通話。", ar: "تعذّر بدء تشفير المكالمة. أغلق Rooftop وأعد فتحه، ثم انضم إلى المكالمة مرة أخرى."),
        "Not connected yet: your message will go as soon as you are.": .init(es: "Aún sin conexión: tu mensaje saldrá en cuanto la haya.", de: "Noch keine Verbindung: Deine Nachricht geht raus, sobald sie steht.", pt: "Ainda sem conexão: sua mensagem será enviada assim que houver.", ja: "まだ接続していません。接続するとメッセージが送信されます。", zh: "尚未连接：连接后会立即发送你的消息。", zhTw: "尚未連線：連線恢復後會立即傳送你的訊息。", ar: "لا يوجد اتصال بعد: ستُرسل رسالتك فور الاتصال."),
        "Your reply has not left yet. Open Rooftop to send it.": .init(es: "Tu respuesta aún no se ha enviado. Abre Rooftop para enviarla.", de: "Deine Antwort ist noch nicht gesendet. Öffne Rooftop, um sie zu senden.", pt: "Sua resposta ainda não foi enviada. Abra o Rooftop para enviá-la.", ja: "返信はまだ送信されていません。Rooftopを開くと送信されます。", zh: "你的回复尚未发送。打开 Rooftop 即可发送。", zhTw: "你的回覆尚未傳送。開啟 Rooftop 即可傳送。", ar: "لم يُرسل ردك بعد. افتح Rooftop لإرساله."),
        "Your reply could not be sent.": .init(es: "No se ha podido enviar tu respuesta.", de: "Deine Antwort konnte nicht gesendet werden.", pt: "Não foi possível enviar sua resposta.", ja: "返信を送信できませんでした。", zh: "你的回复未能发送。", zhTw: "無法傳送你的回覆。", ar: "تعذّر إرسال ردك."),
        "Mark as read": .init(es: "Marcar como leído", de: "Als gelesen markieren", pt: "Marcar como lido", ja: "既読にする", zh: "标为已读", zhTw: "標為已讀", ar: "تحديد كمقروء"),
        "Move up": .init(es: "Subir", de: "Nach oben", pt: "Mover para cima", ja: "上に移動", zh: "上移", zhTw: "上移", ar: "نقل لأعلى"),
        "Move down": .init(es: "Bajar", de: "Nach unten", pt: "Mover para baixo", ja: "下に移動", zh: "下移", zhTw: "下移", ar: "نقل لأسفل"),
        "Move to folder": .init(es: "Mover a una carpeta", de: "In Ordner verschieben", pt: "Mover para uma pasta", ja: "フォルダーに移動", zh: "移至文件夹", zhTw: "移至資料夾", ar: "نقل إلى مجلد"),
        "No folder": .init(es: "Sin carpeta", de: "Kein Ordner", pt: "Sem pasta", ja: "フォルダーなし", zh: "无文件夹", zhTw: "無資料夾", ar: "بدون مجلد"),
        "New folder": .init(es: "Nueva carpeta", de: "Neuer Ordner", pt: "Nova pasta", ja: "新しいフォルダー", zh: "新建文件夹", zhTw: "新增資料夾", ar: "مجلد جديد"),
        "Folder settings": .init(es: "Ajustes de la carpeta", de: "Ordnereinstellungen", pt: "Configurações da pasta", ja: "フォルダー設定", zh: "文件夹设置", zhTw: "資料夾設定", ar: "إعدادات المجلد"),
        "Folder name": .init(es: "Nombre de la carpeta", de: "Ordnername", pt: "Nome da pasta", ja: "フォルダー名", zh: "文件夹名称", zhTw: "資料夾名稱", ar: "اسم المجلد"),
        "Ungroup servers": .init(es: "Desagrupar servidores", de: "Server aus Ordner lösen", pt: "Desagrupar servidores", ja: "サーバーのグループを解除", zh: "取消服务器分组", zhTw: "取消伺服器群組", ar: "فك تجميع السيرفرات"),
        "open": .init(es: "abierta", de: "geöffnet", pt: "aberta", ja: "開いています", zh: "已展开", zhTw: "已展開", ar: "مفتوح"),
        "closed": .init(es: "cerrada", de: "geschlossen", pt: "fechada", ja: "閉じています", zh: "已收起", zhTw: "已收合", ar: "مغلق"),
        "unread": .init(es: "no leídos", de: "ungelesen", pt: "não lidas", ja: "未読", zh: "未读", zhTw: "未讀", ar: "غير مقروء"),
        "in voice": .init(es: "en voz", de: "im Voice", pt: "na voz", ja: "ボイス中", zh: "语音中", zhTw: "語音中", ar: "في الصوت"),
        "Color": .init(es: "Color", de: "Farbe", pt: "Cor", ja: "色", zh: "颜色", zhTw: "顏色", ar: "اللون"),
        "No color": .init(es: "Sin color", de: "Keine Farbe", pt: "Sem cor", ja: "色なし", zh: "无颜色", zhTw: "無顏色", ar: "بدون لون"),
        "Green": .init(es: "Verde", de: "Grün", pt: "Verde", ja: "緑", zh: "绿色", zhTw: "綠色", ar: "أخضر"),
        "Beige": .init(es: "Beige", de: "Beige", pt: "Bege", ja: "ベージュ", zh: "米色", zhTw: "米色", ar: "بيج"),
        "Blue": .init(es: "Azul", de: "Blau", pt: "Azul", ja: "青", zh: "蓝色", zhTw: "藍色", ar: "أزرق"),
        "Red": .init(es: "Rojo", de: "Rot", pt: "Vermelho", ja: "赤", zh: "红色", zhTw: "紅色", ar: "أحمر"),
        "Pink": .init(es: "Rosa", de: "Rosa", pt: "Rosa", ja: "ピンク", zh: "粉色", zhTw: "粉紅色", ar: "وردي"),
        "Amber": .init(es: "Ámbar", de: "Bernstein", pt: "Âmbar", ja: "アンバー", zh: "琥珀色", zhTw: "琥珀色", ar: "كهرماني"),
        "Jade": .init(es: "Jade", de: "Jade", pt: "Jade", ja: "翡翠", zh: "翡翠色", zhTw: "翡翠色", ar: "يشمي"),
        "Gray": .init(es: "Gris", de: "Grau", pt: "Cinza", ja: "グレー", zh: "灰色", zhTw: "灰色", ar: "رمادي"),
    ]

    // Tabs
    public var tabHome: String {
        pick(fr: "Accueil", en: "Home", es: "Inicio", de: "Start", pt: "Início", ja: "ホーム", zh: "主页", zhTw: "首頁", ar: "الرئيسية")
    }

    public var tabServers: String {
        pick(fr: "Serveurs", en: "Servers", es: "Servidores", de: "Server", pt: "Servidores", ja: "サーバー", zh: "服务器", zhTw: "伺服器", ar: "السيرفرات")
    }

    public var tabMessages: String {
        pick(fr: "Messages", en: "Messages", es: "Mensajes", de: "Nachrichten", pt: "Mensagens", ja: "メッセージ", zh: "消息", zhTw: "訊息", ar: "الرسائل")
    }

    public var tabProfile: String {
        pick(fr: "Profil", en: "Profile", es: "Perfil", de: "Profil", pt: "Perfil", ja: "プロフィール", zh: "个人资料", zhTw: "個人資料", ar: "الملف")
    }

    // Auth
    public var signInTitle: String {
        pick(fr: "Entre ton e-mail", en: "Enter your email", es: "Escribe tu correo", de: "Gib deine E-Mail ein", pt: "Digite seu e-mail", ja: "メールアドレスを入力", zh: "输入你的电子邮箱", zhTw: "輸入你的電子郵件", ar: "أدخل بريدك الإلكتروني")
    }
    public var signInSubtitle: String {
        pick(fr: "Première fois ? Le même code crée ton compte.", en: "First time? The same code makes your account.", es: "¿Primera vez? El mismo código crea tu cuenta.", de: "Zum ersten Mal hier? Derselbe Code erstellt dein Konto.", pt: "Primeira vez? O mesmo código cria sua conta.", ja: "初めてですか？同じコードでアカウントが作成されます。", zh: "初次使用？输入同一验证码即可自动创建账号。", zhTw: "第一次使用？輸入同一組驗證碼即可自動建立帳號。", ar: "أول مرة؟ الرمز نفسه ينشئ حسابك.")
    }
    public var emailPlaceholder: String {
        pick(fr: "ton@email.com", en: "you@email.com", es: "tu@correo.com", de: "du@email.de", pt: "voce@email.com", ja: "you@email.com", zh: "you@email.com", zhTw: "you@email.com", ar: "you@email.com")
    }
    public var sendCode: String {
        pick(fr: "Continuer", en: "Continue", es: "Continuar", de: "Weiter", pt: "Continuar", ja: "続ける", zh: "继续", zhTw: "繼續", ar: "متابعة")
    }
    public var rememberEmail: String {
        pick(fr: "Mémoriser mon e-mail sur cet iPhone", en: "Remember my email on this iPhone", es: "Recordar mi correo en este iPhone", de: "E-Mail auf diesem iPhone merken", pt: "Lembrar meu e-mail neste iPhone", ja: "この iPhone にメールアドレスを保存", zh: "在此 iPhone 上记住我的邮箱", zhTw: "在此 iPhone 上記住我的電子郵件", ar: "تذكّر بريدي على هذا الآيفون")
    }
    public var enterCodeTitle: String {
        pick(fr: "Vérifie ta boîte mail", en: "Check your inbox", es: "Revisa tu bandeja de entrada", de: "Schau in dein Postfach", pt: "Confira sua caixa de entrada", ja: "受信トレイを確認してください", zh: "请查收邮箱", zhTw: "請查收你的信箱", ar: "تحقّق من بريدك الوارد")
    }
    public var resendCode: String {
        pick(fr: "Renvoyer le code", en: "Resend code", es: "Reenviar código", de: "Code erneut senden", pt: "Reenviar código", ja: "コードを再送", zh: "重新发送", zhTw: "重新寄送驗證碼", ar: "إعادة إرسال الرمز")
    }
    public var changeEmail: String {
        pick(fr: "Changer d'adresse", en: "Change email", es: "Cambiar correo", de: "E-Mail ändern", pt: "Alterar e-mail", ja: "メールアドレスを変更", zh: "更换邮箱", zhTw: "更換信箱", ar: "تغيير البريد")
    }
    public var choosePseudoTitle: String {
        pick(fr: "Choisis ton pseudo", en: "Pick your username", es: "Elige tu nombre de usuario", de: "Wähle deinen Benutzernamen", pt: "Escolha seu nome de usuário", ja: "ユーザー名を選択", zh: "选择你的用户名", zhTw: "選擇你的使用者名稱", ar: "اختر اسم المستخدم")
    }
    public var continueLabel: String {
        pick(fr: "Continuer", en: "Continue", es: "Continuar", de: "Weiter", pt: "Continuar", ja: "続ける", zh: "继续", zhTw: "繼續", ar: "متابعة")
    }

    // Home
    public var liveNow: String {
        pick(fr: "En vocal", en: "In voice", es: "En voz", de: "Im Voice", pt: "Na voz", ja: "ボイス中", zh: "语音中", zhTw: "語音中", ar: "مباشر في الصوت")
    }
    public var catchUp: String {
        pick(fr: "Rattrapage", en: "Catch-up", es: "Resumen", de: "Zusammenfassung", pt: "Resumo", ja: "キャッチアップ", zh: "消息回顾", zhTw: "動態回顧", ar: "المستجدات")
    }
    public var noOnlineFriends: String {
        pick(fr: "Aucun ami en ligne pour l'instant", en: "No friends online right now", es: "Ningún amigo en línea por ahora", de: "Gerade sind keine Freunde online", pt: "Nenhum amigo online agora", ja: "オンラインのフレンドはいません", zh: "暂时没有在线好友", zhTw: "目前沒有線上好友", ar: "لا يوجد أصدقاء متصلون الآن")
    }
    public var onlineFriends: String {
        pick(fr: "Amis en ligne", en: "Online friends", es: "Amigos en línea", de: "Freunde online", pt: "Amigos online", ja: "オンラインのフレンド", zh: "在线好友", zhTw: "線上好友", ar: "الأصدقاء المتصلون")
    }
    public var allCaughtUp: String {
        pick(fr: "Tout est lu.", en: "All caught up.", es: "Todo al día.", de: "Alles erledigt.", pt: "Tudo em dia.", ja: "すべて確認済みです。", zh: "没有未读消息。", zhTw: "已全數閱讀。", ar: "لا توجد رسائل جديدة.")
    }
    public var join: String {
        pick(fr: "Rejoindre", en: "Join", es: "Unirse", de: "Beitreten", pt: "Entrar", ja: "参加", zh: "加入", zhTw: "加入", ar: "انضمام")
    }
    public var returnToCall: String {
        pick(fr: "Revenir", en: "Return", es: "Volver", de: "Zurück", pt: "Voltar", ja: "戻る", zh: "返回", zhTw: "返回", ar: "العودة")
    }
    public func moreAuthors(_ n: Int) -> String {
        pick(
            fr: n == 1 ? "+1 autre" : "+\(n) autres",
            en: n == 1 ? "+1 other" : "+\(n) others",
            es: "+\(n) más",
            de: "+\(n) weitere",
            pt: n == 1 ? "+1 outro" : "+\(n) outros",
            ja: "他\(n)人",
            zh: "另有\(n)人",
            zhTw: "另有\(n)人",
            ar: "+\(n) آخرين"
        )
    }
    public var filterAll: String {
        pick(fr: "Tous", en: "All", es: "Todos", de: "Alle", pt: "Todos", ja: "すべて", zh: "全部", zhTw: "全部", ar: "الكل")
    }
    public var filterUnread: String {
        pick(fr: "Non lus", en: "Unread", es: "No leídos", de: "Ungelesen", pt: "Não lidas", ja: "未読", zh: "未读", zhTw: "未讀", ar: "غير مقروء")
    }
    public var showAll: String {
        pick(fr: "Tout voir", en: "Show all", es: "Ver todo", de: "Alle anzeigen", pt: "Ver tudo", ja: "すべて表示", zh: "查看全部", zhTw: "查看全部", ar: "عرض الكل")
    }
    public var catchupLoadFailed: String {
        pick(fr: "Impossible de charger le rattrapage.", en: "Could not load catch-up.", es: "No se pudo cargar el resumen.", de: "Zusammenfassung konnte nicht geladen werden.", pt: "Não foi possível carregar o resumo.", ja: "キャッチアップを読み込めませんでした。", zh: "无法加载消息回顾。", zhTw: "無法載入動態回顧。", ar: "تعذر تحميل المستجدات.")
    }
    public var noServerActivity: String {
        pick(fr: "Aucune activité récente sur ce serveur.", en: "No recent activity on this server.", es: "Sin actividad reciente en este servidor.", de: "Keine aktuelle Aktivität auf diesem Server.", pt: "Sem atividade recente neste servidor.", ja: "このサーバーに最近のアクティビティはありません。", zh: "此服务器暂无近期动态。", zhTw: "此伺服器暫無近期動態。", ar: "لا يوجد نشاط حديث على هذا الخادم.")
    }
    public var filterServers: String {
        pick(fr: "Filtrer", en: "Filter", es: "Filtrar", de: "Filtern", pt: "Filtrar", ja: "フィルター", zh: "筛选", zhTw: "篩選", ar: "تصفية")
    }
    public func hiddenServersBadge(_ n: Int) -> String {
        pick(fr: "Masqués (\(n))", en: "Hidden (\(n))", es: "Ocultos (\(n))", de: "Ausgeblendet (\(n))", pt: "Ocultos (\(n))", ja: "非表示（\(n)）", zh: "已隐藏（\(n)）", zhTw: "已隱藏（\(n)）", ar: "مخفية (\(n))")
    }
    public var serversShownInAll: String {
        pick(fr: "Serveurs affichés dans « Tous »", en: "Servers shown in \"All\"", es: "Servidores mostrados en «Todos»", de: "In „Alle“ angezeigte Server", pt: "Servidores exibidos em \"Todos\"", ja: "「すべて」に表示するサーバー", zh: "在“全部”中显示的服务器", zhTw: "在「全部」中顯示的伺服器", ar: "الخوادم المعروضة في «الكل»")
    }
    public var someServersHiddenFromAll: String {
        pick(fr: "Certains serveurs sont masqués dans « Tous ».", en: "Some servers are hidden from \"All\".", es: "Algunos servidores están ocultos en «Todos».", de: "Einige Server sind in „Alle“ ausgeblendet.", pt: "Alguns servidores estão ocultos em \"Todos\".", ja: "一部のサーバーが「すべて」から非表示になっています。", zh: "部分服务器已在“全部”中隐藏。", zhTw: "部分伺服器已在「全部」中隱藏。", ar: "بعض الخوادم مخفية من «الكل».")
    }
    public var showAllServers: String {
        pick(fr: "Afficher tous les serveurs", en: "Show all servers", es: "Mostrar todos los servidores", de: "Alle Server anzeigen", pt: "Mostrar todos os servidores", ja: "すべてのサーバーを表示", zh: "显示全部服务器", zhTw: "顯示所有伺服器", ar: "إظهار جميع الخوادم")
    }
    public var hideFromAll: String {
        pick(fr: "Masquer de « Tous »", en: "Hide from \"All\"", es: "Ocultar de «Todos»", de: "Aus „Alle“ ausblenden", pt: "Ocultar de \"Todos\"", ja: "「すべて」から非表示", zh: "从“全部”中隐藏", zhTw: "從「全部」中隱藏", ar: "إخفاء من «الكل»")
    }
    public var showInAll: String {
        pick(fr: "Afficher dans « Tous »", en: "Show in \"All\"", es: "Mostrar en «Todos»", de: "In „Alle“ anzeigen", pt: "Mostrar em \"Todos\"", ja: "「すべて」に表示", zh: "在“全部”中显示", zhTw: "在「全部」中顯示", ar: "إظهار في «الكل»")
    }
    public func catchupMediaLabel(_ kind: String?) -> String? {
        switch kind {
        case "image": return pick(fr: "Photo", en: "Photo", es: "Foto", de: "Foto", pt: "Foto", ja: "写真", zh: "图片", zhTw: "圖片", ar: "صورة")
        case "video": return pick(fr: "Vidéo", en: "Video", es: "Vídeo", de: "Video", pt: "Vídeo", ja: "動画", zh: "视频", zhTw: "影片", ar: "فيديو")
        case "audio": return pick(fr: "Vocal", en: "Voice note", es: "Nota de voz", de: "Sprachnachricht", pt: "Áudio", ja: "ボイスメッセージ", zh: "语音消息", zhTw: "語音訊息", ar: "رسالة صوتية")
        case "file": return pick(fr: "Fichier", en: "File", es: "Archivo", de: "Datei", pt: "Arquivo", ja: "ファイル", zh: "文件", zhTw: "檔案", ar: "ملف")
        case "poll": return pick(fr: "Sondage", en: "Poll", es: "Encuesta", de: "Umfrage", pt: "Enquete", ja: "投票", zh: "投票", zhTw: "投票", ar: "استطلاع")
        default: return nil
        }
    }

    // Servers & Chat
    public var textChannels: String {
        pick(fr: "Salons texte", en: "Text channels", es: "Canales de texto", de: "Textkanäle", pt: "Canais de texto", ja: "テキストチャンネル", zh: "文字频道", zhTw: "文字頻道", ar: "قنوات نصية")
    }
    public var voiceChannels: String {
        pick(fr: "Salons vocaux", en: "Voice channels", es: "Canales de voz", de: "Sprachkanäle", pt: "Canais de voz", ja: "ボイスチャンネル", zh: "语音频道", zhTw: "語音頻道", ar: "قنوات صوتية")
    }
    public var messagePlaceholder: String {
        pick(fr: "Écrire un message…", en: "Write a message…", es: "Escribe un mensaje…", de: "Nachricht schreiben…", pt: "Escreva uma mensagem…", ja: "メッセージを入力…", zh: "输入消息…", zhTw: "輸入訊息…", ar: "اكتب رسالة…")
    }
    public var reply: String {
        pick(fr: "Répondre", en: "Reply", es: "Responder", de: "Antworten", pt: "Responder", ja: "返信", zh: "回复", zhTw: "回覆", ar: "رد")
    }
    public var edit: String {
        pick(fr: "Modifier", en: "Edit", es: "Editar", de: "Bearbeiten", pt: "Editar", ja: "編集", zh: "编辑", zhTw: "編輯", ar: "تعديل")
    }
    public var delete: String {
        pick(fr: "Supprimer", en: "Delete", es: "Eliminar", de: "Löschen", pt: "Excluir", ja: "削除", zh: "删除", zhTw: "刪除", ar: "حذف")
    }
    public var copyText: String {
        pick(fr: "Copier", en: "Copy", es: "Copiar", de: "Kopieren", pt: "Copiar", ja: "コピー", zh: "复制", zhTw: "複製", ar: "نسخ")
    }
    public var translate: String {
        pick(fr: "Traduire", en: "Translate", es: "Traducir", de: "Übersetzen", pt: "Traduzir", ja: "翻訳", zh: "翻译", zhTw: "翻譯", ar: "ترجمة")
    }
    public var showOriginal: String {
        pick(fr: "Voir l'original", en: "Show original", es: "Ver original", de: "Original anzeigen", pt: "Ver original", ja: "原文を表示", zh: "查看原文", zhTw: "顯示原文", ar: "عرض الأصل")
    }
    public var pin: String {
        pick(fr: "Épingler", en: "Pin", es: "Fijar", de: "Anpinnen", pt: "Fixar", ja: "ピン留め", zh: "置顶", zhTw: "釘選", ar: "تثبيت")
    }
    public var unpin: String {
        pick(fr: "Désépingler", en: "Unpin", es: "Desfijar", de: "Lösen", pt: "Desafixar", ja: "ピン留め解除", zh: "取消置顶", zhTw: "取消釘選", ar: "إلغاء التثبيت")
    }
    public var report: String {
        pick(fr: "Signaler", en: "Report", es: "Reportar", de: "Melden", pt: "Denunciar", ja: "報告", zh: "举报", zhTw: "檢舉", ar: "إبلاغ")
    }
    public var block: String {
        pick(fr: "Bloquer", en: "Block", es: "Bloquear", de: "Blockieren", pt: "Bloquear", ja: "ブロック", zh: "拉黑", zhTw: "封鎖", ar: "حظر")
    }
    public var unblock: String {
        pick(fr: "Débloquer", en: "Unblock", es: "Desbloquear", de: "Entsperren", pt: "Desbloquear", ja: "ブロック解除", zh: "取消拉黑", zhTw: "解除封鎖", ar: "إلغاء الحظر")
    }
    public var editedTag: String {
        pick(fr: "(modifié)", en: "(edited)", es: "(editado)", de: "(bearbeitet)", pt: "(editado)", ja: "(編集済み)", zh: "(已编辑)", zhTw: "(已編輯)", ar: "(معدّل)")
    }
    public var moreReactions: String {
        pick(fr: "Plus de réactions", en: "More reactions", es: "Más reacciones", de: "Mehr Reaktionen", pt: "Mais reações", ja: "他のリアクション", zh: "更多回应", zhTw: "更多表情反應", ar: "المزيد من التفاعلات")
    }
    public var deployFailed: String {
        pick(fr: "Échec", en: "Failed", es: "Error", de: "Fehlgeschlagen", pt: "Falhou", ja: "失敗", zh: "失败", zhTw: "失敗", ar: "فشل")
    }
    public var deployLive: String {
        pick(fr: "En ligne", en: "Live", es: "En línea", de: "Online", pt: "No ar", ja: "公開中", zh: "已上线", zhTw: "已上線", ar: "مباشر")
    }
    public var deployCancelled: String {
        pick(fr: "Annulé", en: "Cancelled", es: "Cancelado", de: "Abgebrochen", pt: "Cancelado", ja: "キャンセル", zh: "已取消", zhTw: "已取消", ar: "أُلغي")
    }
    public var deployRunning: String {
        pick(fr: "En cours", en: "Running", es: "En curso", de: "Läuft", pt: "Em andamento", ja: "実行中", zh: "运行中", zhTw: "執行中", ar: "قيد التشغيل")
    }
    public var deployStepSkipped: String {
        pick(fr: "ignoré", en: "skipped", es: "omitido", de: "übersprungen", pt: "ignorado", ja: "スキップ", zh: "已跳过", zhTw: "已略過", ar: "تم التخطي")
    }
    public var deployStepRunning: String {
        pick(fr: "en cours", en: "running", es: "en curso", de: "läuft", pt: "em andamento", ja: "実行中", zh: "运行中", zhTw: "執行中", ar: "قيد التشغيل")
    }
    public var reactionsTitle: String {
        pick(fr: "Réactions", en: "Reactions", es: "Reacciones", de: "Reaktionen", pt: "Reações", ja: "リアクション", zh: "表情回应", zhTw: "表情反應", ar: "التفاعلات")
    }
    public var searchEmojisPlaceholder: String {
        pick(fr: "Rechercher un emoji…", en: "Search emojis…", es: "Buscar emojis…", de: "Emojis suchen…", pt: "Buscar emojis…", ja: "絵文字を検索…", zh: "搜索表情…", zhTw: "搜尋表情符號…", ar: "ابحث عن رمز تعبيري…")
    }
    public var recentEmojis: String {
        pick(fr: "Récents", en: "Recent", es: "Recientes", de: "Zuletzt verwendet", pt: "Recentes", ja: "最近使ったもの", zh: "最近使用", zhTw: "最近使用", ar: "الأخيرة")
    }
    public var serverEmojis: String {
        pick(fr: "Emojis du serveur", en: "Server emojis", es: "Emojis del servidor", de: "Server-Emojis", pt: "Emojis do servidor", ja: "サーバーの絵文字", zh: "服务器表情", zhTw: "伺服器表情符號", ar: "رموز الخادم")
    }
    public var noEmojisFound: String {
        pick(fr: "Aucun emoji trouvé.", en: "No emojis found.", es: "No se encontraron emojis.", de: "Keine Emojis gefunden.", pt: "Nenhum emoji encontrado.", ja: "絵文字が見つかりません。", zh: "未找到表情。", zhTw: "找不到表情符號。", ar: "لم يتم العثور على رموز تعبيرية.")
    }
    public var loadOlder: String {
        pick(fr: "Messages plus anciens", en: "Load older messages", es: "Cargar mensajes anteriores", de: "Ältere Nachrichten laden", pt: "Carregar mensagens antigas", ja: "以前のメッセージを読み込む", zh: "加载更早的消息", zhTw: "載入較早的訊息", ar: "تحميل رسائل أقدم")
    }
    public var noMessagesYet: String {
        pick(fr: "Aucun message ici pour l'instant.", en: "No messages here yet.", es: "Aún no hay mensajes aquí.", de: "Noch keine Nachrichten hier.", pt: "Nenhuma mensagem aqui ainda.", ja: "まだメッセージはありません。", zh: "这里还没有消息。", zhTw: "這裡還沒有訊息。", ar: "لا توجد رسائل هنا بعد.")
    }
    public var searchPlaceholder: String {
        pick(fr: "Rechercher…", en: "Search…", es: "Buscar…", de: "Suchen…", pt: "Pesquisar…", ja: "検索…", zh: "搜索…", zhTw: "搜尋…", ar: "بحث…")
    }
    public var pinnedMessages: String {
        pick(fr: "Messages épinglés", en: "Pinned messages", es: "Mensajes fijados", de: "Angepinnte Nachrichten", pt: "Mensagens fixadas", ja: "ピン留めメッセージ", zh: "置顶消息", zhTw: "已釘選訊息", ar: "الرسائل المثبتة")
    }
    public var members: String {
        pick(fr: "Membres", en: "Members", es: "Miembros", de: "Mitglieder", pt: "Membros", ja: "メンバー", zh: "成员", zhTw: "成員", ar: "الأعضاء")
    }
    public var createServer: String {
        pick(fr: "Créer un serveur", en: "Create a server", es: "Crear un servidor", de: "Server erstellen", pt: "Criar um servidor", ja: "サーバーを作成", zh: "创建服务器", zhTw: "建立伺服器", ar: "إنشاء سيرفر")
    }
    public var markAllRead: String {
        pick(fr: "Tout marquer comme lu", en: "Mark all as read", es: "Marcar todo como leído", de: "Alles als gelesen markieren", pt: "Marcar tudo como lido", ja: "すべて既読にする", zh: "全部标为已读", zhTw: "全部標為已讀", ar: "تحديد الكل كمقروء")
    }

    // Folders of servers
    public func folderNamed(_ title: String) -> String {
        pick(fr: "Dossier \(title)", en: "Folder \(title)", es: "Carpeta \(title)", de: "Ordner \(title)", pt: "Pasta \(title)", ja: "フォルダー \(title)", zh: "文件夹 \(title)", zhTw: "資料夾 \(title)", ar: "المجلد \(title)")
    }
    public func mentionCount(_ n: Int) -> String {
        if n == 1 {
            return pick(fr: "1 mention", en: "1 mention", es: "1 mención", de: "1 Erwähnung", pt: "1 menção", ja: "メンション1件", zh: "1 条提及", zhTw: "1 則提及", ar: "إشارة واحدة")
        }
        return pick(fr: "\(n) mentions", en: "\(n) mentions", es: "\(n) menciones", de: "\(n) Erwähnungen", pt: "\(n) menções", ja: "メンション\(n)件", zh: "\(n) 条提及", zhTw: "\(n) 則提及", ar: "عدد الإشارات: \(n)")
    }

    // Messages / Friends
    public var friends: String {
        pick(fr: "Amis", en: "Friends", es: "Amigos", de: "Freunde", pt: "Amigos", ja: "フレンド", zh: "好友", zhTw: "好友", ar: "الأصدقاء")
    }
    public var groups: String {
        pick(fr: "Groupes", en: "Groups", es: "Grupos", de: "Gruppen", pt: "Grupos", ja: "グループ", zh: "群组", zhTw: "群組", ar: "المجموعات")
    }
    public var requests: String {
        pick(fr: "Demandes d'amis", en: "Friend requests", es: "Solicitudes de amistad", de: "Freundschaftsanfragen", pt: "Pedidos de amizade", ja: "フレンド申請", zh: "好友申请", zhTw: "好友邀請", ar: "طلبات الصداقة")
    }
    public var addFriend: String {
        pick(fr: "Ajouter un ami", en: "Add friend", es: "Añadir amigo", de: "Freund hinzufügen", pt: "Adicionar amigo", ja: "フレンドを追加", zh: "添加好友", zhTw: "新增好友", ar: "إضافة صديق")
    }
    public var createGroup: String {
        pick(fr: "Nouveau groupe", en: "New group", es: "Nuevo grupo", de: "Neue Gruppe", pt: "Novo grupo", ja: "新しいグループ", zh: "新建群组", zhTw: "建立群組", ar: "مجموعة جديدة")
    }
    public var online: String {
        pick(fr: "En ligne", en: "Online", es: "En línea", de: "Online", pt: "Online", ja: "オンライン", zh: "在线", zhTw: "線上", ar: "متصل")
    }
    public var away: String {
        pick(fr: "Absent", en: "Away", es: "Ausente", de: "Abwesend", pt: "Ausente", ja: "退席中", zh: "离开", zhTw: "離開", ar: "غائب")
    }
    /// The word of the dot of a person: both come from the same `status` (`Person.effectiveStatus`).
    func word(of status: String) -> String {
        switch status {
        case "online": return online
        case "away": return away
        case "busy": return busy
        default: return offline
        }
    }

    public var busy: String {
        pick(fr: "Occupé", en: "Busy", es: "Ocupado", de: "Beschäftigt", pt: "Ocupado", ja: "取り込み中", zh: "忙碌", zhTw: "忙碌", ar: "مشغول")
    }
    public var invisible: String {
        pick(fr: "Invisible", en: "Invisible", es: "Invisible", de: "Unsichtbar", pt: "Invisível", ja: "オフライン表示", zh: "隐身", zhTw: "隱身", ar: "مخفي")
    }
    public var offline: String {
        pick(fr: "Hors ligne", en: "Offline", es: "Desconectado", de: "Offline", pt: "Offline", ja: "オフライン", zh: "离线", zhTw: "離線", ar: "غير متصل")
    }

    // Voice
    public var voiceConnecting: String {
        pick(fr: "Connexion au vocal…", en: "Connecting to voice…", es: "Conectando a voz…", de: "Verbinde mit Sprache…", pt: "Conectando à voz…", ja: "ボイスに接続中…", zh: "正在连接语音…", zhTw: "正在連線語音…", ar: "جارٍ الاتصال بالصوت…")
    }
    public var mute: String {
        pick(fr: "Couper le micro", en: "Mute", es: "Silenciar", de: "Stummschalten", pt: "Silenciar", ja: "ミュート", zh: "静音", zhTw: "靜音", ar: "كتم الميكروفون")
    }
    public var unmute: String {
        pick(fr: "Réactiver le micro", en: "Unmute", es: "Activar micro", de: "Stumm aufheben", pt: "Ativar microfone", ja: "ミュート解除", zh: "取消静音", zhTw: "取消靜音", ar: "تشغيل الميكروفون")
    }
    public var deafen: String {
        pick(fr: "Couper le son", en: "Deafen", es: "Ensordecer", de: "Ton aus", pt: "Ensurdecer", ja: "スピーカーミュート", zh: "耳机静音", zhTw: "耳機靜音", ar: "كتم الصوت")
    }
    public var undeafen: String {
        pick(fr: "Réactiver le son", en: "Undeafen", es: "Activar audio", de: "Ton einschalten", pt: "Ativar áudio", ja: "音声を有効化", zh: "恢复声音", zhTw: "取消耳機靜音", ar: "تشغيل الصوت")
    }
    public var camera: String {
        pick(fr: "Caméra", en: "Camera", es: "Cámara", de: "Kamera", pt: "Câmera", ja: "カメラ", zh: "摄像头", zhTw: "相機", ar: "الكاميرا")
    }
    public var shareScreen: String {
        pick(fr: "Écran", en: "Screen", es: "Pantalla", de: "Bildschirm", pt: "Tela", ja: "画面", zh: "屏幕", zhTw: "螢幕", ar: "الشاشة")
    }
    public var shareNotStarted: String {
        pick(fr: "Le partage d'écran n'a pas démarré.", en: "Screen sharing did not start.", es: "No se pudo empezar a compartir la pantalla.", de: "Die Bildschirmfreigabe wurde nicht gestartet.", pt: "O compartilhamento de tela não começou.", ja: "画面共有を開始できませんでした。", zh: "屏幕共享未能开始。", zhTw: "螢幕分享未能開始。", ar: "لم تبدأ مشاركة الشاشة.")
    }
    public var speaker: String {
        pick(fr: "Haut-parleur", en: "Speaker", es: "Altavoz", de: "Lautsprecher", pt: "Viva-voz", ja: "スピーカー", zh: "扬声器", zhTw: "擴音", ar: "مكبر الصوت")
    }
    public var leaveVoice: String {
        pick(fr: "Quitter", en: "Leave", es: "Salir", de: "Verlassen", pt: "Sair", ja: "退出", zh: "退出", zhTw: "離開", ar: "مغادرة")
    }
    public var e2eeVerified: String {
        pick(fr: "Chiffrement post-quantique actif", en: "Post-quantum E2EE active", es: "Cifrado poscuántico activo", de: "Post-Quanten-E2EE aktiv", pt: "E2EE pós-quântico ativo", ja: "耐量子 E2EE 有効", zh: "后量子端到端加密已启用", zhTw: "後量子端對端加密已啟用", ar: "تشفير ما بعد الكم نشط")
    }
    public var e2eeNegotiating: String {
        pick(fr: "Négociation chiffrement…", en: "Negotiating E2EE…", es: "Negociando cifrado…", de: "Verschlüsselung wird ausgehandelt…", pt: "Negociando criptografia…", ja: "暗号化をネゴシエート中…", zh: "正在协商加密…", zhTw: "正在協商加密…", ar: "جارٍ تهيئة التشفير…")
    }

    // Profile, Drops, Feedback, What's New
    public var dropsAndBadges: String {
        pick(fr: "Inventaire & Loots", en: "Loot & Inventory", es: "Inventario y botín", de: "Loot & Inventar", pt: "Inventário e loot", ja: "戦利品とインベントリ", zh: "战利品与背包", zhTw: "戰利品與背包", ar: "الغنائم والمخزون")
    }
    public var openCrate: String {
        pick(fr: "Ouvrir le coffre", en: "Open crate", es: "Abrir caja", de: "Kiste öffnen", pt: "Abrir caixa", ja: "クレートを開く", zh: "打开礼盒", zhTw: "開啟寶箱", ar: "فتح الصندوق")
    }
    public var equipped: String {
        pick(fr: "Équipé", en: "Equipped", es: "Equipado", de: "Ausgerüstet", pt: "Equipado", ja: "装備中", zh: "已装备", zhTw: "已裝備", ar: "مجهّز")
    }
    public var equip: String {
        pick(fr: "Équiper", en: "Equip", es: "Equipar", de: "Ausrüsten", pt: "Equipar", ja: "装備", zh: "装备", zhTw: "裝備", ar: "تجهيز")
    }
    public var appearance: String {
        pick(fr: "Apparence", en: "Appearance", es: "Apariencia", de: "Darstellung", pt: "Aparência", ja: "外観", zh: "外观", zhTw: "外觀", ar: "المظهر")
    }
    public var notifications: String {
        pick(fr: "Notifications", en: "Notifications", es: "Notificaciones", de: "Benachrichtigungen", pt: "Notificações", ja: "通知", zh: "通知", zhTw: "通知", ar: "الإشعارات")
    }
    public var language: String {
        pick(fr: "Langue", en: "Language", es: "Idioma", de: "Sprache", pt: "Idioma", ja: "言語", zh: "语言", zhTw: "語言", ar: "اللغة")
    }
    public var privacy: String {
        pick(fr: "Confidentialité", en: "Privacy", es: "Privacidad", de: "Datenschutz", pt: "Privacidade", ja: "プライバシー", zh: "隐私", zhTw: "隱私", ar: "الخصوصية")
    }
    public var sendFeedback: String {
        pick(fr: "Envoyer un feedback", en: "Send feedback", es: "Enviar comentarios", de: "Feedback senden", pt: "Enviar feedback", ja: "フィードバックを送る", zh: "发送反馈", zhTw: "傳送意見回饋", ar: "إرسال ملاحظات")
    }
    public var whatsNew: String {
        pick(fr: "Nouveautés", en: "What's new", es: "Novedades", de: "Neuigkeiten", pt: "Novidades", ja: "新機能", zh: "更新动态", zhTw: "最新動態", ar: "ما الجديد")
    }
    public var whatsNewAdded: String {
        pick(fr: "Nouveautés", en: "New", es: "Novedades", de: "Neu", pt: "Novidades", ja: "新機能", zh: "新增", zhTw: "新增", ar: "جديد")
    }
    public var whatsNewImproved: String {
        pick(fr: "Améliorations", en: "Improved", es: "Mejorado", de: "Verbessert", pt: "Melhorado", ja: "改善", zh: "优化", zhTw: "改進", ar: "تحسينات")
    }
    public var whatsNewFixed: String {
        pick(fr: "Correctifs", en: "Fixed", es: "Corregido", de: "Behoben", pt: "Corrigido", ja: "修正", zh: "修复", zhTw: "修正", ar: "إصلاحات")
    }
    public var feedbackPlaceholder: String {
        pick(fr: "Décris un bug, une idée ou ce qui t'a gêné…", en: "Describe a bug, idea, or friction…", es: "Describe un error, idea o problema…", de: "Beschreibe einen Fehler, eine Idee oder ein Problem…", pt: "Descreva um bug, ideia ou problema…", ja: "バグやアイデア、気になった点を記入…", zh: "描述遇到的问题或建议…", zhTw: "描述遇到的問題、想法或不便之處…", ar: "صف خطأ أو فكرة أو مشكلة…")
    }
    public var dictate: String {
        pick(fr: "Dicter", en: "Dictate", es: "Dictar", de: "Diktieren", pt: "Ditar", ja: "音声入力", zh: "语音输入", zhTw: "語音輸入", ar: "إملاء")
    }
    public var dictateStop: String {
        pick(fr: "Arrêter", en: "Stop", es: "Parar", de: "Stopp", pt: "Parar", ja: "停止", zh: "停止", zhTw: "停止", ar: "إيقاف")
    }
    public var dictateTranscribing: String {
        pick(fr: "Transcription…", en: "Transcribing…", es: "Transcribiendo…", de: "Transkribiert…", pt: "Transcrevendo…", ja: "変換中…", zh: "正在转写…", zhTw: "正在轉寫…", ar: "جاري التفريغ…")
    }
    public var dictateMicDenied: String {
        pick(fr: "Micro bloqué : autorise-le dans Réglages", en: "Mic blocked: allow it in Settings", es: "Micrófono bloqueado: actívalo en Ajustes", de: "Mikrofon blockiert: in Einstellungen erlauben", pt: "Microfone bloqueado: permita em Ajustes", ja: "マイクが許可されていません", zh: "麦克风被阻止：请在设置中允许", zhTw: "麥克風遭到封鎖：請在設定中允許", ar: "الميكروفون محظور: اسمح به في الإعدادات")
    }
    public var dictateUnavailable: String {
        pick(fr: "Dictée indisponible pour le moment", en: "Dictation unavailable right now", es: "Dictado no disponible ahora", de: "Diktieren derzeit nicht verfügbar", pt: "Ditado indisponível no momento", ja: "現在、音声入力を利用できません", zh: "语音输入暂不可用", zhTw: "目前無法使用語音輸入", ar: "الإملاء غير متاح حالياً")
    }
    public var dictateRoomPaused: String {
        pick(fr: "Salon vocal mis en pause pendant la dictée", en: "Voice room paused while dictating", es: "Sala de voz en pausa durante el dictado", de: "Sprachkanal beim Diktieren pausiert", pt: "Sala de voz pausada durante o ditado", ja: "音声入力中は通話が一時停止されます", zh: "语音输入期间已暂停语音频道", zhTw: "語音輸入期間已暫停語音房間", ar: "تم إيقاف الغرفة الصوتية مؤقتاً أثناء الإملاء")
    }
    public var devices: String {
        pick(fr: "Appareils connectés", en: "Connected devices", es: "Dispositivos conectados", de: "Verbundene Geräte", pt: "Dispositivos conectados", ja: "接続中の端末", zh: "已连接设备", zhTw: "已登入裝置", ar: "الأجهزة المتصلة")
    }
    public var signOut: String {
        pick(fr: "Se déconnecter", en: "Sign out", es: "Cerrar sesión", de: "Abmelden", pt: "Sair", ja: "サインアウト", zh: "退出登录", zhTw: "登出", ar: "تسجيل الخروج")
    }
    public var deleteAccount: String {
        pick(fr: "Supprimer mon compte", en: "Delete account", es: "Eliminar cuenta", de: "Konto löschen", pt: "Excluir conta", ja: "アカウントを削除", zh: "删除账号", zhTw: "刪除帳號", ar: "حذف الحساب")
    }
    public var roomBannerTitle: String {
        pick(fr: "Bannière du salon", en: "Room banner", es: "Banner de la sala", de: "Raumbanner", pt: "Banner da sala", ja: "ルームバナー", zh: "房间横幅", zhTw: "房間橫幅", ar: "لافتة الغرفة")
    }

    public var bannerDesktop: String {
        pick(fr: "Ordinateur", en: "Desktop", es: "Ordenador", de: "Computer", pt: "Computador", ja: "パソコン", zh: "电脑", zhTw: "電腦", ar: "الكمبيوتر")
    }

    public var bannerMobile: String {
        pick(fr: "Mobile", en: "Mobile", es: "Móvil", de: "Mobilgerät", pt: "Celular", ja: "モバイル", zh: "手机", zhTw: "手機", ar: "الهاتف")
    }

    public var cancel: String {
        pick(fr: "Annuler", en: "Cancel", es: "Cancelar", de: "Abbrechen", pt: "Cancelar", ja: "キャンセル", zh: "取消", zhTw: "取消", ar: "إلغاء")
    }
    public var send: String {
        pick(fr: "Envoyer", en: "Send", es: "Enviar", de: "Senden", pt: "Enviar", ja: "送信", zh: "发送", zhTw: "傳送", ar: "إرسال")
    }
    public var save: String {
        pick(fr: "Enregistrer", en: "Save", es: "Guardar", de: "Speichern", pt: "Salvar", ja: "保存", zh: "保存", zhTw: "儲存", ar: "حفظ")
    }
    public var done: String {
        pick(fr: "Terminé", en: "Done", es: "Listo", de: "Fertig", pt: "Concluído", ja: "完了", zh: "完成", zhTw: "完成", ar: "تم")
    }
    public var wizz: String {
        pick(fr: "Wizz", en: "Wizz", es: "Zumbido", de: "Wizz", pt: "Wizz", ja: "Wizz", zh: "闪屏提醒", zhTw: "震動提醒", ar: "ويز")
    }
    public var signInWithPasskey: String {
        pick(fr: "Se connecter avec une Passkey", en: "Sign in with Passkey", es: "Iniciar sesión con Passkey", de: "Mit Passkey anmelden", pt: "Entrar com Passkey", ja: "パスキーでサインイン", zh: "使用通行密钥登录", zhTw: "使用通行金鑰登入", ar: "تسجيل الدخول بمفتاح المرور")
    }
    public var passkeys: String {
        pick(fr: "Passkeys", en: "Passkeys", es: "Passkeys", de: "Passkeys", pt: "Passkeys", ja: "パスキー", zh: "通行密钥", zhTw: "通行金鑰", ar: "مفاتيح المرور")
    }
    public var addPasskey: String {
        pick(fr: "Ajouter une Passkey", en: "Add a Passkey", es: "Añadir una Passkey", de: "Passkey hinzufügen", pt: "Adicionar Passkey", ja: "パスキーを追加", zh: "添加通行密钥", zhTw: "新增通行金鑰", ar: "إضافة مفتاح مرور")
    }
    public var passkeysEmpty: String {
        pick(fr: "Connecte-toi en un geste avec Face ID ou Touch ID, sans code par e-mail.", en: "Sign in in one tap with Face ID or Touch ID, without an email code.", es: "Inicia sesión al instante con Face ID o Touch ID, sin código por correo.", de: "Melde dich mit Face ID oder Touch ID direkt an, ohne E-Mail-Code.", pt: "Entre com um toque usando Face ID ou Touch ID, sem código por e-mail.", ja: "メールコードなしで Face ID や Touch ID ですぐにサインインできます。", zh: "使用面容 ID 或触控 ID 一键登录，无需邮箱验证码。", zhTw: "使用 Face ID 或 Touch ID 一鍵登入，無需電子郵件驗證碼。", ar: "سجّل الدخول بنقرة واحدة باستخدام Face ID أو Touch ID بدون رمز بريد إلكتروني.")
    }
    public var passkeyAddedToast: String {
        pick(fr: "Passkey ajoutée", en: "Passkey added", es: "Passkey añadida", de: "Passkey hinzugefügt", pt: "Passkey adicionada", ja: "パスキーを追加しました", zh: "已添加通行密钥", zhTw: "已新增通行金鑰", ar: "تمت إضافة مفتاح المرور")
    }
    public var passkeyRemovedToast: String {
        pick(fr: "Passkey supprimée", en: "Passkey removed", es: "Passkey eliminada", de: "Passkey entfernt", pt: "Passkey removida", ja: "パスキーを削除しました", zh: "已移除通行密钥", zhTw: "已移除通行金鑰", ar: "تمت إزالة مفتاح المرور")
    }

    // Optimistic outbox & delivery errors
    public var sendingStatus: String {
        pick(fr: "Envoi…", en: "Sending…", es: "Enviando…", de: "Wird gesendet…", pt: "Enviando…", ja: "送信中…", zh: "发送中…", zhTw: "傳送中…", ar: "جارٍ الإرسال…")
    }
    public var waitingToSend: String {
        pick(fr: "En attente", en: "Waiting", es: "En espera", de: "Wartet", pt: "Aguardando", ja: "待機中", zh: "等待发送", zhTw: "等待傳送", ar: "قيد الانتظار")
    }
    public var notSentStatus: String {
        pick(fr: "Pas envoyé", en: "Not sent", es: "No enviado", de: "Nicht gesendet", pt: "Não enviado", ja: "未送信", zh: "未发送", zhTw: "未傳送", ar: "لم يُرسل")
    }
    public var retrySend: String {
        pick(fr: "Réessayer", en: "Retry", es: "Reintentar", de: "Erneut senden", pt: "Tentar de novo", ja: "再試行", zh: "重试", zhTw: "重試", ar: "إعادة المحاولة")
    }
    public var removeUnsent: String {
        pick(fr: "Retirer", en: "Remove", es: "Quitar", de: "Entfernen", pt: "Remover", ja: "削除", zh: "移除", zhTw: "移除", ar: "إزالة")
    }
    public var errReadonly: String {
        pick(fr: "Salon en lecture seule", en: "Channel is read-only", es: "Sala de solo lectura", de: "Kanal ist schreibgeschützt", pt: "Sala somente leitura", ja: "読み取り専用のルームです", zh: "此频道为只读", zhTw: "此頻道為唯讀", ar: "الغرفة للقراءة فقط")
    }
    public var errPaused: String {
        pick(fr: "Salon en pause", en: "Channel is paused", es: "Sala en pausa", de: "Kanal ist pausiert", pt: "Sala em pausa", ja: "ルームは一時停止中です", zh: "此频道已暂停", zhTw: "此頻道已暫停", ar: "الغرفة متوقفة مؤقتاً")
    }
    public var errForbidden: String {
        pick(fr: "Envoi non autorisé", en: "Not allowed to send here", es: "Sin permiso para escribir aquí", de: "Senden hier nicht erlaubt", pt: "Sem permissão para enviar aqui", ja: "ここには送信できません", zh: "无权在此发送消息", zhTw: "無權在此傳送訊息", ar: "غير مسموح بالإرسال هنا")
    }
    /// « None » of an ambiance: its gender is not the one of a room's topic in German.
    var ambianceNone: String {
        pick(fr: "Aucune", en: "None", es: "Ninguno", de: "Keines", pt: "Nenhum", ja: "なし", zh: "无", zhTw: "無", ar: "بلا")
    }
    public var errSlowDown: String {
        pick(fr: "Envoi trop rapide", en: "Slow down", es: "Demasiado rápido", de: "Zu schnell gesendet", pt: "Envio rápido demais", ja: "送信が速すぎます", zh: "发送太快，请稍候", zhTw: "傳送過快，請稍候", ar: "أرسلت بسرعة كبيرة")
    }
    public var errFriends: String {
        pick(fr: "Réservé aux amis", en: "Friends only", es: "Solo para amigos", de: "Nur für Freunde", pt: "Somente amigos", ja: "フレンド限定です", zh: "仅限好友发送", zhTw: "僅限好友傳送", ar: "للأصدقاء فقط")
    }
    public var errTimeout: String {
        pick(fr: "Aucune réponse du serveur", en: "No response from server", es: "Sin respuesta del servidor", de: "Keine Antwort vom Server", pt: "Sem resposta do servidor", ja: "サーバーから応答がありません", zh: "服务器无响应", zhTw: "伺服器無回應", ar: "لا توجد استجابة من الخادم")
    }
    public var errE2eeRequired: String {
        pick(fr: "Chiffrement requis (renvoie les fichiers)", en: "Encryption required (re-attach files)", es: "Cifrado obligatorio (vuelve a adjuntar los archivos)", de: "Verschlüsselung erforderlich (Dateien neu anhängen)", pt: "Criptografia obrigatória (anexe os arquivos de novo)", ja: "暗号化が必要です（ファイルを添付し直してください）", zh: "需要加密（请重新添加文件）", zhTw: "需要加密（請重新附加檔案）", ar: "التشفير مطلوب (أعد إرفاق الملفات)")
    }

    public func outboxErrorReason(_ code: String?) -> String? {
        guard let raw = code?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !raw.isEmpty else {
            return nil
        }
        switch raw {
        case "readonly", "read_only": return errReadonly
        case "paused": return errPaused
        case "forbidden", "muted", "banned": return errForbidden
        case "slow", "slow_down": return errSlowDown
        case "friends": return errFriends
        case "timeout": return errTimeout
        case "e2ee_required": return errE2eeRequired
        case "request_pending": return t("En attente d'acceptation", "Waiting for acceptance")
        case "request_text_only": return t("Texte seul (sans lien ni fichier)", "Plain text only (no links or files)")
        case "request_too_new": return t("Compte trop récent (48 h)", "Account too new (48 h)")
        default: return nil
        }
    }
}
