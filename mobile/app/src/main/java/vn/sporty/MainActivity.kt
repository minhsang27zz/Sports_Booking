package vn.sporty

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import java.time.LocalDate
import kotlinx.coroutines.flow.MutableStateFlow
import vn.sporty.data.repository.WaitlistRepository
import vn.sporty.domain.model.SportCategory
import vn.sporty.domain.model.WidgetDisplayState
import vn.sporty.domain.model.vnToday
import vn.sporty.ui.components.SportyBottomNavigation
import vn.sporty.ui.screens.AiAssistantScreen
import vn.sporty.ui.screens.BookingDetailScreen
import vn.sporty.ui.screens.BookingHoldConfirmScreen
import vn.sporty.ui.screens.BookingsScreen
import vn.sporty.ui.screens.CheckInTicketScreen
import vn.sporty.ui.screens.ExploreScreen
import vn.sporty.ui.screens.FavoritesScreen
import vn.sporty.ui.screens.FieldDetailScreen
import vn.sporty.ui.screens.HomeScreen
import vn.sporty.ui.screens.LoginScreen
import vn.sporty.ui.screens.NotificationsScreen
import vn.sporty.ui.screens.OnboardingScreen
import vn.sporty.ui.screens.PassportScreen
import vn.sporty.ui.screens.ProfileScreen
import vn.sporty.ui.screens.RegisterScreen
import vn.sporty.ui.screens.SplashScreen
import vn.sporty.ui.screens.VietQrPaymentScreen
import vn.sporty.ui.screens.WrappedScreen
import vn.sporty.ui.theme.SportyTheme
import vn.sporty.ui.viewmodel.AiAssistantViewModel
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.AuthViewModel
import vn.sporty.ui.viewmodel.BookingsViewModel
import vn.sporty.ui.viewmodel.CheckoutFlowViewModel
import vn.sporty.ui.viewmodel.ExploreViewMode
import vn.sporty.ui.viewmodel.ExploreViewModel
import vn.sporty.ui.viewmodel.FavoritesViewModel
import vn.sporty.ui.viewmodel.FieldDetailViewModel
import vn.sporty.ui.viewmodel.HomeViewModel
import vn.sporty.ui.viewmodel.PassportViewModel
import vn.sporty.ui.viewmodel.PaymentAndQrViewModel
import vn.sporty.ui.viewmodel.ProfileViewModel
import vn.sporty.ui.viewmodel.WaitlistViewModel
import vn.sporty.ui.viewmodel.WeatherViewModel
import vn.sporty.ui.viewmodel.WrappedViewModel
import vn.sporty.widget.UpcomingBookingWidgetUpdater

class MainActivity : ComponentActivity() {
    private val pendingIntentState = MutableStateFlow<Intent?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        pendingIntentState.value = intent
        setContent {
            val pendingIntent by pendingIntentState.collectAsState()
            SportyAppRoot(
                pendingIntent = pendingIntent,
                onConsumeIntent = { pendingIntentState.value = null },
            )
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        pendingIntentState.value = intent
    }
}

@Composable
fun SportyAppRoot(
    pendingIntent: Intent? = null,
    onConsumeIntent: () -> Unit = {},
) {
    val appViewModel: AppViewModel = viewModel()
    val authViewModel: AuthViewModel = viewModel()
    val homeViewModel: HomeViewModel = viewModel()
    val exploreViewModel: ExploreViewModel = viewModel()
    val fieldDetailViewModel: FieldDetailViewModel = viewModel()
    val checkoutViewModel: CheckoutFlowViewModel = viewModel()
    val paymentViewModel: PaymentAndQrViewModel = viewModel()
    val bookingsViewModel: BookingsViewModel = viewModel()
    val favoritesViewModel: FavoritesViewModel = viewModel()
    val aiViewModel: AiAssistantViewModel = viewModel()
    val profileViewModel: ProfileViewModel = viewModel()
    val wrappedViewModel: WrappedViewModel = viewModel()
    val passportViewModel: PassportViewModel = viewModel()
    val weatherViewModel: WeatherViewModel = viewModel()
    val waitlistViewModel: WaitlistViewModel = viewModel()

    val prefs by appViewModel.preferences.collectAsState()
    val liveToast by appViewModel.liveToast.collectAsState()
    val bookingsState by bookingsViewModel.uiState.collectAsState()
    val session by appViewModel.session.collectAsState()
    val splashReady by appViewModel.splashReady.collectAsState()
    val pendingVoucherCode by appViewModel.pendingVoucherCode.collectAsState()
    val navController = rememberNavController()
    val lifecycleOwner = LocalLifecycleOwner.current

    var startExploreVoice by remember { mutableStateOf(false) }
    var startAiVoice by remember { mutableStateOf(false) }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                appViewModel.onForeground()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(splashReady, session?.token, pendingIntent) {
        val launchIntent = pendingIntent ?: return@LaunchedEffect
        if (!splashReady) return@LaunchedEffect
        val activeOwner = session?.user?.id?.let { "user:$it" } ?: "guest"

        val wFieldId = launchIntent.getIntExtra(WaitlistRepository.EXTRA_WAITLIST_FIELD_ID, 0)
        val widgetStateRaw = launchIntent.getStringExtra(UpcomingBookingWidgetUpdater.EXTRA_WIDGET_STATE)
        val reminderBookingId = launchIntent.getIntExtra("bookingId", 0)

        when {
            wFieldId > 0 -> {
                val extraOwner = launchIntent.getStringExtra(WaitlistRepository.EXTRA_WAITLIST_OWNER).orEmpty()
                val wDate = launchIntent.getStringExtra(WaitlistRepository.EXTRA_WAITLIST_DATE).orEmpty()
                val wSlot = launchIntent.getStringExtra(WaitlistRepository.EXTRA_WAITLIST_SLOT).orEmpty()
                onConsumeIntent()
                when {
                    session == null -> navController.navigate("login")
                    extraOwner.isNotBlank() && extraOwner != activeOwner -> {
                        appViewModel.showLiveToast("Tài khoản đã thay đổi, thông báo chờ sân cũ không còn hiệu lực.")
                    }
                    else -> {
                        navController.navigate("field/$wFieldId?date=${Uri.encode(wDate)}&slot=${Uri.encode(wSlot)}")
                    }
                }
            }
            widgetStateRaw != null -> {
                val widgetOwner = launchIntent.getStringExtra(UpcomingBookingWidgetUpdater.EXTRA_WIDGET_OWNER).orEmpty()
                val widgetBookingId = launchIntent.getIntExtra(UpcomingBookingWidgetUpdater.EXTRA_WIDGET_BOOKING_ID, -1)
                onConsumeIntent()
                when {
                    session == null || widgetStateRaw == WidgetDisplayState.SIGNED_OUT.name -> {
                        if (session == null) navController.navigate("login")
                    }
                    widgetOwner.isNotBlank() && widgetOwner != activeOwner -> {
                        appViewModel.showLiveToast("Phiên tài khoản đã thay đổi, widget đã được đồng bộ lại.")
                        bookingsViewModel.refresh(silent = false)
                    }
                    widgetBookingId > 0 -> navController.navigate("bookingDetail/$widgetBookingId")
                    else -> navController.navigate("explore") { launchSingleTop = true }
                }
            }
            reminderBookingId > 0 -> {
                onConsumeIntent()
                if (session != null) {
                    navController.navigate("bookingDetail/$reminderBookingId")
                } else {
                    navController.navigate("login")
                }
            }
            else -> onConsumeIntent()
        }
    }

    val navBackStack by navController.currentBackStackEntryAsState()
    val currentRoute = navBackStack?.destination?.route
    val topLevelRoutes = remember { setOf("home", "explore", "bookings", "favorites", "profile") }
    val showBottomBar = currentRoute in topLevelRoutes

    val upcomingBadgeCount = remember(bookingsState.allBookings) {
        bookingsState.allBookings.count {
            it.group == vn.sporty.domain.model.BookingStatusGroup.UPCOMING ||
                it.group == vn.sporty.domain.model.BookingStatusGroup.PENDING_PAYMENT
        }
    }

    fun switchTopTab(route: String) {
        if (currentRoute == route) return
        navController.navigate(route) {
            popUpTo(navController.graph.findStartDestination().id) {
                saveState = true
            }
            launchSingleTop = true
            restoreState = true
        }
    }

    SportyTheme(themeMode = prefs.themeMode) {
        Box(modifier = Modifier.fillMaxSize()) {
            Scaffold(
                containerColor = MaterialTheme.colorScheme.background,
                bottomBar = {
                    if (showBottomBar) {
                        SportyBottomNavigation(
                            currentRoute = currentRoute,
                            upcomingCount = upcomingBadgeCount,
                            onSelectRoute = { switchTopTab(it) },
                        )
                    }
                },
            ) { innerPadding ->
                NavHost(
                    navController = navController,
                    startDestination = "splash",
                    modifier = Modifier.padding(bottom = innerPadding.calculateBottomPadding()),
                ) {
                    composable("splash") {
                        SplashScreen(
                            appViewModel = appViewModel,
                            onDone = { target ->
                                navController.navigate(target) {
                                    popUpTo("splash") { inclusive = true }
                                }
                            },
                        )
                    }

                    composable("onboarding") {
                        OnboardingScreen(
                            onFinish = {
                                appViewModel.markOnboardingSeen()
                                navController.navigate("home") {
                                    popUpTo("onboarding") { inclusive = true }
                                }
                            },
                        )
                    }

                    composable("login") {
                        LoginScreen(
                            authViewModel = authViewModel,
                            onBack = { navController.popBackStack() },
                            onSuccess = {
                                val popped = navController.popBackStack()
                                if (!popped) {
                                    navController.navigate("home") {
                                        popUpTo("login") { inclusive = true }
                                    }
                                }
                            },
                            onNavigateRegister = { navController.navigate("register") },
                        )
                    }

                    composable("register") {
                        RegisterScreen(
                            authViewModel = authViewModel,
                            onBack = { navController.popBackStack() },
                            onRegistered = { navController.popBackStack() },
                        )
                    }

                    composable("home") {
                        HomeScreen(
                            appViewModel = appViewModel,
                            homeViewModel = homeViewModel,
                            weatherViewModel = weatherViewModel,
                            onOpenExplore = { sport, query, mapMode, voiceStart ->
                                if (sport != null) exploreViewModel.setSport(sport)
                                if (!query.isNullOrBlank()) exploreViewModel.setQuery(query, saveHistory = true)
                                exploreViewModel.setViewMode(if (mapMode) ExploreViewMode.MAP else ExploreViewMode.LIST)
                                startExploreVoice = voiceStart
                                switchTopTab("explore")
                            },
                            onOpenFieldDetail = { fid -> navController.navigate("field/$fid") },
                            onOpenAiAssistant = { voiceImmediate ->
                                startAiVoice = voiceImmediate
                                navController.navigate("ai")
                            },
                            onOpenNotifications = { navController.navigate("notifications") },
                            onOpenLogin = { navController.navigate("login") },
                            onOpenPayment = { bid -> navController.navigate("payment/$bid") },
                            onOpenCheckInQr = { bid -> navController.navigate("ticket/$bid?justPaid=false") },
                            onOpenBookingDetail = { bid -> navController.navigate("bookingDetail/$bid") },
                            onOpenWrapped = { navController.navigate("wrapped") },
                        )
                    }

                    composable("explore") {
                        ExploreScreen(
                            appViewModel = appViewModel,
                            exploreViewModel = exploreViewModel,
                            initialStartVoice = startExploreVoice,
                            onConsumeVoiceRequest = { startExploreVoice = false },
                            onOpenFieldDetail = { fid -> navController.navigate("field/$fid") },
                        )
                    }

                    composable("bookings") {
                        BookingsScreen(
                            appViewModel = appViewModel,
                            bookingsViewModel = bookingsViewModel,
                            waitlistViewModel = waitlistViewModel,
                            onOpenLogin = { navController.navigate("login") },
                            onOpenExplore = { switchTopTab("explore") },
                            onOpenBookingDetail = { bid -> navController.navigate("bookingDetail/$bid") },
                            onOpenPayment = { bid -> navController.navigate("payment/$bid") },
                            onOpenCheckInQr = { bid -> navController.navigate("ticket/$bid?justPaid=false") },
                            onOpenFieldWithDate = { fid, dateStr, slot ->
                                navController.navigate("field/$fid?date=${Uri.encode(dateStr)}&slot=${Uri.encode(slot)}")
                            },
                        )
                    }

                    composable("favorites") {
                        FavoritesScreen(
                            appViewModel = appViewModel,
                            favoritesViewModel = favoritesViewModel,
                            onOpenExplore = { switchTopTab("explore") },
                            onOpenFieldDetail = { fid -> navController.navigate("field/$fid") },
                        )
                    }

                    composable("profile") {
                        ProfileScreen(
                            appViewModel = appViewModel,
                            profileViewModel = profileViewModel,
                            onOpenLogin = { navController.navigate("login") },
                            onOpenNotifications = { navController.navigate("notifications") },
                            onOpenAiAssistant = {
                                startAiVoice = false
                                navController.navigate("ai")
                            },
                            onOpenPassport = { navController.navigate("passport") },
                            onOpenWrapped = { navController.navigate("wrapped") },
                        )
                    }

                    composable("wrapped") {
                        WrappedScreen(
                            appViewModel = appViewModel,
                            wrappedViewModel = wrappedViewModel,
                            onBack = { navController.popBackStack() },
                            onOpenLogin = { navController.navigate("login") },
                            onOpenExplore = {
                                navController.popBackStack()
                                switchTopTab("explore")
                            },
                        )
                    }

                    composable("passport") {
                        PassportScreen(
                            appViewModel = appViewModel,
                            passportViewModel = passportViewModel,
                            onBack = { navController.popBackStack() },
                            onOpenLogin = { navController.navigate("login") },
                            onUsePromoInBookingFlow = { code ->
                                appViewModel.setPendingVoucherCode(code)
                                appViewModel.showLiveToast("Đã chọn mã $code. Chọn sân và khung giờ để kiểm tra áp dụng.")
                                navController.popBackStack()
                                switchTopTab("explore")
                            },
                        )
                    }

                    composable(
                        route = "field/{fieldId}?date={date}&slot={slot}",
                        arguments = listOf(
                            navArgument("fieldId") { type = NavType.IntType },
                            navArgument("date") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                            navArgument("slot") {
                                type = NavType.StringType
                                nullable = true
                                defaultValue = null
                            },
                        ),
                    ) { entry ->
                        val fid = entry.arguments?.getInt("fieldId") ?: 0
                        val dateArg = entry.arguments?.getString("date")?.takeIf { it.isNotBlank() }?.let {
                            runCatching { LocalDate.parse(Uri.decode(it).take(10)) }.getOrNull()
                        }
                        val slotArg = entry.arguments?.getString("slot")?.takeIf { it.isNotBlank() }?.let { Uri.decode(it) }
                        FieldDetailScreen(
                            fieldId = fid,
                            initialDate = dateArg,
                            highlightSlot = slotArg,
                            appViewModel = appViewModel,
                            fieldDetailViewModel = fieldDetailViewModel,
                            weatherViewModel = weatherViewModel,
                            waitlistViewModel = waitlistViewModel,
                            onBack = { navController.popBackStack() },
                            onBookSlots = { id, date, slots ->
                                val encodedSlots = Uri.encode(slots.joinToString(","))
                                navController.navigate("checkout/$id/$date/$encodedSlots")
                            },
                            onRequireLogin = { navController.navigate("login") },
                        )
                    }

                    composable(
                        route = "checkout/{fieldId}/{date}/{slots}",
                        arguments = listOf(
                            navArgument("fieldId") { type = NavType.IntType },
                            navArgument("date") { type = NavType.StringType },
                            navArgument("slots") { type = NavType.StringType },
                        ),
                    ) { entry ->
                        val fid = entry.arguments?.getInt("fieldId") ?: 0
                        val dateStr = entry.arguments?.getString("date") ?: vnToday().toString()
                        val slotsStr = Uri.decode(entry.arguments?.getString("slots").orEmpty())
                        val parsedDate = runCatching { LocalDate.parse(dateStr) }.getOrDefault(vnToday())
                        val parsedSlots = slotsStr.split(",").map { it.trim() }.filter { it.isNotBlank() }
                        BookingHoldConfirmScreen(
                            fieldId = fid,
                            date = parsedDate,
                            slots = parsedSlots,
                            pendingVoucherCode = pendingVoucherCode,
                            onConsumePendingVoucher = { appViewModel.consumePendingVoucherCode() },
                            fieldDetailViewModel = fieldDetailViewModel,
                            checkoutViewModel = checkoutViewModel,
                            onBack = { navController.popBackStack() },
                            onBookedSuccess = { bid, paidNow ->
                                bookingsViewModel.refresh(silent = true)
                                if (paidNow) {
                                    navController.navigate("ticket/$bid?justPaid=true") {
                                        popUpTo("field/$fid")
                                    }
                                } else {
                                    navController.navigate("payment/$bid") {
                                        popUpTo("field/$fid")
                                    }
                                }
                            },
                        )
                    }

                    composable(
                        route = "payment/{bookingId}",
                        arguments = listOf(navArgument("bookingId") { type = NavType.IntType }),
                    ) { entry ->
                        val bid = entry.arguments?.getInt("bookingId") ?: 0
                        VietQrPaymentScreen(
                            bookingId = bid,
                            paymentViewModel = paymentViewModel,
                            onBack = { navController.popBackStack() },
                            onPaid = { paidId ->
                                bookingsViewModel.refresh(silent = true)
                                navController.navigate("ticket/$paidId?justPaid=true") {
                                    popUpTo("payment/$bid") { inclusive = true }
                                }
                            },
                            onCancelled = {
                                bookingsViewModel.refresh(silent = true)
                                navController.popBackStack()
                            },
                        )
                    }

                    composable(
                        route = "ticket/{bookingId}?justPaid={justPaid}",
                        arguments = listOf(
                            navArgument("bookingId") { type = NavType.IntType },
                            navArgument("justPaid") {
                                type = NavType.BoolType
                                defaultValue = false
                            },
                        ),
                    ) { entry ->
                        val bid = entry.arguments?.getInt("bookingId") ?: 0
                        val justPaid = entry.arguments?.getBoolean("justPaid") ?: false
                        CheckInTicketScreen(
                            bookingId = bid,
                            justPaid = justPaid,
                            paymentViewModel = paymentViewModel,
                            onBack = { navController.popBackStack() },
                        )
                    }

                    composable(
                        route = "bookingDetail/{bookingId}",
                        arguments = listOf(navArgument("bookingId") { type = NavType.IntType }),
                    ) { entry ->
                        val bid = entry.arguments?.getInt("bookingId") ?: 0
                        BookingDetailScreen(
                            bookingId = bid,
                            bookingsViewModel = bookingsViewModel,
                            onBack = { navController.popBackStack() },
                            onOpenPayment = { id -> navController.navigate("payment/$id") },
                            onOpenCheckInQr = { id -> navController.navigate("ticket/$id?justPaid=false") },
                            onOpenFieldDetail = { fid -> navController.navigate("field/$fid") },
                        )
                    }

                    composable("ai") {
                        AiAssistantScreen(
                            appViewModel = appViewModel,
                            aiViewModel = aiViewModel,
                            startVoiceOnOpen = startAiVoice,
                            onConsumeVoiceStart = { startAiVoice = false },
                            onBack = { navController.popBackStack() },
                            onOpenFieldDetail = { fid -> navController.navigate("field/$fid") },
                            onOpenPayment = { bid -> navController.navigate("payment/$bid") },
                            onRequireLogin = { navController.navigate("login") },
                        )
                    }

                    composable("notifications") {
                        NotificationsScreen(
                            appViewModel = appViewModel,
                            profileViewModel = profileViewModel,
                            onBack = { navController.popBackStack() },
                        )
                    }
                }
            }

            AnimatedVisibility(
                visible = !liveToast.isNullOrBlank(),
                enter = fadeIn(),
                exit = fadeOut(),
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            ) {
                Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = MaterialTheme.colorScheme.inverseSurface,
                    shadowElevation = 6.dp,
                ) {
                    Box(modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                        Text(
                            liveToast.orEmpty(),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.inverseOnSurface,
                        )
                    }
                }
            }
        }
    }
}
