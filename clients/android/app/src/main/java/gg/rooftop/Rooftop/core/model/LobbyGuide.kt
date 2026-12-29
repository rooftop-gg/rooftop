package gg.rooftop.Rooftop.core.model

/** What the guide of the Lobby offers, and what each choice is counted as (`server/counts/steps.ts`). */
enum class LobbyCard(val counted: String) { PROFILE("profile"), ROOM("create_room"), FEEDBACK("feedback") }

/** Only who may make a room is offered to, as in the list of rooms. */
fun lobbyCards(mayMakeRooms: Boolean): List<LobbyCard> = LobbyCard.entries.filter { it != LobbyCard.ROOM || mayMakeRooms }

/** The voice room everyone comes in by, as the web tells it (`isUniversalLobbyRoom`, `src/app/core.ts`): not someone's own, nor a text room of that name. */
val Channel.isLobby: Boolean get() = kind == "voice" && owner.isNullOrEmpty() && name.trim().equals("lobby", ignoreCase = true)

/** Whether a conversation, or a call, is the Lobby's. */
fun List<Channel>.isLobby(conversation: String): Boolean = roomOfConversation(conversation)?.isLobby == true
