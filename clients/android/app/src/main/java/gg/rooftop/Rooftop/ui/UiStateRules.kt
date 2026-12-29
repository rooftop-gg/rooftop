package gg.rooftop.Rooftop.ui

import gg.rooftop.Rooftop.ui.i18n.UiStrings

/** Where a list asked from the server is: an empty one is only "nothing" once it answered. */
enum class ListLoad { LOADING, READY, FAILED }

internal fun loadOf(answer: List<*>?): ListLoad = if (answer == null) ListLoad.FAILED else ListLoad.READY

/** What an empty list says in its place. */
internal fun emptyListNotice(load: ListLoad, strings: UiStrings): String = when (load) {
    ListLoad.LOADING -> strings.loading
    ListLoad.READY -> strings.noResults
    ListLoad.FAILED -> strings.offlineTitle
}

/** The word of the dot of a person: both come from the same [status] (`Person.effectiveStatus`). */
internal fun UiStrings.statusWord(status: String): String = when (status) {
    "online" -> online
    "away" -> away
    "busy" -> busy
    "invisible" -> invisible
    else -> offline
}

/** The number tells two identical messages in a row apart. */
internal fun RooftopUiState.withToast(message: String, retry: (() -> Unit)? = null): RooftopUiState =
    copy(toastMessage = message, toastRetry = retry, toastSeq = toastSeq + 1L)

/** A message that finished showing never takes away the one that replaced it. */
internal fun RooftopUiState.withoutToast(seq: Long?): RooftopUiState =
    if (seq == null || toastSeq == seq) copy(toastMessage = null, toastRetry = null) else this
