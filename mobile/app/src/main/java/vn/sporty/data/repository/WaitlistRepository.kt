package vn.sporty.data.repository

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.time.LocalDate
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import vn.sporty.BuildConfig
import vn.sporty.MainActivity
import vn.sporty.R
import vn.sporty.data.local.SlotWatchDao
import vn.sporty.data.local.SlotWatchEntity
import vn.sporty.data.remote.SportySocketEvent
import vn.sporty.device.WaitlistCheckWorker
import vn.sporty.di.FeatureFlags
import vn.sporty.domain.model.ObservedSlotState
import vn.sporty.domain.model.SlotItem
import vn.sporty.domain.model.SlotWatchRecord
import vn.sporty.domain.model.SlotWatchStatus
import vn.sporty.domain.model.SportField
import vn.sporty.domain.model.isSlotElapsed

sealed interface WaitlistActionOutcome {
    data class Added(val record: SlotWatchRecord) : WaitlistActionOutcome
    data class Removed(val fieldId: Int, val startTime: String) : WaitlistActionOutcome
    data class Rejected(val message: String) : WaitlistActionOutcome
}

object WaitlistStateMachine {
    fun observeState(slot: SlotItem): ObservedSlotState = when {
        slot.isTournamentBlocked -> ObservedSlotState.TOURNAMENT_BLOCKED
        slot.isElapsed -> ObservedSlotState.ELAPSED
        slot.isHeld -> ObservedSlotState.BUSY_HELD
        slot.isBooked -> ObservedSlotState.BUSY_BOOKED
        else -> ObservedSlotState.AVAILABLE
    }

    /**
     * Pure transition evaluator for Smart Waitlist:
     * - BUSY_HELD -> BUSY_BOOKED updates silently (never notifies).
     * - UNKNOWN (network/server failure) never triggers notification.
     * - TOURNAMENT_BLOCKED or ELAPSED expires watch without notification.
     * - Only BUSY_* -> AVAILABLE on WATCHING watches notifies once.
     */
    fun shouldNotifyAvailability(
        currentStatus: SlotWatchStatus,
        previousState: ObservedSlotState,
        newState: ObservedSlotState,
    ): Boolean {
        if (currentStatus != SlotWatchStatus.WATCHING) return false
        if (newState != ObservedSlotState.AVAILABLE) return false
        return previousState == ObservedSlotState.BUSY_HELD ||
            previousState == ObservedSlotState.BUSY_BOOKED ||
            previousState == ObservedSlotState.UNKNOWN
    }
}

class WaitlistRepository(
    private val context: Context,
    private val catalogRepository: CatalogRepository,
    private val authRepository: AuthRepository,
    private val dao: SlotWatchDao,
    private val serverUrl: String = BuildConfig.SERVER,
    private val clockMillis: () -> Long = { System.currentTimeMillis() },
) {
    private val checkMutex = Mutex()
    private val _watches = MutableStateFlow<List<SlotWatchRecord>>(emptyList())
    val watches: StateFlow<List<SlotWatchRecord>> = _watches.asStateFlow()

    suspend fun refreshWatches(): List<SlotWatchRecord> {
        val owner = authRepository.ownerKey
        if (owner == "guest" || authRepository.currentToken.isNullOrBlank()) {
            _watches.value = emptyList()
            return emptyList()
        }
        val list = dao.getWatchesForOwner(serverUrl, owner).map { it.toDomain() }
        _watches.value = list
        return list
    }

    suspend fun toggleWatch(field: SportField, date: LocalDate, slot: SlotItem): WaitlistActionOutcome {
        if (!FeatureFlags.waitlistEnabled) {
            return WaitlistActionOutcome.Rejected("Tính năng báo khi sân trống hiện đang tạm tắt.")
        }
        val owner = authRepository.ownerKey
        if (owner == "guest" || authRepository.currentToken.isNullOrBlank()) {
            return WaitlistActionOutcome.Rejected("Vui lòng đăng nhập để dùng tính năng báo khi sân trống.")
        }
        val existing = dao.findWatch(
            serverUrl = serverUrl,
            owner = owner,
            fieldId = field.id,
            bookingDate = date.toString(),
            startTime = slot.startTime.take(5),
            endTime = slot.endTime.take(5),
        )
        if (existing != null) {
            dao.deleteById(existing.id)
            refreshWatches()
            syncWorkerSchedule()
            return WaitlistActionOutcome.Removed(field.id, slot.startTime.take(5))
        }

        val observed = WaitlistStateMachine.observeState(slot)
        if (observed == ObservedSlotState.ELAPSED) {
            return WaitlistActionOutcome.Rejected("Khung giờ đã qua, không thể theo dõi.")
        }
        if (observed == ObservedSlotState.TOURNAMENT_BLOCKED) {
            return WaitlistActionOutcome.Rejected("Khung giờ đang khóa phục vụ giải đấu.")
        }
        if (observed == ObservedSlotState.AVAILABLE) {
            return WaitlistActionOutcome.Rejected("Khung giờ này đang trống, bạn có thể chọn đặt ngay.")
        }

        val now = clockMillis()
        val entity = SlotWatchEntity(
            serverUrl = serverUrl,
            owner = owner,
            fieldId = field.id,
            fieldName = field.name,
            branchName = field.branchName,
            bookingDate = date.toString(),
            startTime = slot.startTime.take(5),
            endTime = slot.endTime.take(5),
            lastKnownState = observed.name,
            status = SlotWatchStatus.WATCHING.name,
            lastCheckedAt = now,
            notifiedAt = null,
            createdAt = now,
        )
        val newId = dao.upsertWatch(entity)
        refreshWatches()
        syncWorkerSchedule()
        return WaitlistActionOutcome.Added(entity.copy(id = newId).toDomain())
    }

    suspend fun removeWatch(id: Long) {
        dao.deleteById(id)
        refreshWatches()
        syncWorkerSchedule()
    }

    suspend fun clearAllForOwnerOnLogout(targetOwner: String) {
        WaitlistCheckWorker.cancelAll(context)
        runCatching {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val active = dao.getWatchesForOwner(serverUrl, targetOwner)
            active.forEach { nm.cancel(notificationIdFor(it.id)) }
        }
        dao.deleteAllForOwner(serverUrl, targetOwner)
        _watches.value = emptyList()
    }

    suspend fun onSocketEvent(event: SportySocketEvent) {
        if (!FeatureFlags.waitlistEnabled) return
        val filterFieldId: Int?
        val filterDate: String?
        when (event) {
            is SportySocketEvent.SlotChanged -> {
                filterFieldId = event.fieldId.takeIf { it > 0 }
                filterDate = event.date.takeIf { it.isNotBlank() }
            }
            is SportySocketEvent.BookingChanged -> {
                filterFieldId = event.fieldId.takeIf { it > 0 }
                filterDate = null
            }
            is SportySocketEvent.Reconnected -> {
                filterFieldId = null
                filterDate = null
            }
            else -> return
        }
        checkActiveWatches(filterFieldId = filterFieldId, filterDate = filterDate)
    }

    suspend fun checkActiveWatches(filterFieldId: Int? = null, filterDate: String? = null): Int {
        if (!FeatureFlags.waitlistEnabled) return 0
        return checkMutex.withLock {
            val owner = authRepository.ownerKey
            if (owner == "guest" || authRepository.currentToken.isNullOrBlank()) {
                WaitlistCheckWorker.cancelAll(context)
                return@withLock 0
            }

            val watches = dao.getActiveWatches(serverUrl, owner)
            if (watches.isEmpty()) {
                WaitlistCheckWorker.cancelAll(context)
                return@withLock 0
            }

            val candidates = watches.filter { w ->
                (filterFieldId == null || w.fieldId == filterFieldId) &&
                    (filterDate == null || w.bookingDate == filterDate)
            }
            if (candidates.isEmpty()) return@withLock 0

            val now = clockMillis()
            val validToQuery = mutableListOf<SlotWatchEntity>()
            for (w in candidates) {
                val parsedDate = runCatching { LocalDate.parse(w.bookingDate) }.getOrNull()
                if (parsedDate == null || isSlotElapsed(parsedDate, w.startTime)) {
                    dao.markExpired(w.id, ObservedSlotState.ELAPSED.name, now)
                } else {
                    validToQuery.add(w)
                }
            }

            // Coalesce REST checks by (fieldId, bookingDate) and cap per cycle
            val grouped = validToQuery.groupBy { it.fieldId to it.bookingDate }
                .entries
                .take(MAX_GROUPS_PER_CHECK)
            var notifiedCount = 0

            for ((key, groupWatches) in grouped) {
                val (fieldId, dateStr) = key
                val date = LocalDate.parse(dateStr)
                val liveSlots = runCatching {
                    catalogRepository.getFieldSlots(fieldId, date, 0L)
                }.getOrNull() ?: continue // Never treat network failure as available

                val slotByHour = liveSlots.associateBy { it.startTime.take(5) }
                for (w in groupWatches) {
                    if (authRepository.ownerKey != owner) break
                    val liveSlot = slotByHour[w.startTime.take(5)] ?: continue
                    val prevState = runCatching { ObservedSlotState.valueOf(w.lastKnownState) }
                        .getOrDefault(ObservedSlotState.UNKNOWN)
                    val newState = WaitlistStateMachine.observeState(liveSlot)

                    when {
                        newState == ObservedSlotState.ELAPSED || newState == ObservedSlotState.TOURNAMENT_BLOCKED -> {
                            dao.markExpired(w.id, newState.name, now)
                        }
                        WaitlistStateMachine.shouldNotifyAvailability(SlotWatchStatus.WATCHING, prevState, newState) -> {
                            val updated = dao.markNotifiedIfWatching(w.id, now)
                            if (updated == 1 && authRepository.ownerKey == owner) {
                                postSlotAvailableNotification(w)
                                notifiedCount++
                            }
                        }
                        else -> {
                            dao.updateObservedState(w.id, newState.name, now)
                        }
                    }
                }
            }

            refreshWatches()
            syncWorkerSchedule()
            notifiedCount
        }
    }

    private suspend fun syncWorkerSchedule() {
        val owner = authRepository.ownerKey
        if (owner == "guest") {
            WaitlistCheckWorker.cancelAll(context)
            return
        }
        val active = dao.getActiveWatches(serverUrl, owner)
        if (active.isEmpty()) {
            WaitlistCheckWorker.cancelAll(context)
        } else {
            WaitlistCheckWorker.schedulePeriodic(context)
        }
    }

    private fun postSlotAvailableNotification(watch: SlotWatchEntity) {
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        ensureChannel(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_WAITLIST_FIELD_ID, watch.fieldId)
            putExtra(EXTRA_WAITLIST_DATE, watch.bookingDate)
            putExtra(EXTRA_WAITLIST_SLOT, watch.startTime)
            putExtra(EXTRA_WAITLIST_OWNER, watch.owner)
        }
        val pi = PendingIntent.getActivity(
            context,
            notificationIdFor(watch.id),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.mark)
            .setContentTitle("Khung giờ ${watch.startTime} vừa mở lại")
            .setContentText("${watch.fieldName} ngày ${watch.bookingDate} đang trống. Nhấn để kiểm tra và đặt ngay.")
            .setStyle(
                NotificationCompat.BigTextStyle().bigText(
                    "${watch.fieldName} (${watch.branchName}) khung ${watch.startTime}–${watch.endTime} ngày ${watch.bookingDate} vừa có người hủy/nhả chỗ. Hệ thống chưa giữ chỗ trước — nhấn để kiểm tra lại và đặt ngay.",
                ),
            )
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        nm.notify(notificationIdFor(watch.id), notification)
    }

    private fun SlotWatchEntity.toDomain() = SlotWatchRecord(
        id = id,
        serverUrl = serverUrl,
        owner = owner,
        fieldId = fieldId,
        fieldName = fieldName,
        branchName = branchName,
        bookingDate = runCatching { LocalDate.parse(bookingDate) }.getOrDefault(LocalDate.now()),
        startTime = startTime,
        endTime = endTime,
        lastKnownState = runCatching { ObservedSlotState.valueOf(lastKnownState) }.getOrDefault(ObservedSlotState.UNKNOWN),
        status = runCatching { SlotWatchStatus.valueOf(status) }.getOrDefault(SlotWatchStatus.WATCHING),
        lastCheckedAt = lastCheckedAt,
        notifiedAt = notifiedAt,
        createdAt = createdAt,
    )

    companion object {
        const val CHANNEL_ID = "sporty_slot_waitlist"
        const val MAX_GROUPS_PER_CHECK = 6
        const val EXTRA_WAITLIST_FIELD_ID = "waitlistFieldId"
        const val EXTRA_WAITLIST_DATE = "waitlistDate"
        const val EXTRA_WAITLIST_SLOT = "waitlistSlot"
        const val EXTRA_WAITLIST_OWNER = "waitlistOwner"

        fun notificationIdFor(watchId: Long): Int = 30_000 + (watchId % 10_000).toInt()

        fun ensureChannel(context: Context) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_ID,
                        "Báo khi sân trống SPORTY",
                        NotificationManager.IMPORTANCE_HIGH,
                    ).apply {
                        description = "Thông báo một lần khi khung giờ sân bạn đang theo dõi trống trở lại."
                    },
                )
            }
        }
    }
}
