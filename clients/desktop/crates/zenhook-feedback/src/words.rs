//! What the panel says, in five languages, word for word what the web module says.

/// The languages the panel speaks. Any other one reads English.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    En,
    Fr,
    De,
    Pt,
    Th,
}

impl Lang {
    /// From a language tag as systems give it: `fr`, `pt-BR`, `de_DE.UTF-8`.
    pub fn of(tag: &str) -> Self {
        match tag.get(..2).unwrap_or("").to_ascii_lowercase().as_str() {
            "fr" => Self::Fr,
            "de" => Self::De,
            "pt" => Self::Pt,
            "th" => Self::Th,
            _ => Self::En,
        }
    }

    pub fn words(self) -> &'static Words {
        match self {
            Self::En => &EN,
            Self::Fr => &FR,
            Self::De => &DE,
            Self::Pt => &PT,
            Self::Th => &TH,
        }
    }
}

/// Every text of the panel, named as in the web module.
#[derive(Debug)]
pub struct Words {
    pub title: &'static str,
    pub lede: &'static str,
    pub ph: &'static str,
    pub send: &'static str,
    pub sending: &'static str,
    pub sent: &'static str,
    pub nopics: &'static str,
    pub close: &'static str,
    pub mic: &'static str,
    pub stop: &'static str,
    pub listening: &'static str,
    pub denied: &'static str,
    pub nostt: &'static str,
    pub shot: &'static str,
    pub attach: &'static str,
    pub remove: &'static str,
    pub mine: &'static str,
    pub back: &'static str,
    pub none: &'static str,
    pub reply: &'static str,
    pub empty: &'static str,
    pub fail: &'static str,
    pub notus: &'static str,
    pub nopic: &'static str,
    pub auto: &'static str,
    /// `open`, `todo`, `doing`, `done`, `declined`, as the API names them.
    pub st: [(&'static str, &'static str); 5],
}

impl Words {
    /// Where a feedback stands, in words. One this version does not know is shown as it came.
    pub fn status<'a>(&self, status: &'a str) -> &'a str {
        self.st
            .iter()
            .find(|(name, _)| *name == status)
            .map_or(status, |(_, said)| said)
    }
}

static EN: Words = Words {
    title: "Send feedback",
    lede: "A bug, an idea, anything. The team reads it and answers here.",
    ph: "What is broken, missing or unclear?",
    send: "Send",
    sending: "Sending",
    sent: "Sent. The answer will come here.",
    nopics: "Sent, without the pictures: this app received too many today.",
    close: "Close",
    mic: "Dictate",
    stop: "Stop",
    listening: "Listening",
    denied: "The microphone is blocked. You can type.",
    nostt: "Dictation is not available right now. You can type.",
    shot: "Capture this page",
    attach: "Add an image",
    remove: "Remove",
    mine: "My feedback",
    back: "Back",
    none: "Nothing sent yet.",
    reply: "Answer",
    empty: "Write a few words or add a picture.",
    fail: "Not sent. Your words are kept, try again.",
    notus: "That was not this page, so the picture was not kept.",
    nopic: "This picture could not be opened.",
    auto: "This picture goes with your message",
    st: [
        ("open", "Received"),
        ("todo", "Planned"),
        ("doing", "In progress"),
        ("done", "Done"),
        ("declined", "Closed"),
    ],
};

static FR: Words = Words {
    title: "Envoyer un retour",
    lede: "Un bug, une idée, n’importe quoi. L’équipe lit et répond ici.",
    ph: "Qu’est-ce qui coince, manque ou n’est pas clair ?",
    send: "Envoyer",
    sending: "Envoi",
    sent: "Envoyé. La réponse arrivera ici.",
    nopics: "Envoyé, sans les images : cette app en a trop reçu aujourd’hui.",
    close: "Fermer",
    mic: "Dicter",
    stop: "Arrêter",
    listening: "Je vous écoute",
    denied: "Le micro est bloqué. Vous pouvez écrire.",
    nostt: "La dictée n’est pas disponible. Vous pouvez écrire.",
    shot: "Capturer cette page",
    attach: "Ajouter une image",
    remove: "Retirer",
    mine: "Mes retours",
    back: "Retour",
    none: "Rien d’envoyé pour l’instant.",
    reply: "Répondre",
    empty: "Écrivez quelques mots ou ajoutez une image.",
    fail: "Pas envoyé. Votre texte est gardé, réessayez.",
    notus: "Ce n’était pas cette page : l’image n’a pas été gardée.",
    nopic: "Cette image n’a pas pu être ouverte.",
    auto: "Cette image part avec votre message",
    st: [
        ("open", "Reçu"),
        ("todo", "Prévu"),
        ("doing", "En cours"),
        ("done", "Terminé"),
        ("declined", "Fermé"),
    ],
};

static DE: Words = Words {
    title: "Feedback senden",
    lede: "Ein Fehler, eine Idee, egal was. Das Team liest es und antwortet hier.",
    ph: "Was ist kaputt, fehlt oder ist unklar?",
    send: "Senden",
    sending: "Wird gesendet",
    sent: "Gesendet. Die Antwort kommt hierher.",
    nopics: "Gesendet, ohne die Bilder: Diese App hat heute zu viele erhalten.",
    close: "Schließen",
    mic: "Diktieren",
    stop: "Stopp",
    listening: "Ich höre zu",
    denied: "Das Mikrofon ist blockiert. Du kannst tippen.",
    nostt: "Diktieren ist gerade nicht möglich. Du kannst tippen.",
    shot: "Diese Seite aufnehmen",
    attach: "Bild hinzufügen",
    remove: "Entfernen",
    mine: "Mein Feedback",
    back: "Zurück",
    none: "Noch nichts gesendet.",
    reply: "Antworten",
    empty: "Schreib ein paar Worte oder füge ein Bild hinzu.",
    fail: "Nicht gesendet. Dein Text bleibt, versuch es noch einmal.",
    notus: "Das war nicht diese Seite, das Bild wurde verworfen.",
    nopic: "Dieses Bild konnte nicht geöffnet werden.",
    auto: "Dieses Bild geht mit deiner Nachricht",
    st: [
        ("open", "Erhalten"),
        ("todo", "Geplant"),
        ("doing", "In Arbeit"),
        ("done", "Fertig"),
        ("declined", "Geschlossen"),
    ],
};

static PT: Words = Words {
    title: "Enviar feedback",
    lede: "Um erro, uma ideia, qualquer coisa. A equipa lê e responde aqui.",
    ph: "O que falha, falta ou não está claro?",
    send: "Enviar",
    sending: "A enviar",
    sent: "Enviado. A resposta chega aqui.",
    nopics: "Enviado, sem as imagens: esta app recebeu demasiadas hoje.",
    close: "Fechar",
    mic: "Ditar",
    stop: "Parar",
    listening: "A ouvir",
    denied: "O microfone está bloqueado. Pode escrever.",
    nostt: "O ditado não está disponível. Pode escrever.",
    shot: "Capturar esta página",
    attach: "Juntar uma imagem",
    remove: "Remover",
    mine: "O meu feedback",
    back: "Voltar",
    none: "Ainda nada enviado.",
    reply: "Responder",
    empty: "Escreva algumas palavras ou junte uma imagem.",
    fail: "Não enviado. O texto fica guardado, tente de novo.",
    notus: "Não era esta página: a imagem não foi guardada.",
    nopic: "Não foi possível abrir esta imagem.",
    auto: "Esta imagem segue com a mensagem",
    st: [
        ("open", "Recebido"),
        ("todo", "Previsto"),
        ("doing", "Em curso"),
        ("done", "Concluído"),
        ("declined", "Fechado"),
    ],
};

static TH: Words = Words {
    title: "ส่งความคิดเห็น",
    lede: "ข้อผิดพลาด ไอเดีย หรืออะไรก็ได้ ทีมงานจะอ่านและตอบที่นี่",
    ph: "อะไรเสีย ขาดหาย หรือไม่ชัดเจน?",
    send: "ส่ง",
    sending: "กำลังส่ง",
    sent: "ส่งแล้ว คำตอบจะมาที่นี่",
    nopics: "ส่งแล้ว แต่ไม่มีรูปภาพ เพราะวันนี้แอปนี้ได้รับรูปมากเกินไป",
    close: "ปิด",
    mic: "พูดเพื่อพิมพ์",
    stop: "หยุด",
    listening: "กำลังฟัง",
    denied: "ไมโครโฟนถูกบล็อก คุณพิมพ์แทนได้",
    nostt: "ตอนนี้ใช้การพูดเพื่อพิมพ์ไม่ได้ คุณพิมพ์แทนได้",
    shot: "จับภาพหน้านี้",
    attach: "เพิ่มรูปภาพ",
    remove: "ลบออก",
    mine: "ความคิดเห็นของฉัน",
    back: "กลับ",
    none: "ยังไม่ได้ส่งอะไร",
    reply: "ตอบกลับ",
    empty: "พิมพ์สักสองสามคำหรือเพิ่มรูปภาพ",
    fail: "ยังไม่ได้ส่ง ข้อความของคุณยังอยู่ ลองอีกครั้ง",
    notus: "นั่นไม่ใช่หน้านี้ จึงไม่ได้เก็บรูปไว้",
    nopic: "เปิดรูปนี้ไม่ได้",
    auto: "รูปนี้จะส่งไปพร้อมข้อความของคุณ",
    st: [
        ("open", "ได้รับแล้ว"),
        ("todo", "อยู่ในแผน"),
        ("doing", "กำลังทำ"),
        ("done", "เสร็จแล้ว"),
        ("declined", "ปิดแล้ว"),
    ],
};
