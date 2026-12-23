package dev.anvil.android.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Immutable
data class AnvilColors(
    val dim: Color,
    val line: Color,
    val run: Color,
    val ok: Color,
    val warn: Color,
    val danger: Color,
    val review: Color,
    val okTint: Color,
    val warnTint: Color,
    val dangerTint: Color,
)

private val dark = AnvilColors(
    dim = Color(0xFF9AA1AC),
    line = Color(0xFF23272F),
    run = Color(0xFF8DBBFF),
    ok = Color(0xFF7FE0A3),
    warn = Color(0xFFF5CF72),
    danger = Color(0xFFFF8A8A),
    review = Color(0xFFC9AEF8),
    okTint = Color(0xFF13241A),
    warnTint = Color(0xFF2A2312),
    dangerTint = Color(0xFF2A1415),
)

private val light = AnvilColors(
    dim = Color(0xFF5A606B),
    line = Color(0xFFD9DCE1),
    run = Color(0xFF1C5FC4),
    ok = Color(0xFF167240),
    warn = Color(0xFF855800),
    danger = Color(0xFFB62C2C),
    review = Color(0xFF6A43C0),
    okTint = Color(0xFFE2F3E8),
    warnTint = Color(0xFFFAF0D9),
    dangerTint = Color(0xFFFCE8E8),
)

private val darkScheme = darkColorScheme(
    primary = Color(0xFFFF6A1F),
    onPrimary = Color(0xFF0F1115),
    primaryContainer = Color(0xFF5A2810),
    onPrimaryContainer = Color(0xFFFFB287),
    secondaryContainer = Color(0xFF22262E),
    onSecondaryContainer = Color(0xFFE6E8EB),
    background = Color(0xFF0F1115),
    onBackground = Color(0xFFE6E8EB),
    surface = Color(0xFF0F1115),
    onSurface = Color(0xFFE6E8EB),
    surfaceVariant = Color(0xFF1B1F25),
    onSurfaceVariant = Color(0xFF9AA1AC),
    surfaceContainerLowest = Color(0xFF090A0D),
    surfaceContainerLow = Color(0xFF15181D),
    surfaceContainer = Color(0xFF15181D),
    surfaceContainerHigh = Color(0xFF1B1F25),
    surfaceContainerHighest = Color(0xFF22262E),
    outline = Color(0xFF626974),
    outlineVariant = Color(0xFF343A45),
    error = Color(0xFFFF8A8A),
    onError = Color(0xFF0F1115),
)

private val lightScheme = lightColorScheme(
    primary = Color(0xFFCC490B),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFFDECE2),
    onPrimaryContainer = Color(0xFF9C3808),
    secondaryContainer = Color(0xFFE4E6EA),
    onSecondaryContainer = Color(0xFF16181C),
    background = Color(0xFFFFFFFF),
    onBackground = Color(0xFF16181C),
    surface = Color(0xFFFFFFFF),
    onSurface = Color(0xFF16181C),
    surfaceVariant = Color(0xFFEEF0F3),
    onSurfaceVariant = Color(0xFF5A606B),
    surfaceContainerLowest = Color(0xFFFFFFFF),
    surfaceContainerLow = Color(0xFFF5F6F8),
    surfaceContainer = Color(0xFFF5F6F8),
    surfaceContainerHigh = Color(0xFFEEF0F3),
    surfaceContainerHighest = Color(0xFFE4E6EA),
    outline = Color(0xFF747A85),
    outlineVariant = Color(0xFFC1C6CE),
    error = Color(0xFFB62C2C),
    onError = Color(0xFFFFFFFF),
)

private val base = Typography()
private val typography = Typography(
    headlineMedium = base.headlineMedium.copy(fontWeight = FontWeight.SemiBold, fontSize = 26.sp, letterSpacing = (-0.6).sp),
    titleLarge = base.titleLarge.copy(fontWeight = FontWeight.SemiBold, fontSize = 18.sp, letterSpacing = (-0.2).sp),
    titleMedium = base.titleMedium.copy(fontWeight = FontWeight.Medium, fontSize = 15.sp, letterSpacing = 0.sp),
    bodyLarge = base.bodyLarge.copy(fontSize = 15.sp, lineHeight = 22.sp, letterSpacing = 0.sp),
    bodyMedium = base.bodyMedium.copy(fontSize = 14.sp, lineHeight = 20.sp, letterSpacing = 0.sp),
    bodySmall = base.bodySmall.copy(fontSize = 12.sp, lineHeight = 17.sp, letterSpacing = 0.sp),
)

private val LocalAnvilColors = staticCompositionLocalOf { dark }

object Anvil {
    val colors: AnvilColors
        @Composable get() = LocalAnvilColors.current
    val mono = FontFamily.Monospace
}

@Composable
fun AnvilTheme(content: @Composable () -> Unit) {
    val isDark = isSystemInDarkTheme()
    CompositionLocalProvider(LocalAnvilColors provides if (isDark) dark else light) {
        MaterialTheme(
            colorScheme = if (isDark) darkScheme else lightScheme,
            shapes = Shapes(
                extraSmall = RoundedCornerShape(4.dp),
                small = RoundedCornerShape(6.dp),
                medium = RoundedCornerShape(8.dp),
                large = RoundedCornerShape(10.dp),
                extraLarge = RoundedCornerShape(12.dp),
            ),
            typography = typography,
            content = content,
        )
    }
}
