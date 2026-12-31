package vn.sporty

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import org.junit.Rule
import org.junit.Test

class BookingTest {
    @get:Rule val rule = createAndroidComposeRule<MainActivity>()

    private fun exists(text: String): Boolean =
        rule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()

    @Test
    fun launchesCleanlyWithoutDemoButtons() {
        rule.waitUntil(20000) {
            exists("Bỏ qua") || exists("Bộ môn thể thao") || exists("Khám phá")
        }
        assert(exists("Dùng thử bản demo").not())
    }
}
