package gg.rooftop.Rooftop.core.net

/** Why a server did not take a file. */
enum class UploadRefusal {
    /** It could not check the file, which says nothing against the file: the only one worth another try. */
    UNCHECKED,
    MALWARE,
    ACTIVE,
    LOCKED,
    BLOCKED,
    BAD_TYPE,
    TOO_LARGE,
    EMPTY,
}

/** Waits before asking again a server that could not check a file: often back at once, and nobody has to know. */
internal val UNCHECKED_WAITS_MS = listOf(1500L, 4000L)

/** The refusal in a failed upload's message (`upload_http_503: {…}`): from the server's code, else its status. */
fun uploadRefusal(message: String?): UploadRefusal? {
    if (message == null || !message.startsWith("upload_http_")) return null
    val code = Regex("\"code\"\\s*:\\s*\"([a-z_]+)\"").find(message)?.groupValues?.get(1)
    return when (code) {
        "scan_unavailable" -> UploadRefusal.UNCHECKED
        "malware" -> UploadRefusal.MALWARE
        "active_content" -> UploadRefusal.ACTIVE
        "archive_threat" -> UploadRefusal.LOCKED
        "file_empty" -> UploadRefusal.EMPTY
        else -> when (message.removePrefix("upload_http_").take(3)) {
            "413" -> UploadRefusal.TOO_LARGE
            "415" -> UploadRefusal.BAD_TYPE
            "400", "422" -> UploadRefusal.BLOCKED
            // A server from before the code says it in words.
            "503" -> UploadRefusal.UNCHECKED.takeIf { "antivirus unavailable" in message }
            else -> null
        }
    }
}
