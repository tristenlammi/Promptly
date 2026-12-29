// What kinds of things a vault holds and what each has. The same table as the web vault's (fields.ts).
package org.promptly.sync.passwords.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import org.promptly.sync.passwords.core.StrengthCheck

val KIND_LABEL = linkedMapOf(
    "login" to "Login", "note" to "Note", "card" to "Card", "identity" to "Name and address", "totp" to "One-time code", "passkey" to "Passkey",
    "apikey" to "API key", "wifi" to "Wi-Fi", "ssh" to "SSH key", "bank" to "Bank account", "document" to "Licence or ID",
)

/** In the order they're offered: the first four are in sight. */
val CREATABLE = listOf("login", "card", "document", "note", "wifi", "bank", "identity", "totp", "apikey", "ssh")

/** `half`: two of them share a row. `digits`: the number keys come up. */
data class FieldDef(val key: String, val label: String, val secret: Boolean = false, val area: Boolean = false, val half: Boolean = false, val digits: Boolean = false)

val FIELDS = mapOf(
    "card" to listOf(FieldDef("cardNumber", "Card number", true, digits = true), FieldDef("cardExpMonth", "Expiry month", half = true, digits = true), FieldDef("cardExpYear", "Expiry year", half = true, digits = true), FieldDef("cardCvv", "Security code", true, digits = true), FieldDef("cardholder", "Name on card"), FieldDef("cardBrand", "Brand")),
    "identity" to listOf(FieldDef("firstName", "First name", half = true), FieldDef("lastName", "Last name", half = true), FieldDef("middleName", "Middle name"), FieldDef("email", "Email"), FieldDef("phone", "Phone"), FieldDef("company", "Company"), FieldDef("address1", "Address"), FieldDef("address2", "Address line 2"), FieldDef("city", "City", half = true), FieldDef("postcode", "Postcode", half = true), FieldDef("state", "State", half = true), FieldDef("country", "Country", half = true)),
    "apikey" to listOf(FieldDef("apiKey", "Key", true), FieldDef("apiSecret", "Secret", true)),
    "wifi" to listOf(FieldDef("ssid", "Network name"), FieldDef("wifiPassword", "Password", true)),
    "ssh" to listOf(FieldDef("sshPublic", "Public key", area = true), FieldDef("sshPrivate", "Private key", secret = true, area = true), FieldDef("sshFingerprint", "Fingerprint")),
    "bank" to listOf(FieldDef("bankName", "Bank"), FieldDef("accountName", "Account name"), FieldDef("accountNumber", "Account number", true), FieldDef("routingNumber", "BSB or routing number"), FieldDef("iban", "IBAN", true), FieldDef("swift", "SWIFT")),
    "document" to listOf(FieldDef("documentType", "Type"), FieldDef("documentNumber", "Number", true), FieldDef("expiresOn", "Runs out")),
)

/** How hard it'd be to guess, as a bar and in words. */
@Composable
fun StrengthLine(password: String, inputs: List<String> = emptyList()) {
    val s = remember(password, inputs) { StrengthCheck.check(password, inputs) }
    val colour = when (s.score) { 0, 1 -> ink.dangerInk; 2 -> ink.warningInk; else -> ink.successInk }
    Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp).testTag("strength"), Arrangement.spacedBy(6.dp)) {
        Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(ink.insetStrong)) { Box(Modifier.fillMaxWidth(maxOf(1, s.score) / 4f).height(4.dp).clip(CircleShape).background(colour)) }
        Small(s.label)
    }
}
