package vn.sporty.device

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.CalendarContract
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.MultiFormatWriter
import java.io.File
import java.io.FileOutputStream
import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import vn.sporty.MainActivity
import vn.sporty.R
import vn.sporty.SportyApplication
import vn.sporty.domain.model.BookingStatusGroup
import vn.sporty.domain.model.BookingTicket
import vn.sporty.domain.model.VN_ZONE
import vn.sporty.domain.model.endTimeOfSlot

object QrBitmapGenerator {
    fun createQrBitmap(content: String, sizePx: Int = 560): Bitmap? {
        if (content.isBlank()) return null
        return runCatching {
            val hints = mapOf(
                EncodeHintType.CHARACTER_SET to "UTF-8",
                EncodeHintType.MARGIN to 1,
            )
            val matrix = MultiFormatWriter().encode(content, BarcodeFormat.QR_CODE, sizePx, sizePx, hints)
            val width = matrix.width
            val height = matrix.height
            val pixels = IntArray(width * height)
            for (y in 0 until height) {
                val offset = y * width
                for (x in 0 until width) {
                    pixels[offset + x] = if (matrix[x, y]) Color.BLACK else Color.WHITE
                }
            }
            Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).apply {
                setPixels(pixels, 0, width, 0, 0, width, height)
            }
        }.getOrNull()
    }
}

object ExternalActionsHelper {
    private val imageHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(15, TimeUnit.SECONDS)
        .build()

    fun copyToClipboard(context: Context, label: String, text: String) {
        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
        cm.setPrimaryClip(ClipData.newPlainText(label, text))
    }

    fun openDirections(context: Context, lat: Double?, lng: Double?, label: String) {
        if (lat != null && lng != null) {
            val encodedLabel = Uri.encode(label)
            val geoUri = Uri.parse("geo:$lat,$lng?q=$lat,$lng($encodedLabel)")
            val mapsIntent = Intent(Intent.ACTION_VIEW, geoUri).apply {
                setPackage("com.google.android.apps.maps")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (mapsIntent.resolveActivity(context.packageManager) != null) {
                context.startActivity(mapsIntent)
                return
            }
            val genericGeo = Intent(Intent.ACTION_VIEW, geoUri).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            if (genericGeo.resolveActivity(context.packageManager) != null) {
                context.startActivity(genericGeo)
                return
            }
            val webMaps = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://www.google.com/maps/dir/?api=1&destination=$lat,$lng"),
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            if (webMaps.resolveActivity(context.packageManager) != null) {
                context.startActivity(webMaps)
                return
            }
            val osmWeb = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://www.openstreetmap.org/?mlat=$lat&mlon=$lng#map=16/$lat/$lng"),
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            runCatching { context.startActivity(osmWeb) }
        } else {
            val q = Uri.encode(label)
            val searchIntent = Intent(
                Intent.ACTION_VIEW,
                Uri.parse("https://www.google.com/maps/search/?api=1&query=$q"),
            ).apply { addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) }
            runCatching { context.startActivity(searchIntent) }
        }
    }

    fun shareText(context: Context, title: String, text: String) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, title)
            putExtra(Intent.EXTRA_TEXT, text)
        }
        val chooser = Intent.createChooser(send, "Chia sẻ").apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(chooser) }
    }

    fun addBookingToCalendar(context: Context, ticket: BookingTicket) {
        val startHour = ticket.startTime.take(5).ifBlank { "08:00" }
        val endHour = ticket.endTime.take(5).ifBlank { endTimeOfSlot(startHour) }
        val startTime = runCatching { LocalTime.parse(startHour) }.getOrDefault(LocalTime.of(8, 0))
        val endTime = runCatching { LocalTime.parse(endHour) }.getOrDefault(startTime.plusHours(1))
        val startMs = ticket.date.atTime(startTime).atZone(VN_ZONE).toInstant().toEpochMilli()
        val endDate = if (!endTime.isAfter(startTime)) ticket.date.plusDays(1) else ticket.date
        val endMs = endDate.atTime(endTime).atZone(VN_ZONE).toInstant().toEpochMilli()

        val intent = Intent(Intent.ACTION_INSERT).apply {
            data = CalendarContract.Events.CONTENT_URI
            putExtra(CalendarContract.Events.TITLE, "SPORTY • ${ticket.fieldName} (${ticket.bookingCode})")
            putExtra(
                CalendarContract.Events.EVENT_LOCATION,
                listOf(ticket.branchName, ticket.branchAddress).filter { it.isNotBlank() }.joinToString(" - "),
            )
            putExtra(
                CalendarContract.Events.DESCRIPTION,
                "Mã đơn: ${ticket.bookingCode}\nKhung giờ: ${ticket.slots.joinToString(", ")}\nTrạng thái: ${ticket.bookingStatus}",
            )
            putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, startMs)
            putExtra(CalendarContract.EXTRA_EVENT_END_TIME, endMs)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }

    private suspend fun fetchBitmap(url: String): Bitmap? = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url(url).build()
            imageHttpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                val bytes = resp.body?.bytes() ?: return@use null
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            }
        }.getOrNull()
    }

    suspend fun saveQrToGallery(context: Context, imageUrl: String, fileBaseName: String): Result<String> =
        withContext(Dispatchers.IO) {
            val bmp = fetchBitmap(imageUrl)
                ?: return@withContext Result.failure(IllegalStateException("Không tải được ảnh VietQR."))
            val fileName = "${fileBaseName}_${System.currentTimeMillis()}.png"
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/SPORTY")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                ?: return@withContext Result.failure(IllegalStateException("Không thể ghi vào Thư viện ảnh."))
            runCatching {
                resolver.openOutputStream(uri)?.use { out ->
                    bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
                } ?: throw IllegalStateException("Không mở được luồng lưu ảnh.")
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                }
                "Đã lưu ảnh VietQR vào Thư viện ảnh ($fileName)"
            }
        }

    suspend fun shareQrImage(context: Context, imageUrl: String, caption: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            val bmp = fetchBitmap(imageUrl)
            if (bmp == null) {
                shareText(context, "Thanh toán VietQR SPORTY", "$caption\n$imageUrl")
                return@withContext Result.success(Unit)
            }
            val dir = File(context.cacheDir, "shared_qr").apply { mkdirs() }
            val file = File(dir, "vietqr_${System.currentTimeMillis()}.png")
            FileOutputStream(file).use { out ->
                bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
            }
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_TEXT, caption)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(intent, "Chia sẻ mã VietQR").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
            Result.success(Unit)
        }
}

class BookingReminderWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result {
        val ctx = applicationContext
        val app = ctx.applicationContext as? SportyApplication ?: return Result.success()
        val prefs = app.container.preferencesManager.preferencesFlow.first()
        if (!prefs.reminderEnabled) return Result.success()
        val targetEpoch = inputData.getLong("atEpochSec", 0L)
        if (targetEpoch > 0L && Instant.now().epochSecond >= targetEpoch) return Result.success()

        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return Result.success()
        }

        val bookingId = inputData.getInt("bookingId", 0)
        if (bookingId <= 0) return Result.success()
        if (app.container.authRepository.currentToken.isNullOrBlank()) return Result.success()

        val ticket = runCatching { app.container.bookingRepository.getPaymentStatus(bookingId) }.getOrNull()
            ?: return Result.retry()
        if (ticket.group != BookingStatusGroup.UPCOMING) return Result.success()

        ensureChannel(ctx)
        val openIntent = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("bookingId", bookingId)
        }
        val pi = PendingIntent.getActivity(
            ctx,
            bookingId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.mark)
            .setContentTitle("Sắp đến giờ ra sân • ${ticket.fieldName}")
            .setContentText("Đơn ${ticket.bookingCode} lúc ${ticket.startTime} (${ticket.branchName}). Nhớ mang mã QR check-in!")
            .setStyle(
                NotificationCompat.BigTextStyle().bigText(
                    "Đơn ${ticket.bookingCode} tại ${ticket.fieldName} sẽ bắt đầu lúc ${ticket.startTime}. Bấm để mở vé QR check-in.",
                ),
            )
            .setContentIntent(pi)
            .setAutoCancel(true)
            .build()
        nm.notify(bookingId, notification)
        return Result.success()
    }

    companion object {
        const val CHANNEL_ID = "sporty_booking_reminders"
        private const val WORK_TAG = "sporty-booking-reminders"

        fun ensureChannel(context: Context) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(
                        CHANNEL_ID,
                        "Nhắc lịch đặt sân SPORTY",
                        NotificationManager.IMPORTANCE_HIGH,
                    ),
                )
            }
        }

        fun scheduleForUpcoming(context: Context, tickets: List<BookingTicket>) {
            val wm = WorkManager.getInstance(context)
            val now = Instant.now()
            for (ticket in tickets) {
                val workName = "sporty-reminder-${ticket.id}"
                if (ticket.group != BookingStatusGroup.UPCOMING || ticket.id <= 0) {
                    wm.cancelUniqueWork(workName)
                    continue
                }
                val startTime = runCatching { LocalTime.parse(ticket.startTime.take(5)) }.getOrNull() ?: continue
                val startInstant = ticket.date.atTime(startTime).atZone(VN_ZONE).toInstant()
                val secondsUntilMatch = Duration.between(now, startInstant).seconds
                if (secondsUntilMatch <= 1800L) {
                    wm.cancelUniqueWork(workName)
                    continue
                }
                val req = OneTimeWorkRequestBuilder<BookingReminderWorker>()
                    .addTag(WORK_TAG)
                    .setInitialDelay(secondsUntilMatch - 1800L, TimeUnit.SECONDS)
                    .setInputData(
                        workDataOf(
                            "bookingId" to ticket.id,
                            "atEpochSec" to startInstant.epochSecond,
                        ),
                    )
                    .build()
                wm.enqueueUniqueWork(workName, ExistingWorkPolicy.REPLACE, req)
            }
        }

        fun cancelAll(context: Context) {
            WorkManager.getInstance(context).cancelAllWorkByTag(WORK_TAG)
        }
    }
}
