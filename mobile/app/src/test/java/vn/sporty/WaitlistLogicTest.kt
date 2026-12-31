package vn.sporty

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import vn.sporty.data.repository.WaitlistStateMachine
import vn.sporty.domain.model.ObservedSlotState
import vn.sporty.domain.model.SlotWatchStatus

class WaitlistLogicTest {

    @Test
    fun heldToBookedNeverNotifiesAndOnlyBusyToAvailableNotifiesOnce() {
        // BUSY_HELD -> BUSY_BOOKED must be silent
        assertFalse(
            WaitlistStateMachine.shouldNotifyAvailability(
                SlotWatchStatus.WATCHING,
                ObservedSlotState.BUSY_HELD,
                ObservedSlotState.BUSY_BOOKED,
            ),
        )
        // UNKNOWN (network error) must NOT notify
        assertFalse(
            WaitlistStateMachine.shouldNotifyAvailability(
                SlotWatchStatus.WATCHING,
                ObservedSlotState.BUSY_BOOKED,
                ObservedSlotState.UNKNOWN,
            ),
        )
        // Tournament blocked / elapsed must NOT notify
        assertFalse(
            WaitlistStateMachine.shouldNotifyAvailability(
                SlotWatchStatus.WATCHING,
                ObservedSlotState.BUSY_BOOKED,
                ObservedSlotState.TOURNAMENT_BLOCKED,
            ),
        )
        // BUSY -> AVAILABLE while WATCHING notifies once
        assertTrue(
            WaitlistStateMachine.shouldNotifyAvailability(
                SlotWatchStatus.WATCHING,
                ObservedSlotState.BUSY_BOOKED,
                ObservedSlotState.AVAILABLE,
            ),
        )
        assertTrue(
            WaitlistStateMachine.shouldNotifyAvailability(
                SlotWatchStatus.WATCHING,
                ObservedSlotState.BUSY_HELD,
                ObservedSlotState.AVAILABLE,
            ),
        )
        // Already notified -> never notifies a second time
        assertFalse(
            WaitlistStateMachine.shouldNotifyAvailability(
                SlotWatchStatus.AVAILABLE_NOTIFIED,
                ObservedSlotState.BUSY_BOOKED,
                ObservedSlotState.AVAILABLE,
            ),
        )
    }
}
