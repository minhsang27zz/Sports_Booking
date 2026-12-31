package vn.sporty.ui.screens

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Email
import androidx.compose.material.icons.rounded.Explore
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material.icons.rounded.Phone
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.VerifiedUser
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import vn.sporty.R
import vn.sporty.ui.components.SportyButton
import vn.sporty.ui.components.SportyButtonStyle
import vn.sporty.ui.components.SportyDialog
import vn.sporty.ui.components.SportyTextField
import vn.sporty.ui.components.SportyTopBar
import vn.sporty.ui.theme.SportyColors
import vn.sporty.ui.theme.SportySpacing
import vn.sporty.ui.viewmodel.AppViewModel
import vn.sporty.ui.viewmodel.AuthViewModel

@Composable
fun SplashScreen(
    appViewModel: AppViewModel,
    onDone: (route: String) -> Unit,
) {
    val ready by appViewModel.splashReady.collectAsState()
    val prefs by appViewModel.preferences.collectAsState()
    val session by appViewModel.session.collectAsState()

    val scale = remember { Animatable(0.84f) }
    val alpha = remember { Animatable(0f) }

    LaunchedEffect(Unit) {
        scale.animateTo(1f, animationSpec = tween(260))
        alpha.animateTo(1f, animationSpec = tween(260))
    }

    LaunchedEffect(ready, prefs.onboardingSeen) {
        if (ready) {
            val target = when {
                !prefs.onboardingSeen -> "onboarding"
                session != null -> "home"
                else -> "home"
            }
            onDone(target)
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    listOf(SportyColors.DarkBackground, Color(0xFF0A2A1E), SportyColors.DeepGreen),
                ),
            ),
        contentAlignment = Alignment.Center,
    ) {
        Column(
            modifier = Modifier
                .scale(scale.value)
                .alpha(alpha.value)
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Surface(
                shape = RoundedCornerShape(28.dp),
                color = Color.White.copy(alpha = 0.12f),
                modifier = Modifier.size(92.dp),
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Image(
                        painter = painterResource(R.drawable.mark),
                        contentDescription = "SPORTY",
                        modifier = Modifier.size(54.dp),
                    )
                }
            }
            Text(
                "SPORTY",
                style = MaterialTheme.typography.displaySmall,
                color = Color.White,
                fontWeight = FontWeight.Bold,
            )
            Text(
                "Đặt sân thể thao thông minh",
                style = MaterialTheme.typography.bodyLarge,
                color = Color(0xFFA7F3D0),
            )
        }
    }
}

private data class OnboardingSlide(
    val icon: ImageVector,
    val title: String,
    val subtitle: String,
)

@Composable
fun OnboardingScreen(
    onFinish: () -> Unit,
) {
    val slides = remember {
        listOf(
            OnboardingSlide(
                icon = Icons.Rounded.Explore,
                title = "Tìm sân gần bạn theo thời gian thực",
                subtitle = "Xem vị trí từng chi nhánh trên bản đồ, so sánh giá từng khung giờ và biết ngay sân nào đang còn trống.",
            ),
            OnboardingSlide(
                icon = Icons.Rounded.AutoAwesome,
                title = "Trợ lý AI & Giọng nói tiếng Việt",
                subtitle = "Chỉ cần nói hoặc nhắn nhu cầu, AI gợi ý sân phù hợp, giữ chỗ và chuyển thanh toán chỉ với vài chạm.",
            ),
            OnboardingSlide(
                icon = Icons.Rounded.QrCode2,
                title = "Thanh toán VietQR & Check-in một chạm",
                subtitle = "Mã VietQR chuẩn Napas tự động đối soát, đồng bộ trạng thái tức thì với Website và nhận vé QR check-in ngay.",
            ),
        )
    }

    val pagerState = rememberPagerState(pageCount = { slides.size })
    val scope = rememberCoroutineScope()

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .navigationBarsPadding()
            .padding(20.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Image(
                    painter = painterResource(R.drawable.mark),
                    contentDescription = "SPORTY",
                    modifier = Modifier.size(28.dp),
                )
                Text("SPORTY", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.primary)
            }
            TextButton(onClick = onFinish) {
                Text("Bỏ qua")
            }
        }

        HorizontalPager(
            state = pagerState,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) { idx ->
            val slide = slides[idx]
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(horizontal = 12.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center,
            ) {
                Surface(
                    shape = RoundedCornerShape(32.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.size(116.dp),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            slide.icon,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.size(56.dp),
                        )
                    }
                }
                Spacer(Modifier.height(28.dp))
                Text(
                    slide.title,
                    style = MaterialTheme.typography.headlineMedium,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    slide.subtitle,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    textAlign = TextAlign.Center,
                )
            }
        }

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 20.dp),
            horizontalArrangement = Arrangement.Center,
        ) {
            repeat(slides.size) { idx ->
                val active = pagerState.currentPage == idx
                Box(
                    modifier = Modifier
                        .padding(horizontal = 4.dp)
                        .height(8.dp)
                        .width(if (active) 24.dp else 8.dp)
                        .clip(CircleShape)
                        .background(
                            if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline,
                        ),
                )
            }
        }

        val isLast = pagerState.currentPage == slides.lastIndex
        SportyButton(
            text = if (isLast) "Bắt đầu khám phá" else "Tiếp tục",
            onClick = {
                if (isLast) {
                    onFinish()
                } else {
                    scope.launch { pagerState.animateScrollToPage(pagerState.currentPage + 1) }
                }
            },
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

@Composable
fun LoginScreen(
    authViewModel: AuthViewModel,
    onBack: () -> Unit,
    onSuccess: () -> Unit,
    onNavigateRegister: () -> Unit,
) {
    val state by authViewModel.uiState.collectAsState()
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var showForgotDialog by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .navigationBarsPadding(),
    ) {
        SportyTopBar(title = "Đăng nhập", onBack = onBack)

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = SportySpacing.lg, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.65f),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Image(
                        painter = painterResource(R.drawable.mark),
                        contentDescription = "SPORTY",
                        modifier = Modifier.size(38.dp),
                    )
                    Column {
                        Text(
                            "Tài khoản khách hàng SPORTY",
                            style = MaterialTheme.typography.titleMedium,
                        )
                        Text(
                            "Dùng chung tài khoản với Website SPORTY để đồng bộ lịch đặt, voucher và vé QR.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }

            if (!state.error.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.error.copy(alpha = 0.4f)),
                ) {
                    Text(
                        state.error!!,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            if (!state.info.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.primaryContainer,
                ) {
                    Text(
                        state.info!!,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            SportyTextField(
                value = username,
                onValueChange = {
                    username = it
                    authViewModel.clearMessages()
                },
                label = "Tên đăng nhập hoặc email",
                leadingIcon = Icons.Rounded.Person,
                imeAction = ImeAction.Next,
            )

            SportyTextField(
                value = password,
                onValueChange = {
                    password = it
                    authViewModel.clearMessages()
                },
                label = "Mật khẩu",
                leadingIcon = Icons.Rounded.Lock,
                isPassword = true,
                imeAction = ImeAction.Done,
                onImeAction = { authViewModel.login(username, password, onSuccess) },
            )

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.End,
            ) {
                TextButton(onClick = { showForgotDialog = true }) {
                    Text("Quên mật khẩu?")
                }
            }

            SportyButton(
                text = "Đăng nhập",
                loading = state.loading,
                leadingIcon = Icons.Rounded.VerifiedUser,
                onClick = { authViewModel.login(username, password, onSuccess) },
                modifier = Modifier.fillMaxWidth(),
            )

            SportyButton(
                text = "Chưa có tài khoản? Đăng ký ngay",
                style = SportyButtonStyle.OUTLINE,
                onClick = {
                    authViewModel.clearMessages()
                    onNavigateRegister()
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }

    if (showForgotDialog) {
        SportyDialog(
            title = "Khôi phục mật khẩu",
            message = "Vui lòng liên hệ quầy lễ tân chi nhánh SPORTY hoặc sử dụng chức năng hỗ trợ tài khoản trên Website để cấp lại mật khẩu an toàn.",
            confirmText = "Đã hiểu",
            onConfirm = { showForgotDialog = false },
            onDismiss = { showForgotDialog = false },
        )
    }
}

@Composable
fun RegisterScreen(
    authViewModel: AuthViewModel,
    onBack: () -> Unit,
    onRegistered: () -> Unit,
) {
    val state by authViewModel.uiState.collectAsState()
    var username by remember { mutableStateOf("") }
    var fullName by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var confirmPassword by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .navigationBarsPadding(),
    ) {
        SportyTopBar(title = "Tạo tài khoản khách hàng", onBack = onBack)

        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = SportySpacing.lg, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (!state.error.isNullOrBlank()) {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = MaterialTheme.colorScheme.errorContainer,
                ) {
                    Text(
                        state.error!!,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onErrorContainer,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }

            SportyTextField(
                value = username,
                onValueChange = { username = it },
                label = "Tên đăng nhập",
                leadingIcon = Icons.Rounded.Person,
                imeAction = ImeAction.Next,
            )
            SportyTextField(
                value = fullName,
                onValueChange = { fullName = it },
                label = "Họ và tên",
                leadingIcon = Icons.Rounded.Person,
                imeAction = ImeAction.Next,
            )
            SportyTextField(
                value = phone,
                onValueChange = { phone = it },
                label = "Số điện thoại (VD: 0901234567)",
                leadingIcon = Icons.Rounded.Phone,
                keyboardType = KeyboardType.Phone,
                imeAction = ImeAction.Next,
            )
            SportyTextField(
                value = email,
                onValueChange = { email = it },
                label = "Email",
                leadingIcon = Icons.Rounded.Email,
                keyboardType = KeyboardType.Email,
                imeAction = ImeAction.Next,
            )
            SportyTextField(
                value = password,
                onValueChange = { password = it },
                label = "Mật khẩu (tối thiểu 6 ký tự)",
                leadingIcon = Icons.Rounded.Lock,
                isPassword = true,
                imeAction = ImeAction.Next,
            )
            SportyTextField(
                value = confirmPassword,
                onValueChange = { confirmPassword = it },
                label = "Nhập lại mật khẩu",
                leadingIcon = Icons.Rounded.Lock,
                isPassword = true,
                imeAction = ImeAction.Done,
                onImeAction = {
                    authViewModel.register(username, fullName, phone, email, password, confirmPassword, onRegistered)
                },
            )

            Spacer(Modifier.height(4.dp))
            SportyButton(
                text = "Đăng ký tài khoản",
                loading = state.loading,
                onClick = {
                    authViewModel.register(username, fullName, phone, email, password, confirmPassword, onRegistered)
                },
                modifier = Modifier.fillMaxWidth(),
            )
        }
    }
}
