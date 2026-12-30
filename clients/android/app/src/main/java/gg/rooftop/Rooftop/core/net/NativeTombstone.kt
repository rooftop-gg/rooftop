package gg.rooftop.Rooftop.core.net

/**
 * What Android writes down when native code brings the app down: a protobuf (`Tombstone`, AOSP
 * `system/core/debuggerd/proto/tombstone.proto`), of which only a few fields are read here. The registers, the memory,
 * the logs, the open files, the phone's model and the date are in it too: they are skipped, never kept.
 */
internal object NativeTombstone {
    /** The stacks come before the memory and the logs, which are the bulk of it. */
    const val MAX_BYTES = 4 * 1024 * 1024
    private const val FRAMES = 7

    /**
     * `SEGV_MAPERR | null pointer dereference | main | libfoo.so[0a1b2c3d4e5f]+1f4 name < …`: the first calls, the
     * library's build named the first time, so that its symbols can be found. The same crash always gives the same words.
     */
    fun summary(bytes: ByteArray): String? {
        val tombstone = Fields(bytes)
        val signal = tombstone.message(10)
        val tid = tombstone.number(6)
        val thread = tombstone.messages(16).firstOrNull { it.number(1) == tid }?.message(2)
        val stack = stack(thread?.messages(4).orEmpty())
        val parts = listOfNotNull(
            signal?.text(4) ?: signal?.text(2),
            tombstone.message(15)?.text(1)?.let(::sober),
            tombstone.text(14)?.let(::sober),
            "main".takeIf { tid != null && tid == tombstone.number(5) },
            stack,
        ).filter { it.isNotBlank() }
        return parts.joinToString(" | ").ifEmpty { null }
    }

    private fun stack(frames: List<Fields>): String {
        val named = HashSet<String>()
        return frames.take(FRAMES).joinToString(" < ") { frame ->
            // "/data/app/<random>/base.apk!libfoo.so" is libfoo.so.
            val library = clean(frame.text(6).orEmpty().substringAfterLast('/').substringAfterLast('!'), 40).ifEmpty { "?" }
            val build = clean(frame.text(8).orEmpty(), 12).takeIf { it.isNotEmpty() && named.add(library) }
            val function = clean(frame.text(4).orEmpty(), 32)
            buildString {
                append(library)
                if (build != null) append("[$build]")
                append('+').append((frame.number(1) ?: 0L).toString(16))
                if (function.isNotEmpty()) append(' ').append(function)
            }
        }
    }

    /** The system's own words. What it quotes may be someone's text, and an address changes every time. */
    private fun sober(words: String): String =
        words.lineSequence().first().substringBefore('\'').substringBefore('"').replace(Regex("0x[0-9a-fA-F]+"), "0x?").trim().take(80)

    private fun clean(name: String, max: Int): String = name.filter { it.isLetterOrDigit() || it in "._-+:~" }.take(max)

    /** The fields of one protobuf message. A file cut short gives those before the cut. */
    private class Fields(private val bytes: ByteArray, private var at: Int = 0, private val end: Int = bytes.size) {
        private val numbers = HashMap<Int, Long>()
        private val blocks = HashMap<Int, MutableList<IntRange>>()

        init {
            while (at < end) {
                val tag = varint() ?: break
                val field = (tag ushr 3).toInt()
                when ((tag and 7).toInt()) {
                    0 -> numbers[field] = varint() ?: break
                    1 -> at += 8
                    2 -> {
                        val size = varint() ?: break
                        if (size < 0 || size > end - at) break
                        blocks.getOrPut(field) { mutableListOf() }.add(at until at + size.toInt())
                        at += size.toInt()
                    }
                    5 -> at += 4
                    else -> break
                }
            }
        }

        fun number(field: Int): Long? = numbers[field]
        fun messages(field: Int): List<Fields> = blocks[field].orEmpty().map { Fields(bytes, it.first, it.last + 1) }
        fun message(field: Int): Fields? = messages(field).firstOrNull()
        fun text(field: Int): String? = blocks[field]?.firstOrNull()?.let { String(bytes, it.first, it.last + 1 - it.first, Charsets.UTF_8) }?.takeIf { it.isNotBlank() }

        private fun varint(): Long? {
            var value = 0L
            var shift = 0
            while (at < end && shift < 64) {
                val byte = bytes[at++].toInt()
                value = value or ((byte and 0x7f).toLong() shl shift)
                if (byte and 0x80 == 0) return value
                shift += 7
            }
            return null
        }
    }
}
