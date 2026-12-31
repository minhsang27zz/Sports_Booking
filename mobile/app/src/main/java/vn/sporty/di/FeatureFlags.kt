package vn.sporty.di

import java.util.concurrent.atomic.AtomicBoolean

/**
 * Isolated feature toggles for SPORTY V3.0 add-ons so any single utility
 * can be disabled cleanly without affecting V2.0 booking, payment, or QR flows.
 */
object FeatureFlags {
    private val wrappedFlag = AtomicBoolean(true)
    private val passportFlag = AtomicBoolean(true)
    private val weatherFlag = AtomicBoolean(true)
    private val widgetFlag = AtomicBoolean(true)
    private val waitlistFlag = AtomicBoolean(true)

    var wrappedEnabled: Boolean
        get() = wrappedFlag.get()
        set(value) = wrappedFlag.set(value)

    var passportEnabled: Boolean
        get() = passportFlag.get()
        set(value) = passportFlag.set(value)

    var weatherEnabled: Boolean
        get() = weatherFlag.get()
        set(value) = weatherFlag.set(value)

    var widgetEnabled: Boolean
        get() = widgetFlag.get()
        set(value) = widgetFlag.set(value)

    var waitlistEnabled: Boolean
        get() = waitlistFlag.get()
        set(value) = waitlistFlag.set(value)
}
