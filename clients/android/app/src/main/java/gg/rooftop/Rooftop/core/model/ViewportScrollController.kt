package gg.rooftop.Rooftop.core.model

/**
 * Canonical cross-platform viewport scroll stability state machine implementing
 * `shared/scroll-contract.json` (Web TS, Desktop Rust GPUI, iOS SwiftUI, Android Compose).
 */
enum class ScrollCause(val wire: String) {
    USER("user"),
    INITIAL_MOUNT("initial_mount"),
    RESTORE("restore"),
    PROGRAMMATIC("programmatic"),
    LAYOUT_CLAMP("layout_clamp"),
    ;

    companion object {
        fun fromWire(raw: String): ScrollCause = entries.firstOrNull { it.wire == raw } ?: PROGRAMMATIC
    }
}

data class ScrollCauseGates(
    val allowScrollbarReveal: Boolean,
    val allowLoadOlder: Boolean,
    val allowBannerCollapse: Boolean,
)

enum class ChatScrollMode(val wire: String) {
    PINNED_BOTTOM("pinned_bottom"),
    ANCHORED("anchored"),
}

enum class IncomingScrollAction(val wire: String) {
    FOLLOW_TAIL("follow_tail"),
    NONE("none"),
}

data class SavedChatScrollState(
    val mode: ChatScrollMode,
    val anchorId: Long? = null,
    val offsetInItem: Int = 0,
    val scrollTop: Int = 0,
)

data class ChatEnterPlan(
    val mode: ChatScrollMode,
    val anchorId: Long? = null,
    val offsetInItem: Int = 0,
    val scrollTop: Int = 0,
    val animated: Boolean = false,
    val generation: Long,
    val shouldFollowOnInit: Boolean = false,
)

data class ResolvedAnchorTarget(
    val id: Long,
    val offsetInItem: Int,
)

fun scrollCauseGates(cause: ScrollCause): ScrollCauseGates {
    val isUser = cause == ScrollCause.USER
    return ScrollCauseGates(
        allowScrollbarReveal = isUser,
        allowLoadOlder = isUser,
        allowBannerCollapse = isUser,
    )
}

/**
 * Resolves a saved message anchor ID against currently visible IDs, falling back to the nearest
 * surviving neighbor (never jumping to top or bottom when the saved anchor was deleted).
 */
fun resolveAnchorTarget(
    savedId: Long,
    visibleIds: List<Long>,
    offsetInItem: Int = 0,
): ResolvedAnchorTarget? {
    if (visibleIds.isEmpty()) return null
    if (savedId in visibleIds) {
        return ResolvedAnchorTarget(id = savedId, offsetInItem = offsetInItem)
    }
    val next = visibleIds.firstOrNull { it > savedId }
    if (next != null) {
        return ResolvedAnchorTarget(id = next, offsetInItem = 0)
    }
    val prev = visibleIds.lastOrNull { it < savedId }
    if (prev != null) {
        return ResolvedAnchorTarget(id = prev, offsetInItem = 0)
    }
    return null
}

/**
 * Single-writer per-scope scroll session with bounded LRU eviction and generation invalidation.
 */
class ViewportScrollSession(private val maxEntries: Int = 256) {
    var activeChatScope: String? = null
        private set
    var activeChatGeneration: Long = 0L
        private set
    var activeChatMode: ChatScrollMode = ChatScrollMode.PINNED_BOTTOM
        private set
    var activeChatAnchorId: Long? = null
        private set
    var activeChatOffsetInItem: Int = 0
        private set
    var activeChatLastNewestId: Long = 0L
        private set
    var activeChatKnownNonces: Set<String> = emptySet()
        private set
    var activeJumpGeneration: Long? = null
        private set

    private val chatMemory = LinkedHashMap<String, SavedChatScrollState>()
    private val surfaceMemory = HashMap<String, LinkedHashMap<String, Int>>()
    private val activeSurfaceScope = HashMap<String, String>()

    fun enterChat(
        scope: String,
        newestId: Long,
        pendingNonces: List<String> = emptyList(),
    ): ChatEnterPlan {
        activeChatGeneration += 1L
        activeChatScope = scope
        activeChatLastNewestId = newestId.coerceAtLeast(0L)
        activeChatKnownNonces = pendingNonces.toSet()
        activeJumpGeneration = null

        val saved = chatMemory[scope]
        if (saved != null && saved.mode == ChatScrollMode.ANCHORED && saved.anchorId != null) {
            touchChat(scope, saved)
            activeChatMode = ChatScrollMode.ANCHORED
            activeChatAnchorId = saved.anchorId
            activeChatOffsetInItem = saved.offsetInItem
            return ChatEnterPlan(
                mode = ChatScrollMode.ANCHORED,
                anchorId = saved.anchorId,
                offsetInItem = saved.offsetInItem,
                scrollTop = saved.scrollTop,
                animated = false,
                generation = activeChatGeneration,
                shouldFollowOnInit = false,
            )
        }

        activeChatMode = ChatScrollMode.PINNED_BOTTOM
        activeChatAnchorId = null
        activeChatOffsetInItem = 0
        return ChatEnterPlan(
            mode = ChatScrollMode.PINNED_BOTTOM,
            animated = false,
            generation = activeChatGeneration,
            shouldFollowOnInit = false,
        )
    }

    fun recordUserChatScroll(
        scope: String,
        pinnedBottom: Boolean,
        anchorId: Long? = null,
        offsetInItem: Int = 0,
        scrollTop: Int = 0,
    ) {
        val next = if (pinnedBottom) {
            SavedChatScrollState(mode = ChatScrollMode.PINNED_BOTTOM)
        } else {
            SavedChatScrollState(
                mode = ChatScrollMode.ANCHORED,
                anchorId = anchorId,
                offsetInItem = offsetInItem,
                scrollTop = scrollTop.coerceAtLeast(0),
            )
        }
        touchChat(scope, next)
        if (activeChatScope == scope) {
            activeChatMode = next.mode
            activeChatAnchorId = next.anchorId
            activeChatOffsetInItem = next.offsetInItem
        }
    }

    fun onIncomingMessage(
        scope: String,
        newestId: Long,
        hasNewer: Boolean,
        isJumping: Boolean,
        isDragging: Boolean,
    ): IncomingScrollAction {
        if (activeChatScope != scope) return IncomingScrollAction.NONE
        val prev = activeChatLastNewestId
        if (newestId > activeChatLastNewestId) activeChatLastNewestId = newestId
        if (newestId <= prev) return IncomingScrollAction.NONE
        if (activeChatMode != ChatScrollMode.PINNED_BOTTOM || hasNewer || isJumping || isDragging) {
            return IncomingScrollAction.NONE
        }
        return IncomingScrollAction.FOLLOW_TAIL
    }

    fun onOutboxUpdate(scope: String, pendingNonces: List<String>): Boolean {
        if (activeChatScope != scope) return false
        val prev = activeChatKnownNonces
        activeChatKnownNonces = pendingNonces.toSet()
        val hasNew = pendingNonces.any { it !in prev }
        if (hasNew) {
            activeChatMode = ChatScrollMode.PINNED_BOTTOM
            activeChatAnchorId = null
            activeChatOffsetInItem = 0
            touchChat(scope, SavedChatScrollState(mode = ChatScrollMode.PINNED_BOTTOM))
        }
        return hasNew
    }

    fun armJump(scope: String): Long {
        if (activeChatScope != scope) return 0L
        activeJumpGeneration = activeChatGeneration
        return activeChatGeneration
    }

    fun isJumpCurrent(scope: String, generation: Long): Boolean =
        activeChatScope == scope && activeChatGeneration == generation && activeJumpGeneration == generation

    fun enterSurface(surface: String, scope: String): Int {
        activeSurfaceScope[surface] = scope
        val map = surfaceMemory[surface] ?: return 0
        val saved = map[scope] ?: return 0
        map.remove(scope)
        map[scope] = saved
        return saved
    }

    fun recordUserSurfaceScroll(surface: String, scope: String, offset: Int) {
        val map = surfaceMemory.getOrPut(surface) { LinkedHashMap() }
        map.remove(scope)
        map[scope] = offset.coerceAtLeast(0)
        val cap = maxEntries.coerceAtLeast(1)
        while (map.size > cap) {
            val oldest = map.keys.first()
            map.remove(oldest)
        }
    }

    fun currentSurfaceOffset(surface: String): Int {
        val scope = activeSurfaceScope[surface] ?: return 0
        return surfaceMemory[surface]?.get(scope) ?: 0
    }

    private fun touchChat(scope: String, state: SavedChatScrollState) {
        chatMemory.remove(scope)
        chatMemory[scope] = state
        val cap = maxEntries.coerceAtLeast(1)
        while (chatMemory.size > cap) {
            val oldest = chatMemory.keys.first()
            chatMemory.remove(oldest)
        }
    }
}
