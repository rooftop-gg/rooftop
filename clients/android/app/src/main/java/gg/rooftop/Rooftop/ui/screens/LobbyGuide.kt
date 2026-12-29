package gg.rooftop.Rooftop.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import gg.rooftop.Rooftop.core.model.LobbyCard
import gg.rooftop.Rooftop.core.model.isLobby
import gg.rooftop.Rooftop.core.model.lobbyCards
import gg.rooftop.Rooftop.ui.MainTab
import gg.rooftop.Rooftop.ui.RooftopUiState
import gg.rooftop.Rooftop.ui.RooftopViewModel
import gg.rooftop.Rooftop.ui.i18n.LobbyWords
import gg.rooftop.Rooftop.ui.i18n.UiStrings
import gg.rooftop.Rooftop.ui.i18n.lobbyWordsFor
import gg.rooftop.Rooftop.ui.theme.LocalRooftopPalette
import kotlinx.coroutines.launch

/** Under this height, in dp for a text of the usual size, a conversation keeps all its room. */
private const val CHAT_ROOM_DP = 480

/**
 * The guide of the Lobby, for its call and for its conversation: gives what to draw in a room of the server at [base], null
 * when it is not the Lobby of the server on screen. Hidden, it stays so on this phone until one asks for it again.
 */
@Composable
internal fun rememberLobbyGuide(
    ui: RooftopUiState,
    strings: UiStrings,
    viewModel: RooftopViewModel,
    onFeedback: () -> Unit,
): (room: String, base: String, inChat: Boolean) -> (@Composable () -> Unit)? {
    val scope = rememberCoroutineScope()
    val space = ui.activeSpace
    val mayMakeRooms = space.caps?.manageChannels == true
    var hidden by remember { mutableStateOf(viewModel.prefs.lobbyGuideHidden) }
    var newRoom by remember(space.baseUrl) { mutableStateOf(false) }
    fun count(detail: String) {
        scope.launch { viewModel.http.countUse("ux_lobby_guide_action", detail) }
    }
    if (newRoom && mayMakeRooms) {
        RoomSheet(space.channels, space.categories, null, strings, viewModel::changeServer, firstKind = "voice") { newRoom = false }
    }
    return { room, base, inChat ->
        if (base != space.baseUrl || !space.channels.isLobby(room)) null
        else {
            {
                val config = LocalConfiguration.current
                if (!inChat || config.screenHeightDp >= CHAT_ROOM_DP * config.fontScale) {
                    LobbyGuide(
                        hidden = hidden,
                        cards = lobbyCards(mayMakeRooms),
                        words = lobbyWordsFor(strings),
                        // In the call, the grid around it has its own margins.
                        modifier = if (inChat) Modifier.padding(horizontal = 12.dp, vertical = 8.dp) else Modifier,
                        onHide = { hide ->
                            hidden = hide
                            viewModel.prefs.lobbyGuideHidden = hide
                            count("toggle_guide")
                        },
                        onCard = { card ->
                            count(card.counted)
                            when (card) {
                                LobbyCard.PROFILE -> viewModel.selectTab(MainTab.PROFILE)
                                LobbyCard.ROOM -> newRoom = true
                                LobbyCard.FEEDBACK -> onFeedback()
                            }
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun LobbyGuide(
    hidden: Boolean,
    cards: List<LobbyCard>,
    words: LobbyWords,
    modifier: Modifier,
    onHide: (Boolean) -> Unit,
    onCard: (LobbyCard) -> Unit,
) {
    val p = LocalRooftopPalette.current
    // The grid of the call gives its full width: the pill keeps its own inside it.
    if (hidden) Box(modifier) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .clip(CircleShape)
                .background(p.accent.copy(alpha = 0.09f))
                .border(1.dp, p.accent.copy(alpha = 0.27f), CircleShape)
                .clickable(role = Role.Button) { onHide(false) }
                .heightIn(min = 40.dp)
                .padding(horizontal = 14.dp),
        ) {
            Star()
            Text(words.show, color = p.t2, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        }
    } else Open(cards, words, modifier, { onHide(true) }, onCard)
}

@Composable
private fun Open(cards: List<LobbyCard>, words: LobbyWords, modifier: Modifier, onHide: () -> Unit, onCard: (LobbyCard) -> Unit) {
    val p = LocalRooftopPalette.current
    val shape = RoundedCornerShape(14.dp)
    Column(modifier.fillMaxWidth().clip(shape).background(p.s1).border(1.dp, p.accent.copy(alpha = 0.27f), shape).padding(bottom = 12.dp)) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.padding(start = 12.dp),
        ) {
            Star()
            Text(words.title, color = p.t1, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).semantics { heading() })
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier.clickable(role = Role.Button, onClick = onHide).heightIn(min = 44.dp).padding(horizontal = 14.dp),
            ) {
                Text(words.hide, color = p.t3, fontSize = 13.sp, fontWeight = FontWeight.Medium)
            }
        }
        // Side by side, sliding: three cards take the height of one.
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp).height(IntrinsicSize.Max),
        ) {
            cards.forEach { card -> Card(words.of(card)) { onCard(card) } }
        }
    }
}

@Composable
private fun Card(said: LobbyWords.Card, onOpen: () -> Unit) {
    val p = LocalRooftopPalette.current
    val shape = RoundedCornerShape(12.dp)
    Column(
        verticalArrangement = Arrangement.spacedBy(3.dp),
        modifier = Modifier.width(216.dp).fillMaxHeight().clip(shape).background(p.s2).border(1.dp, p.hairline, shape)
            .clickable(role = Role.Button, onClick = onOpen).padding(10.dp),
    ) {
        Text(said.title, color = p.t1, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        Text(said.about, color = p.t2, fontSize = 12.sp, lineHeight = 16.sp)
        Spacer(Modifier.weight(1f))
        Text(said.go, color = p.accentSoft, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
    }
}

/** An ornament, which a screen reader leaves out. */
@Composable
private fun Star() {
    Text("✦", color = LocalRooftopPalette.current.accentSoft, fontSize = 13.sp, modifier = Modifier.clearAndSetSemantics { })
}
