package vn.sporty.device

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import vn.sporty.domain.analytics.WrappedCalculator
import vn.sporty.domain.model.WrappedReport
import vn.sporty.domain.model.WrappedShareOptions

/**
 * Generates privacy-safe 1080x1350 SPORTY Wrapped summary PNG for Android Sharesheet.
 * Strictly omits booking codes, QR payloads, phone numbers, and user GPS/address.
 */
object WrappedShareHelper {

    fun renderWrappedBitmap(
        report: WrappedReport,
        displayName: String?,
        options: WrappedShareOptions,
    ): Bitmap {
        val width = 1080
        val height = 1350
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(
                0f,
                0f,
                width.toFloat(),
                height.toFloat(),
                intArrayOf(Color.parseColor("#0B1511"), Color.parseColor("#0E2D20"), Color.parseColor("#087A4B")),
                floatArrayOf(0f, 0.55f, 1f),
                Shader.TileMode.CLAMP,
            )
        }
        canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), bgPaint)

        val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(38, 46, 204, 113)
        }
        canvas.drawCircle(920f, 180f, 240f, glowPaint)

        val brandPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#2ECC71")
            textSize = 42f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            letterSpacing = 0.08f
        }
        canvas.drawText("SPORTY WRAPPED", 72f, 118f, brandPaint)

        val titlePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 72f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        canvas.drawText(report.periodLabel, 72f, 205f, titlePaint)

        val subPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#BFEAD3")
            textSize = 36f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
        }
        val headerSub = if (options.hideName || displayName.isNullOrBlank()) {
            "Tổng kết hoạt động thể thao của bạn"
        } else {
            "Tổng kết hoạt động của $displayName"
        }
        canvas.drawText(headerSub, 72f, 265f, subPaint)

        val cardBg = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(46, 255, 255, 255)
        }
        val cardStroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            color = Color.argb(72, 255, 255, 255)
        }
        val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#BCE7D0")
            textSize = 30f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
        }
        val valuePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 54f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }

        val moneyDisplay = if (options.hideMoney) {
            "Đã ẩn theo lựa chọn"
        } else {
            report.paidComparison.currentDisplay
        }

        val cards = listOf(
            "Lượt đặt hợp lệ" to "${report.bookingCount} lượt",
            "Tổng giờ đã đặt" to WrappedCalculator.formatMinutes(report.bookedMinutes),
            "Lượt đã chơi (có check-in)" to "${report.playedCount} lượt",
            "Giá trị đơn đã thanh toán" to moneyDisplay,
        )

        val colW = 452f
        val rowH = 210f
        cards.forEachIndexed { idx, (label, valText) ->
            val col = idx % 2
            val row = idx / 2
            val left = 72f + col * (colW + 32f)
            val top = 330f + row * (rowH + 28f)
            val rect = RectF(left, top, left + colW, top + rowH)
            canvas.drawRoundRect(rect, 32f, 32f, cardBg)
            canvas.drawRoundRect(rect, 32f, 32f, cardStroke)
            canvas.drawText(label, left + 30f, top + 68f, labelPaint)
            val adjustedPaint = Paint(valuePaint).apply {
                if (valText.length > 15) textSize = 38f
            }
            canvas.drawText(valText, left + 30f, top + 148f, adjustedPaint)
        }

        val highlightTop = 830f
        val highlightRect = RectF(72f, highlightTop, width - 72f, 1145f)
        canvas.drawRoundRect(highlightRect, 36f, 36f, cardBg)
        canvas.drawRoundRect(highlightRect, 36f, 36f, cardStroke)

        val sectionPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#2ECC71")
            textSize = 34f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        }
        canvas.drawText("Điểm nhấn nổi bật", 108f, highlightTop + 66f, sectionPaint)

        val linePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 34f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.NORMAL)
        }
        val highlights = listOf(
            "Môn yêu thích: ${report.topSport ?: "Chưa đủ dữ liệu"}",
            "Chi nhánh ưu tiên: ${report.topBranch ?: "Chưa đủ dữ liệu"}",
            "Khung giờ quen thuộc: ${report.favoriteHourBucket ?: "Chưa đủ dữ liệu"}",
        )
        highlights.forEachIndexed { idx, txt ->
            val trimmed = if (txt.length > 42) txt.take(41) + "…" else txt
            canvas.drawText(trimmed, 108f, highlightTop + 132f + idx * 62f, linePaint)
        }

        val footerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#A5D6BE")
            textSize = 26f
        }
        canvas.drawText("Ảnh chia sẻ được ẩn mã đơn, QR và thông tin riêng tư • SPORTY", 72f, 1265f, footerPaint)
        return bitmap
    }

    suspend fun shareWrappedSummary(
        context: Context,
        report: WrappedReport,
        displayName: String?,
        options: WrappedShareOptions,
    ): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            val dir = File(context.cacheDir, "shared_wrapped").apply {
                mkdirs()
                listFiles()?.forEach { it.delete() }
            }
            val file = File(dir, "sporty_wrapped_${System.currentTimeMillis()}.png")
            val bitmap = renderWrappedBitmap(report, displayName, options)
            FileOutputStream(file).use { out ->
                bitmap.compress(Bitmap.CompressFormat.PNG, 95, out)
            }
            bitmap.recycle()

            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_TEXT, "SPORTY Wrapped • ${report.periodLabel}")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(intent, "Chia sẻ tổng kết SPORTY Wrapped").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(chooser)
            Unit
        }
    }
}
