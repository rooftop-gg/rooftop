package gg.rooftop.Rooftop

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import gg.rooftop.Rooftop.core.model.CatchupChannelItem
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native Android home screen widget showing active Rooftop voice rooms across the user's spaces
 * with 1-tap join deep links (`rooftop://join-voice/<slug>/<channelId>`).
 * Strictly zero fake data: when nobody is in voice, renders an honest empty prompt to open Rooftop.
 */
class RooftopVoiceWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        val rooms = readCachedRooms(context)
        for (id in appWidgetIds) {
            appWidgetManager.updateAppWidget(id, buildRemoteViews(context, rooms))
        }
    }

    data class WidgetVoiceRoom(
        val slug: String,
        val serverName: String,
        val channelId: String,
        val channelName: String,
        val liveCount: Int,
        val membersLabel: String,
    )

    companion object {
        private const val PREFS_NAME = "rooftop.voice_widget"
        private const val KEY_ROOMS_JSON = "live_rooms_json"

        fun updateFromCatchup(context: Context, items: List<CatchupChannelItem>) {
            val live = items.filter { it.liveCount > 0 }.take(3).map { item ->
                val who = item.liveMembers.joinToString(", ") { it.name }.ifBlank { "${item.liveCount}" }
                WidgetVoiceRoom(
                    slug = item.serverSlug,
                    serverName = item.serverName,
                    channelId = item.channelId,
                    channelName = item.channelName,
                    liveCount = item.liveCount,
                    membersLabel = who,
                )
            }
            saveRooms(context, live)
            refreshAllWidgets(context, live)
        }

        fun clearOnSignOut(context: Context) {
            saveRooms(context, emptyList())
            refreshAllWidgets(context, emptyList())
        }

        internal fun serializeRooms(rooms: List<WidgetVoiceRoom>): String {
            val arr = JSONArray()
            for (r in rooms.take(3)) {
                arr.put(JSONObject().apply {
                    put("slug", r.slug)
                    put("serverName", r.serverName)
                    put("channelId", r.channelId)
                    put("channelName", r.channelName)
                    put("liveCount", r.liveCount)
                    put("membersLabel", r.membersLabel)
                })
            }
            return arr.toString()
        }

        internal fun deserializeRooms(raw: String?): List<WidgetVoiceRoom> {
            if (raw.isNullOrBlank()) return emptyList()
            return runCatching {
                val arr = JSONArray(raw)
                buildList {
                    for (i in 0 until arr.length().coerceAtMost(3)) {
                        val o = arr.getJSONObject(i)
                        val slug = o.optString("slug", "")
                        val chId = o.optString("channelId", "")
                        if (slug.isBlank() || chId.isBlank()) continue
                        add(
                            WidgetVoiceRoom(
                                slug = slug,
                                serverName = o.optString("serverName", slug),
                                channelId = chId,
                                channelName = o.optString("channelName", chId),
                                liveCount = o.optInt("liveCount", 0),
                                membersLabel = o.optString("membersLabel", ""),
                            )
                        )
                    }
                }
            }.getOrDefault(emptyList())
        }

        private fun saveRooms(context: Context, rooms: List<WidgetVoiceRoom>) {
            context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_ROOMS_JSON, serializeRooms(rooms))
                .apply()
        }

        private fun readCachedRooms(context: Context): List<WidgetVoiceRoom> {
            val raw = context.applicationContext
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_ROOMS_JSON, null)
            return deserializeRooms(raw)
        }

        private fun refreshAllWidgets(context: Context, rooms: List<WidgetVoiceRoom>) {
            runCatching {
                val appCtx = context.applicationContext
                val mgr = AppWidgetManager.getInstance(appCtx) ?: return
                val ids = mgr.getAppWidgetIds(ComponentName(appCtx, RooftopVoiceWidgetProvider::class.java))
                if (ids.isEmpty()) return
                val views = buildRemoteViews(appCtx, rooms)
                for (id in ids) {
                    mgr.updateAppWidget(id, views)
                }
            }
        }

        private fun buildRemoteViews(context: Context, rooms: List<WidgetVoiceRoom>): RemoteViews {
            val views = RemoteViews(context.packageName, R.layout.widget_rooftop_voice)
            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            }
            val openAppPi = PendingIntent.getActivity(
                context,
                9100,
                openAppIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            views.setOnClickPendingIntent(R.id.widget_root, openAppPi)

            val totalLive = rooms.sumOf { it.liveCount }
            if (rooms.isEmpty()) {
                views.setViewVisibility(R.id.widget_live_badge, View.GONE)
                views.setViewVisibility(R.id.widget_empty, View.VISIBLE)
                views.setViewVisibility(R.id.widget_row_1, View.GONE)
                views.setViewVisibility(R.id.widget_row_2, View.GONE)
                views.setViewVisibility(R.id.widget_row_3, View.GONE)
            } else {
                views.setViewVisibility(R.id.widget_live_badge, View.VISIBLE)
                views.setTextViewText(R.id.widget_live_badge, "● $totalLive")
                views.setViewVisibility(R.id.widget_empty, View.GONE)

                val rowIds = listOf(
                    Triple(R.id.widget_row_1, R.id.widget_row_1_title, R.id.widget_row_1_sub),
                    Triple(R.id.widget_row_2, R.id.widget_row_2_title, R.id.widget_row_2_sub),
                    Triple(R.id.widget_row_3, R.id.widget_row_3_title, R.id.widget_row_3_sub),
                )
                rowIds.forEachIndexed { idx, (rowId, titleId, subId) ->
                    val room = rooms.getOrNull(idx)
                    if (room == null) {
                        views.setViewVisibility(rowId, View.GONE)
                    } else {
                        views.setViewVisibility(rowId, View.VISIBLE)
                        views.setTextViewText(titleId, room.channelName)
                        val sub = "${room.serverName} · ${room.membersLabel}"
                        views.setTextViewText(subId, sub)
                        val joinUri = Uri.parse("rooftop://join-voice/${Uri.encode(room.slug)}/${Uri.encode(room.channelId)}")
                        val joinIntent = Intent(Intent.ACTION_VIEW, joinUri, context, MainActivity::class.java).apply {
                            putExtra(PushService.EXTRA_INTERNAL_TOKEN, PushService.internalToken(context))
                            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
                        }
                        val joinPi = PendingIntent.getActivity(
                            context,
                            9200 + idx,
                            joinIntent,
                            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                        )
                        views.setOnClickPendingIntent(rowId, joinPi)
                    }
                }
            }
            return views
        }
    }
}
